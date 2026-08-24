import { useCallback, useState } from "react";

export interface BacktestHorizonResult {
  horizon: number;
  sampleSize: number;
  wins: number;
  losses: number;
  undetermined: number;
  winRate: number | null;
  averageReturnPct: number | null;
  averageFavorableExcursionPct: number | null;
  averageAdverseExcursionPct: number | null;
  profitFactor: number | null;
}

export interface BacktestResponse {
  symbol: string;
  signalsFound: number;
  setupsEvaluable: number;
  totalSetups: number;
  horizonResults: BacktestHorizonResult[];
  warnings: string[];
}

const WORKER_BASE_URL = import.meta.env.VITE_WORKER_URL ?? "http://localhost:8787";

/**
 * Busca resultados de backtest SOB DEMANDA (botão "Calcular"), não em
 * poll automático — diferente do resumo de análise, o backtest é uma
 * consulta mais pesada (reconstrói candles de um período longo) e o
 * histórico de sinais não muda rápido o suficiente para justificar
 * atualização automática a cada 15s.
 */
export function useBacktestResults(symbol: string) {
  const [result, setResult] = useState<BacktestResponse | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [error, setError] = useState<string | null>(null);

  const fetchResults = useCallback(
    async (hours = 24) => {
      setStatus("loading");
      setError(null);
      try {
        const url = new URL(`/api/backtest/${symbol}/results`, WORKER_BASE_URL);
        url.searchParams.set("hours", String(hours));
        const resp = await fetch(url.toString());
        if (!resp.ok) {
          const body = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
          throw new Error(body.error ?? `HTTP ${resp.status}`);
        }
        const data = (await resp.json()) as BacktestResponse;
        setResult(data);
        setStatus("ready");
      } catch (err) {
        setStatus("error");
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [symbol]
  );

  return { result, status, error, fetchResults };
}
