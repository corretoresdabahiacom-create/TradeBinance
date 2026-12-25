/**
 * Formatação única do painel, em português do Brasil. Antes os preços
 * saíam em formato americano ("62,316.50"), as datas no idioma do
 * navegador e o delta com 15 casas decimais ("12.496999999999993").
 */

const nf = (min: number, max: number) => new Intl.NumberFormat("pt-BR", { minimumFractionDigits: min, maximumFractionDigits: max });
const cache = new Map<string, Intl.NumberFormat>();

export function fmtNum(v: number | null | undefined, digits = 2, minDigits = digits): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  if (v === Infinity) return "∞";
  if (v === -Infinity) return "−∞";
  const key = `${minDigits}-${digits}`;
  let f = cache.get(key);
  if (!f) cache.set(key, (f = nf(minDigits, digits)));
  return f.format(v);
}

/** Preço com 2 casas fixas e separador de milhar: 65.123,40 */
export const fmtPrice = (v: number | null | undefined) => fmtNum(v, 2, 2);

/** Preço de qualquer par, com casas conforme o tamanho: 65.123,4 · 2,1534 · 0,000012 */
export const fmtQuote = (v: number | null | undefined) => fmtNum(v, !v || Math.abs(v) >= 1000 ? 1 : Math.abs(v) >= 1 ? 4 : 8, 0);

/** Volume em BTC, sempre com 3 casas (0,500 / 19,308) — assim os números alinham e não parecem de grandezas diferentes. */
export const fmtVol = (v: number | null | undefined) => fmtNum(v, 3, 3);

export const fmtPct = (v: number | null | undefined, digits = 0) => (v === null || v === undefined ? "—" : `${fmtNum(v, digits, digits)}%`);

/** Com sinal (+/−), para resultados. */
export function fmtSigned(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${fmtNum(Math.abs(v), digits, digits)}`;
}

const dtf = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const tf = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** Data e hora no fuso do aparelho: 06/10 14:32:05 */
export const fmtDateTime = (ts: number | null | undefined) => (ts ? dtf.format(new Date(ts)) : "—");
export const fmtTime = (ts: number | null | undefined) => (ts ? tf.format(new Date(ts)) : "—");

/** "há 12 s", "há 3 min", "há 2 h" */
export function fmtAge(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `há ${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `há ${m} min`;
  return `há ${Math.round(m / 60)} h`;
}

/** Hora da virada do dia do robô (00:00 UTC) no fuso do aparelho. */
export function utcMidnightLocalLabel(): string {
  const d = new Date();
  d.setUTCHours(24, 0, 0, 0);
  return new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(d);
}

export const DIRECTION_LABEL: Record<string, string> = { bullish: "Alta", bearish: "Baixa", neutral: "Neutro" };
export const IMBALANCE_LABEL: Record<string, string> = {
  BUY_IMBALANCE: "Compradores dominam",
  SELL_IMBALANCE: "Vendedores dominam",
  NEUTRAL: "Equilibrado",
};
export const EVENT_LABEL: Record<string, string> = {
  POSSIBLE_BUY_ABSORPTION: "Possível absorção compradora",
  POSSIBLE_SELL_ABSORPTION: "Possível absorção vendedora",
  POSSIBLE_BULLISH_EXHAUSTION: "Possível exaustão da alta",
  POSSIBLE_BEARISH_EXHAUSTION: "Possível exaustão da baixa",
  BOS: "BOS (continuação)",
  CHOCH: "CHOCH (possível virada)",
};
