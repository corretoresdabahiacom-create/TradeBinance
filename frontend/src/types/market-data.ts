export type InferredStatus = "CONNECTED" | "STALE" | "DISCONNECTED";

export interface GatewayDiagnostics {
  symbol: string;
  status: InferredStatus;
  source: "external-connector-binance-aggtrade";
  lastPrice: number | null;
  lastTradeId: string | null;
  lastTradeTimestamp: number | null;
  /** Negócios no minuto mais recente (parcial, se ainda não fechou). */
  tradesLastMinute: number;
  tradesPerSecond: number;
  approxLatencyMs: number | null;
  /** Relógio do Worker na hora da resposta — para medir a idade do dado sem depender do relógio do celular/PC. */
  serverTime?: number;
  statusInferredFromDataFreshness: true;
}
