/**
 * Tipos centrais do Worker. O Worker NÃO fala mais com a Binance
 * diretamente (isso é responsabilidade do connector — processo Node.js
 * externo, ver ../../../connector). O Worker só recebe trades já
 * normalizados via POST /api/ingest/:symbol/trades e os persiste.
 */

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
 * Ou seja, `side` representa o lado AGRESSOR do trade, não literalmente quem
 * comprou ou vendeu o ativo. Essa normalização acontece no connector
 * (connector/src/binance-mapper.ts); o Worker só confia no que já chega
 * pronto, mas ainda valida a forma do dado (ver index.ts).
 */
export interface MarketTrade {
  tradeId: string;
  symbol: string;
  price: number;
  quantity: number;
  timestamp: number; // epoch ms
  side: TradeSide;
}

/**
 * Status inferido a partir da FRESCURA dos dados no D1 — não é reportado
 * ativamente por um processo com estado (não há Durable Object). O Worker
 * só sabe há quanto tempo chegou o último negócio agregado pelo connector.
 */
export type InferredStatus = "CONNECTED" | "STALE" | "DISCONNECTED";

/** Estado exposto pelo endpoint de diagnóstico, derivado das barras de 1 minuto. */
export interface GatewayDiagnostics {
  symbol: string;
  status: InferredStatus;
  source: "external-connector-binance-aggtrade";
  lastPrice: number | null;
  lastTradeId: string | null;
  lastTradeTimestamp: number | null;
  /** Negócios no minuto mais recente (parcial, se o minuto ainda não fechou). */
  tradesLastMinute: number;
  tradesPerSecond: number;
  /** Idade do último negócio (inclui o atraso de envio em lote do connector, ~15 s). */
  approxLatencyMs: number | null;
  serverTime: number;
  /** Sempre true — lembrete explícito de que o status é inferido, não reportado. */
  statusInferredFromDataFreshness: true;
}
