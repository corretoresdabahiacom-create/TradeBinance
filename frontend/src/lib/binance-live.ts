import type { ChartCandle } from "./chart-overlays";

/**
 * Dados de mercado AO VIVO direto da Binance USDⓈ-M Futures (endpoints PÚBLICOS, sem chave):
 *  - histórico: REST /fapi/v1/klines;
 *  - tempo real: WebSocket <symbol>@kline_<interval> (a Binance envia a vela em formação várias vezes por segundo).
 * Nada aqui envia ordem nem usa chave de API.
 */
export const BINANCE_REST = "https://fapi.binance.com";
export const BINANCE_WS = "wss://fstream.binance.com/ws";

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
