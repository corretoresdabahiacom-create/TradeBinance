import type { BotEvent } from "../hooks/useBotEvents";

export type Direction = "LONG" | "SHORT";
export interface Call {
  /** enter = pode entrar agora · study = IAs analisando · prepare = a vela ainda não fechou. */
  state: "enter" | "study" | "prepare";
  symbol: string;
  interval: string;
  direction: Direction;
  entry: number;
  stop: number;
  target: number;
  /** Fim da vela em que a entrada vale (ou, no preparo, a hora em que a vela atual fecha). */
  until: number;
  by: string;
}

export const INTERVAL_MS: Record<string, number> = { "1m": 60_000, "3m": 180_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000, "2h": 7_200_000, "4h": 14_400_000, "1d": 86_400_000 };
/** As IAs têm 60 s para responder; depois disso o estudo não vem mais. */
const STUDY_MS = 90_000;
const RANK = { enter: 0, study: 1, prepare: 2 };

interface RawSignal {
  interval: string;
  direction: Direction;
  entryReference: number;
  stopLoss: number;
  takeProfit: number;
  candleCloseTime: number;
}

/** O que fazer na próxima vela, por moeda, a partir dos eventos REAIS do robô. Sinais contrários na mesma moeda se anulam. */
export function nextCandleCalls(events: BotEvent[], now: number): { calls: Call[]; conflicts: string[] } {
  const same = (a: RawSignal, b: RawSignal) => a.interval === b.interval && a.direction === b.direction && a.candleCloseTime === b.candleCloseTime;
  const reads = events.filter((e) => e.type === "ai_read" && e.data?.robot === true && e.data.entry);
  const found: Call[] = [];
  const add = (state: Call["state"], symbol: string, s: RawSignal, until: number, by: string) => {
    if (until > now) found.push({ state, symbol, interval: s.interval, direction: s.direction, entry: s.entryReference, stop: s.stopLoss, target: s.takeProfit, until, by });
  };
  for (const e of [...events].sort((a, b) => b.ts - a.ts)) {
    const d = e.data ?? {};
    if (e.type === "ai_read" && d.robot === true && d.approved === true && d.entry) {
      const s = d.entry as RawSignal;
      const names = ((d.opinions as Array<{ ai: string }> | undefined) ?? []).map((o) => o.ai).join(" e ");
      add("enter", e.symbol, s, s.candleCloseTime + 1 + INTERVAL_MS[s.interval], `Aprovado por ${names}`);
    } else if (e.type === "signal" && d.signal) {
      const s = d.signal as RawSignal;
      const until = s.candleCloseTime + 1 + INTERVAL_MS[s.interval];
      if (d.ai === true) add("enter", e.symbol, s, until, "Aprovado no Leitor de mercado");
      else if (d.aiPending === true) {
        if (!reads.some((r) => r.symbol === e.symbol && same(r.data!.entry as RawSignal, s))) add("study", e.symbol, s, Math.min(until, e.ts + STUDY_MS), "Regras do robô");
      } else if (d.eligible === true) add("enter", e.symbol, s, until, "Só pelas regras, sem análise de IA");
    } else if (e.type === "pre_signal") {
      const p = d as unknown as RawSignal & { candleOpenTime: number; checkpointMin: number };
      const ms = INTERVAL_MS[p.interval];
      // Cada conferência vale até a próxima (a cada 1/3 da vela): se ela não repetir o sinal, o preparo some.
      if (now < p.candleOpenTime + p.checkpointMin * 60_000 + ms / 3 + 20_000) add("prepare", e.symbol, p, p.candleOpenTime + ms, "Regras do robô");
    }
  }
  const enters = found.filter((c) => c.state === "enter");
  const conflicts = [...new Set(enters.filter((c) => enters.some((o) => o.symbol === c.symbol && o.direction !== c.direction)).map((c) => c.symbol))];
  const calls: Call[] = [];
  for (const c of found.sort((a, b) => RANK[a.state] - RANK[b.state])) {
    if (!conflicts.includes(c.symbol) && !calls.some((x) => x.symbol === c.symbol)) calls.push(c);
  }
  return { calls, conflicts };
}

/** O preço de agora ainda serve para esta entrada? Mesmos limites que o robô usa (0,3R a favor, 0,5R contra). */
export function lateProblem(c: Call, price: number): string | null {
  const risk = Math.abs(c.entry - c.stop);
  if (!(risk > 0) || !(price > 0)) return null;
  const move = ((price - c.entry) / risk) * (c.direction === "LONG" ? 1 : -1);
  if (move > 0.3) return "o preço já andou demais a favor";
  if (move < -0.5) return "o preço foi contra e se aproximou do stop";
  return null;
}
