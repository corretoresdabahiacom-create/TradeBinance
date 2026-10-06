import type { FuturesClient } from "../exchange/futures-client";
import type { Candle } from "../signals/types";

export const INTERVAL_MS: Record<string, number> = {
  "1m": 60_000,
  "3m": 180_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "2h": 7_200_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};

/**
 * Baixa candles FECHADOS reais da Binance para os últimos `days` dias,
 * paginando de 1500 em 1500 (máximo por chamada). Nunca preenche buracos:
 * se a Binance não tiver um candle, ele simplesmente não aparece.
 */
export async function loadClosedCandles(
  client: FuturesClient,
  symbol: string,
  interval: string,
  days: number,
  nowMs = Date.now()
): Promise<Candle[]> {
  const step = INTERVAL_MS[interval];
  if (!step) throw new Error(`Intervalo não suportado: ${interval}`);
  const start = nowMs - days * 86_400_000;
  const out: Candle[] = [];
  let cursor = start;

  while (cursor < nowMs) {
    const batch = await client.klines(symbol, interval, 1500, cursor);
    if (batch.length === 0) break;
    for (const k of batch) {
      if (k.closeTime < nowMs && (out.length === 0 || k.openTime > out[out.length - 1].openTime)) {
        out.push(k);
      }
    }
    const lastOpen = batch[batch.length - 1].openTime;
    if (lastOpen + step <= cursor) break; // proteção contra laço infinito
    cursor = lastOpen + step;
    if (batch.length < 1500) break;
  }
  return out;
}

export async function loadFundingHistory(
  client: FuturesClient,
  symbol: string,
  days: number,
  nowMs = Date.now()
): Promise<Array<{ fundingTime: number; fundingRate: number }>> {
  // Começa 1 dia antes para já ter a taxa vigente no primeiro candle.
  let cursor = nowMs - (days + 1) * 86_400_000;
  const out: Array<{ fundingTime: number; fundingRate: number }> = [];
  while (cursor < nowMs) {
    const batch = await client.fundingHistory(symbol, cursor, nowMs, 1000);
    if (batch.length === 0) break;
    out.push(...batch);
    const last = batch[batch.length - 1].fundingTime;
    if (last <= cursor) break;
    cursor = last + 1;
    if (batch.length < 1000) break;
  }
  return out;
}
