import { Candle, TechnicalIndicators, SignalAction, TimeFrame, ConfluenceFactors, ScoreClassification, PivotPoints } from '../types/signal';

/**
 * Calculates RSI (Relative Strength Index)
 */
export function calculateRSI(candles: Candle[], period: number = 14): number {
  if (candles.length <= period) return 50;
  let gains = 0;
  let losses = 0;

  for (let i = candles.length - period; i < candles.length; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }

  const avgGain = gains / period;
  const avgLoss = losses / period;

  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return Math.round(100 - (100 / (1 + rs)));
}

/**
 * Calculates Simple Moving Average
 */
export function calculateSMA(candles: Candle[], period: number): number {
  if (candles.length < period) return candles[candles.length - 1]?.close || 0;
  const slice = candles.slice(-period);
  const sum = slice.reduce((acc, c) => acc + c.close, 0);
  return Number((sum / period).toFixed(5));
}

/**
 * Calculates Exponential Moving Average
 */
export function calculateEMA(candles: Candle[], period: number): number {
  if (candles.length === 0) return 0;
  const k = 2 / (period + 1);
  let ema = candles[0].close;

  for (let i = 1; i < candles.length; i++) {
    ema = (candles[i].close * k) + (ema * (1 - k));
  }

  return Number(ema.toFixed(5));
}

/**
 * Calculates ATR (Average True Range)
 */
export function calculateATR(candles: Candle[], period: number = 14): number {
  if (candles.length <= 1) return 0.0010;
  const slice = candles.slice(-period);
  let trSum = 0;

  for (let i = 1; i < slice.length; i++) {
    const highLow = slice[i].high - slice[i].low;
    const highPrevClose = Math.abs(slice[i].high - slice[i - 1].close);
    const lowPrevClose = Math.abs(slice[i].low - slice[i - 1].close);
    const trueRange = Math.max(highLow, highPrevClose, lowPrevClose);
    trSum += trueRange;
  }

  return Number((trSum / Math.max(1, slice.length - 1)).toFixed(5));
}

/**
 * Calculates Bollinger Bands (20 periods, 2 std dev)
 */
export function calculateBollingerBands(candles: Candle[], period: number = 20, stdDevMult: number = 2) {
  const middle = calculateSMA(candles, period);
  if (candles.length < period) {
    return { upper: middle * 1.002, middle, lower: middle * 0.998 };
  }

  const slice = candles.slice(-period);
  const variance = slice.reduce((acc, c) => acc + Math.pow(c.close - middle, 2), 0) / period;
  const stdDev = Math.sqrt(variance);

  return {
    upper: Number((middle + (stdDevMult * stdDev)).toFixed(5)),
    middle: Number(middle.toFixed(5)),
    lower: Number((middle - (stdDevMult * stdDev)).toFixed(5)),
  };
}

/**
 * Calculates Relative Volume (RVOL)
 */
export function calculateRVOL(candles: Candle[], period: number = 20): number {
  if (candles.length < period) return 1.0;
  const slice = candles.slice(-period);
  const avgVol = slice.reduce((acc, c) => acc + c.volume, 0) / period;
  const lastVol = candles[candles.length - 1]?.volume || avgVol;
  return Number((lastVol / Math.max(1, avgVol)).toFixed(2));
}

/**
 * Calculates Pivot Points (Floor Pivots: Pivot, S1, S2, R1, R2)
 */
export function calculatePivotPoints(candles: Candle[]): PivotPoints {
  const last = candles[candles.length - 1] || { high: 1, low: 1, close: 1 };
  const pivot = (last.high + last.low + last.close) / 3;
  const r1 = (2 * pivot) - last.low;
  const s1 = (2 * pivot) - last.high;
  const r2 = pivot + (last.high - last.low);
  const s2 = pivot - (last.high - last.low);

  return {
    pivot: Number(pivot.toFixed(5)),
    s1: Number(s1.toFixed(5)),
    s2: Number(s2.toFixed(5)),
    r1: Number(r1.toFixed(5)),
    r2: Number(r2.toFixed(5)),
  };
}

/**
 * Calculates MACD (12, 26, 9)
 */
export function calculateMACD(candles: Candle[]) {
  if (candles.length < 26) {
    return { macdLine: 0, signalLine: 0, histogram: 0 };
  }

  const k12 = 2 / (12 + 1);
  const k26 = 2 / (26 + 1);
  const k9 = 2 / (9 + 1);

  let ema12 = candles[0].close;
  let ema26 = candles[0].close;
  const macdSeries: number[] = [];

  for (let i = 0; i < candles.length; i++) {
    ema12 = (candles[i].close * k12) + (ema12 * (1 - k12));
    ema26 = (candles[i].close * k26) + (ema26 * (1 - k26));
    macdSeries.push(ema12 - ema26);
  }

  let signalEma = macdSeries[0];
  for (let i = 1; i < macdSeries.length; i++) {
    signalEma = (macdSeries[i] * k9) + (signalEma * (1 - k9));
  }

  const macdLine = macdSeries[macdSeries.length - 1];
  const signalLine = signalEma;
  const histogram = macdLine - signalLine;

  return {
    macdLine: Number(macdLine.toFixed(6)),
    signalLine: Number(signalLine.toFixed(6)),
    histogram: Number(histogram.toFixed(6)),
  };
}

/**
 * Detects key Support & Resistance levels
 */
export function detectSupportResistance(candles: Candle[]) {
  if (candles.length < 10) {
    const last = candles[candles.length - 1]?.close || 1;
    return { support: Number((last * 0.995).toFixed(5)), resistance: Number((last * 1.005).toFixed(5)) };
  }

  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);

  const resistance = Math.max(...highs.slice(-20));
  const support = Math.min(...lows.slice(-20));

  return {
    support: Number(support.toFixed(5)),
    resistance: Number(resistance.toFixed(5)),
  };
}

/**
 * Detects Candlestick Patterns
 */
export function detectCandlePattern(candles: Candle[]): string {
  if (candles.length < 3) return 'Padrão Neutro';
  const c1 = candles[candles.length - 1];
  const c2 = candles[candles.length - 2];

  const c1Body = Math.abs(c1.close - c1.open);
  const c1Range = c1.high - c1.low;
  const isC1Bullish = c1.close > c1.open;
  const isC2Bearish = c2.close < c2.open;

  if (!isC2Bearish && isC1Bullish && c1.open < c2.close && c1.close > c2.open) {
    return 'Engolfo de Alta (Bullish Engulfing)';
  }

  if (isC2Bearish && !isC1Bullish && c1.open > c2.close && c1.close < c2.open) {
    return 'Engolfo de Baixa (Bearish Engulfing)';
  }

  const lowerWick = isC1Bullish ? (c1.open - c1.low) : (c1.close - c1.low);
  const upperWick = isC1Bullish ? (c1.high - c1.close) : (c1.high - c1.open);

  if (lowerWick > (c1Body * 2) && upperWick < (c1Body * 0.5)) {
    return 'Martelo Reversor (Hammer)';
  }

  if (upperWick > (c1Body * 2) && lowerWick < (c1Body * 0.5)) {
    return 'Estrela Cadente (Shooting Star)';
  }

  if (c1Body < (c1Range * 0.1) && c1Range > 0) {
    return 'Doji de Indecisão';
  }

  return 'Tendência de Continuidade';
}

/**
 * Evaluates indicators based on TimeFrame requirements:
 * M15: EMA9, EMA21, EMA50, RSI(14), MACD(12,26,9), ATR(14)
 * M30: + Bollinger Bands(20,2), Relative Volume (RVOL)
 * H1: + Pivot Points (S1/S2/R1/R2) and structural Support/Resistance
 */
export function computeIndicators(candles: Candle[], timeframe: TimeFrame = 'M15'): TechnicalIndicators {
  const rsi = calculateRSI(candles, 14);
  const macd = calculateMACD(candles);
  const ema9 = calculateEMA(candles, 9);
  const ema21 = calculateEMA(candles, 21);
  const ema50 = calculateEMA(candles, 50);
  const atr14 = calculateATR(candles, 14);

  const bollinger = calculateBollingerBands(candles, 20, 2);
  const rvol = timeframe !== 'M15' ? calculateRVOL(candles, 20) : undefined;
  const pivotPoints = timeframe === 'H1' ? calculatePivotPoints(candles) : undefined;

  const sma20 = calculateSMA(candles, 20);
  const sma200 = calculateSMA(candles, 200);
  const { support, resistance } = detectSupportResistance(candles);
  const patternName = detectCandlePattern(candles);

  const lastPrice = candles[candles.length - 1]?.close || sma20;
  let trend: 'UPTREND' | 'DOWNTREND' | 'SIDEWAYS' = 'SIDEWAYS';
  if (ema9 > ema21 && ema21 > ema50) trend = 'UPTREND';
  else if (ema9 < ema21 && ema21 < ema50) trend = 'DOWNTREND';

  return {
    rsi,
    macd,
    bollinger,
    ema9,
    ema21,
    ema50,
    atr14,
    rvol,
    pivotPoints,
    sma20,
    sma200,
    support,
    resistance,
    patternName,
    trend,
  };
}

/**
 * Calculates Confluence Score according to the simplified 3-factor specification formula:
 * Score = (Tendência × 0.45) + (RSI_filtro × 0.30) + (Filtro_HTF × 0.25)
 *
 * Factor definitions:
 * - TENDÊNCIA (0.45): EMA9 > EMA21 > EMA50 no timeframe de entrada
 * - RSI_FILTRO (0.30): RSI(14) entre 40 e 70
 * - FILTRO_HTF (0.25): EMA20 > EMA50 no timeframe H4 ("Permissivo H4 EMA20>50")
 *
 * MACD e Bollinger Bands foram removidos do cálculo do Score, servindo apenas como
 * indicadores visuais no gráfico.
 */
export function calculateConfluenceScore(
  indicators: TechnicalIndicators,
  _timeframe: TimeFrame,
  _currentPrice: number,
  _action: SignalAction = 'COMPRA',
  htfParam?: Candle[] | boolean
): {
  score: number;
  classification: ScoreClassification;
  factors: ConfluenceFactors;
  reasoning: string;
} {
  const { ema9, ema21, ema50, rsi } = indicators;

  // 1. TENDÊNCIA (0.45): EMA9 > EMA21 > EMA50 no timeframe de entrada
  const tendenciaConfirmed = ema9 > ema21 && ema21 > ema50;

  // 2. RSI_FILTRO (0.30): RSI(14) entre 40 e 70
  const rsiConfirmed = rsi >= 40 && rsi <= 70;

  // 3. FILTRO_HTF (0.25): EMA20 > EMA50 no H4
  let filtroHtfConfirmed = false;
  if (typeof htfParam === 'boolean') {
    filtroHtfConfirmed = htfParam;
  } else if (Array.isArray(htfParam) && htfParam.length >= 50) {
    const ema20Htf = calculateEMA(htfParam, 20);
    const ema50Htf = calculateEMA(htfParam, 50);
    filtroHtfConfirmed = ema20Htf > ema50Htf;
  } else {
    // Fallback se klines do H4 não foram passados diretamente: avalia alinhamento de médias maiores do timeframe
    filtroHtfConfirmed = indicators.sma20 > indicators.sma200 || (ema9 > ema50);
  }

  const weightedSum =
    (tendenciaConfirmed ? 0.45 : 0) +
    (rsiConfirmed ? 0.30 : 0) +
    (filtroHtfConfirmed ? 0.25 : 0);

  const score = Math.round(weightedSum * 100);

  let classification: ScoreClassification = 'Baixa Confluência — sinal não gerado';
  if (score >= 80) {
    classification = 'Alta Confluência';
  } else if (score >= 50) {
    classification = 'Confluência Moderada';
  }

  const confirmedList: string[] = [];
  if (tendenciaConfirmed) confirmedList.push('Tendência Entry EMA9>21>50');
  if (rsiConfirmed) confirmedList.push(`Filtro RSI (${rsi})`);
  if (filtroHtfConfirmed) confirmedList.push('Filtro HTF H4 (EMA20>50)');

  const reasoning = `Score de Confluência ${score}/100 [${classification}]: ${
    confirmedList.length > 0 ? confirmedList.join(' • ') : 'Nenhum fator de compra confirmado.'
  }`;

  return {
    score,
    classification,
    factors: {
      tendencia: tendenciaConfirmed,
      rsiFiltro: rsiConfirmed,
      filtroHtf: filtroHtfConfirmed,
    },
    reasoning,
  };
}
