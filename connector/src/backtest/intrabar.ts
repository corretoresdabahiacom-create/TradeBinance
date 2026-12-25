import type { FuturesClient } from "../exchange/futures-client";
import { checkRiskDistance } from "../signals/risk-distance";
import type { Candle, Direction, StrategyDefinition, StrategySignal } from "../signals/types";
import { INTERVAL_MS, loadClosedCandles } from "./data";
import { DEFAULT_BACKTEST_CONFIG, evaluateEligibility, rejectLuckyResults, type BacktestConfig, type BacktestTrade, type EligibilityResult, type ExitReason } from "./engine";

/**
 * ENTRADA COM A VELA EM MOVIMENTO — teste com dados REAIS de 1 minuto da Binance.
 *
 * Pergunta: "se o robô olhasse a vela de 15 min (ou 1 h) ANTES de ela fechar — com 5 e 10 minutos (ou 20 e 40) já
 * formados — e a estratégia já disparasse, entrar ali teria dado lucro?" Para cada vela do histórico:
 *   1. monta a vela PARCIAL com as velas de 1 min reais até o ponto de checagem (nada é inventado);
 *   2. roda a MESMA estratégia do robô com as velas fechadas anteriores + a parcial;
 *   3. se disparar, entra na abertura do minuto seguinte (com slippage e taxas iguais ao backtest normal);
 *   4. acompanha minuto a minuto: stop antes do alvo no mesmo minuto (pessimista), gap pior, tempo máximo igual ao normal.
 * A aprovação usa os MESMOS critérios do backtest normal (amostra, profit factor, estabilidade, confiança de 90%).
 * Aprovado ≠ garantia de lucro: só quer dizer que, no histórico, a evidência não contradiz a regra.
 */

/** Minutos já formados em que a vela em movimento é avaliada. */
export const EARLY_CHECKPOINTS: Record<string, number[]> = { "5m": [3], "15m": [5, 10], "1h": [20, 40] };
const MIN = 60_000;

/** Vela parcial a partir das velas de 1 min [start, start + minutes). Null se faltar algum minuto (sem inventar). */
export function partialBar(byOpen: Map<number, Candle>, start: number, minutes: number): Candle | null {
  let open = 0;
  let high = -Infinity;
  let low = Infinity;
  let close = 0;
  let volume = 0;
  for (let m = 0; m < minutes; m++) {
    const c = byOpen.get(start + m * MIN);
    if (!c) return null;
    if (m === 0) open = c.open;
    if (c.high > high) high = c.high;
    if (c.low < low) low = c.low;
    close = c.close;
    volume += c.volume;
  }
  return { openTime: start, open, high, low, close, volume, closeTime: start + minutes * MIN - 1 };
}

function slip(price: number, direction: Direction, side: "entry" | "exit", pct: number): number {
  const buying = (direction === "LONG" && side === "entry") || (direction === "SHORT" && side === "exit");
  return buying ? price * (1 + pct / 100) : price * (1 - pct / 100);
}

/** Detecta na vela em formação (velas fechadas anteriores + parcial). Usado no backtest E no robô ao vivo. */
export function detectEarly(strategy: StrategyDefinition, closedBefore: Candle[], partial: Candle, symbol: string, interval: string, fundingRate?: number): StrategySignal | null {
  const lookback = Math.max(strategy.lookback, 1);
  const window = [...closedBefore.slice(-(lookback - 1)), partial];
  if (window.length < lookback) return null;
  return strategy.detect(window, { symbol, interval, fundingRate });
}

export function runEarlyBacktest(
  tfCandles: Candle[],
  minuteCandles: Candle[],
  strategy: StrategyDefinition,
  symbol: string,
  interval: string,
  fundingAt: (timeMs: number) => number | undefined,
  cfg: BacktestConfig = DEFAULT_BACKTEST_CONFIG
): BacktestTrade[] {
  const ms = INTERVAL_MS[interval];
  const checkpoints = EARLY_CHECKPOINTS[interval];
  if (!ms || !checkpoints) return [];
  const byOpen = new Map<number, Candle>();
  const minuteIdx = new Map<number, number>();
  minuteCandles.forEach((c, i) => {
    byOpen.set(c.openTime, c);
    minuteIdx.set(c.openTime, i);
  });
  const trades: BacktestTrade[] = [];
  const lookback = Math.max(strategy.lookback, 1);
  let busyUntil = 0;

  for (let i = lookback - 1; i < tfCandles.length; i++) {
    const bar = tfCandles[i];
    if (bar.openTime < busyUntil) continue; // uma posição por vez
    const closedBefore = tfCandles.slice(Math.max(0, i - lookback + 1), i);
    for (const k of checkpoints) {
      const partial = partialBar(byOpen, bar.openTime, k);
      if (!partial) continue;
      const signal = detectEarly(strategy, closedBefore, partial, symbol, interval, fundingAt(partial.closeTime));
      if (!signal) continue;
      const entryOpen = bar.openTime + k * MIN;
      const j0 = minuteIdx.get(entryOpen);
      if (j0 === undefined) break;
      const entryPrice = slip(minuteCandles[j0].open, signal.direction, "entry", cfg.slippagePctPerSide);
      const check = checkRiskDistance(signal.direction, entryPrice, signal.stopLoss, signal.takeProfit, cfg.riskDistance);
      if (!check.ok) break;
      const deadline = entryOpen + cfg.maxHoldCandles * ms;
      let exitIdx = -1;
      let rawExit = 0;
      let reason: ExitReason = "end_of_data";
      for (let j = j0; j < minuteCandles.length && minuteCandles[j].openTime < deadline; j++) {
        const c = minuteCandles[j];
        const stopHit = signal.direction === "LONG" ? c.low <= signal.stopLoss : c.high >= signal.stopLoss;
        const targetHit = signal.direction === "LONG" ? c.high >= signal.takeProfit : c.low <= signal.takeProfit;
        if (stopHit) {
          const gapped = signal.direction === "LONG" ? c.open < signal.stopLoss : c.open > signal.stopLoss;
          rawExit = gapped && j > j0 ? c.open : signal.stopLoss;
          exitIdx = j;
          reason = "stop";
          break;
        }
        if (targetHit) {
          rawExit = signal.takeProfit;
          exitIdx = j;
          reason = "target";
          break;
        }
        exitIdx = j;
        rawExit = c.close;
        reason = minuteCandles[j].openTime + MIN >= deadline ? "timeout" : "end_of_data";
      }
      if (exitIdx === -1 || reason === "end_of_data") break; // operação incompleta não conta
      const exitSlip = cfg.slippagePctPerSide + (reason === "stop" ? cfg.extraStopSlippagePct : 0);
      const exitPrice = slip(rawExit, signal.direction, "exit", exitSlip);
      const grossPct = signal.direction === "LONG" ? ((exitPrice - entryPrice) / entryPrice) * 100 : ((entryPrice - exitPrice) / entryPrice) * 100;
      const netPct = grossPct - cfg.roundTripFeePct;
      trades.push({
        strategyId: strategy.id,
        direction: signal.direction,
        signalCloseTime: partial.closeTime,
        entryTime: entryOpen,
        entryPrice,
        stopLoss: signal.stopLoss,
        takeProfit: signal.takeProfit,
        exitTime: minuteCandles[exitIdx].closeTime,
        exitPrice,
        exitReason: reason,
        riskPct: check.riskPct,
        netPct,
        netR: netPct / check.riskPct,
      });
      busyUntil = minuteCandles[exitIdx].closeTime + 1;
      break;
    }
  }
  return trades;
}

export interface EarlyComboResult extends EligibilityResult {
  symbol: string;
  interval: string;
  strategyId: string;
  strategyName: string;
}

export interface EarlyReport {
  generatedAt: string;
  source: "binance-usdm-futures-klines-1m";
  days: number;
  checkpoints: Record<string, number[]>;
  minuteCandles: Record<string, number>;
  results: EarlyComboResult[];
  combosTested: number;
}

/** Baixa as velas reais (tempo gráfico + 1 min) e testa a entrada antecipada de cada estratégia. Roda no Railway. */
export async function buildEarlyReport(
  client: FuturesClient,
  params: { symbols: string[]; intervals: string[]; days: number; strategies: StrategyDefinition[]; fundingAt: (symbol: string) => (t: number) => number | undefined }
): Promise<EarlyReport> {
  const results: EarlyComboResult[] = [];
  const minuteCount: Record<string, number> = {};
  for (const symbol of params.symbols) {
    const minutes = await loadClosedCandles(client, symbol, "1m", params.days);
    minuteCount[symbol] = minutes.length;
    for (const interval of params.intervals) {
      if (!EARLY_CHECKPOINTS[interval]) continue;
      const tf = await loadClosedCandles(client, symbol, interval, params.days);
      const from = tf[0]?.openTime ?? 0;
      const to = tf[tf.length - 1]?.closeTime ?? 0;
      for (const strategy of params.strategies) {
        const trades = runEarlyBacktest(tf, minutes, strategy, symbol, interval, params.fundingAt(symbol));
        results.push({ symbol, interval, strategyId: strategy.id, strategyName: strategy.name, ...evaluateEligibility(trades, from, to) });
      }
    }
  }
  return {
    generatedAt: new Date().toISOString(),
    source: "binance-usdm-futures-klines-1m",
    days: params.days,
    checkpoints: EARLY_CHECKPOINTS,
    minuteCandles: minuteCount,
    results: rejectLuckyResults(results),
    combosTested: results.length,
  };
}
