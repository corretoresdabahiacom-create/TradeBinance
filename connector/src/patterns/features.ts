import type { Candle } from "../signals/types";

/**
 * Contexto dos indicadores no fechamento de cada candle, DISCRETIZADO em
 * faixas. Faixas (e não valores contínuos) são o que permite um padrão
 * "se repetir": duas velas iguais em contextos iguais caem na mesma
 * assinatura e somam estatística.
 *
 * Toda série é calculada de forma recursiva/causal: o valor no índice i
 * usa só candles 0..i. Isso é verificado em teste (truncar a série no
 * índice i não muda nenhum valor até i).
 */

export type IndicatorId = "trend" | "rsi" | "volatility" | "volume" | "rangepos" | "funding";

export const ALL_INDICATORS: IndicatorId[] = ["trend", "rsi", "volatility", "volume", "rangepos", "funding"];

export const INDICATOR_LABELS: Record<IndicatorId, string> = {
  trend: "Tendência (EMA20 × EMA50)",
  rsi: "RSI 14",
  volatility: "Volatilidade (ATR% vs. últimos 100)",
  volume: "Volume vs. média de 20",
  rangepos: "Posição no range de 20 candles",
  funding: "Funding vigente",
};

export type ContextBuckets = Record<IndicatorId, string>;

/** Candles necessários antes de o contexto ser considerado válido. */
export const WARMUP_CANDLES = 120;

export interface FeatureSeries {
  atr: number[];
  buckets: Array<ContextBuckets | null>;
}

export function emaSeries(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev = values[0] ?? 0;
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? values[0] : values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

/** ATR de Wilder, causal. Antes de `period` candles: média simples parcial. */
export function atrSeries(candles: Candle[], period = 14): number[] {
  const out: number[] = [];
  let atr = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    const tr = p ? Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)) : c.high - c.low;
    atr = i < period ? (atr * i + tr) / (i + 1) : (atr * (period - 1) + tr) / period;
    out.push(atr);
  }
  return out;
}

/** RSI de Wilder, causal. */
export function rsiSeries(candles: Candle[], period = 14): number[] {
  const out: number[] = [];
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 0; i < candles.length; i++) {
    if (i === 0) {
      out.push(50);
      continue;
    }
    const ch = candles[i].close - candles[i - 1].close;
    const gain = Math.max(ch, 0);
    const loss = Math.max(-ch, 0);
    if (i <= period) {
      avgGain = (avgGain * (i - 1) + gain) / i;
      avgLoss = (avgLoss * (i - 1) + loss) / i;
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }
    out.push(avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss));
  }
  return out;
}

export function bucketRsi(rsi: number): string {
  if (rsi < 30) return "sobrevendido";
  if (rsi < 45) return "fraco";
  if (rsi <= 55) return "neutro";
  if (rsi <= 70) return "forte";
  return "sobrecomprado";
}

export function bucketFunding(rate: number | undefined): string {
  if (rate === undefined || !Number.isFinite(rate)) return "sem_dado";
  if (rate < -0.00005) return "negativo";
  if (rate > 0.0002) return "alto";
  return "normal";
}

/**
 * Calcula ATR e faixas de contexto para todos os índices de `candles`.
 * `fundingAt(t)` deve devolver a última taxa LIQUIDADA até t.
 */
export function computeFeatures(candles: Candle[], fundingAt: (t: number) => number | undefined): FeatureSeries {
  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const ema20 = emaSeries(closes, 20);
  const ema50 = emaSeries(closes, 50);
  const atr = atrSeries(candles, 14);
  const rsi = rsiSeries(candles, 14);
  const buckets: Array<ContextBuckets | null> = [];

  for (let i = 0; i < n; i++) {
    if (i < WARMUP_CANDLES) {
      buckets.push(null);
      continue;
    }
    const c = candles[i];

    // Tendência: médias alinhadas E preço do mesmo lado.
    let trend = "lateral";
    if (ema20[i] > ema50[i] && c.close > ema20[i]) trend = "alta";
    else if (ema20[i] < ema50[i] && c.close < ema20[i]) trend = "baixa";

    // Volatilidade: ATR% atual contra os 100 anteriores (percentil).
    const atrPct = atr[i] / c.close;
    let below = 0;
    for (let k = i - 100; k < i; k++) if (atr[k] / candles[k].close < atrPct) below++;
    const pctile = below / 100;
    const volatility = pctile < 1 / 3 ? "baixa" : pctile > 2 / 3 ? "alta" : "normal";

    // Volume relativo à média dos 20 anteriores (sem incluir o atual).
    let volSum = 0;
    for (let k = i - 20; k < i; k++) volSum += candles[k].volume;
    const volRatio = volSum > 0 ? c.volume / (volSum / 20) : 1;
    const volume = volRatio < 0.7 ? "baixo" : volRatio > 1.5 ? "alto" : "normal";

    // Posição do fechamento no range dos últimos 20 candles (incluindo o atual).
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = i - 19; k <= i; k++) {
      hi = Math.max(hi, candles[k].high);
      lo = Math.min(lo, candles[k].low);
    }
    const pos = hi > lo ? (c.close - lo) / (hi - lo) : 0.5;
    const rangepos = pos < 0.2 ? "fundo" : pos > 0.8 ? "topo" : "meio";

    buckets.push({
      trend,
      rsi: bucketRsi(rsi[i]),
      volatility,
      volume,
      rangepos,
      funding: bucketFunding(fundingAt(c.closeTime)),
    });
  }
  return { atr, buckets };
}
