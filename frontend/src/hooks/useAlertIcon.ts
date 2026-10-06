import { useEffect } from "react";
import type { BotEvent } from "./useBotEvents";
import { alertLevel } from "../lib/alert-level";
import { setBadge } from "../lib/push";

const ICONS = { none: "/favicon.svg", signal: "/icons/icon-orange.svg", alert: "/icons/icon-red.svg" } as const;
const PREFIX = { none: "", signal: "🟠 ", alert: "🔴 " } as const;

/** Troca o ícone da aba, o título e a marca no ícone do app conforme o nível de alerta. */
export function useAlertIcon(events: BotEvent[]): void {
  const level = alertLevel(events);
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (link) link.href = ICONS[level];
    document.title = `${PREFIX[level]}Trade Binance`;
    setBadge(level !== "none");
    return () => {
      document.title = "Trade Binance";
    };
  }, [level]);
}
