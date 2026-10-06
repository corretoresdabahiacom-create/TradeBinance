import type { BotEvent } from "../hooks/useBotEvents";

const KEY = "tradebinance.lastSeen";
/** Só mostra o resumo se a pessoa ficou fora por mais que isto. */
export const AWAY_MIN_MS = 10 * 60_000;

export function getLastSeen(): number | null {
  try {
    const v = Number(localStorage.getItem(KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

export function setLastSeen(ts: number): void {
  try {
    localStorage.setItem(KEY, String(ts));
  } catch {
    /* sem armazenamento: o resumo simplesmente não aparece */
  }
}

export interface AwaySummaryData {
  sinceMs: number;
  signals: number;
  rejected: number;
  opened: number;
  closed: number;
  resultUsd: number;
  restarts: number;
  controls: BotEvent[];
  alerts: BotEvent[];
  /** Pode haver mais eventos do que a lista recebida (o painel pede os 200 mais recentes). */
  truncated: boolean;
}

/** Resume o que o robô fez desde `sinceMs`, só com eventos reais já gravados. */
export function summarizeAway(events: BotEvent[], sinceMs: number, limit = 200): AwaySummaryData {
  const mine = events.filter((e) => e.ts > sinceMs);
  const closed = mine.filter((e) => e.type === "position_closed");
  return {
    sinceMs,
    signals: mine.filter((e) => e.type === "signal").length,
    rejected: mine.filter((e) => e.type === "entry_rejected").length,
    opened: mine.filter((e) => e.type === "position_opened").length,
    closed: closed.length,
    resultUsd: closed.reduce((acc, e) => acc + (typeof e.data?.resultUsd === "number" ? (e.data.resultUsd as number) : 0), 0),
    restarts: mine.filter((e) => e.type === "bot_started").length,
    controls: mine.filter((e) => e.type === "control_applied"),
    alerts: mine.filter((e) => e.severity === "critical" && e.type !== "control_applied"),
    truncated: events.length >= limit && events.length > 0 && events[events.length - 1].ts > sinceMs,
  };
}

export function fmtDuration(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ${min % 60} min`;
  const d = Math.floor(h / 24);
  return `${d} d ${h % 24} h`;
}
