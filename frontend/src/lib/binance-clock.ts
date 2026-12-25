import { BINANCE_REST } from "./binance-live";

/**
 * Relógio da Binance no navegador: diferença (ms) entre a hora da Binance e a deste aparelho, medida com GET
 * /fapi/v1/time (meio do caminho da ida e volta). A contagem regressiva usa esse relógio, o mesmo do robô.
 * Sem resposta da Binance: 0 (relógio do aparelho) — a decisão de verdade é sempre a do robô, no relógio da Binance.
 */
let offsetMs = 0;
let measuredAt = 0;
let inflight: Promise<number> | null = null;

export function binanceOffset(): number {
  return offsetMs;
}

export function binanceNow(): number {
  return Date.now() + offsetMs;
}

export function syncBinanceClock(): Promise<number> {
  if (Date.now() - measuredAt < 10 * 60_000) return Promise.resolve(offsetMs);
  if (inflight) return inflight;
  const t0 = Date.now();
  inflight = fetch(`${BINANCE_REST}/fapi/v1/time`, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((b: { serverTime?: unknown } | null) => {
      const t1 = Date.now();
      if (b && typeof b.serverTime === "number" && t1 - t0 < 3_000) {
        offsetMs = b.serverTime - Math.round((t0 + t1) / 2);
        measuredAt = t1;
      }
      return offsetMs;
    })
    .catch(() => offsetMs)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Fim da vela em andamento (= abertura da próxima), em ms. */
export function nextCandleBoundary(nowMs: number, intervalMs: number): number {
  return Math.floor(nowMs / intervalMs) * intervalMs + intervalMs;
}

/** "04:59.873" (minutos:segundos.milésimos); acima de 1 h, "1:02:03.456". */
export function fmtCountdown(ms: number): string {
  const v = Math.max(0, Math.floor(ms));
  const h = Math.floor(v / 3_600_000);
  const m = Math.floor((v % 3_600_000) / 60_000);
  const s = Math.floor((v % 60_000) / 1000);
  const milli = v % 1000;
  const mmss = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(milli).padStart(3, "0")}`;
  return h > 0 ? `${h}:${mmss}` : mmss;
}
