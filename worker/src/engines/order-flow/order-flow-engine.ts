import type { MarketTrade } from "../../types/market-data";
import { CumulativeDeltaAccumulator, type CumulativeResetMode } from "./cumulative-reset";

export interface OrderFlowCandle {
  windowStart: number;
  windowEnd: number;
  open: number;
  high: number;
  low: number;
  close: number;
  totalVolume: number;
  buyVolume: number;
  sellVolume: number;
  delta: number;
  cumulativeDelta: number;
  tradeCount: number;
}

export interface OrderFlowConfig {
  /** Duração da janela/candle em milissegundos (ex.: 60_000 para candles de 1 min). */
  windowMs: number;
  resetMode: CumulativeResetMode;
}

/** Ordena trades por timestamp e, em empate, por tradeId — nunca assume ordem de chegada. */
function sortTrades(trades: MarketTrade[]): MarketTrade[] {
  return [...trades].sort((a, b) => {
    if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
    const idA = Number(a.tradeId);
    const idB = Number(b.tradeId);
    if (Number.isFinite(idA) && Number.isFinite(idB)) return idA - idB;
    return a.tradeId.localeCompare(b.tradeId);
  });
}

/**
 * Constrói candles de Order Flow (OHLCV + Buy/Sell/Delta/Cumulative Delta)
 * exclusivamente a partir de trades reais normalizados.
 *
 * Definições:
 *   Delta = Buy Volume - Sell Volume
 *   Buy Volume + Sell Volume = Total Volume (sempre, por construção)
 *
 * IMPORTANTE — tratamento de gaps: se uma janela de tempo não teve nenhum
 * trade real, ela simplesmente NÃO aparece no array retornado. Não fazemos
 * forward-fill do candle anterior nem interpolamos um preço — isso seria
 * inventar dado. Quem consome este resultado (gráfico, engine seguinte)
 * deve tratar a ausência de uma janela como uma lacuna visível, não como
 * "preço parado".
 */
export function buildOrderFlowCandles(
  trades: MarketTrade[],
  config: OrderFlowConfig
): OrderFlowCandle[] {
  if (config.windowMs <= 0) {
    throw new Error(`windowMs deve ser positivo, recebido: ${config.windowMs}`);
  }
  if (trades.length === 0) return [];

  const sorted = sortTrades(trades);

  interface Bucket {
    windowStart: number;
    open: number;
    high: number;
    low: number;
    close: number;
    totalVolume: number;
    buyVolume: number;
    sellVolume: number;
    tradeCount: number;
  }

  const buckets = new Map<number, Bucket>();
  for (const trade of sorted) {
    const windowStart = Math.floor(trade.timestamp / config.windowMs) * config.windowMs;
    let bucket = buckets.get(windowStart);
    if (!bucket) {
      bucket = { windowStart, open: trade.price, high: trade.price, low: trade.price, close: trade.price, totalVolume: 0, buyVolume: 0, sellVolume: 0, tradeCount: 0 };
      buckets.set(windowStart, bucket);
    }
    // Sem Math.max(...array): com centenas de milhares de negócios num candle, o spread estoura a pilha.
    if (trade.price > bucket.high) bucket.high = trade.price;
    if (trade.price < bucket.low) bucket.low = trade.price;
    bucket.close = trade.price;
    bucket.totalVolume += trade.quantity;
    bucket.tradeCount += 1;
    if (trade.side === "buy") bucket.buyVolume += trade.quantity;
    else bucket.sellVolume += trade.quantity;
  }

  const orderedBuckets = [...buckets.values()].sort((a, b) => a.windowStart - b.windowStart);
  const accumulator = new CumulativeDeltaAccumulator(config.resetMode);

  return orderedBuckets.map((bucket) => {
    const delta = bucket.buyVolume - bucket.sellVolume;
    const cumulativeDelta = accumulator.add(bucket.windowStart, delta);

    return {
      windowStart: bucket.windowStart,
      windowEnd: bucket.windowStart + config.windowMs,
      open: bucket.open,
      high: bucket.high,
      low: bucket.low,
      close: bucket.close,
      totalVolume: bucket.totalVolume,
      buyVolume: bucket.buyVolume,
      sellVolume: bucket.sellVolume,
      delta,
      cumulativeDelta,
      tradeCount: bucket.tradeCount,
    };
  });
}
