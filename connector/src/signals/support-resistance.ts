import { detectCandlePatterns, MIN_RANGE_ATR, PATTERN_LABELS } from "./candle-patterns";
import type { Candle } from "./types";

export interface PriceLevel {
  price: number;
  /** Quantos topos/fundos confirmados caíram nesta região. */
  touches: number;
}

const FRACTAL = 3;

/**
 * Suportes e resistências: topos e fundos com 3 velas menores de cada lado, agrupados quando distam até 0,5 ATR.
 * Só vale região tocada 2 vezes ou mais. Causal: um topo só existe depois das 3 velas seguintes.
 */
export function priceLevels(candles: Candle[], atr: number): PriceLevel[] {
  if (!(atr > 0)) return [];
  const pts: number[] = [];
  for (let i = FRACTAL; i < candles.length - FRACTAL; i++) {
    // Empate (duas velas no mesmo fundo, comum em par de tick grande) conta uma vez: estrito só contra o passado.
    let top = true;
    let bottom = true;
    for (let d = 1; d <= FRACTAL; d++) {
      if (candles[i].high <= candles[i - d].high || candles[i].high < candles[i + d].high) top = false;
      if (candles[i].low >= candles[i - d].low || candles[i].low > candles[i + d].low) bottom = false;
    }
    if (top) pts.push(candles[i].high);
    if (bottom) pts.push(candles[i].low);
  }
  pts.sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const p of pts) {
    const g = groups[groups.length - 1];
    // Compara com o INÍCIO do grupo: comparar com o último encadearia pontos próximos numa faixa sem fim.
    if (g && p - g[0] <= 0.5 * atr) g.push(p);
    else groups.push([p]);
  }
  return groups.filter((g) => g.length >= 2).map((g) => ({ price: g.reduce((a, b) => a + b, 0) / g.length, touches: g.length }));
}

const NEUTRAL = new Set(["doji", "inside_bar"]);
const body = (c: Candle) => Math.abs(c.close - c.open);

/**
 * Nome da vela de REVERSÃO conforme o lugar onde ela apareceu: a mesma forma é martelo no suporte e enforcado na
 * resistência; estrela cadente na resistência e martelo invertido no suporte. null = nenhuma reversão reconhecida.
 */
export function reversalAt(place: "support" | "resistance", candles: Candle[], atr: number): string | null {
  const c0 = candles[candles.length - 1];
  const c1 = candles[candles.length - 2];
  if (!c0 || !c1 || !(atr > 0)) return null;
  const range = c0.high - c0.low;
  if (range < MIN_RANGE_ATR * atr) return null;
  const up = place === "support";
  const direct = detectCandlePatterns(candles, atr).find((m) => m.direction === (up ? "LONG" : "SHORT") && !NEUTRAL.has(m.pattern));
  // Outside bar é o nome mais genérico: se a vela também é martelo ou estrela, vale o nome específico.
  if (direct && direct.pattern !== "outside_bar") return PATTERN_LABELS[direct.pattern];
  // A forma é conferida aqui porque o detector devolve um padrão por direção: um inside bar esconderia o martelo.
  const upper = c0.high - Math.max(c0.open, c0.close);
  const lower = Math.min(c0.open, c0.close) - c0.low;
  if (body(c0) > 0.1 * range) {
    if (lower >= 2 * body(c0) && upper <= 0.15 * range) return up ? "Martelo" : "Enforcado";
    if (upper >= 2 * body(c0) && lower <= 0.15 * range) return up ? "Martelo invertido" : "Estrela cadente";
  }
  if (direct) return PATTERN_LABELS[direct.pattern];

  const against = up ? c1.close < c1.open : c1.close > c1.open;
  const turned = up ? c0.close > c0.open : c0.close < c0.open;
  if (!against || !turned || body(c1) < 0.5 * (c1.high - c1.low)) return null;
  const mid = (c1.open + c1.close) / 2;
  if (up ? c0.open <= c1.close && c0.close > mid : c0.open >= c1.close && c0.close < mid) return up ? "Linha de perfuração" : "Nuvem negra";
  const inside = Math.max(c0.open, c0.close) <= Math.max(c1.open, c1.close) && Math.min(c0.open, c0.close) >= Math.min(c1.open, c1.close);
  if (inside && body(c0) <= 0.5 * body(c1)) return up ? "Harami de alta" : "Harami de baixa";
  return null;
}
