import { useCallback, useEffect, useState } from "react";
import type { BotEvent } from "./useBotEvents";
import type { BotSettings, IndicatorId, ProfileId } from "../types/bot-settings";
import { apiRequest, errorText } from "../lib/api";
import { usePolling } from "./usePolling";

/**
 * Eventos da memória de padrões: sinais de entrada, padrões vistos e o
 * relatório mais recente — UMA consulta por minuto (antes eram três
 * consultas a cada 30 s).
 */
export function usePatternEvents() {
  const s = usePolling(
    (signal) =>
      apiRequest<{ events: BotEvent[] }>("/api/bot/events", {
        signal,
        params: { types: "pattern_signal,pattern_seen,pattern_report", limit: 60, hours: 168 },
      }).then((b) => b.events),
    60_000,
    []
  );
  const events = s.data;
  return {
    signals: events ? events.filter((e) => e.type === "pattern_signal").slice(0, 20) : null,
    seen: events ? events.filter((e) => e.type === "pattern_seen").slice(0, 12) : null,
    report: events?.find((e) => e.type === "pattern_report") ?? null,
    error: s.error,
  };
}

export interface SignatureRow {
  pattern: string;
  direction: "LONG" | "SHORT";
  buckets: Partial<Record<IndicatorId, string>>;
  n: number;
  wins: number;
  winRatePct: number;
  adjustedWinRatePct?: number;
  wilsonLowerPct: number;
  breakevenPct: number;
  expectancyR: number;
  pass: boolean;
  reason: string;
}

export interface PatternStatsResponse {
  symbol: string;
  interval: string;
  profile: ProfileId;
  params: { targetR: number; minWinRatePct: number; minSamples: number; indicators: IndicatorId[]; days: number; includeStrategies: boolean };
  totalOccurrences: number;
  /** Acerto de EMPATE típico com este alvo e os stops reais registrados (null = sem histórico). */
  typicalBreakevenPct: number | null;
  signatures: SignatureRow[];
  passing: number;
}

type StatsParams = { targetR: number; minWinRatePct: number; minSamples: number; indicators: IndicatorId[]; includeStrategies: boolean };

/**
 * Estatística salva no banco, recalculada com os parâmetros pedidos
 * (permite pré-visualizar antes de salvar). Espera 600 ms depois da
 * última mudança antes de consultar — digitar "75" não dispara 2 consultas.
 */
export function usePatternStats(symbol: string, interval: string, profile: ProfileId | null, params: StatsParams | null) {
  const [data, setData] = useState<PatternStatsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const key = JSON.stringify([symbol, interval, profile, params]);

  useEffect(() => {
    if (!profile || !params) return;
    const ctrl = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => {
      apiRequest<PatternStatsResponse>("/api/patterns/stats", {
        signal: ctrl.signal,
        params: {
          symbol,
          interval,
          profile,
          targetR: params.targetR,
          minWinRatePct: params.minWinRatePct,
          minSamples: params.minSamples,
          indicators: params.indicators.join(","),
          strategies: params.includeStrategies ? "1" : "0",
        },
      })
        .then((d) => {
          setData(d);
          setError(null);
        })
        .catch((err) => {
          if (!ctrl.signal.aborted) setError(errorText(err));
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setLoading(false);
        });
    }, 600);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return { data, error, loading };
}

export type SaveResult = { ok: true } | { ok: false; errors: string[] };

/**
 * Configurações do robô: leitura (com nova tentativa automática em caso
 * de falha e atualização a cada 5 min) e gravação com a senha de
 * administrador. A gravação NUNCA deixa o botão preso: qualquer falha
 * (rede, tempo esgotado, resposta estranha) vira mensagem de erro.
 */
export function useBotSettings() {
  const s = usePolling(
    (signal) => apiRequest<{ settings: BotSettings; updatedAt: number | null; editable: boolean; readProtected?: boolean }>("/api/bot/settings", { signal }),
    5 * 60_000,
    []
  );
  const [override, setOverride] = useState<{ settings: BotSettings; updatedAt: number } | null>(null);
  useEffect(() => setOverride(null), [s.data]);

  const save = useCallback(async (next: BotSettings, adminToken: string): Promise<SaveResult> => {
    try {
      const body = await apiRequest<{ settings?: BotSettings; updatedAt?: number }>("/api/bot/settings", {
        method: "PUT",
        token: adminToken,
        body: { settings: next },
      });
      if (!body.settings || typeof body.updatedAt !== "number") {
        return { ok: false, errors: ["O Worker não confirmou a gravação. Recarregue a página e confira."] };
      }
      setOverride({ settings: body.settings, updatedAt: body.updatedAt });
      return { ok: true };
    } catch (err) {
      return { ok: false, errors: [errorText(err)] };
    }
  }, []);

  return {
    settings: override?.settings ?? s.data?.settings ?? null,
    updatedAt: override?.updatedAt ?? s.data?.updatedAt ?? null,
    editable: s.data?.editable ?? false,
    readProtected: s.data?.readProtected ?? false,
    error: s.error,
    save,
    reload: s.refresh,
  };
}
