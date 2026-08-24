import type { OrderFlowCandle } from "../order-flow/order-flow-engine";

export interface RelativeVolumeResult {
  /** volume do candle atual / média de volume dos candles anteriores. null se não calculável. */
  relativeVolume: number | null;
  currentVolume: number | null;
  averageVolume: number | null;
  lookback: number;
  insufficientData: boolean;
}

/**
 * Volume relativo = volume do candle mais RECENTE dividido pela média de
 * volume dos `lookback` candles ANTERIORES (nunca inclui o candle atual
 * na própria média — comparar algo consigo mesmo não tem sentido).
 *
 * CASOS ESPECIAIS:
 *  - menos de 2 candles no total -> insuficiente (não há histórico).
 *  - histórico disponível vazio (ex.: candle atual é o único) -> insuficiente.
 *  - média de volume histórico = 0 -> insuficiente (evita divisão por zero;
 *    também evitaria um "relativeVolume" absurdamente alto/infinito).
 */
export function computeRelativeVolume(candles: OrderFlowCandle[], lookback: number): RelativeVolumeResult {
  if (lookback <= 0) {
    throw new Error(`lookback deve ser positivo, recebido: ${lookback}`);
  }
  if (candles.length < 2) {
    return { relativeVolume: null, currentVolume: null, averageVolume: null, lookback, insufficientData: true };
  }

  const current = candles[candles.length - 1];
  const historyStart = Math.max(0, candles.length - 1 - lookback);
  const history = candles.slice(historyStart, candles.length - 1);

  if (history.length === 0) {
    return {
      relativeVolume: null,
      currentVolume: current.totalVolume,
      averageVolume: null,
      lookback,
      insufficientData: true,
    };
  }

  const averageVolume = history.reduce((sum, c) => sum + c.totalVolume, 0) / history.length;

  if (averageVolume === 0) {
    return {
      relativeVolume: null,
      currentVolume: current.totalVolume,
      averageVolume,
      lookback,
      insufficientData: true,
    };
  }

  return {
    relativeVolume: current.totalVolume / averageVolume,
    currentVolume: current.totalVolume,
    averageVolume,
    lookback,
    insufficientData: false,
  };
}
