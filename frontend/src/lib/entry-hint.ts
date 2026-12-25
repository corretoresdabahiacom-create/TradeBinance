import type { BotEvent } from "../hooks/useBotEvents";

const INTERVAL_MS: Record<string, number> = { "5m": 300_000, "15m": 900_000, "1h": 3_600_000 };

export interface EntryHint {
  direction: "LONG" | "SHORT";
  title: string;
  text: string;
  kind: "pre_signal" | "signal";
}

/**
 * "Sinalizar com antecedência": o pré-sinal da vela EM FORMAÇÃO (ou o sinal da vela que acabou de fechar) do robô, para
 * o botão certo ficar destacado antes de você clicar. Só informativo — a decisão é sua.
 */
export function latestHint(events: BotEvent[], symbol: string, interval: string, now: number): EntryHint | null {
  const ms = INTERVAL_MS[interval] ?? 900_000;
  for (const e of events) {
    if (e.symbol !== symbol) continue;
    const d = (e.data ?? {}) as Record<string, unknown>;
    if (e.type === "pre_signal") {
      const p = d as { interval?: string; direction?: string; candleOpenTime?: number; reason?: string; validated?: boolean; winRatePct?: number | null };
      if (p.interval !== interval || (p.direction !== "LONG" && p.direction !== "SHORT")) continue;
      if (typeof p.candleOpenTime !== "number" || now >= p.candleOpenTime + ms) continue; // a vela já fechou
      return {
        direction: p.direction,
        kind: "pre_signal",
        title: `Pré-sinal ${p.direction === "LONG" ? "de COMPRA" : "de VENDA"} (vela em formação)`,
        text: `${p.reason ?? e.message}${typeof p.winRatePct === "number" ? ` · acerto histórico ${p.winRatePct.toFixed(0)}%` : ""}${p.validated ? " · regra aprovada no histórico real" : " · regra ainda não aprovada no histórico: só aviso"}`,
      };
    }
    if (e.type === "signal") {
      const s = (d.signal ?? {}) as { interval?: string; direction?: string; strategyName?: string };
      if (s.interval !== interval || (s.direction !== "LONG" && s.direction !== "SHORT")) continue;
      if (now - e.ts > ms) continue;
      return {
        direction: s.direction,
        kind: "signal",
        title: `Sinal ${s.direction === "LONG" ? "de COMPRA" : "de VENDA"}`,
        text: `${s.strategyName ?? "estratégia"} na vela que acabou de fechar${d.eligible === true ? " (aprovada no backtest)" : " (não aprovada no backtest: só informativo)"}.`,
      };
    }
  }
  return null;
}
