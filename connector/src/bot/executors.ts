import { createHash } from "node:crypto";
import { BinanceApiError, type FuturesClient } from "../exchange/futures-client";
import { floorToStep } from "../exchange/decimal";
import { fitTriggerPrice, type SymbolRules } from "../exchange/filters";
import type { Candle, Direction, StrategyId, StrategySignal } from "../signals/types";
import type { TradingMode } from "./config";
import type { OrderPlan } from "./sizing";

export interface ManagedPosition {
  symbol: string;
  interval: string;
  strategyId: StrategyId;
  direction: Direction;
  quantity: string;
  entryPrice: number;
  stopTrigger: string;
  targetTrigger: string;
  openedAt: number;
  riskUsd: number;
  clientOrderId: string;
  signalCloseTime: number;
  /** Taxa já paga na entrada (só usado no modo papel). */
  entryFeeUsd: number;
  /** Início (relógio da Binance) da janela de receitas desta operação. */
  incomeFromMs?: number;
  /** false enquanto o alvo não estiver na exchange — o acompanhamento tenta recolocar. */
  targetPlaced?: boolean;
  /** true = posição recuperada após reinício (horário de abertura aproximado). */
  recovered?: boolean;
}

/**
 * Posição em estado INCERTO (entrada sem confirmação, stop não confirmado,
 * posição encontrada sem dono). O bot vigia cada ficha a cada ciclo até
 * ela terminar em "zerada" ou "protegida" — nunca a esquece.
 */
export interface GuardTicket {
  symbol: string;
  origin: "entry" | "orphan" | "restart";
  /** Direção esperada (entrada) — null para posição de origem desconhecida. */
  direction: Direction | null;
  /** Stop desejado; null = usar o stop de emergência (ORPHAN_STOP_PCT). */
  stopTrigger: string | null;
  targetTrigger: string | null;
  baseId: string;
  interval: string | null;
  strategyId: StrategyId | null;
  signalCloseTime: number | null;
  createdAt: number;
  incomeFromMs: number;
  /** Leituras seguidas com posição zerada (exige 3 antes de concluir — leitura pode vir atrasada). */
  flatChecks: number;
  stopAttempts: number;
  /** Já foi vista posição aberta nesta ficha (se zerar, houve execução e o resultado precisa aparecer). */
  sawPosition?: boolean;
  /** Ciclos esperando a Binance publicar o resultado de uma posição que zerou. */
  incomeWaits?: number;
}

export type GuardOutcome =
  /** `notice`: o robô AGIU nesta rodada (colocou stop, fechou posição) — avisar já, sem esperar. */
  | { kind: "pending"; message: string; notice?: string }
  /** Zerada e sem ordens pendentes. resultUsd = resultado real (null = nenhuma execução aconteceu). */
  | { kind: "flat"; resultUsd: number | null }
  /** Com stop na exchange. `position` = o bot passa a gerenciar; null = só vigia (origem desconhecida). */
  | { kind: "protected"; position: ManagedPosition | null; message: string; notice?: string }
  | { kind: "unprotected"; message: string };

export type OpenOutcome =
  /** `exitNow`: posição aberta e protegida, mas deve ser encerrada já (ex.: alvo ultrapassado antes de ser colocado). */
  | { ok: true; position: ManagedPosition; warnings: string[]; exitNow?: string }
  /** `ticket`: a entrada PODE ter executado — o bot vigia o símbolo até ter certeza. */
  | { ok: false; reason: string; severity: "warning" | "critical"; ticket?: GuardTicket };

export type CheckOutcome =
  | { closed: false; alert?: { severity: "warning" | "critical"; message: string } }
  | { closed: true; resultUsd: number; exitReason: string; exitPrice?: number; estimated?: boolean };

export interface Executor {
  readonly mode: TradingMode;
  balance(): Promise<number>;
  referencePrice(symbol: string): Promise<number>;
  prepareSymbol(symbol: string, leverage: number): Promise<void>;
  open(signal: StrategySignal, plan: OrderPlan, rules: SymbolRules): Promise<OpenOutcome>;
  check(position: ManagedPosition, closedCandlesSinceOpen: Candle[]): Promise<CheckOutcome>;
  closeAtMarket(position: ManagedPosition, rules: SymbolRules, reason: string): Promise<CheckOutcome>;
  existingPositionAmount(symbol: string): Promise<number>;
  /**
   * Remove ordens condicionais órfãs de um símbolo SEM posição. Retorna
   * true se o símbolo está zerado e sem ordens pendentes ao final.
   */
  cleanupFlatSymbol(symbol: string): Promise<boolean>;
  /** Uma rodada de vigilância de uma ficha (ver GuardTicket). */
  guard(ticket: GuardTicket, rules: SymbolRules, orphanStopPct: number): Promise<GuardOutcome>;
}

/**
 * Lê de volta o id gerado por clientOrderIdFor (para recuperar, após um
 * reinício, uma posição que o próprio bot abriu).
 */
export function parseClientOrderId(id: string): { strategyId: StrategyId; interval: string; signalCloseTime: number } | null {
  const m = /^tb[ptl]-([a-z]{2})(\d{1,2}[mhd])-([0-9a-z]+)-/.exec(id);
  if (!m) return null;
  const strategyId = (Object.keys(STRATEGY_CODE) as StrategyId[]).find((k) => STRATEGY_CODE[k] === m[1]);
  const t = parseInt(m[3], 36);
  if (!strategyId || !Number.isFinite(t)) return null;
  return { strategyId, interval: m[2], signalCloseTime: t };
}

const STRATEGY_CODE: Record<StrategyId, string> = {
  range_breakout: "rb",
  liquidity_sweep: "ls",
  funding_extreme: "fe",
  capitulation_reversal: "cr",
  volatility_squeeze: "vs",
  pattern_memory: "pm",
};

/**
 * Id de ordem determinístico por sinal (≤ 36 caracteres, charset aceito
 * pela Binance: ^[.A-Z:/a-z0-9_-]{1,36}$). Permite consultar a ordem pelo
 * id quando a resposta se perde na rede, sem reenviá-la às cegas.
 */
export function clientOrderIdFor(mode: TradingMode, signal: StrategySignal): string {
  const sym = createHash("sha1").update(signal.symbol).digest("hex").slice(0, 6);
  const id = `tb${mode[0]}-${STRATEGY_CODE[signal.strategyId]}${signal.interval}-${signal.candleCloseTime.toString(36)}-${sym}`;
  return id.slice(0, 30); // deixa espaço para sufixos "-sl"/"-tp"/"-x"
}

// ═════════════════════════════════════════════════════════════════════════
// Modo PAPEL: preços reais, nenhuma ordem enviada. Mesmas regras de custo
// e de "stop antes do alvo" do backtest.
// ═════════════════════════════════════════════════════════════════════════
export class PaperExecutor implements Executor {
  readonly mode: TradingMode = "paper";
  private cash: number;

  constructor(
    private readonly market: FuturesClient,
    startBalance: number,
    private readonly feePctPerSide = 0.05,
    private readonly slippagePct = 0.02,
    /** Slippage extra de stop (ordem a mercado em movimento rápido) — igual ao backtest. */
    private readonly extraStopSlippagePct = 0.05
  ) {
    this.cash = startBalance;
  }

  async balance(): Promise<number> {
    return this.cash;
  }

  async referencePrice(symbol: string): Promise<number> {
    return (await this.market.premiumIndex(symbol)).markPrice;
  }

  async prepareSymbol(): Promise<void> {}

  async existingPositionAmount(): Promise<number> {
    return 0;
  }

  async cleanupFlatSymbol(): Promise<boolean> {
    return true;
  }

  async guard(): Promise<GuardOutcome> {
    return { kind: "flat", resultUsd: null }; // papel nunca tem posição na exchange
  }

  async open(signal: StrategySignal, plan: OrderPlan): Promise<OpenOutcome> {
    const ref = await this.referencePrice(signal.symbol);
    const entryPrice = signal.direction === "LONG" ? ref * (1 + this.slippagePct / 100) : ref * (1 - this.slippagePct / 100);
    const qty = Number(plan.quantity);
    const fee = qty * entryPrice * (this.feePctPerSide / 100);
    this.cash -= fee;
    return {
      ok: true,
      warnings: [],
      position: {
        symbol: signal.symbol,
        interval: signal.interval,
        strategyId: signal.strategyId,
        direction: signal.direction,
        quantity: plan.quantity,
        entryPrice,
        stopTrigger: plan.stopTrigger,
        targetTrigger: plan.targetTrigger,
        openedAt: Date.now(),
        riskUsd: plan.riskUsd,
        clientOrderId: clientOrderIdFor("paper", signal),
        signalCloseTime: signal.candleCloseTime,
        entryFeeUsd: fee,
      },
    };
  }

  private settle(position: ManagedPosition, rawExit: number, exitReason: string): CheckOutcome {
    const slip = this.slippagePct + (exitReason === "stop" ? this.extraStopSlippagePct : 0);
    const exit = position.direction === "LONG" ? rawExit * (1 - slip / 100) : rawExit * (1 + slip / 100);
    const qty = Number(position.quantity);
    const sign = position.direction === "LONG" ? 1 : -1;
    const exitFee = qty * exit * (this.feePctPerSide / 100);
    const pnl = sign * qty * (exit - position.entryPrice) - exitFee;
    this.cash += pnl;
    return { closed: true, resultUsd: pnl - position.entryFeeUsd, exitReason, exitPrice: exit };
  }

  async check(position: ManagedPosition, candles: Candle[]): Promise<CheckOutcome> {
    const stop = Number(position.stopTrigger);
    const target = Number(position.targetTrigger);
    const isLong = position.direction === "LONG";
    for (const c of candles) {
      if (c.closeTime <= position.openedAt) continue;
      // Candle que contém o momento da entrada: parte dele é ANTERIOR à
      // entrada, então só checamos o stop (pessimista), nunca o alvo.
      const containsEntry = c.openTime < position.openedAt;
      const stopHit = isLong ? c.low <= stop : c.high >= stop;
      const targetHit = !containsEntry && (isLong ? c.high >= target : c.low <= target);
      // Abriu além do stop (gap): sai na abertura, não no stop — igual ao backtest.
      // No candle da entrada, a abertura é ANTERIOR à entrada: sai no stop.
      if (stopHit) {
        const exit = containsEntry ? stop : isLong ? Math.min(stop, c.open) : Math.max(stop, c.open);
        return this.settle(position, exit, "stop");
      }
      if (targetHit) return this.settle(position, target, "target");
    }
    // Entre fechamentos, confere o preço atual para não esperar o candle fechar.
    const mark = await this.referencePrice(position.symbol);
    if (isLong ? mark <= stop : mark >= stop) return this.settle(position, mark, "stop");
    if (isLong ? mark >= target : mark <= target) return this.settle(position, mark, "target");
    return { closed: false };
  }

  async closeAtMarket(position: ManagedPosition, _rules: SymbolRules, reason: string): Promise<CheckOutcome> {
    return this.settle(position, await this.referencePrice(position.symbol), reason);
  }
}

// ═════════════════════════════════════════════════════════════════════════
// Modo EXCHANGE (testnet ou real): envia ordens de verdade.
//
// Regra de ouro: NENHUMA posição pode ficar aberta sem stop na exchange.
//
// Ordem dos passos (revisada após revisão independente):
//   0. Antes de entrar: símbolo precisa estar zerado e SEM ordens
//      condicionais antigas (uma closePosition órfã fecharia a posição nova).
//   1. Entrada a mercado.
//   2. Stop closePosition IMEDIATAMENTE — ele não depende da quantidade,
//      então não esperamos confirmar a posição para proteger.
//   3. Só então lê a posição real (com novas tentativas). A decisão vem
//      SEMPRE da posição, nunca do status da ordem.
//   4. Sem stop → fecha a mercado. Sem conseguir ler a posição → crítico,
//      símbolo bloqueado (o stop, se colocado, continua valendo).
// O stop fica na Binance (não no bot): protege mesmo se o bot cair.
// ═════════════════════════════════════════════════════════════════════════

/** Status HTTP 4xx em que a Binance com certeza NÃO executou a ordem. 408 = timeout: estado desconhecido. */
function isDefinitiveRejection(err: unknown): boolean {
  return err instanceof BinanceApiError && err.httpStatus >= 400 && err.httpStatus < 500 && err.httpStatus !== 408;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Ordens que protegem uma posição (o usuário pode ter trocado o stop do robô por um stop-limite ou móvel no app). */
const PROTECTIVE_TYPES = new Set(["STOP_MARKET", "STOP", "TRAILING_STOP_MARKET"]);
const typeOf = (o: { orderType?: string; type?: string }) => o.orderType ?? o.type ?? "";
/** Algum stop no lado de fechamento? (side ausente na resposta = aceita) */
function hasProtection(open: Array<{ orderType?: string; type?: string; side?: string }>, closeSide: string): boolean {
  return open.some((o) => PROTECTIVE_TYPES.has(typeOf(o)) && (o.side === undefined || o.side === closeSide));
}

export class ExchangeExecutor implements Executor {
  constructor(
    readonly mode: TradingMode,
    private readonly client: FuturesClient,
    private readonly quoteAsset: string,
    private readonly sleep: (ms: number) => Promise<void> = realSleep,
    /** Taxa estimada por lado (%), usada só quando a Binance ainda não publicou o resultado. */
    private readonly feePctPerSide = 0.05
  ) {}

  balance(): Promise<number> {
    return this.client.availableBalance(this.quoteAsset);
  }

  async referencePrice(symbol: string): Promise<number> {
    return (await this.client.premiumIndex(symbol)).markPrice;
  }

  async existingPositionAmount(symbol: string): Promise<number> {
    return (await this.client.positionAmount(symbol)).amount;
  }

  async prepareSymbol(symbol: string, leverage: number): Promise<void> {
    if (await this.client.isHedgeMode()) {
      throw new Error(
        "A conta está em Hedge Mode. O bot exige One-way Mode (Binance Futures → Preferências → Modo de Posição)."
      );
    }
    await this.client.setIsolatedMargin(symbol);
    await this.client.setLeverage(symbol, leverage);
  }

  async cleanupFlatSymbol(symbol: string): Promise<boolean> {
    try {
      if ((await this.client.positionAmount(symbol)).amount !== 0) return false;
      if ((await this.client.openAlgoOrders(symbol)).length === 0) return true;
      await this.client.cancelAllAlgoOrders(symbol);
      return (await this.client.openAlgoOrders(symbol)).length === 0;
    } catch {
      return false;
    }
  }

  /** Lê a posição com novas tentativas. `null` = não foi possível saber. */
  private async readPosition(symbol: string, attempts = 4): Promise<{ amount: number; amountText: string; entryPrice: number } | null> {
    for (let k = 0; k < attempts; k++) {
      try {
        return await this.client.positionAmount(symbol);
      } catch {
        if (k < attempts - 1) await this.sleep(750);
      }
    }
    return null;
  }

  private async placeStop(symbol: string, closeSide: "BUY" | "SELL", stopTrigger: string, baseId: string): Promise<boolean> {
    for (const suffix of ["-sl", "-sl2"]) {
      try {
        await this.client.newProtectiveOrder({
          symbol,
          side: closeSide,
          type: "STOP_MARKET",
          triggerPrice: stopTrigger,
          clientAlgoId: `${baseId}${suffix}`,
        });
        return true;
      } catch (err) {
        // -2021: o preço já passou do gatilho ("would immediately trigger").
        // Não adianta tentar de novo: o sinal já foi invalidado.
        if (err instanceof BinanceApiError && err.code === -2021) return false;
        // A resposta pode ter se perdido mesmo com a ordem aceita (inclusive a
        // tentativa ANTERIOR): qualquer stop no lado de fechamento já protege.
        try {
          const open = await this.client.openAlgoOrders(symbol);
          if (open.some((o) => o.clientAlgoId === `${baseId}${suffix}`) || hasProtection(open, closeSide)) return true;
        } catch {
          /* segue para nova tentativa */
        }
      }
    }
    return false;
  }

  /**
   * Fecha a posição inteira a mercado (reduceOnly), usando a quantidade
   * REAL lida da Binance como string (sem float). Confere ao final.
   */
  private async emergencyClose(symbol: string, rules: SymbolRules | null, baseId: string): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const pos = await this.readPosition(symbol, 2);
      if (!pos) return false;
      if (pos.amount === 0) return true;
      const absText = pos.amountText.replace(/^-/, "");
      const qty = rules ? floorToStep(absText, rules.marketStepSize) : absText;
      try {
        await this.client.newMarketOrder({
          symbol,
          side: pos.amount > 0 ? "SELL" : "BUY",
          quantity: qty,
          clientOrderId: `${baseId}-x${attempt || ""}`,
          reduceOnly: true,
        });
      } catch {
        /* confere abaixo */
      }
      const after = await this.readPosition(symbol, 2);
      if (after && after.amount === 0) return true;
    }
    return false;
  }

  /** Ficha de vigilância para uma entrada cujo resultado ainda não é certo. */
  private entryTicket(signal: StrategySignal, plan: OrderPlan, id: string, incomeFromMs: number): GuardTicket {
    return {
      symbol: signal.symbol,
      origin: "entry",
      direction: signal.direction,
      stopTrigger: plan.stopTrigger,
      targetTrigger: plan.targetTrigger,
      baseId: id,
      interval: signal.interval,
      strategyId: signal.strategyId,
      signalCloseTime: signal.candleCloseTime,
      createdAt: Date.now(),
      incomeFromMs,
      flatChecks: 0,
      stopAttempts: 0,
    };
  }

  async open(signal: StrategySignal, plan: OrderPlan, rules: SymbolRules): Promise<OpenOutcome> {
    const symbol = signal.symbol;
    const id = clientOrderIdFor(this.mode, signal);
    const incomeFromMs = this.client.serverNow() - 2000;

    // 0) Símbolo zerado e sem ordens condicionais órfãs.
    let pre: { amount: number } | null;
    try {
      pre = await this.client.positionAmount(symbol);
    } catch (err) {
      return { ok: false, severity: "warning", reason: `Não foi possível ler a posição antes de entrar: ${(err as Error).message}` };
    }
    if (pre.amount !== 0) {
      return { ok: false, severity: "warning", reason: `Já existe posição de ${pre.amount} em ${symbol} na Binance; entrada cancelada.` };
    }
    if (!(await this.cleanupFlatSymbol(symbol))) {
      return {
        ok: false,
        severity: "warning",
        reason: "Há ordens condicionais antigas neste símbolo que não puderam ser canceladas; entrada cancelada por segurança.",
      };
    }

    // 1) Entrada a mercado. `filled` = quantidade executada segundo a resposta (null = resposta perdida).
    let filled: number | null = null;
    try {
      const resp = await this.client.newMarketOrder({ symbol, side: plan.side, quantity: plan.quantity, clientOrderId: id });
      const q = Number(resp?.executedQty);
      // "Nada executou" só é confiável com status final de não execução; "0" com NEW pode ainda executar.
      const finalNoFill = ["EXPIRED", "CANCELED", "REJECTED", "EXPIRED_IN_MATCH"].includes(String(resp?.status ?? ""));
      filled = Number.isFinite(q) && (q > 0 || finalNoFill) ? q : null;
    } catch (err) {
      if (isDefinitiveRejection(err)) {
        return { ok: false, severity: "warning", reason: `Binance recusou a entrada: ${(err as Error).message}` };
      }
      // Rede/5xx/408/timeout: estado desconhecido. NÃO reenvia; protege e
      // deixa a posição real decidir.
    }
    const ticket = this.entryTicket(signal, plan, id, incomeFromMs);

    // 2) Stop imediatamente (closePosition dispensa a quantidade).
    const stopPlaced = await this.placeStop(symbol, plan.closeSide, plan.stopTrigger, id);

    // 3) Posição real. A leitura de positionRisk pode vir atrasada: se a
    // entrada executou (ou não sabemos), insiste com pausas antes de concluir "zerada".
    let pos = await this.readPosition(symbol);
    for (let k = 0; pos && pos.amount === 0 && filled !== 0 && k < 4; k++) {
      await this.sleep(1000);
      pos = (await this.readPosition(symbol, 2)) ?? pos;
    }
    if (!pos) {
      return {
        ok: false,
        severity: "critical",
        ticket,
        reason: stopPlaced
          ? "Entrada enviada e stop colocado, mas a posição não pôde ser lida. O robô vai vigiar o símbolo até confirmar."
          : "ESTADO DESCONHECIDO: entrada enviada, stop não confirmado e posição ilegível. O robô vai tentar proteger/fechar a cada ciclo — confira na Binance.",
      };
    }
    if (pos.amount === 0) {
      if (filled === 0) {
        // A Binance respondeu que nada executou: seguro limpar o stop agora.
        await this.cleanupFlatSymbol(symbol);
        return { ok: false, severity: "warning", reason: "A ordem não resultou em posição aberta." };
      }
      // Executou (ou não sabemos) mas a leitura diz zero: NÃO cancela o stop
      // (um stop closePosition sem posição é inofensivo). A vigilância confirma.
      return {
        ok: false,
        severity: "warning",
        ticket,
        reason: "A posição ainda aparece zerada após a entrada; o robô vai confirmar nos próximos ciclos antes de liberar o símbolo.",
      };
    }
    const wrongSide = (plan.side === "BUY") !== pos.amount > 0;
    const actualQty = floorToStep(pos.amountText.replace(/^-/, ""), rules.marketStepSize);

    // 4) Sem stop (ou posição no lado errado) → fecha na hora.
    if (!stopPlaced || wrongSide) {
      const closed = await this.emergencyClose(symbol, rules, id);
      return {
        ok: false,
        severity: "critical",
        ticket, // a vigilância confirma o zeramento, limpa ordens e contabiliza o resultado real
        reason: closed
          ? wrongSide
            ? "Posição resultante no lado oposto ao do sinal; foi fechada a mercado."
            : "Stop não pôde ser colocado; a posição foi fechada imediatamente a mercado."
          : "STOP NÃO COLOCADO E O FECHAMENTO DE EMERGÊNCIA FALHOU. O robô vai tentar de novo a cada ciclo — confira na Binance agora.",
      };
    }

    // 5) Alvo — desejável, mas a posição já está protegida pelo stop.
    const warnings: string[] = [];
    let exitNow: string | undefined;
    let targetPlaced = false;
    try {
      await this.client.newProtectiveOrder({
        symbol,
        side: plan.closeSide,
        type: "TAKE_PROFIT_MARKET",
        triggerPrice: plan.targetTrigger,
        clientAlgoId: `${id}-tp`,
      });
      targetPlaced = true;
    } catch (err) {
      if (err instanceof BinanceApiError && err.code === -2021) {
        // O preço já passou do alvo: realiza agora, como o backtest faria.
        exitNow = "alvo_ja_atingido";
      } else {
        warnings.push(`Alvo não colocado (posição segue protegida pelo stop; o robô tenta de novo): ${(err as Error).message}`);
      }
    }

    return {
      ok: true,
      warnings,
      exitNow,
      position: {
        symbol,
        interval: signal.interval,
        strategyId: signal.strategyId,
        direction: signal.direction,
        quantity: actualQty,
        entryPrice: pos.entryPrice,
        stopTrigger: plan.stopTrigger,
        targetTrigger: plan.targetTrigger,
        openedAt: Date.now(),
        riskUsd: Math.abs(pos.entryPrice - Number(plan.stopTrigger)) * Number(actualQty),
        clientOrderId: id,
        signalCloseTime: signal.candleCloseTime,
        entryFeeUsd: 0,
        incomeFromMs,
        targetPlaced,
      },
    };
  }

  /** Resultado real (receitas) de um símbolo desde `from`. null = nenhuma execução registrada. */
  private async incomeResult(symbol: string, from: number): Promise<number | null> {
    try {
      const rows = (await this.client.incomeSince(from, symbol)).filter((r) =>
        ["REALIZED_PNL", "COMMISSION", "FUNDING_FEE"].includes(r.incomeType)
      );
      if (rows.length === 0) return null;
      return rows.reduce((a, r) => a + r.income, 0);
    } catch {
      return null;
    }
  }

  /**
   * Uma rodada de vigilância. Ordem de prioridade: (1) saber a posição;
   * (2) se aberta, garantir STOP na exchange; (3) sem conseguir stop,
   * fechar a mercado; (4) se protegida e for nossa, passar a gerenciá-la.
   */
  async guard(ticket: GuardTicket, rules: SymbolRules, orphanStopPct: number): Promise<GuardOutcome> {
    const symbol = ticket.symbol;
    const pos = await this.readPosition(symbol, 2);
    if (!pos) return { kind: "pending", message: "posição ilegível no momento" };

    if (pos.amount === 0) {
      ticket.flatChecks += 1;
      if (ticket.flatChecks < 3) return { kind: "pending", message: "confirmando que a posição está zerada" };
      if (!(await this.cleanupFlatSymbol(symbol))) return { kind: "pending", message: "zerada, mas ainda há ordens condicionais a cancelar" };
      const result = await this.incomeResult(symbol, ticket.incomeFromMs);
      // Houve posição e a Binance ainda não publicou o resultado: espera alguns ciclos para não "perder" a perda.
      if (result === null && ticket.sawPosition && (ticket.incomeWaits = (ticket.incomeWaits ?? 0) + 1) < 6) {
        return { kind: "pending", message: "zerada; aguardando a Binance publicar o resultado" };
      }
      return { kind: "flat", resultUsd: result };
    }
    ticket.flatChecks = 0;
    ticket.sawPosition = true;

    const isLong = pos.amount > 0;
    const direction: Direction = isLong ? "LONG" : "SHORT";
    const closeSide = isLong ? "SELL" : "BUY";

    // Entrada que resultou no lado oposto: nunca gerenciar — fecha.
    if (ticket.direction && ticket.direction !== direction) {
      const closed = await this.emergencyClose(symbol, rules, `${ticket.baseId.slice(0, 28)}-w`);
      return closed
        ? { kind: "pending", message: "posição no lado errado foi fechada; confirmando", notice: `Posição de ${pos.amountText} no lado oposto ao do sinal foi fechada a mercado.` }
        : { kind: "unprotected", message: "Posição no lado oposto ao do sinal e o fechamento falhou. Intervenha na Binance." };
    }

    let open: Awaited<ReturnType<FuturesClient["openAlgoOrders"]>>;
    try {
      open = await this.client.openAlgoOrders(symbol);
    } catch {
      return { kind: "pending", message: "ordens abertas ilegíveis no momento" };
    }
    let stopOrder = open.find((o) => PROTECTIVE_TYPES.has(typeOf(o)) && (o.side === undefined || o.side === closeSide));
    let notice: string | undefined;
    const isOurEntry = ticket.origin === "entry";

    if (!stopOrder) {
      const trigger =
        ticket.stopTrigger ??
        fitTriggerPrice(rules, isLong ? pos.entryPrice * (1 - orphanStopPct / 100) : pos.entryPrice * (1 + orphanStopPct / 100), "stop", direction);
      ticket.stopAttempts += 1;
      const placed = await this.placeStop(symbol, closeSide, trigger, `${ticket.baseId.slice(0, 26)}-g${ticket.stopAttempts % 10}`);
      if (!placed) {
        if (!isOurEntry) {
          // Posição que o robô NÃO abriu (manual ou de origem desconhecida): nunca
          // fecha por conta própria — avisa em alto e bom som e tenta de novo.
          return {
            kind: "unprotected",
            message: `Posição de ${pos.amountText} em ${symbol} está SEM STOP e o robô não conseguiu colocar o stop de emergência. Coloque um stop na Binance agora.`,
          };
        }
        // Entrada do próprio robô sem stop possível (ex.: preço já além do gatilho): fecha a mercado.
        const closed = await this.emergencyClose(symbol, rules, `${ticket.baseId.slice(0, 26)}-gx`);
        return closed
          ? { kind: "pending", message: "sem stop possível — posição fechada a mercado; confirmando", notice: "Stop impossível (preço já além do gatilho): a posição do robô foi fechada a mercado." }
          : { kind: "unprotected", message: "POSIÇÃO SEM STOP: não foi possível colocar o stop nem fechar. Intervenha na Binance agora." };
      }
      stopOrder = { algoId: 0, clientAlgoId: "", orderType: "STOP_MARKET", side: closeSide, triggerPrice: trigger };
      notice = `Stop ${ticket.stopTrigger ? "da operação" : "de emergência"} colocado em ${trigger} na posição de ${pos.amountText} ${symbol}.`;
      ticket.stopTrigger = trigger;
    }

    // Protegida. É uma posição do próprio bot? Então volta a ser gerenciada.
    const stopTrigger = ticket.stopTrigger ?? stopOrder.triggerPrice ?? null;
    const tpOrder = open.find((o) => typeOf(o) === "TAKE_PROFIT_MARKET" && (o.side === undefined || o.side === closeSide));
    const idInfo = ticket.origin === "entry" ? null : parseClientOrderId(stopOrder.clientAlgoId ?? "");
    const interval = ticket.interval ?? idInfo?.interval ?? null;
    const strategyId = ticket.strategyId ?? idInfo?.strategyId ?? null;
    const signalCloseTime = ticket.signalCloseTime ?? idInfo?.signalCloseTime ?? null;
    const targetTrigger = ticket.targetTrigger ?? tpOrder?.triggerPrice ?? null;
    const ours = ticket.origin === "entry" || idInfo !== null;

    if (!ours || !interval || !strategyId || signalCloseTime === null || !stopTrigger || !targetTrigger) {
      return {
        kind: "protected",
        position: null,
        notice,
        message: `Posição de ${pos.amountText} protegida por stop em ${stopTrigger ?? "?"}. O robô não a gerencia (origem desconhecida); o símbolo fica bloqueado até ela fechar.`,
      };
    }
    const qty = floorToStep(pos.amountText.replace(/^-/, ""), rules.marketStepSize);
    const baseId = ticket.origin === "entry" ? ticket.baseId : (stopOrder.clientAlgoId ?? ticket.baseId).replace(/(-(sl2?|g\d|gx|r[0-9a-z]{3}|w))+$/, "").slice(0, 30);
    return {
      kind: "protected",
      notice,
      message: ticket.origin === "entry" ? "Entrada confirmada e protegida; o robô assumiu o acompanhamento." : "Posição do próprio robô recuperada após reinício.",
      position: {
        symbol,
        interval,
        strategyId,
        direction,
        quantity: qty,
        entryPrice: pos.entryPrice,
        stopTrigger,
        targetTrigger,
        openedAt: ticket.origin === "entry" ? ticket.createdAt : signalCloseTime,
        riskUsd: Math.abs(pos.entryPrice - Number(stopTrigger)) * Number(qty),
        clientOrderId: baseId,
        signalCloseTime,
        entryFeeUsd: 0,
        incomeFromMs: ticket.origin === "entry" ? ticket.incomeFromMs : signalCloseTime - 5000,
        targetPlaced: Boolean(tpOrder),
        recovered: ticket.origin !== "entry",
      },
    };
  }

  /**
   * Resultado REAL pela Binance (/fapi/v1/income). A receita pode levar
   * alguns segundos para aparecer: tentamos algumas vezes; se ainda não
   * houver REALIZED_PNL, usamos uma estimativa CONSERVADORA (perda no stop
   * + taxas) marcada como estimada — nunca um valor otimista.
   */
  private async closedResult(position: ManagedPosition, exitReason: string): Promise<CheckOutcome> {
    // Remove a ordem irmã que sobrou (ex.: o alvo, depois que o stop disparou).
    // Sem isso, uma ordem closePosition antiga poderia fechar uma posição FUTURA.
    try {
      await this.client.cancelAllAlgoOrders(position.symbol);
    } catch {
      /* a limpeza antes da próxima entrada tenta de novo */
    }
    const from = position.incomeFromMs ?? position.openedAt - 5000;
    for (let k = 0; k < 4; k++) {
      try {
        const rows = (await this.client.incomeSince(from, position.symbol)).filter((r) =>
          ["REALIZED_PNL", "COMMISSION", "FUNDING_FEE"].includes(r.incomeType)
        );
        if (rows.some((r) => r.incomeType === "REALIZED_PNL")) {
          return { closed: true, resultUsd: rows.reduce((a, r) => a + r.income, 0), exitReason };
        }
      } catch {
        /* tenta de novo */
      }
      if (k < 3) await this.sleep(1500);
    }
    const notional = Number(position.quantity) * position.entryPrice;
    const estimate = -position.riskUsd - 2 * notional * (this.feePctPerSide / 100);
    return { closed: true, resultUsd: estimate, exitReason, estimated: true };
  }

  async check(position: ManagedPosition): Promise<CheckOutcome> {
    const pos = await this.client.positionAmount(position.symbol);
    if (pos.amount === 0) return this.closedResult(position, "stop_ou_alvo_na_exchange");

    // Posição aberta: há stop na exchange? Aceita o nosso OU um stop do
    // lado certo que o usuário tenha editado/recriado no app da Binance.
    // Posição invertida (ex.: alguém virou a mão no app): o stop/alvo antigos não servem — não mexe e alerta.
    if ((position.direction === "LONG") !== pos.amount > 0) {
      return {
        closed: false,
        alert: { severity: "critical", message: `Posição de ${pos.amountText} em ${position.symbol} está no lado OPOSTO ao da operação do robô. Confira na Binance.` },
      };
    }
    const closeSide = position.direction === "LONG" ? "SELL" : "BUY";
    const prefix = position.clientOrderId.slice(0, 26);
    const open = await this.client.openAlgoOrders(position.symbol);
    const hasStop = open.some((o) => PROTECTIVE_TYPES.has(typeOf(o)) && ((o.clientAlgoId ?? "").startsWith(prefix) || o.side === closeSide));

    if (hasStop) {
      // Alvo que não foi colocado na entrada: tenta de novo (o backtest sempre tem alvo).
      const hasTarget = open.some((o) => typeOf(o) === "TAKE_PROFIT_MARKET");
      if (!hasTarget && position.targetTrigger) {
        try {
          await this.client.newProtectiveOrder({
            symbol: position.symbol,
            side: closeSide,
            type: "TAKE_PROFIT_MARKET",
            triggerPrice: position.targetTrigger,
            clientAlgoId: `${prefix}-t${Date.now().toString(36).slice(-3)}`,
          });
          position.targetPlaced = true;
        } catch (err) {
          if (err instanceof BinanceApiError && err.code === -2021) {
            // Preço já passou do alvo: realiza agora.
            const closed = await this.emergencyClose(position.symbol, null, `${prefix}-tx`);
            if (closed) return this.closedResult(position, "alvo_atingido_sem_ordem");
          }
          return { closed: false, alert: { severity: "warning", message: `Alvo ainda não colocado: ${(err as Error).message}` } };
        }
      }
      return { closed: false };
    }

    const reId = `${prefix}-r${Date.now().toString(36).slice(-3)}`;
    if (await this.placeStop(position.symbol, closeSide, position.stopTrigger, reId)) {
      return { closed: false, alert: { severity: "warning", message: "Stop havia sumido da exchange e foi recolocado." } };
    }
    const closed = await this.emergencyClose(position.symbol, null, reId);
    if (closed) return this.closedResult(position, "fechada_por_falta_de_stop");
    return {
      closed: false,
      alert: {
        severity: "critical",
        message: "POSIÇÃO SEM STOP e não foi possível recolocá-lo nem fechar. O robô tenta de novo a cada ciclo — confira na Binance.",
      },
    };
  }

  async closeAtMarket(position: ManagedPosition, rules: SymbolRules, reason: string): Promise<CheckOutcome> {
    const closed = await this.emergencyClose(position.symbol, rules, position.clientOrderId.slice(0, 28));
    if (!closed) {
      return { closed: false, alert: { severity: "critical", message: `Falha ao encerrar posição por ${reason}.` } };
    }
    return this.closedResult(position, reason);
  }
}
