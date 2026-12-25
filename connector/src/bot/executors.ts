import { createHash } from "node:crypto";
import { BinanceApiError, type FuturesClient } from "../exchange/futures-client";
import { floorToStep } from "../exchange/decimal";
import { fitTriggerPrice, type SymbolRules } from "../exchange/filters";
import type { Candle, Direction, StrategyId, StrategySignal } from "../signals/types";
import type { TradingMode } from "./config";
import type { OrderPlan } from "./sizing";
import { logger } from "../logger";
import { freshAccount, type DemoSnapshot, type PaperAccountState, type PaperAccountStore } from "./paper-account";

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
  /** Só na conta demo: relê a conta guardada e devolve as posições simuladas que estavam abertas. */
  reload?(): Promise<ManagedPosition[]>;
  /** Só na conta demo: foto do saldo/resultado. */
  snapshot?(): DemoSnapshot | null;
  /** Só na conta demo: grava a conta no Worker (atualiza o resultado em aberto). */
  persist?(): Promise<void>;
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
  sr_candle: "sr",
  turtle_breakout: "tb",
  pattern_memory: "pm",
  manual: "mn",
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
// Modo PAPER = CONTA DEMO. Preços e livro de ofertas REAIS, nenhuma ordem enviada.
// Simula como seria operar de verdade:
//   • saldo virtual que continua entre reinícios (guardado no Worker);
//   • entrada a mercado pelo livro de ofertas real (spread + profundidade) e taxa taker;
//   • margem isolada: a margem da posição sai do saldo livre; sem margem, não abre;
//   • preço de liquidação (aproximado): perde a margem se o preço passar dele;
//   • funding REAL cobrado/creditado a cada 8 h (00:00, 08:00 e 16:00 UTC) nas posições abertas;
//   • stop antes do alvo, gap de abertura e slippage extra de stop (mesmas regras do backtest);
//   • posições abertas sobrevivem a reinício (restauradas do Worker).
// Limites da simulação: não há fila de ordens nem latência real (usa-se um pequeno custo fixo),
// o funding usa o preço do candle da hora, e o preço de liquidação é uma aproximação
// (margem de manutenção fixa) — a Binance usa faixas por tamanho de posição.
// ═════════════════════════════════════════════════════════════════════════
const FUNDING_PERIOD_MS = 8 * 3_600_000;
/** Margem de manutenção usada no preço de liquidação (aproximação conservadora, 0,5%). */
const MAINTENANCE_MARGIN_PCT = 0.5;
/** Custo fixo de latência/seleção adversa em cima do preço do livro (0,01%). */
const LATENCY_SLIPPAGE_PCT = 0.01;

interface PaperOpen {
  position: ManagedPosition;
  leverage: number;
  marginUsd: number;
  liqPrice: number;
  fundingCursor: number;
  fundingUsd: number;
  markPrice: number;
}

export interface PaperExecutorOptions {
  store?: PaperAccountStore;
  now?: () => number;
  /** false = só o slippage fixo (sem consultar o livro de ofertas). */
  useDepth?: boolean;
}

export class PaperExecutor implements Executor {
  readonly mode: TradingMode = "paper";
  private state: PaperAccountState | null = null;
  private readonly open_ = new Map<string, PaperOpen>();
  private readonly store: PaperAccountStore | null;
  private readonly now: () => number;
  private readonly useDepth: boolean;
  private restored: ManagedPosition[] = [];
  private lastFundingTry = 0;
  private persistFailed = false;

  constructor(
    private readonly market: FuturesClient,
    private readonly startBalance: number,
    private readonly feePctPerSide = 0.05,
    /** Slippage fixo: usado quando o livro de ofertas não está disponível e nas saídas decididas por candle. */
    private readonly slippagePct = 0.02,
    /** Slippage extra de stop (ordem a mercado em movimento rápido) — igual ao backtest. */
    private readonly extraStopSlippagePct = 0.05,
    opts: PaperExecutorOptions = {}
  ) {
    this.store = opts.store ?? null;
    this.now = opts.now ?? Date.now;
    this.useDepth = opts.useDepth ?? true;
  }

  // ── conta ───────────────────────────────────────────────────────────────
  private adopt(s: PaperAccountState): void {
    this.state = s;
    this.open_.clear();
    this.restored = [];
    for (const r of s.positions) {
      const position: ManagedPosition = {
        symbol: r.symbol,
        interval: r.interval,
        strategyId: r.strategyId as ManagedPosition["strategyId"],
        direction: r.direction,
        quantity: r.quantity,
        entryPrice: r.entryPrice,
        stopTrigger: r.stopTrigger,
        targetTrigger: r.targetTrigger,
        openedAt: r.openedAt,
        riskUsd: r.riskUsd,
        clientOrderId: r.clientOrderId,
        signalCloseTime: r.signalCloseTime,
        entryFeeUsd: r.entryFeeUsd,
        recovered: true,
      };
      this.open_.set(r.symbol, { position, leverage: r.leverage, marginUsd: r.marginUsd, liqPrice: r.liqPrice, fundingCursor: r.fundingCursor, fundingUsd: r.fundingUsd, markPrice: r.markPrice });
      this.restored.push(position);
    }
  }

  private async ensure(): Promise<PaperAccountState> {
    if (this.state) return this.state;
    let loaded: PaperAccountState | null = null;
    try {
      loaded = (await this.store?.load()) ?? null;
    } catch (err) {
      // Sem o Worker não dá para saber o saldo guardado: começar do zero e depois sobrescrever o saldo real seria enganoso.
      throw new Error(`Conta demo: não consegui ler o saldo guardado no Worker (${(err as Error).message}).`);
    }
    if (loaded) this.adopt(loaded);
    else {
      this.state = freshAccount(this.startBalance, this.now());
      await this.persist();
    }
    return this.state!;
  }

  /**
   * Relê a conta guardada (partida, religar depois de PARAR TUDO, conta zerada) e devolve as
   * posições simuladas que estavam abertas, para o robô voltar a acompanhá-las.
   */
  async reload(): Promise<ManagedPosition[]> {
    this.state = null;
    await this.ensure();
    const out = this.restored;
    this.restored = [];
    return out;
  }

  private marginUsed(): number {
    let m = 0;
    for (const o of this.open_.values()) m += o.marginUsd;
    return m;
  }

  private unrealized(): number {
    let u = 0;
    for (const o of this.open_.values()) {
      const sign = o.position.direction === "LONG" ? 1 : -1;
      u += sign * Number(o.position.quantity) * (o.markPrice - o.position.entryPrice);
    }
    return u;
  }

  /** Foto da conta (saldo, resultado em aberto, taxas, funding...). */
  snapshot(): DemoSnapshot | null {
    const s = this.state;
    if (!s) return null;
    const unrealized = this.unrealized();
    return {
      startBalance: s.startBalance,
      cash: s.cash,
      equity: s.cash + unrealized,
      realizedUsd: s.realizedUsd,
      feesUsd: s.feesUsd,
      fundingUsd: s.fundingUsd,
      unrealizedUsd: unrealized,
      marginUsedUsd: this.marginUsed(),
      trades: s.trades,
      wins: s.wins,
      openPositions: this.open_.size,
    };
  }

  /** Grava a conta no Worker. Falha de rede não derruba nada: tenta de novo na próxima mudança. */
  async persist(): Promise<void> {
    const s = this.state;
    if (!s || !this.store) return;
    s.unrealizedUsd = this.unrealized();
    s.marginUsedUsd = this.marginUsed();
    s.positions = [...this.open_.values()].map((o) => ({
      symbol: o.position.symbol,
      interval: o.position.interval,
      strategyId: o.position.strategyId,
      direction: o.position.direction,
      quantity: o.position.quantity,
      entryPrice: o.position.entryPrice,
      stopTrigger: o.position.stopTrigger,
      targetTrigger: o.position.targetTrigger,
      openedAt: o.position.openedAt,
      riskUsd: o.position.riskUsd,
      clientOrderId: o.position.clientOrderId,
      signalCloseTime: o.position.signalCloseTime,
      entryFeeUsd: o.position.entryFeeUsd,
      leverage: o.leverage,
      marginUsd: o.marginUsd,
      liqPrice: o.liqPrice,
      fundingCursor: o.fundingCursor,
      fundingUsd: o.fundingUsd,
      markPrice: o.markPrice,
    }));
    try {
      const r = await this.store.save(s);
      this.persistFailed = false;
      if (r.stale) this.adopt(r.stale); // conta zerada em outro lugar: segue com a nova
    } catch (err) {
      if (!this.persistFailed) logger.warn("Conta demo: não consegui gravar no Worker — o saldo segue na memória e será regravado", { error: (err as Error).message });
      this.persistFailed = true;
    }
  }

  // ── Executor ────────────────────────────────────────────────────────────
  async balance(): Promise<number> {
    const s = await this.ensure();
    return s.cash - this.marginUsed();
  }

  async referencePrice(symbol: string): Promise<number> {
    const mark = (await this.market.premiumIndex(symbol)).markPrice;
    const o = this.open_.get(symbol);
    if (o) o.markPrice = mark;
    return mark;
  }

  async prepareSymbol(): Promise<void> {}

  async existingPositionAmount(): Promise<number> {
    return 0; // a conta demo nunca tem posição na Binance
  }

  async cleanupFlatSymbol(): Promise<boolean> {
    return true;
  }

  async guard(): Promise<GuardOutcome> {
    return { kind: "flat", resultUsd: null };
  }

  /**
   * Preço de execução de uma ordem a mercado: média ponderada pelo livro de ofertas REAL
   * (compra consome as vendas, venda consome as compras) mais o custo fixo de latência.
   * Sem livro (falha de rede), cai no slippage fixo sobre a referência.
   */
  private async fill(symbol: string, side: "BUY" | "SELL", qty: number, ref: number): Promise<number> {
    const sign = side === "BUY" ? 1 : -1;
    const fixed = ref * (1 + (sign * this.slippagePct) / 100);
    if (!this.useDepth) return fixed;
    try {
      const book = await this.market.depth(symbol, 20);
      const levels = side === "BUY" ? book.asks : book.bids;
      if (levels.length === 0) return fixed;
      let remaining = qty;
      let cost = 0;
      for (const [price, size] of levels) {
        const take = Math.min(size, remaining);
        cost += price * take;
        remaining -= take;
        if (remaining <= 1e-12) break;
      }
      // Ordem maior que o livro visível: o resto sai 0,05% além do último nível.
      if (remaining > 1e-12) cost += levels[levels.length - 1][0] * (1 + (sign * 0.05) / 100) * remaining;
      const vwap = cost / qty;
      return vwap * (1 + (sign * LATENCY_SLIPPAGE_PCT) / 100);
    } catch {
      return fixed;
    }
  }

  async open(signal: StrategySignal, plan: OrderPlan): Promise<OpenOutcome> {
    const s = await this.ensure();
    const ref = await this.referencePrice(signal.symbol);
    const qty = Number(plan.quantity);
    const entryPrice = await this.fill(signal.symbol, signal.direction === "LONG" ? "BUY" : "SELL", qty, ref);
    const marginUsd = (qty * entryPrice) / plan.leverage;
    const free = s.cash - this.marginUsed();
    if (marginUsd > free) {
      return { ok: false, severity: "warning", reason: `Margem insuficiente na conta demo: a posição pede ${marginUsd.toFixed(2)} de margem e há ${free.toFixed(2)} livres.` };
    }
    const fee = qty * entryPrice * (this.feePctPerSide / 100);
    s.cash -= fee;
    s.feesUsd += fee;
    const mmr = MAINTENANCE_MARGIN_PCT / 100;
    const liqPrice = signal.direction === "LONG" ? entryPrice * (1 - 1 / plan.leverage + mmr) : entryPrice * (1 + 1 / plan.leverage - mmr);
    const openedAt = this.now();
    const position: ManagedPosition = {
      symbol: signal.symbol,
      interval: signal.interval,
      strategyId: signal.strategyId,
      direction: signal.direction,
      quantity: plan.quantity,
      entryPrice,
      stopTrigger: plan.stopTrigger,
      targetTrigger: plan.targetTrigger,
      openedAt,
      riskUsd: plan.riskUsd,
      clientOrderId: clientOrderIdFor("paper", signal),
      signalCloseTime: signal.candleCloseTime,
      entryFeeUsd: fee,
    };
    this.open_.set(signal.symbol, { position, leverage: plan.leverage, marginUsd, liqPrice, fundingCursor: openedAt, fundingUsd: 0, markPrice: ref });
    await this.persist();
    return { ok: true, warnings: [], position };
  }

  /** Funding REAL liquidado desde a abertura (ou desde o último acerto): longs pagam quando a taxa é positiva. */
  private async applyFunding(o: PaperOpen, candles: Candle[] = []): Promise<void> {
    const now = this.now();
    const firstBoundary = Math.floor(o.fundingCursor / FUNDING_PERIOD_MS) * FUNDING_PERIOD_MS + FUNDING_PERIOD_MS;
    if (firstBoundary > now) return; // nenhum horário de funding passou ainda
    if (now - this.lastFundingTry < 60_000) return;
    this.lastFundingTry = now;
    let rows: Array<{ fundingTime: number; fundingRate: number }>;
    try {
      rows = await this.market.fundingHistory(o.position.symbol, o.fundingCursor + 1, now, 50);
    } catch {
      return; // tenta de novo no próximo ciclo
    }
    const s = this.state!;
    const sign = o.position.direction === "LONG" ? 1 : -1;
    const qty = Number(o.position.quantity);
    let applied = false;
    for (const r of rows) {
      if (r.fundingTime <= o.fundingCursor || r.fundingTime > now) continue;
      const c = candles.find((k) => k.openTime <= r.fundingTime && r.fundingTime <= k.closeTime);
      const price = c?.close ?? o.markPrice ?? o.position.entryPrice;
      const payment = -sign * qty * price * r.fundingRate;
      s.cash += payment;
      s.fundingUsd += payment;
      o.fundingUsd += payment;
      o.fundingCursor = r.fundingTime;
      applied = true;
    }
    if (applied) await this.persist();
  }

  private async settle(position: ManagedPosition, rawExit: number, exitReason: string, marketFill?: number): Promise<CheckOutcome> {
    const s = await this.ensure();
    const o = this.open_.get(position.symbol);
    const stopExtra = exitReason === "stop" ? this.extraStopSlippagePct : 0;
    const isLong = position.direction === "LONG";
    let exit: number;
    if (marketFill !== undefined) {
      // Saída a mercado pelo livro real (+ slippage extra se for stop).
      exit = isLong ? marketFill * (1 - stopExtra / 100) : marketFill * (1 + stopExtra / 100);
    } else {
      const slip = this.slippagePct + stopExtra;
      exit = isLong ? rawExit * (1 - slip / 100) : rawExit * (1 + slip / 100);
    }
    const qty = Number(position.quantity);
    const sign = isLong ? 1 : -1;
    let reason = exitReason;
    let grossPnl = sign * qty * (exit - position.entryPrice);
    let exitFee = qty * exit * (this.feePctPerSide / 100);
    // Liquidação: se o preço de saída passou do preço de liquidação, a margem se perde por inteiro.
    if (o && (isLong ? exit <= o.liqPrice : exit >= o.liqPrice)) {
      exit = o.liqPrice;
      grossPnl = -o.marginUsd;
      exitFee = 0;
      reason = "liquidacao";
    }
    s.cash += grossPnl - exitFee;
    s.realizedUsd += grossPnl;
    s.feesUsd += exitFee;
    const funding = o?.fundingUsd ?? 0;
    const resultUsd = grossPnl - exitFee - position.entryFeeUsd + funding;
    s.trades += 1;
    if (resultUsd > 0) s.wins += 1;
    this.open_.delete(position.symbol);
    await this.persist();
    return { closed: true, resultUsd, exitReason: reason, exitPrice: exit };
  }

  async check(position: ManagedPosition, candles: Candle[]): Promise<CheckOutcome> {
    await this.ensure();
    let o = this.open_.get(position.symbol);
    if (!o) {
      // Posição que o robô conhece mas a conta não (não deveria acontecer): recria o registro com os dados da própria posição.
      const qty = Number(position.quantity);
      o = { position, leverage: 1, marginUsd: qty * position.entryPrice, liqPrice: position.direction === "LONG" ? position.entryPrice * 0.005 : position.entryPrice * 1.995, fundingCursor: position.openedAt, fundingUsd: 0, markPrice: position.entryPrice };
      this.open_.set(position.symbol, o);
    }
    await this.applyFunding(o, candles);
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
    if (isLong ? mark <= stop : mark >= stop) {
      const f = await this.fill(position.symbol, isLong ? "SELL" : "BUY", Number(position.quantity), mark);
      return this.settle(position, mark, "stop", f);
    }
    if (isLong ? mark >= target : mark <= target) return this.settle(position, mark, "target");
    return { closed: false };
  }

  async closeAtMarket(position: ManagedPosition, _rules: SymbolRules, reason: string): Promise<CheckOutcome> {
    await this.ensure();
    const o = this.open_.get(position.symbol);
    if (o) await this.applyFunding(o);
    const mark = await this.referencePrice(position.symbol);
    const f = await this.fill(position.symbol, position.direction === "LONG" ? "SELL" : "BUY", Number(position.quantity), mark);
    return this.settle(position, mark, reason, f);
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
