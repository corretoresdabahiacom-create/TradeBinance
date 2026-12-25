import { apiRequest } from "./api";
import { BINANCE_REST, klinesToCandles } from "./binance-live";
import type { ChartCandle } from "./chart-overlays";

const STEP: Record<string, number> = { "5m": 300_000, "15m": 900_000, "1h": 3_600_000 };

/**
 * Histórico OFICIAL da Binance (velas fechadas) dos últimos `days` dias, paginando de 1500 em 1500. Tenta direto do
 * navegador; se a Binance não responder aqui, pela ponte do Worker (que só repassa a resposta da Binance).
 */
export async function fetchHistory(symbol: string, interval: "5m" | "15m" | "1h", days: number, signal?: AbortSignal): Promise<{ candles: ChartCandle[]; via: "direct" | "worker" }> {
  const step = STEP[interval];
  const now = Date.now();
  const out: ChartCandle[] = [];
  let via: "direct" | "worker" = "direct";
  let cursor = now - days * 86_400_000;
  for (let guard = 0; guard < 40 && cursor < now; guard++) {
    let raw: unknown;
    try {
      if (via !== "direct") throw new Error("ponte");
      const r = await fetch(`${BINANCE_REST}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=1500&startTime=${cursor}`, { signal });
      if (!r.ok) throw new Error(`Binance HTTP ${r.status}`);
      raw = await r.json();
    } catch (err) {
      if (signal?.aborted) throw err;
      via = "worker";
      raw = await apiRequest<unknown>(`/api/binance/${symbol}/klines`, { signal, params: { interval, limit: 1500, startTime: cursor } });
    }
    const batch = klinesToCandles(raw, Date.now());
    if (batch.length === 0) break;
    for (const c of batch) if (c.closed && (out.length === 0 || c.t > out[out.length - 1].t)) out.push(c);
    const lastT = batch[batch.length - 1].t;
    if (lastT + step <= cursor) break;
    cursor = lastT + step;
    if (batch.length < 1500) break;
  }
  return { candles: out, via };
}
