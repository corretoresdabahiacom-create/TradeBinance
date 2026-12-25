import type { ChartCandle } from "./chart-overlays";

/**
 * Dados de mercado AO VIVO direto da Binance USDⓈ-M Futures (endpoints PÚBLICOS, sem chave):
 *  - histórico: REST /fapi/v1/klines;
 *  - tempo real: WebSocket <symbol>@kline_<interval> (a Binance envia a vela em formação várias vezes por segundo).
 * Nada aqui envia ordem nem usa chave de API.
 */
export const BINANCE_REST = "https://fapi.binance.com";
/** Desde 23/04/2026 a Binance separa as rotas: velas e negócios só saem por /market, livro de ofertas por /public. A URL antiga conecta e fica muda. */
export const marketStreamUrls = (symbol: string, interval: string): string[] => {
  const s = symbol.toLowerCase();
  return [`wss://fstream.binance.com/market/stream?streams=${s}@kline_${interval}/${s}@aggTrade`, `wss://fstream.binance.com/market/ws/${s}@kline_${interval}`];
};
export const bookStreamUrl = (symbol: string): string => `wss://fstream.binance.com/public/ws/${symbol.toLowerCase()}@bookTicker`;

/** Linha do REST de klines: [openTime, open, high, low, close, volume, closeTime, ...]. */
export function klinesToCandles(rows: unknown, nowMs: number): ChartCandle[] {
  if (!Array.isArray(rows)) return [];
  const out: ChartCandle[] = [];
  for (const r of rows) {
    if (!Array.isArray(r) || r.length < 7) continue;
    const [t, o, h, l, c, v, ct] = [Number(r[0]), Number(r[1]), Number(r[2]), Number(r[3]), Number(r[4]), Number(r[5]), Number(r[6])];
    if (![t, o, h, l, c, v, ct].every(Number.isFinite) || h < l) continue;
    out.push({ t, o, h, l, c, v, closed: ct < nowMs });
  }
  return out;
}

/** Mensagem do WebSocket de kline → vela, ou null se não for uma kline válida. */
export function parseKlineMessage(raw: string): ChartCandle | null {
  try {
    const m = JSON.parse(raw) as { e?: string; k?: Record<string, unknown> };
    const k = m.k;
    if (m.e !== "kline" || !k) return null;
    const c: ChartCandle = { t: Number(k.t), o: Number(k.o), h: Number(k.h), l: Number(k.l), c: Number(k.c), v: Number(k.v), closed: k.x === true };
    return [c.t, c.o, c.h, c.l, c.c, c.v].every(Number.isFinite) && c.h >= c.l ? c : null;
  } catch {
    return null;
  }
}

/** Aplica uma atualização ao vivo: substitui a vela do mesmo horário ou acrescenta a nova (mantendo no máximo `max`). */
export function applyLiveCandle(list: ChartCandle[], c: ChartCandle, max: number): ChartCandle[] {
  if (list.length === 0) return [c];
  const last = list[list.length - 1];
  if (c.t === last.t) return [...list.slice(0, -1), c];
  if (c.t > last.t) {
    const prev = last.closed ? last : { ...last, closed: true };
    return [...list.slice(0, -1), prev, c].slice(-max);
  }
  // Atualização atrasada de uma vela anterior: corrige se ela estiver na lista.
  const i = list.findIndex((x) => x.t === c.t);
  if (i < 0) return list;
  const copy = list.slice();
  copy[i] = c;
  return copy;
}

/** Negócio agregado (aggTrade) da Binance: chega a CADA negócio, sem intervalo fixo. */
export interface LiveTrade {
  price: number;
  qty: number;
  /** Hora do negócio na Binance (ms). */
  time: number;
}

/** Melhor compra/venda do livro (bookTicker): atualiza em tempo real a cada mudança. */
export interface BookTop {
  bid: number;
  ask: number;
}

export type StreamEvent =
  | { kind: "kline"; candle: ChartCandle; eventTime: number }
  | { kind: "trade"; trade: LiveTrade; eventTime: number }
  | { kind: "book"; book: BookTop; eventTime: number };

/** Lê uma mensagem do WebSocket (formato simples `/ws/...` ou combinado `/stream?streams=...`). */
export function parseStreamMessage(raw: string): StreamEvent | null {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  const d = (typeof m.data === "object" && m.data !== null ? m.data : m) as Record<string, unknown>;
  const eventTime = Number(d.E);
  if (d.e === "kline") {
    const c = parseKlineMessage(JSON.stringify(d));
    return c ? { kind: "kline", candle: c, eventTime: Number.isFinite(eventTime) ? eventTime : 0 } : null;
  }
  if (d.e === "bookTicker") {
    const book = { bid: Number(d.b), ask: Number(d.a) };
    if (!(book.bid > 0) || !(book.ask >= book.bid)) return null;
    return { kind: "book", book, eventTime: Number.isFinite(eventTime) ? eventTime : Number(d.T) || 0 };
  }
  if (d.e === "aggTrade") {
    const trade = { price: Number(d.p), qty: Number(d.q), time: Number(d.T) };
    if (!(trade.price > 0) || !(trade.qty >= 0) || !Number.isFinite(trade.time)) return null;
    return { kind: "trade", trade, eventTime: Number.isFinite(eventTime) ? eventTime : trade.time };
  }
  return null;
}

/**
 * Aplica um negócio à vela do seu horário: fechamento = preço do negócio, máxima/mínima e volume ajustados. Se o negócio
 * abre um horário novo, começa a vela nova com ele. A próxima mensagem de kline da Binance confirma/corrige os valores.
 */
export function applyTrade(list: ChartCandle[], t: LiveTrade, intervalMs: number, max: number): ChartCandle[] {
  if (list.length === 0) return list; // sem histórico ainda: espera as velas oficiais
  const last = list[list.length - 1];
  const start = Math.floor(t.time / intervalMs) * intervalMs;
  if (start === last.t) {
    const upd: ChartCandle = { ...last, c: t.price, h: Math.max(last.h, t.price), l: Math.min(last.l, t.price), v: last.v + t.qty };
    return [...list.slice(0, -1), upd];
  }
  if (start > last.t) {
    const fresh: ChartCandle = { t: start, o: t.price, h: t.price, l: t.price, c: t.price, v: t.qty, closed: false };
    return [...list.slice(0, -1), { ...last, closed: true }, fresh].slice(-max);
  }
  return list; // negócio atrasado de uma vela já fechada: a kline oficial já cobre
}
