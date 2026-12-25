import { checkRiskDistance, DEFAULT_RISK_DISTANCE, type RiskDistanceConfig } from "../signals/risk-distance";
import { benjaminiHochberg, FDR, meanPValue } from "./multiple-testing";
import type { Candle, Direction, StrategyDefinition, StrategyId } from "../signals/types";

/**
 * Backtest de UMA estratégia sobre candles reais, simulando exatamente o
 * que o bot faria:
 *
 *  1. Decisão só no fechamento do candle i, olhando apenas candles ≤ i
 *     (a janela passada ao detector termina em i — sem lookahead).
 *  2. Entrada na ABERTURA do candle i+1 (o bot envia ordem a mercado logo
 *     após o fechamento), piorada pelo slippage configurado.
 *  3. Mesma regra de distância de stop que o bot (checkRiskDistance): se
 *     o bot recusaria, a operação não entra na estatística.
 *  4. Stop e alvo nos preços absolutos do sinal (como o bot coloca).
 *  5. Se stop e alvo cabem no MESMO candle, assume-se que o stop veio
 *     primeiro — OHLC não revela a ordem interna; o pior caso evita
 *     inflar o resultado.
 *  6. Uma posição por vez por estratégia (como o bot, que não empilha).
 *  7. Custos: taxa de ida e volta + slippage na entrada e na saída, com
 *     slippage EXTRA na saída por stop (ordem stop-market dispara em
 *     movimento contra e costuma executar pior que o gatilho).
 *     Funding NÃO é descontado (limitação documentada: a maioria das
 *     operações dura horas, mas isso subestima o custo das mais longas).
 */
export interface BacktestConfig {
  /** Taxa total de ida e volta, em % do nocional (taker+taker VIP0 ≈ 0,10%). */
  roundTripFeePct: number;
  /** Slippage por lado, em % do preço. */
  slippagePctPerSide: number;
  /** Slippage adicional (em % do preço) somado na saída por stop. */
  extraStopSlippagePct: number;
  /** Encerra a operação no fechamento após N candles sem tocar stop/alvo. */
  maxHoldCandles: number;
  riskDistance: RiskDistanceConfig;
}

export const DEFAULT_BACKTEST_CONFIG: BacktestConfig = {
  roundTripFeePct: 0.1,
  slippagePctPerSide: 0.02,
  extraStopSlippagePct: 0.05,
  maxHoldCandles: 48,
  riskDistance: DEFAULT_RISK_DISTANCE,
};

export type ExitReason = "stop" | "target" | "timeout" | "end_of_data";

export interface BacktestTrade {
  strategyId: StrategyId;
  direction: Direction;
  signalCloseTime: number;
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  exitTime: number;
  exitPrice: number;
  exitReason: ExitReason;
  riskPct: number;
  netPct: number;
  /** Resultado líquido em múltiplos do risco assumido (1R = perder o stop inteiro). */
  netR: number;
}

function applySlippage(price: number, direction: Direction, side: "entry" | "exit", slipPct: number): number {
  // Slippage sempre CONTRA quem opera: comprar mais caro, vender mais barato.
  const buying = (direction === "LONG" && side === "entry") || (direction === "SHORT" && side === "exit");
  return buying ? price * (1 + slipPct / 100) : price * (1 - slipPct / 100);
}

export function runStrategyBacktest(
  candles: Candle[],
  strategy: StrategyDefinition,
  symbol: string,
  interval: string,
  fundingAt: (timeMs: number) => number | undefined,
  cfg: BacktestConfig = DEFAULT_BACKTEST_CONFIG
): BacktestTrade[] {
  const trades: BacktestTrade[] = [];
  const lookback = Math.max(strategy.lookback, 1);
  let i = lookback - 1;

  while (i < candles.length - 1) {
    const window = candles.slice(i - lookback + 1, i + 1);
    const signal = strategy.detect(window, {
      symbol,
      interval,
      fundingRate: fundingAt(candles[i].closeTime),
    });
    if (!signal) {
      i++;
      continue;
    }

    const entryCandle = candles[i + 1];
    const entryPrice = applySlippage(entryCandle.open, signal.direction, "entry", cfg.slippagePctPerSide);
    const check = checkRiskDistance(signal.direction, entryPrice, signal.stopLoss, signal.takeProfit, cfg.riskDistance);
    if (!check.ok) {
      i++;
      continue; // o bot também recusaria — não entra na estatística
    }

    // Resolve a operação a partir do próprio candle de entrada.
    let exitIdx = -1;
    let rawExit = 0;
    let reason: ExitReason = "end_of_data";
    const lastAllowed = Math.min(candles.length - 1, i + cfg.maxHoldCandles);
    for (let j = i + 1; j <= lastAllowed; j++) {
      const c = candles[j];
      const stopHit = signal.direction === "LONG" ? c.low <= signal.stopLoss : c.high >= signal.stopLoss;
      const targetHit = signal.direction === "LONG" ? c.high >= signal.takeProfit : c.low <= signal.takeProfit;
      if (stopHit) {
        exitIdx = j;
        // Se o candle já abriu além do stop (gap), sai na abertura, que é pior.
        const gapped = signal.direction === "LONG" ? c.open < signal.stopLoss : c.open > signal.stopLoss;
        rawExit = gapped && j > i + 1 ? c.open : signal.stopLoss;
        reason = "stop";
        break;
      }
      if (targetHit) {
        exitIdx = j;
        rawExit = signal.takeProfit;
        reason = "target";
        break;
      }
    }
    if (exitIdx === -1) {
      exitIdx = lastAllowed;
      rawExit = candles[exitIdx].close;
      reason = lastAllowed === candles.length - 1 && lastAllowed < i + cfg.maxHoldCandles ? "end_of_data" : "timeout";
    }

    const exitSlippage = cfg.slippagePctPerSide + (reason === "stop" ? cfg.extraStopSlippagePct ?? 0 : 0);
    const exitPrice = applySlippage(rawExit, signal.direction, "exit", exitSlippage);
    const grossPct =
      signal.direction === "LONG"
        ? ((exitPrice - entryPrice) / entryPrice) * 100
        : ((entryPrice - exitPrice) / entryPrice) * 100;
    const netPct = grossPct - cfg.roundTripFeePct;

    trades.push({
      strategyId: strategy.id,
      direction: signal.direction,
      signalCloseTime: signal.candleCloseTime,
      entryTime: entryCandle.openTime,
      entryPrice,
      stopLoss: signal.stopLoss,
      takeProfit: signal.takeProfit,
      exitTime: candles[exitIdx].closeTime,
      exitPrice,
      exitReason: reason,
      riskPct: check.riskPct,
      netPct,
      netR: netPct / check.riskPct,
    });

    // Uma posição por vez. O bot ao vivo acompanha a posição ANTES de
    // procurar sinal no mesmo ciclo, então pode entrar já no fechamento do
    // candle em que saiu — por isso o próximo candle de decisão é exitIdx.
    i = exitIdx;
  }

  return trades.filter((t) => t.exitReason !== "end_of_data"); // operação incompleta não conta
}

export interface BacktestStats {
  trades: number;
  wins: number;
  winRatePct: number | null;
  avgNetPct: number | null;
  /** Soma dos ganhos líquidos ÷ |soma das perdas|. Infinity só com ganhos; null sem operações. */
  profitFactor: number | null;
  /** Média de R líquido por operação. Com risco fixo por operação, é o ganho esperado por trade. */
  expectancyR: number | null;
  totalR: number;
  /** Maior queda da curva acumulada em R (pico a vale). */
  maxDrawdownR: number;
  /** Desvio-padrão amostral do R por operação. */
  stdR: number | null;
  /**
   * Limite INFERIOR do intervalo de confiança unilateral de 90% da
   * expectância (média − 1,2816·dp/√n). Se for > 0, é improvável que a
   * média positiva seja só ruído da amostra. Fórmula analítica — nenhum
   * sorteio/aleatoriedade envolvido.
   */
  expectancyLowerR: number | null;
}

export function summarize(trades: BacktestTrade[]): BacktestStats {
  if (trades.length === 0) {
    return {
      trades: 0,
      wins: 0,
      winRatePct: null,
      avgNetPct: null,
      profitFactor: null,
      expectancyR: null,
      totalR: 0,
      maxDrawdownR: 0,
      stdR: null,
      expectancyLowerR: null,
    };
  }
  let wins = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let sumPct = 0;
  let equity = 0;
  let peak = 0;
  let maxDd = 0;
  for (const t of trades) {
    // Profit factor em R (não em %): com risco fixo por operação, o
    // resultado em dinheiro é proporcional a R. Em % ele mistura operações
    // de stops diferentes e chegava a inverter a regra PF ≥ 1,10.
    if (t.netR > 0) {
      wins++;
      grossWin += t.netR;
    } else {
      grossLoss += -t.netR;
    }
    sumPct += t.netPct;
    equity += t.netR;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
  }
  const n = trades.length;
  const mean = equity / n;
  const stdR = n > 1 ? Math.sqrt(trades.reduce((a, t) => a + (t.netR - mean) ** 2, 0) / (n - 1)) : null;
  return {
    trades: trades.length,
    wins,
    winRatePct: (wins / trades.length) * 100,
    avgNetPct: sumPct / trades.length,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : null,
    expectancyR: equity / trades.length,
    totalR: equity,
    maxDrawdownR: maxDd,
    stdR,
    expectancyLowerR: stdR === null ? null : mean - (ELIGIBILITY_RULES.confidenceZ * stdR) / Math.sqrt(n),
  };
}

/**
 * Critério de elegibilidade — conservador e documentado. Uma combinação
 * (estratégia × símbolo × timeframe) só é liberada para o bot se:
 *
 *  - Validação (último 40% do período, cronológico): ≥ 30 operações,
 *    profit factor ≥ 1,10 e expectância líquida > 0.
 *  - Desenvolvimento (primeiro 60%): expectância líquida > 0 também —
 *    resultado que só aparece numa metade costuma ser sorte de período.
 *  - Confiança estatística na validação: o limite inferior do intervalo
 *    de confiança unilateral de 90% da expectância precisa ser > 0.
 *    Média positiva com dispersão grande e poucas operações é
 *    indistinguível de sorte — esse teste barra exatamente esse caso.
 *    (Inspirado no trabalho de Bailey & López de Prado sobre sobreajuste
 *    de backtests: quanto mais combinações se testa, mais "vencedoras"
 *    aparecem por acaso. O relatório mostra quantas foram testadas.)
 *
 * Como nenhum parâmetro foi otimizado nestes dados (são valores fixos
 * definidos antes de ver o histórico), as duas metades funcionam como
 * teste de ESTABILIDADE no tempo, não como ajuste. Passar no critério não
 * garante resultado futuro — só significa que, até aqui, a evidência não
 * contradiz a estratégia.
 */
export const ELIGIBILITY_RULES = {
  minValidationTrades: 30,
  minValidationProfitFactor: 1.1,
  devFraction: 0.6,
  /** z unilateral de 90% (aprox. normal; válida com n ≥ 30). */
  confidenceZ: 1.2816,
  /** Falsas aprovadas toleradas entre as aprovadas, considerando TODAS as combinações testadas. */
  falseDiscoveryRate: FDR,
};

export interface EligibilityResult {
  eligible: boolean;
  reason: string;
  all: BacktestStats;
  development: BacktestStats;
  validation: BacktestStats;
  splitTime: number | null;
}

export function evaluateEligibility(trades: BacktestTrade[], dataStart: number, dataEnd: number): EligibilityResult {
  const splitTime = dataStart + (dataEnd - dataStart) * ELIGIBILITY_RULES.devFraction;
  const dev = trades.filter((t) => t.entryTime < splitTime);
  const val = trades.filter((t) => t.entryTime >= splitTime);
  const all = summarize(trades);
  const development = summarize(dev);
  const validation = summarize(val);

  let reason = "";
  if (validation.trades < ELIGIBILITY_RULES.minValidationTrades) {
    reason = `Amostra de validação insuficiente (${validation.trades} < ${ELIGIBILITY_RULES.minValidationTrades} operações).`;
  } else if ((validation.profitFactor ?? 0) < ELIGIBILITY_RULES.minValidationProfitFactor) {
    reason = `Profit factor na validação ${(validation.profitFactor ?? 0).toFixed(2)} abaixo de ${ELIGIBILITY_RULES.minValidationProfitFactor}.`;
  } else if ((validation.expectancyR ?? 0) <= 0) {
    reason = "Expectância líquida na validação não é positiva.";
  } else if ((development.expectancyR ?? 0) <= 0) {
    reason = "Expectância positiva só no período recente — no desenvolvimento foi negativa (instável).";
  } else if ((validation.expectancyLowerR ?? 0) <= 0) {
    reason = `Resultado positivo, mas sem confiança estatística: limite inferior de E[R] (90%) = ${(validation.expectancyLowerR ?? 0).toFixed(2)}R ≤ 0. Pode ser sorte da amostra.`;
  }

  return {
    eligible: reason === "",
    reason: reason || "Passou nos critérios de amostra, profit factor, estabilidade e confiança estatística.",
    all,
    development,
    validation,
    splitTime: Number.isFinite(splitTime) ? splitTime : null,
  };
}

/**
 * Último critério: entre todas as combinações testadas com amostra suficiente, reprova as que o acaso explicaria
 * (Benjamini-Hochberg). Só endurece: nunca aprova quem os critérios individuais já reprovaram.
 */
export function rejectLuckyResults<T extends EligibilityResult>(results: T[]): T[] {
  const tested = results.filter((r) => r.validation.trades >= ELIGIBILITY_RULES.minValidationTrades);
  const ps = tested.map((r) => meanPValue(r.validation.expectancyR ?? 0, r.validation.stdR, r.validation.trades));
  const passed = benjaminiHochberg(ps);
  const lucky = new Map(tested.flatMap((r, i) => (r.eligible && !passed[i] ? [[r, ps[i]] as const] : [])));
  return results.map((r) =>
    lucky.has(r)
      ? { ...r, eligible: false, reason: `Bom isoladamente, mas não resiste à correção por ${tested.length} combinações testadas (p = ${lucky.get(r)!.toFixed(3)}): pode ser sorte.` }
      : r
  );
}

/** Funding vigente num instante: última taxa LIQUIDADA até ali (nunca uma futura). */
export function makeFundingLookup(history: Array<{ fundingTime: number; fundingRate: number }>) {
  const sorted = [...history].sort((a, b) => a.fundingTime - b.fundingTime);
  return (timeMs: number): number | undefined => {
    let lo = 0;
    let hi = sorted.length - 1;
    let found: number | undefined;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].fundingTime <= timeMs) {
        found = sorted[mid].fundingRate;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  };
}
