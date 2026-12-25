/** Espelho (só tipos) de connector/src/patterns/settings.ts — a validação de verdade fica no Worker. */
export type ProfileId = "equilibrado" | "alta_assertividade";
export type IndicatorId = "trend" | "rsi" | "volatility" | "volume" | "rangepos" | "funding";
export type StrategyToggle = "range_breakout" | "liquidity_sweep" | "funding_extreme" | "capitulation_reversal" | "volatility_squeeze" | "sr_candle" | "turtle_breakout";

export interface PatternProfile {
  targetR: number;
  minWinRatePct: number;
  minSamples: number;
}

export interface BotSettings {
  version: 1;
  patternMemory: {
    enabled: boolean;
    trade: boolean;
    activeProfile: ProfileId;
    indicators: IndicatorId[];
    learnFromStrategies: boolean;
  };
  profiles: Record<ProfileId, PatternProfile>;
  strategies: StrategyToggle[];
  /** Ausente em configurações antigas: vale DEFAULT_OPERATION (valor 0 = só sinaliza). */
  operation?: OperationSettings;
}

export interface OperationSettings {
  /** Valor máximo por operação (USDT). 0 = o robô não abre posição, só sinaliza. */
  tradeValueUsd: number;
  /** Horário de Brasília. */
  schedule: { enabled: boolean; start: string; end: string };
  /** Entrar com a vela em movimento (só combinações aprovadas no teste com velas de 1 min reais). */
  earlyEntry: boolean;
  profile: RiskProfileId;
  /** No fim do horário, fecha as posições que o robô abriu. */
  closeAtEnd: boolean;
  /** Moedas que o robô opera. Vazio ou ausente = as do Railway. */
  symbols?: string[];
  /** Limite da Claude por mês, em dólar. */
  claudeMaxUsd?: number;
}

export const MAX_SYMBOLS = 5;

export type RiskProfileId = "conservador" | "moderado" | "agressivo";
export const RISK_PROFILES: Record<RiskProfileId, { riskPerTradePct: number; maxDailyLossPct: number; maxOpenPositions: number; maxTradesPerDay: number; cooldownMin: number }> = {
  conservador: { riskPerTradePct: 0.25, maxDailyLossPct: 1, maxOpenPositions: 1, maxTradesPerDay: 3, cooldownMin: 120 },
  moderado: { riskPerTradePct: 0.5, maxDailyLossPct: 2, maxOpenPositions: 2, maxTradesPerDay: 6, cooldownMin: 60 },
  agressivo: { riskPerTradePct: 1, maxDailyLossPct: 4, maxOpenPositions: 3, maxTradesPerDay: 12, cooldownMin: 30 },
};

export const DEFAULT_OPERATION: OperationSettings = { tradeValueUsd: 0, schedule: { enabled: false, start: "09:00", end: "18:00" }, earlyEntry: false, profile: "moderado", closeAtEnd: false };

export const PROFILE_LABELS: Record<ProfileId, string> = {
  equilibrado: "Equilibrado (alvo 1R)",
  alta_assertividade: "Alta taxa de acerto (alvo curto, 0,75R)",
};

/** Mesmos limites do validador do Worker/connector (patterns/settings.ts). */
export const SETTINGS_LIMITS = {
  targetR: { min: 0.5, max: 5 },
  minWinRatePct: { min: 30, max: 99 },
  minSamples: { min: 10, max: 500 },
  maxIndicators: 4,
};

export const INDICATOR_LABELS: Record<IndicatorId, string> = {
  trend: "Tendência (EMA20 × EMA50)",
  rsi: "RSI 14",
  volatility: "Volatilidade (ATR%)",
  volume: "Volume vs. média",
  rangepos: "Posição no range de 20 candles",
  funding: "Funding",
};

export const STRATEGY_LABELS: Record<StrategyToggle, string> = {
  range_breakout: "Rompimento de range",
  liquidity_sweep: "Varredura de liquidez",
  funding_extreme: "Funding extremo",
  capitulation_reversal: "Reversão por capitulação",
  volatility_squeeze: "Compressão de volatilidade",
  sr_candle: "Vela em suporte/resistência",
  turtle_breakout: "Rompimento das Tartarugas",
};

export const PATTERN_LABELS: Record<string, string> = {
  morning_star: "Estrela da manhã",
  evening_star: "Estrela da tarde",
  three_white_soldiers: "Três soldados brancos",
  three_black_crows: "Três corvos negros",
  bullish_engulfing: "Engolfo de alta",
  bearish_engulfing: "Engolfo de baixa",
  outside_bar: "Outside bar",
  hammer: "Martelo",
  shooting_star: "Estrela cadente",
  marubozu_bull: "Marubozu de alta",
  marubozu_bear: "Marubozu de baixa",
  doji: "Doji",
  inside_bar: "Inside bar",
  "strategy:range_breakout": "Sinal: rompimento de range",
  "strategy:liquidity_sweep": "Sinal: varredura de liquidez",
  "strategy:funding_extreme": "Sinal: funding extremo",
  "strategy:capitulation_reversal": "Sinal: capitulação",
  "strategy:volatility_squeeze": "Sinal: compressão",
  "strategy:sr_candle": "Sinal: vela em suporte/resistência",
  "strategy:turtle_breakout": "Sinal: rompimento das Tartarugas",
};
