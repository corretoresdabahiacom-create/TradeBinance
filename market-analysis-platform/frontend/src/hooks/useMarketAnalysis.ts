import { useEffect, useState } from "react";
import type { MarketAnalysisSummary } from "../types/market-analysis";

const WORKER_BASE_URL = import.meta.env.VITE_WORKER_URL ?? "http://localhost:8787";
const POLL_INTERVAL_MS = 15_000;

export type MarketAnalysisStatus = "loading" | "ready" | "error";

/**
 * Busca o resumo de análise (todos os 8 engines rodados sobre trades
 * reais armazenados) via REST, com poll periódico. Não usa WebSocket
 * porque a análise é inerentemente uma computação em janela/lote — faz
 * mais sentido recalcular periodicamente do que reagir a cada trade.
 *
 * Se a requisição falhar, `summary` mantém o último valor bom conhecido
 * (não é substituído por dado inventado) e `status`/`error` refletem o
 * problema explicitamente para a interface.
 */
export function useMarketAnalysis(symbol: string, hours = 1) {
  const [summary, setSummary] = useState<MarketAnalysisSummary | null>(null);
  const [status, setStatus] = useState<MarketAnalysisStatus>("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function fetchSummary() {
      try {
        const url = new URL(`/api/analysis/${symbol}/summary`, WORKER_BASE_URL);
        url.searchParams.set("hours", String(hours));
        const resp = await fetch(url.toString());
        if (!resp.ok) {
          const body = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
          throw new Error(body.error ?? `HTTP ${resp.status}`);
        }
        const data = (await resp.json()) as MarketAnalysisSummary;
        if (!cancelled) {
          setSummary(data);
          setStatus("ready");
          setError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setStatus("error");
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) {
          timer = setTimeout(fetchSummary, POLL_INTERVAL_MS);
        }
      }
    }

    fetchSummary();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [symbol, hours]);

  return { summary, status, error };
}
