import { useEffect, useRef, useState } from "react";
import { apiRequest } from "../lib/api";
import { applyLiveCandle, BINANCE_REST, BINANCE_WS, klinesToCandles, parseKlineMessage } from "../lib/binance-live";
import type { ChartCandle } from "../lib/chart-overlays";

/**
 * De onde vêm as velas — SEMPRE da Binance Futures (dados oficiais, nunca simulados nem recalculados):
 *  - "ws": WebSocket público da Binance, tempo real (várias atualizações por segundo);
 *  - "poll": WebSocket indisponível neste navegador → REST da Binance a cada 3 s;
 *  - "loading" / "error": carregando / a Binance não respondeu por nenhum caminho (nada é mostrado no lugar).
 */
export type LiveSource = "ws" | "poll" | "loading" | "error";
/** Caminho do REST: direto do navegador ou pela ponte do Worker (que só repassa a resposta da Binance). */
export type RestPath = "direct" | "worker";

const POLL_MS = 3_000;
const WS_ATTEMPTS_BEFORE_POLL = 2;

async function fetchDirect(symbol: string, interval: string, limit: number, signal: AbortSignal): Promise<unknown> {
  const r = await fetch(`${BINANCE_REST}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`, { signal });
  if (!r.ok) throw new Error(`Binance HTTP ${r.status}`);
  return r.json();
}

async function fetchViaWorker(symbol: string, interval: string, limit: number, signal: AbortSignal): Promise<unknown> {
  return apiRequest<unknown>(`/api/binance/${symbol}/klines`, { signal, params: { interval, limit } });
}

export function useLiveCandles(symbol: string, interval: "15m" | "1h") {
  const limit = interval === "1h" ? 72 : 96;
  const [candles, setCandles] = useState<ChartCandle[] | null>(null);
  const [source, setSource] = useState<LiveSource>("loading");
  const [restPath, setRestPath] = useState<RestPath>("direct");
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  const [retry, setRetry] = useState(0);
  const pathRef = useRef<RestPath>("direct");

  useEffect(() => {
    const onVis = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  useEffect(() => {
    if (!visible) return; // aba escondida: nenhuma conexão aberta
    let ws: WebSocket | null = null;
    let stopped = false;
    let wsFails = 0;
    let wsTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    const ctrl = new AbortController();
    setCandles(null);
    setSource("loading");
    setError(null);

    /** REST da Binance: tenta direto; se o navegador não alcança a Binance, usa a ponte do Worker. */
    const rest = async (n: number): Promise<ChartCandle[]> => {
      const order: RestPath[] = pathRef.current === "worker" ? ["worker", "direct"] : ["direct", "worker"];
      let last: unknown;
      for (const path of order) {
        try {
          const raw = path === "direct" ? await fetchDirect(symbol, interval, n, ctrl.signal) : await fetchViaWorker(symbol, interval, n, ctrl.signal);
          const rows = klinesToCandles(raw, Date.now());
          if (rows.length === 0) throw new Error("Binance não devolveu velas");
          pathRef.current = path;
          setRestPath(path);
          return rows;
        } catch (err) {
          if (ctrl.signal.aborted) throw err;
          last = err;
        }
      }
      throw last instanceof Error ? last : new Error(String(last));
    };

    const startPolling = () => {
      if (pollTimer || stopped) return;
      setSource((s) => (s === "ws" ? s : "poll"));
      pollTimer = setInterval(() => {
        rest(2)
          .then((rows) => {
            setCandles((cur) => rows.reduce((acc, c) => applyLiveCandle(acc, c, limit), cur ?? []));
            setUpdatedAt(Date.now());
            setError(null);
            setSource((s) => (s === "ws" ? s : "poll"));
          })
          .catch((err: Error) => setError(err.message));
      }, POLL_MS);
    };

    const stopPolling = () => {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = undefined;
    };

    const connect = () => {
      if (stopped) return;
      try {
        ws = new WebSocket(`${BINANCE_WS}/${symbol.toLowerCase()}@kline_${interval}`);
      } catch {
        wsFails++;
        startPolling();
        wsTimer = setTimeout(connect, Math.min(60_000, 2_000 * 2 ** wsFails));
        return;
      }
      ws.onopen = () => {
        wsFails = 0;
        stopPolling(); // tempo real de volta: para o REST periódico
        setSource("ws");
      };
      ws.onmessage = (ev) => {
        const c = parseKlineMessage(String(ev.data));
        if (!c) return;
        setCandles((cur) => applyLiveCandle(cur ?? [], c, limit));
        setUpdatedAt(Date.now());
        setError(null);
      };
      ws.onclose = () => {
        if (stopped) return;
        wsFails++;
        if (wsFails >= WS_ATTEMPTS_BEFORE_POLL) {
          setSource("poll");
          startPolling(); // sem WebSocket: continua real, pelo REST da Binance a cada 3 s
        }
        wsTimer = setTimeout(connect, Math.min(60_000, 2_000 * 2 ** wsFails));
      };
      ws.onerror = () => ws?.close();
    };

    rest(limit)
      .then((rows) => {
        if (stopped) return;
        setCandles(rows);
        setUpdatedAt(Date.now());
        setSource("poll"); // vira "ws" assim que o WebSocket abrir
        startPolling();
        connect();
      })
      .catch((err: Error) => {
        if (stopped) return;
        setError(err.message);
        setSource("error");
        // Tenta de novo sozinho em 15 s (o efeito inteiro recomeça) — nunca mostra outra fonte no lugar.
        wsTimer = setTimeout(() => setRetry((n) => n + 1), 15_000);
      });

    return () => {
      stopped = true;
      ctrl.abort();
      stopPolling();
      if (wsTimer) clearTimeout(wsTimer);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
    };
  }, [symbol, interval, limit, visible, retry]);

  return { candles, source, restPath, updatedAt, error };
}
