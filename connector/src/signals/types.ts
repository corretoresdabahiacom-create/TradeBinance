export interface Candle {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
}

export type Direction = "LONG" | "SHORT";

export type StrategyId =
  | "range_breakout"
  | "liquidity_sweep"
  | "funding_extreme"
  | "capitulation_reversal"
  | "volatility_squeeze"
  | "sr_candle"
  | "turtle_breakout"
  /** Sinal da memória de padrões (src/patterns): padrão repetido com histórico aprovado. */
  | "pattern_memory"
  /** Entrada manual do usuário na conta demo (Paper). */
  | "manual";

/**
 * Sinal gerado por uma estratégia sobre candles FECHADOS.
 *
 * `entryReference` é o fechamento do candle que gerou o sinal — o preço de
 * entrada real será outro (próxima abertura / preço de mercado), e o bot e
 * o backtest recalculam o risco a partir do preço efetivo, nunca deste.
 */
export interface StrategySignal {
  strategyId: StrategyId;
  strategyName: string;
  symbol: string;
  interval: string;
  direction: Direction;
  entryReference: number;
  stopLoss: number;
  takeProfit: number;
  /** Múltiplo de risco do alvo (alvo = entrada ± R × distância até o stop). */
  rewardRisk: number;
  /** closeTime do candle que gerou o sinal (identificador estável, usado para idempotência). */
  candleCloseTime: number;
  reasons: string[];
  metrics: Record<string, number>;
}

export interface StrategyContext {
  symbol: string;
  interval: string;
  /** Última taxa de funding PUBLICADA até o fechamento do candle (nunca uma futura). */
  fundingRate?: number;
}

export interface StrategyDefinition {
  id: StrategyId;
  name: string;
  /** Quantos candles fechados a estratégia precisa olhar. */
  lookback: number;
  description: string;
  detect(candles: Candle[], ctx: StrategyContext): StrategySignal | null;
}
