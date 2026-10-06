export type TradeSide = "buy" | "sell";

/**
 * Trade normalizado a partir do stream aggTrade da Binance Futures.
 *
 * IMPORTANTE — semântica de side:
 * A Binance envia o campo `m` (isBuyerMaker) em cada aggTrade.
 *   - m === true  -> o comprador era o "maker" (ordem passiva), logo quem
 *                    agrediu o book foi o vendedor -> classificamos como "sell".
 *   - m === false -> o comprador era o "taker" (ordem agressiva), logo quem
 *                    agrediu o book foi o comprador -> classificamos como "buy".
 */
export interface MarketTrade {
  tradeId: string;
  symbol: string;
  price: number;
  quantity: number;
  timestamp: number; // epoch ms, vindo do campo T da Binance (trade time)
  side: TradeSide;
}

export interface DetectedGap {
  fromTradeId: string;
  toTradeId: string;
  missingCount: number;
  detectedAt: number;
  backfilled: boolean;
}

/** Formato bruto de uma mensagem aggTrade recebida da Binance Futures. */
export interface RawBinanceAggTrade {
  e: "aggTrade";
  E: number;
  s: string;
  a: number; // aggregate trade id (sequencial por símbolo)
  p: string;
  q: string;
  f: number;
  l: number;
  T: number; // trade time (ms)
  m: boolean; // isBuyerMaker
}
