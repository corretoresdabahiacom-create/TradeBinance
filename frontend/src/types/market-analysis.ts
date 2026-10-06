export interface PriceLevel {
  price: number;
  totalVolume: number;
  buyVolume: number;
  sellVolume: number;
  delta: number;
  tradeCount: number;
}

export interface VolumeProfileResult {
  binSize: number;
  levels: PriceLevel[];
  poc: number | null;
  vah: number | null;
  val: number | null;
  hvnPrices: number[];
  lvnPrices: number[];
  totalVolume: number;
  tradeCount: number;
  insufficientData: boolean;
  warnings: string[];
}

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

export interface ImbalanceZone {
  classification: "BUY_IMBALANCE" | "SELL_IMBALANCE";
  fromPrice: number;
  toPrice: number;
  levelCount: number;
}

export interface ImbalanceResult {
  levels: Array<{
    price: number;
    classification: "BUY_IMBALANCE" | "SELL_IMBALANCE" | "NEUTRAL" | "INSUFFICIENT_DATA";
    buyVolume: number;
    sellVolume: number;
    ratio: number | null;
  }>;
  zones: ImbalanceZone[];
}

export interface AbsorptionEvent {
  type: "POSSIBLE_BUY_ABSORPTION" | "POSSIBLE_SELL_ABSORPTION";
  timestamp: number;
  price: number;
  explanation: string;
}

export interface ExhaustionEvent {
  type: "POSSIBLE_BULLISH_EXHAUSTION" | "POSSIBLE_BEARISH_EXHAUSTION";
  timestamp: number;
  price: number;
  explanation: string;
}

export interface StructuralEvent {
  type: string;
  label: string;
  timestamp: number;
  price: number;
  previousDirection: string;
  newDirection: string;
}

export interface MarketStructureResult {
  events: StructuralEvent[];
  finalDirection: "bullish" | "bearish" | "neutral";
}

export interface AnalysisResult {
  score: number;
  direction: "bullish" | "bearish" | "neutral";
  confidenceLevel: "low" | "medium" | "high";
  reasons: string[];
  warnings: string[];
  insufficientData: boolean;
}

export interface MarketAnalysisSummary {
  symbol: string;
  generatedAt: number;
  windowFromMs: number;
  windowToMs: number;
  tradesAnalyzed: number;
  currentPrice: number | null;
  volumeProfile: VolumeProfileResult | null;
  orderFlowCandles: OrderFlowCandle[];
  /** Último candle de 1 minuto FECHADO (o que entra no score). */
  latestCandle: OrderFlowCandle | null;
  /** Minuto em formação (informativo). */
  formingCandle?: OrderFlowCandle | null;
  imbalance: ImbalanceResult | null;
  absorptionEvents: AbsorptionEvent[];
  exhaustionEvents: ExhaustionEvent[];
  marketStructure: MarketStructureResult | null;
  confluence: AnalysisResult | null;
  warnings: string[];
}
