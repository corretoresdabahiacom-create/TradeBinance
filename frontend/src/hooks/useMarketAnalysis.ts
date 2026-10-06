import { apiRequest } from "../lib/api";
import type { MarketAnalysisSummary } from "../types/market-analysis";
import { usePolling } from "./usePolling";

/**
 * Análise consolidada da última hora. O Worker a recalcula uma vez por
 * minuto (quando a barra fecha); o painel só lê a versão pronta.
 * Em falha, mantém o último resultado bom e informa o erro.
 */
export function useMarketAnalysis(symbol: string) {
  const s = usePolling((signal) => apiRequest<MarketAnalysisSummary>(`/api/analysis/${symbol}/summary`, { signal }), 30_000, [symbol]);
  return {
    summary: s.data,
    status: s.loading && !s.data ? ("loading" as const) : s.error ? ("error" as const) : ("ready" as const),
    error: s.error,
    updatedAt: s.updatedAt,
  };
}
