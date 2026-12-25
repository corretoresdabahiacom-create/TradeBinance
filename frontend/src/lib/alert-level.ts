import type { BotEvent } from "../hooks/useBotEvents";

export type AlertLevel = "none" | "signal" | "alert";

const SIGNAL_WINDOW_MS = 15 * 60_000;
const ALERT_WINDOW_MS = 60 * 60_000;

/**
 * Cor do ícone: vermelho = alerta crítico na última hora, ou o robô mexendo
 * em CONTA REAL; laranja = sinal novo (validado) nos últimos 15 minutos.
 */
export function alertLevel(events: BotEvent[], now = Date.now()): AlertLevel {
  const recent = (e: BotEvent, ms: number) => now - e.ts < ms;
  const red = events.some(
    (e) =>
      recent(e, ALERT_WINDOW_MS) &&
      e.type !== "control_applied" &&
      (e.severity === "critical" || (e.mode === "live" && (e.type === "position_opened" || e.type === "position_closed" || e.type === "protection_failed")))
  );
  if (red) return "alert";
  const sig = events.some((e) => e.type === "signal" && recent(e, SIGNAL_WINDOW_MS) && e.data?.aiPending !== true && (e.data as { eligible?: boolean } | null | undefined)?.eligible === true);
  return sig ? "signal" : "none";
}
