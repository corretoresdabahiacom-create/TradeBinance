import type { BotEvent } from "../hooks/useBotEvents";

export interface CatalogRow {
  ts: number;
  /** "refused" = oportunidade que as IAs recusaram: não é sinal, mas é medida para saber se a recusa ajudou. */
  kind: "signal" | "pre_signal" | "refused";
  symbol: string;
  interval: string;
  strategy: string;
  direction: "LONG" | "SHORT";
  entry: number | null;
  stop: number | null;
  target: number | null;
  /** Aprovada no backtest (sinal) ou regra antecipada aprovada (pré-sinal). */
  approved: boolean;
  /** O robô abriu posição com este sinal? */
  traded: boolean;
  resultUsd: number | null;
  exitReason: string | null;
}

export interface CatalogSummary {
  signals: number;
  preSignals: number;
  approved: number;
  traded: number;
  wins: number;
  losses: number;
  resultUsd: number;
  byStrategy: Array<{ strategy: string; signals: number; traded: number; wins: number; resultUsd: number }>;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/**
 * Catálogo de sinais do período: cada sinal (e pré-sinal) com o que aconteceu depois — operado ou não, e o resultado real
 * da posição (ligando abertura → fechamento pelo símbolo e horário de abertura). Só eventos reais do robô.
 */
export function buildCatalog(events: BotEvent[]): { rows: CatalogRow[]; summary: CatalogSummary } {
  const asc = [...events].sort((a, b) => a.ts - b.ts);
  const opened = asc.filter((e) => e.type === "position_opened");
  const closed = asc.filter((e) => e.type === "position_closed");
  const rows: CatalogRow[] = [];
  for (const e of asc) {
    if (e.type !== "signal" && e.type !== "pre_signal" && e.type !== "ai_read") continue;
    const d = (e.data ?? {}) as Record<string, unknown>;
    const s = (e.type === "pre_signal" ? d : d.signal) as Record<string, unknown> | undefined;
    if (!s) continue;
    const direction = s.direction === "LONG" || s.direction === "SHORT" ? s.direction : null;
    if (!direction) continue;
    const interval = String(s.interval ?? "");
    const strategy = String(e.type !== "pre_signal" ? s.strategyName ?? s.strategyId ?? "estratégia" : `Pré-sinal: ${s.strategyName ?? s.strategyId ?? "regra"}`);
    let traded = false;
    let resultUsd: number | null = null;
    let exitReason: string | null = null;
    if (e.type === "signal" && d.ai !== true) {
      const closeTime = num(s.candleCloseTime);
      const op = opened.find((o) => {
        const p = ((o.data ?? {}) as Record<string, unknown>).position as Record<string, unknown> | undefined;
        return o.symbol === e.symbol && p && num(p.signalCloseTime) === closeTime && p.strategyId === s.strategyId && o.ts >= e.ts - 1000;
      });
      if (op) {
        traded = true;
        const openedAt = num((((op.data ?? {}) as Record<string, unknown>).position as Record<string, unknown>).openedAt);
        const c = closed.find((x) => x.symbol === op.symbol && x.ts >= op.ts && (openedAt === null || num((x.data as Record<string, unknown> | null)?.openedAt) === openedAt || (x.data as Record<string, unknown> | null)?.openedAt === undefined));
        if (c) {
          resultUsd = num((c.data as Record<string, unknown> | null)?.resultUsd);
          exitReason = String((c.data as Record<string, unknown> | null)?.exitReason ?? "");
        }
      }
    }
    rows.push({
      ts: e.ts,
      kind: e.type === "ai_read" ? "refused" : e.type,
      symbol: e.symbol,
      interval,
      strategy,
      direction,
      entry: num(s.entryReference ?? s.price),
      stop: num(s.stopLoss),
      target: num(s.takeProfit),
      approved: e.type === "pre_signal" ? d.validated === true : d.eligible === true,
      traded,
      resultUsd,
      exitReason,
    });
  }
  rows.reverse();
  const sig = rows.filter((r) => r.kind === "signal");
  const by = new Map<string, { strategy: string; signals: number; traded: number; wins: number; resultUsd: number }>();
  for (const r of sig) {
    const b = by.get(r.strategy) ?? { strategy: r.strategy, signals: 0, traded: 0, wins: 0, resultUsd: 0 };
    b.signals++;
    if (r.traded) b.traded++;
    if ((r.resultUsd ?? 0) > 0) b.wins++;
    b.resultUsd += r.resultUsd ?? 0;
    by.set(r.strategy, b);
  }
  return {
    rows,
    summary: {
      signals: sig.length,
      preSignals: rows.filter((r) => r.kind === "pre_signal").length,
      approved: sig.filter((r) => r.approved).length,
      traded: sig.filter((r) => r.traded).length,
      wins: sig.filter((r) => (r.resultUsd ?? 0) > 0).length,
      losses: sig.filter((r) => r.resultUsd !== null && r.resultUsd <= 0).length,
      resultUsd: sig.reduce((a, r) => a + (r.resultUsd ?? 0), 0),
      byStrategy: [...by.values()].sort((a, b) => b.signals - a.signals),
    },
  };
}
