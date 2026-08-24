/**
 * Tipos centrais do Market Data Gateway.
 * Nenhum destes tipos representa dado simulado — são o contrato para os
 * trades reais recebidos da Binance Futures após normalização.
 */

export type TradeSide = "buy" | "sell";

/**
 * Trade normalizado a partir do stream aggTrade da Binance Futures.
 *
 * IMPORTANTE — semântica de side (documentada conforme exigido na Etapa 2):
 * A Binance envia o campo `m` (isBuyerMaker) em cada aggTrade.
 *   - m === true  -> o comprador era o "maker" (ordem passiva), logo quem
 *                    agrediu o book foi o vendedor -> classificamos como "sell".
 *   - m === false -> o comprador era o "taker" (ordem agressiva), logo quem
 *                    agrediu o book foi o comprador -> classificamos como "buy".
 * Ou seja, `side` representa o lado AGRESSOR do trade, não literalmente quem
 * comprou ou vendeu o ativo (isso sempre existe nos dois lados). Essa é a
 * convenção padrão usada em Order Flow / Volume Profile.
 */
export interface MarketTrade {
  tradeId: string;
  symbol: string;
  price: number;
  quantity: number;
  timestamp: number; // epoch ms, vindo do campo T da Binance (trade time)
  side: TradeSide;
}

export type ConnectionStatus =
  | "CONNECTING"
  | "CONNECTED"
  | "RECONNECTING"
  | "DISCONNECTED";

export interface DetectedGap {
  fromTradeId: string;
  toTradeId: string;
  missingCount: number;
  detectedAt: number; // epoch ms
  backfilled: boolean;
}

/**
 * Estado exposto pela página de diagnóstico. Todos os campos vêm
 * diretamente do estado real do gateway — nunca calculados/estimados
 * a partir de dados fictícios.
 */
export interface GatewayDiagnostics {
  symbol: string;
  status: ConnectionStatus;
  source: "binance-futures-aggtrade-ws";
  lastPrice: number | null;
  lastTradeId: string | null;
  lastTradeTimestamp: number | null;
  tradesReceived: number;
  tradesPerSecond: number;
  approxLatencyMs: number | null; // Date.now() - timestamp do último trade recebido
  reconnectCount: number;
  lastGap: DetectedGap | null;
  lastError: string | null;
  connectedSince: number | null;
  /** Quantos trades já foram persistidos no TradeStore (D1 ou memória). */
  tradesPersisted: number;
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
