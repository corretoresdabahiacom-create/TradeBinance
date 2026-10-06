import type { Candle } from "./types";

/** True Range de um candle em relação ao fechamento anterior. */
export function trueRange(current: Candle, previous: Candle | undefined): number {
  if (!previous) return current.high - current.low;
  return Math.max(
    current.high - current.low,
    Math.abs(current.high - previous.close),
    Math.abs(current.low - previous.close)
  );
}

/**
 * ATR de Wilder sobre os candles fornecidos (usa todos eles). Retorna 0 se
 * houver menos candles que `period` — quem chama trata 0 como "sem dados".
 */
export function averageTrueRange(candles: Candle[], period = 14): number {
  if (candles.length < period + 1) return 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) trs.push(trueRange(candles[i], candles[i - 1]));
  let atr = trs.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < trs.length; i++) atr = (atr * (period - 1) + trs[i]) / period;
  return atr;
}

export function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((s, v) => s + v, 0) / values.length;
}

/**
 * Remove o candle ainda em formação. A Binance devolve, como ÚLTIMO item
 * de /fapi/v1/klines, o candle atual (aberto). Usar esse candle para gerar
 * sinal é repintura: o sinal pode aparecer e sumir antes do fechamento, e
 * o backtest nunca reproduz isso. Este projeto só decide em candle fechado.
 */
export function closedCandlesOnly(candles: Candle[], nowMs: number): Candle[] {
  return candles.filter((c) => c.closeTime < nowMs);
}
