import { apiRequest } from "../lib/api";
import type { GatewayDiagnostics } from "../types/market-data";
import { usePolling } from "./usePolling";

/** Diagnóstico ao vivo (a cada 15 s). O connector envia dados ao Worker a cada ~15 s, então consultar mais rápido não traz nada novo. */
export const DIAGNOSTICS_POLL_MS = 15_000;

export function useGatewayDiagnostics(symbol: string) {
  const s = usePolling((signal) => apiRequest<GatewayDiagnostics>(`/api/gateway/${symbol}/diagnostics`, { signal }), DIAGNOSTICS_POLL_MS, [symbol]);
  return {
    diagnostics: s.data,
    status: s.loading && !s.data ? ("loading" as const) : s.error ? ("error" as const) : ("ready" as const),
    error: s.error,
    updatedAt: s.updatedAt,
  };
}
