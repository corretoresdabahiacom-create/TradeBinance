export type ConnectionStatus = "CONNECTING" | "CONNECTED" | "RECONNECTING" | "DISCONNECTED";

export interface DetectedGap {
  fromTradeId: string;
  toTradeId: string;
  missingCount: number;
  detectedAt: number;
  backfilled: boolean;
}

export interface GatewayDiagnostics {
  symbol: string;
  status: ConnectionStatus;
  source: "binance-futures-aggtrade-ws";
  lastPrice: number | null;
  lastTradeId: string | null;
  lastTradeTimestamp: number | null;
  tradesReceived: number;
  tradesPerSecond: number;
  approxLatencyMs: number | null;
  reconnectCount: number;
  lastGap: DetectedGap | null;
  lastError: string | null;
  connectedSince: number | null;
  tradesPersisted: number;
}
