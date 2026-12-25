import { apiRequest } from "../lib/api";
import { usePolling } from "./usePolling";
const GENERAL_TYPES = [
  "bot_started",
  "bot_config_error",
  "eligibility_report",
  "signal",
  "pre_signal",
  "early_report",
  "ai_read",
  "entry_rejected",
  "position_opened",
  "protection_failed",
  "position_closed",
  "risk_halt",
  "reconciliation",
  "settings_applied",
  "control_applied",
  "error",
];

export type BotMode = "paper" | "testnet" | "live";

export interface BotEvent {
  ts: number;
  mode: BotMode;
  symbol: string;
  type: string;
  severity: "info" | "warning" | "critical";
  message: string;
  data?: Record<string, unknown> | null;
}

export interface EligibilityRow {
  symbol: string;
  interval: string;
  strategyId: string;
  strategyName: string;
  eligible: boolean;
  reason: string;
  validation: {
    trades: number;
    winRatePct: number | null;
    profitFactor: number | null;
    expectancyR: number | null;
    /** Limite inferior (90%) da expectância — ausente em relatórios antigos. */
    expectancyLowerR?: number | null;
  };
  development: { trades: number; expectancyR: number | null };
}

/**
 * Lê os eventos do bot (sinais, entradas, fechamentos, relatório de
 * elegibilidade) do Worker a cada 15 s. Em caso de falha, mantém o último
 * resultado bom e informa o erro — nunca inventa estado do bot.
 */
export function useBotEvents() {
  const s = usePolling(
    (signal) =>
      apiRequest<{ events: BotEvent[] }>("/api/bot/events", {
        signal,
        // Eventos da memória de padrões têm consulta própria (são muitos e grandes).
        params: { limit: 200, hours: 168, types: GENERAL_TYPES.join(",") },
      }).then((b) => b.events),
    15_000, // entradas e saídas do robô aparecem no gráfico em até ~15 s
    []
  );
  return { events: s.data, error: s.error };
}

/** Posições abertas POR símbolo (abertura sem fechamento posterior do mesmo símbolo). */
export function openPositionsBySymbol(events: BotEvent[]): BotEvent[] {
  const seen = new Set<string>();
  const open: BotEvent[] = [];
  for (const e of events) {
    if (e.type !== "position_opened" && e.type !== "position_closed") continue;
    if (seen.has(e.symbol)) continue; // o evento mais recente do símbolo decide
    seen.add(e.symbol);
    if (e.type === "position_opened") open.push(e);
  }
  return open;
}

/** Estado derivado dos eventos mais recentes (lista já vem do mais novo ao mais antigo). */
export function deriveBotState(events: BotEvent[]) {
  const started = events.find((e) => e.type === "bot_started");
  const report = events.find((e) => e.type === "eligibility_report");
  const eligibility = ((report?.data?.results as EligibilityRow[] | undefined) ?? []).slice();
  const openPositions = openPositionsBySymbol(events);
  const openPosition = openPositions[0] ?? null;
  // Alerta crítico das últimas 24 h que ainda vale: "o robô não iniciou" deixa de valer quando ele iniciou depois.
  const lastStart = started?.ts ?? 0;
  const criticals = events.filter(
    (e) => e.severity === "critical" &&
      e.type !== "control_applied" && // foi você quem apertou o botão: não é problema
      Date.now() - e.ts < 24 * 3_600_000 && !(e.type === "bot_config_error" && lastStart > e.ts)
  );
  return {
    mode: (started?.mode ?? events[0]?.mode ?? null) as BotMode | null,
    startedAt: started?.ts ?? null,
    report,
    eligibility,
    openPosition,
    openPositions,
    criticals,
    signals: events.filter((e) => e.type === "signal").slice(0, 20),
    trades: events.filter((e) => e.type === "position_opened" || e.type === "position_closed").slice(0, 20),
    rejections: events.filter((e) => e.type === "entry_rejected").slice(0, 10),
  };
}
