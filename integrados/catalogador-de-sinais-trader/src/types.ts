export interface Signal {
  id: string;
  pair: string;
  time: string;
  timestamp: number;
  direction: "CALL" | "PUT";
  timeframe: "M1" | "M5" | "M15";
  market: "REAL" | "OTC" | "DIGITAL" | "BINARIO";
  assertiveness: number;
  rsi: number;
  adx: number;
  reasons: string[];
  iqFormatFull: string;
  iqFormatShort: string;
  status: "UPCOMING" | "ACTIVE" | "WIN_1" | "WIN_G1" | "WIN_G2" | "LOSS";
  entryWindowSeconds: number;
  aiInsight?: {
    summary: string;
    macroSentiment: string;
    caution: string;
  };
}

export interface Candle {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  ema9: number;
  ema21: number;
  rsi: number;
}

export interface HistoricStats {
  totalCataloged: number;
  overallWinRate: number;
  directWins: number;
  gale1Wins: number;
  gale2Wins: number;
  losses: number;
  hourlyPerformance: { hour: string; winRate: number; signals: number }[];
  pairPerformance: { pair: string; winRate: number; wins: number; loss: number }[];
}

export interface UserProfile {
  email: string;
  name: string;
  vipPlan: "FREE" | "PRO" | "INSTITUTIONAL";
  token?: string;
  isLoggedIn: boolean;
}

export interface NotificationToast {
  id: string;
  title: string;
  message: string;
  type: "SIGNAL_ALERT" | "WIN" | "INFO" | "WARNING";
  time: string;
}
