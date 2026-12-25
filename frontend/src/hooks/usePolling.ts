import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, errorText } from "../lib/api";

export interface PollState<T> {
  data: T | null;
  error: string | null;
  /** Quando veio a última resposta boa (relógio do navegador). */
  updatedAt: number | null;
  loading: boolean;
  refresh: () => void;
}

/**
 * Consulta periódica com:
 *  - pausa enquanto a aba está escondida (não gasta a cota grátis à toa)
 *    e atualização imediata ao voltar; `whenHidden` mantém ligada;
 *  - espera crescente após erro (2×, até 5 min) e respeito ao Retry-After;
 *  - cancelamento da requisição em andamento ao desmontar;
 *  - o último dado bom é mantido — nunca substituído por dado inventado.
 */
export function usePolling<T>(fetcher: (signal: AbortSignal) => Promise<T>, intervalMs: number, deps: unknown[], whenHidden = false): PollState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const kick = useRef<() => void>(() => {});
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | null = null;
    let failures = 0;
    let running = false;

    const schedule = (ms: number) => {
      if (timer) clearTimeout(timer);
      if (!cancelled) timer = setTimeout(run, ms);
    };

    async function run() {
      if (cancelled || running) return;
      if (typeof document !== "undefined" && document.hidden && !whenHidden) return; // retoma no visibilitychange
      running = true;
      ctrl = new AbortController();
      try {
        const result = await fetcherRef.current(ctrl.signal);
        if (cancelled) return;
        setData(result);
        setError(null);
        setUpdatedAt(Date.now());
        failures = 0;
        schedule(intervalMs);
      } catch (err) {
        if (cancelled) return;
        failures++;
        setError(errorText(err));
        const retryAfter = err instanceof ApiError && err.retryAfterSec ? err.retryAfterSec * 1000 : 0;
        schedule(Math.max(retryAfter, Math.min(intervalMs * 2 ** failures, 5 * 60_000)));
      } finally {
        running = false;
        if (!cancelled) setLoading(false);
      }
    }

    const onVisible = () => {
      if (!document.hidden) {
        if (timer) clearTimeout(timer);
        void run();
      }
    };
    kick.current = () => {
      if (timer) clearTimeout(timer);
      void run();
    };
    document.addEventListener("visibilitychange", onVisible);
    void run();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      ctrl?.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, ...deps]);

  const refresh = useCallback(() => kick.current(), []);
  return { data, error, updatedAt, loading, refresh };
}
