export type TimeFrame = '15m' | '30m' | '1h' | 'M15' | 'M30' | 'H1';

export type MarketType = 'BINANCE_SPOT';

export type SignalAction = 'COMPRA';

export type SignalStatus = 'Aguardando' | 'Em Andamento' | 'TP Atingido' | 'SL Atingido';

export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  timeLabel: string;
}

export interface PivotPoints {
  pivot: number;
  s1: number;
  s2: number;
  r1: number;
  r2: number;
}

export interface TechnicalIndicators {
  rsi: number;
  macd: {
    macdLine: number;
    signalLine: number;
    histogram: number;
  };
  bollinger: {
    upper: number;
    middle: number;
    lower: number;
  };
  ema9: number;
  ema21: number;
  ema50: number;
  atr14: number;
  rvol?: number;
  pivotPoints?: PivotPoints;
  sma20: number;
  sma200: number;
  support: number;
  resistance: number;
  patternName?: string;
  trend: 'UPTREND' | 'DOWNTREND' | 'SIDEWAYS';
}

export interface ConfluenceFactors {
  tendencia: boolean; // EMA9 > EMA21 > EMA50 no timeframe de entrada (0.45)
  rsiFiltro: boolean; // RSI 40-70 (0.30)
  filtroHtf: boolean; // H4 EMA20 > EMA50 (0.25)
}

export type ScoreClassification = 'Alta Confluência' | 'Confluência Moderada' | 'Baixa Confluência — sinal não gerado';

export interface Signal {
  id: string;
  pair: string;              // e.g. "BTC/USDT"
  binanceSymbol: string;     // e.g. "BTCUSDT"
  timeframe: TimeFrame;
  marketType?: MarketType;
  action: SignalAction;      // 'COMPRA'
  entryPrice: number;
  stopLoss: number;          // entryPrice - 1.5 * ATR(14)
  takeProfit: number;        // entryPrice + 2 * ATR(14), ensuring min R:R 1:1.5
  confluenceScore: number;   // 0 - 100
  scoreClassification: ScoreClassification;
  factors?: ConfluenceFactors;
  status: SignalStatus;      // 'Aguardando' | 'Em Andamento' | 'TP Atingido' | 'SL Atingido'
  entryTime: string;         // e.g. "14:30:00"
  targetTime?: string;
  closePrice?: number;
  exitPrice?: number;
  resultR?: number;          // Multiple R: e.g. +1.33R or -1.00R
  indicatorsConfirmed: string[];
  reasoning: string;
  createdTimestamp: number;
  entryTimestamp?: number;
  expiresTimestamp?: number;
  userNotes?: string;        // Manual annotation / journal notes
}

export interface NotificationSettings {
  minConfluenceScore: number; // e.g. 80
  allowedPairs: string[];      // e.g. ["BTC/USDT", "ETH/USDT"]
}

export interface RiskStrategySettings {
  selectedPairs: string[];
  profitTargetAmount: number;
  profitTargetType: 'USDT' | '%';
  profitTargetPeriod: 'Dia' | 'Semana';
  bankrollUsdt: number;
  riskPerTradePercent: number;
  circuitBreakerConsecutiveLosses: number;
  circuitBreakerPauseHours: number;
  dailyStopLossPercent: number;
  profitLockPercent: number;
}

export interface CurrencyPair {
  id: string;
  symbol: string;           // "BTC/USDT"
  binanceSymbol: string;    // "BTCUSDT"
  baseCurrency: string;     // "BTC"
  quoteCurrency: string;    // "USDT"
  currentPrice: number;
  change24h: number;
  high24h?: number;
  low24h?: number;
  volume24h?: number;
}

export interface UserPlan {
  name: 'Free' | 'Pro' | 'VIP AI';
  minScoreFilter: number;
  allowedTimeframes: TimeFrame[];
  pushNotificationsEnabled: boolean;
  soundAlertsEnabled: boolean;
}

export interface UserAuth {
  isLoggedIn: boolean;
  email: string;
  name: string;
  plan: UserPlan;
}

export interface HistoricalStat {
  pair: string;
  totalSignals: number;
  wins: number;
  losses: number;
  winRate: number; // percentage
  profitFactor: number;
  maxDrawdown: number;
  maxConsecutiveLosses: number;
  averageR: number;
  expectancyR: number;
}
