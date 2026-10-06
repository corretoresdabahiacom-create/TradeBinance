import type { OrderFlowCandle } from "../order-flow/order-flow-engine";

export interface VolatilityResult {
  /** Average True Range simplificado, expresso em % do preço de fechamento (comparável entre escalas de preço). */
  averageTrueRangePct: number | null;
  lookback: number;
  insufficientData: boolean;
}

/**
 * Volatility Engine — deliberadamente simples e deliberadamente
 * INFORMATIVO, não um fator de score do Confluence Engine.
 *
 * Não incorporamos volatilidade ao score porque não temos uma regra
 * direcional defensável e validada (volatilidade alta não é
 * inerentemente bullish nem bearish) — inventar um peso aqui seria
 * exatamente o tipo de "assertividade artificial" que o projeto proíbe.
 * Em vez disso, expomos o número real para o usuário calibrar suas
 * próprias expectativas de risco.
 *
 * Como só temos OHLC de candles agregados de trades reais (sem gap
 * overnight relevante em cripto 24/7), True Range = high - low do
 * próprio candle. Expresso como % do close para ser comparável
 * independente da escala de preço do ativo.
 */
export function computeVolatility(candles: OrderFlowCandle[], lookback: number): VolatilityResult {
  if (lookback <= 0) {
    throw new Error(`lookback deve ser positivo, recebido: ${lookback}`);
  }
  if (candles.length === 0) {
    return { averageTrueRangePct: null, lookback, insufficientData: true };
  }

  const window = candles.slice(Math.max(0, candles.length - lookback));
  const trPercents = window
    .filter((c) => c.close > 0)
    .map((c) => ((c.high - c.low) / c.close) * 100);

  if (trPercents.length === 0) {
    return { averageTrueRangePct: null, lookback, insufficientData: true };
  }

  const average = trPercents.reduce((sum, v) => sum + v, 0) / trPercents.length;
  return { averageTrueRangePct: average, lookback, insufficientData: false };
}
