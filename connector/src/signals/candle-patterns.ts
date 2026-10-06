import type { Candle, Direction } from "./types";

/**
 * Padrões clássicos de candlestick, com regras DETERMINÍSTICAS e
 * documentadas (sem "parece um martelo"): quem lê o código sabe
 * exatamente quando cada padrão é marcado.
 *
 * Só usa o último candle FECHADO e os anteriores — nunca o candle em
 * formação. A direção de cada padrão é a leitura tradicional; se ela
 * funciona ou não neste mercado é a MEMÓRIA DE PADRÕES quem mede, com
 * dados reais (src/patterns). Padrões neutros (doji, inside bar) são
 * registrados nas duas direções e a memória descobre qual, se alguma,
 * tem histórico.
 *
 * Filtro de ruído: o candle principal precisa ter amplitude de pelo
 * menos 30% do ATR — um "martelo" de amplitude microscópica não é
 * informação.
 */

export type CandlePatternId =
  | "morning_star"
  | "evening_star"
  | "three_white_soldiers"
  | "three_black_crows"
  | "bullish_engulfing"
  | "bearish_engulfing"
  | "outside_bar"
  | "hammer"
  | "shooting_star"
  | "marubozu_bull"
  | "marubozu_bear"
  | "doji"
  | "inside_bar";

export const PATTERN_LABELS: Record<CandlePatternId, string> = {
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
};

export interface PatternMatch {
  pattern: CandlePatternId;
  direction: Direction;
  /** Quantos candles formam o padrão (1, 2 ou 3) — define a região do stop. */
  span: 1 | 2 | 3;
}

const body = (c: Candle) => Math.abs(c.close - c.open);
const range = (c: Candle) => c.high - c.low;
const upperWick = (c: Candle) => c.high - Math.max(c.open, c.close);
const lowerWick = (c: Candle) => Math.min(c.open, c.close) - c.low;
const bullish = (c: Candle) => c.close > c.open;
const bearish = (c: Candle) => c.close < c.open;

export const MIN_RANGE_ATR = 0.3;

/**
 * Detecta os padrões que terminam no ÚLTIMO candle de `candles`.
 * Para cada direção devolve no máximo UM padrão — o mais específico
 * (3 candles > 2 candles > 1 candle) —, para não contar a mesma vela
 * duas vezes na estatística.
 */
export function detectCandlePatterns(candles: Candle[], atr: number): PatternMatch[] {
  const n = candles.length;
  if (n < 3 || !(atr > 0)) return [];
  const c0 = candles[n - 1];
  const c1 = candles[n - 2];
  const c2 = candles[n - 3];
  const r0 = range(c0);
  if (!(r0 > 0) || r0 < MIN_RANGE_ATR * atr) return [];

  const found: PatternMatch[] = [];
  const add = (pattern: CandlePatternId, direction: Direction, span: 1 | 2 | 3) => found.push({ pattern, direction, span });

  // ── 3 candles ────────────────────────────────────────────────────────
  const r2 = range(c2);
  const r1 = range(c1);
  if (r2 > 0 && r1 > 0) {
    const mid2 = (c2.open + c2.close) / 2;
    const bigFirst = body(c2) >= 0.6 * r2;
    const smallMiddle = body(c1) <= 0.5 * body(c2) && body(c1) <= 0.4 * r1;
    if (bearish(c2) && bigFirst && smallMiddle && bullish(c0) && c0.close > mid2) add("morning_star", "LONG", 3);
    if (bullish(c2) && bigFirst && smallMiddle && bearish(c0) && c0.close < mid2) add("evening_star", "SHORT", 3);

    const solid = (c: Candle) => body(c) >= 0.5 * range(c) && range(c) > 0;
    if (
      [c2, c1, c0].every(bullish) &&
      [c2, c1, c0].every(solid) &&
      c1.close > c2.close &&
      c0.close > c1.close &&
      c1.open >= c2.open &&
      c1.open <= c2.close &&
      c0.open >= c1.open &&
      c0.open <= c1.close
    ) {
      add("three_white_soldiers", "LONG", 3);
    }
    if (
      [c2, c1, c0].every(bearish) &&
      [c2, c1, c0].every(solid) &&
      c1.close < c2.close &&
      c0.close < c1.close &&
      c1.open <= c2.open &&
      c1.open >= c2.close &&
      c0.open <= c1.open &&
      c0.open >= c1.close
    ) {
      add("three_black_crows", "SHORT", 3);
    }
  }

  // ── 2 candles ────────────────────────────────────────────────────────
  if (bearish(c1) && bullish(c0) && c0.open <= c1.close && c0.close >= c1.open && body(c0) > body(c1)) {
    add("bullish_engulfing", "LONG", 2);
  }
  if (bullish(c1) && bearish(c0) && c0.open >= c1.close && c0.close <= c1.open && body(c0) > body(c1)) {
    add("bearish_engulfing", "SHORT", 2);
  }
  if (c0.high > c1.high && c0.low < c1.low) {
    // Outside bar sem ser engolfo: direção pelo fechamento (terço superior/inferior).
    const pos = (c0.close - c0.low) / r0;
    if (pos >= 2 / 3) add("outside_bar", "LONG", 2);
    else if (pos <= 1 / 3) add("outside_bar", "SHORT", 2);
  }
  if (c0.high < c1.high && c0.low > c1.low) {
    add("inside_bar", "LONG", 2);
    add("inside_bar", "SHORT", 2);
  }

  // ── 1 candle ─────────────────────────────────────────────────────────
  const b0 = body(c0);
  if (b0 <= 0.1 * r0) {
    add("doji", "LONG", 1);
    add("doji", "SHORT", 1);
  } else {
    if (lowerWick(c0) >= 2 * b0 && upperWick(c0) <= 0.15 * r0) add("hammer", "LONG", 1);
    if (upperWick(c0) >= 2 * b0 && lowerWick(c0) <= 0.15 * r0) add("shooting_star", "SHORT", 1);
    if (b0 >= 0.9 * r0) add(bullish(c0) ? "marubozu_bull" : "marubozu_bear", bullish(c0) ? "LONG" : "SHORT", 1);
  }

  // Um padrão por direção: o de maior span; empate → o primeiro detectado (ordem acima).
  const best = new Map<Direction, PatternMatch>();
  for (const m of found) {
    const cur = best.get(m.direction);
    if (!cur || m.span > cur.span) best.set(m.direction, m);
  }
  return [...best.values()];
}
