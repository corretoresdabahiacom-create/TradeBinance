import { ALL_INDICATORS, type IndicatorId, type PatternProfile } from "./bot-settings";

/**
 * Memória de padrões salva no banco: cada linha é UMA ocorrência real de
 * um padrão de vela (ou sinal de estratégia), com o contexto dos
 * indicadores e o desfecho medido nos candles seguintes.
 *
 * O desfecho é guardado como "maior excursão a favor antes do stop"
 * (mfe_r), o que permite recalcular o resultado para QUALQUER alvo sem
 * rebaixar dados: com alvo T, ganhou se mfe_r ≥ T; senão, perdeu no stop
 * (stopped) ou saiu no fechamento do último candle (end_r).
 *
 * Mesmas regras e custos de connector/src/patterns/memory.ts.
 */

export const COSTS = { roundTripPct: 0.14, extraStopPct: 0.05 };
/** Igual ao connector (patterns/memory.ts): Wilson unilateral 95% e encolhimento de 20 ocorrências. */
export const CONFIDENCE_Z = 1.645;
export const PRIOR_STRENGTH = 20;

export interface OccurrenceRow {
  symbol: string;
  interval: string;
  source: "candle" | "strategy";
  pattern: string;
  direction: "LONG" | "SHORT";
  signalTime: number;
  trend: string;
  rsi: string;
  volatility: string;
  volume: string;
  rangepos: string;
  funding: string;
  riskPct: number;
  mfeR: number;
  stopped: boolean;
  stopR: number;
  endR: number;
  holdCandles: number;
}

const BUCKET_RE = /^[a-z_]{2,20}$/;
const INTERVALS = new Set(["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "1d"]);

export function parseOccurrence(raw: unknown): OccurrenceRow | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (typeof o.symbol !== "string" || !/^[A-Z0-9]{5,20}$/.test(o.symbol)) return null;
  if (typeof o.interval !== "string" || !INTERVALS.has(o.interval)) return null;
  if (o.source !== "candle" && o.source !== "strategy") return null;
  if (typeof o.pattern !== "string" || !/^[a-z_:]{3,40}$/.test(o.pattern)) return null;
  if (o.direction !== "LONG" && o.direction !== "SHORT") return null;
  if (!finite(o.signalTime)) return null;
  for (const k of ALL_INDICATORS) if (typeof o[k] !== "string" || !BUCKET_RE.test(o[k] as string)) return null;
  if (!finite(o.riskPct) || (o.riskPct as number) <= 0 || (o.riskPct as number) > 20) return null;
  if (!finite(o.mfeR) || (o.mfeR as number) < 0) return null;
  if (typeof o.stopped !== "boolean" || !finite(o.stopR) || !finite(o.endR) || !finite(o.holdCandles)) return null;
  return o as unknown as OccurrenceRow;
}

export interface StatsQuery {
  symbol: string;
  interval: string;
  targetR: number;
  indicators: IndicatorId[];
  sinceMs: number;
  includeStrategies: boolean;
}

/** Somatórios por assinatura — o suficiente para taxa, Wilson, empate e E[R]. */
export interface GroupSums {
  pattern: string;
  direction: "LONG" | "SHORT";
  buckets: Partial<Record<IndicatorId, string>>;
  n: number;
  wins: number;
  sumWinR: number;
  sumNonWinR: number;
}

export interface PatternStore {
  insertBatch(rows: OccurrenceRow[]): Promise<number>;
  groupStats(q: StatsQuery): Promise<GroupSums[]>;
  deleteOlderThan(cutoffMs: number): Promise<void>;
}

/** Resultado líquido (R) de uma ocorrência para o alvo T — idêntico ao connector. */
export function netROf(r: OccurrenceRow, targetR: number): { win: boolean; netR: number } {
  const cost = COSTS.roundTripPct / r.riskPct;
  // Acerto = alvo atingido E resultado líquido positivo (igual ao connector).
  if (r.mfeR >= targetR) return { win: targetR - cost > 0, netR: targetR - cost };
  if (r.stopped) return { win: false, netR: r.stopR - cost - COSTS.extraStopPct / r.riskPct };
  return { win: false, netR: r.endR - cost };
}

export function wilsonLower(wins: number, n: number, z = CONFIDENCE_Z): number {
  if (n === 0) return 0;
  const p = wins / n;
  const z2 = z * z;
  const center = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return Math.max(0, (center - margin) / (1 + z2 / n));
}

/** Taxa média de cada padrão+direção somando todos os contextos (base do encolhimento). */
export function pooledRates(groups: GroupSums[]): Map<string, number> {
  const acc = new Map<string, { w: number; n: number }>();
  for (const g of groups) {
    const k = `${g.pattern}|${g.direction}`;
    const a = acc.get(k) ?? { w: 0, n: 0 };
    a.w += g.wins;
    a.n += g.n;
    acc.set(k, a);
  }
  return new Map([...acc].map(([k, a]) => [k, a.n ? a.w / a.n : 0]));
}

export function evaluateGroup(g: GroupSums, profile: PatternProfile, priorWinRate: number | null = null) {
  const winRate = g.n ? g.wins / g.n : 0;
  const prior = priorWinRate ?? winRate;
  const adjWins = g.wins + PRIOR_STRENGTH * prior;
  const adjN = g.n + PRIOR_STRENGTH;
  const expectancyR = g.n ? (g.sumWinR + g.sumNonWinR) / g.n : 0;
  const avgWin = g.wins ? g.sumWinR / g.wins : profile.targetR;
  const nonWins = g.n - g.wins;
  const avgNonWin = nonWins ? g.sumNonWinR / nonWins : -1 - (profile.targetR - avgWin);
  const breakeven = avgWin <= 0 ? 1 : avgNonWin >= 0 ? 0 : -avgNonWin / (avgWin - avgNonWin);
  const wl = wilsonLower(adjWins, adjN);
  let reason = "padrão com histórico suficiente";
  let pass = true;
  if (g.n < profile.minSamples) [pass, reason] = [false, `amostra ${g.n} < ${profile.minSamples}`];
  else if (winRate * 100 < profile.minWinRatePct) [pass, reason] = [false, `acerto ${(winRate * 100).toFixed(0)}% < ${profile.minWinRatePct}%`];
  else if (wl <= breakeven) [pass, reason] = [false, `confiança baixa: mínimo provável ${(wl * 100).toFixed(0)}% ≤ empate ${(breakeven * 100).toFixed(0)}%`];
  else if (expectancyR <= 0) [pass, reason] = [false, `resultado médio ${expectancyR.toFixed(2)}R ≤ 0 após custos`];
  return {
    pattern: g.pattern,
    direction: g.direction,
    buckets: g.buckets,
    n: g.n,
    wins: g.wins,
    winRatePct: winRate * 100,
    adjustedWinRatePct: (adjWins / adjN) * 100,
    wilsonLowerPct: wl * 100,
    breakevenPct: breakeven * 100,
    expectancyR,
    pass,
    reason,
  };
}

function safeIndicators(list: IndicatorId[]): IndicatorId[] {
  return ALL_INDICATORS.filter((i) => list.includes(i)); // só nomes da lista fixa entram no SQL
}

export class D1PatternStore implements PatternStore {
  constructor(private readonly db: D1Database) {}

  async insertBatch(rows: OccurrenceRow[]): Promise<number> {
    if (rows.length === 0) return 0;
    const sql =
      "INSERT OR IGNORE INTO pattern_occurrences (symbol, interval, source, pattern, direction, signal_time, trend, rsi, volatility, volume, rangepos, funding, risk_pct, mfe_r, stopped, stop_r, end_r, hold_candles) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)";
    const res = await this.db.batch(
      rows.map((r) =>
        this.db
          .prepare(sql)
          .bind(
            r.symbol,
            r.interval,
            r.source,
            r.pattern,
            r.direction,
            r.signalTime,
            r.trend,
            r.rsi,
            r.volatility,
            r.volume,
            r.rangepos,
            r.funding,
            r.riskPct,
            r.mfeR,
            r.stopped ? 1 : 0,
            r.stopR,
            r.endR,
            r.holdCandles
          )
      )
    );
    return res.reduce((a, x) => a + (x.meta?.changes ?? 0), 0);
  }

  async groupStats(q: StatsQuery): Promise<GroupSums[]> {
    const cols = safeIndicators(q.indicators);
    const colSql = cols.map((c) => `, ${c}`).join("");
    // Acerto = alvo atingido E líquido positivo; alvo atingido com prejuízo conta como não-acerto.
    const sql = `SELECT pattern, direction${colSql}, COUNT(*) AS n,
      SUM(CASE WHEN mfe_r >= ?1 AND ?1 - ?2 / risk_pct > 0 THEN 1 ELSE 0 END) AS wins,
      SUM(CASE WHEN mfe_r >= ?1 AND ?1 - ?2 / risk_pct > 0 THEN ?1 - ?2 / risk_pct ELSE 0 END) AS sum_win_r,
      SUM(CASE WHEN mfe_r >= ?1 AND ?1 - ?2 / risk_pct > 0 THEN 0
               WHEN mfe_r >= ?1 THEN ?1 - ?2 / risk_pct
               WHEN stopped = 1 THEN stop_r - (?2 + ?3) / risk_pct
               ELSE end_r - ?2 / risk_pct END) AS sum_nonwin_r
      FROM pattern_occurrences
      WHERE symbol = ?4 AND interval = ?5 AND signal_time >= ?6 ${q.includeStrategies ? "" : "AND source = 'candle'"}
      GROUP BY pattern, direction${colSql}`;
    const { results } = await this.db
      .prepare(sql)
      .bind(q.targetR, COSTS.roundTripPct, COSTS.extraStopPct, q.symbol, q.interval, q.sinceMs)
      .all<Record<string, unknown>>();
    return (results ?? []).map((r) => ({
      pattern: String(r.pattern),
      direction: r.direction as "LONG" | "SHORT",
      buckets: Object.fromEntries(cols.map((c) => [c, String(r[c])])),
      n: Number(r.n),
      wins: Number(r.wins),
      sumWinR: Number(r.sum_win_r),
      sumNonWinR: Number(r.sum_nonwin_r),
    }));
  }

  async deleteOlderThan(cutoffMs: number): Promise<void> {
    await this.db.prepare("DELETE FROM pattern_occurrences WHERE signal_time < ?").bind(cutoffMs).run();
  }
}

/** Fallback sem banco (desenvolvimento): mesma agregação, em memória. */
export class InMemoryPatternStore implements PatternStore {
  private readonly rows = new Map<string, OccurrenceRow>();
  private static readonly MAX = 60_000;

  async insertBatch(rows: OccurrenceRow[]): Promise<number> {
    let n = 0;
    for (const r of rows) {
      const key = `${r.symbol}|${r.interval}|${r.pattern}|${r.direction}|${r.signalTime}`;
      if (this.rows.has(key)) continue;
      this.rows.set(key, r);
      n++;
      if (this.rows.size > InMemoryPatternStore.MAX) this.rows.delete(this.rows.keys().next().value as string);
    }
    return n;
  }

  async groupStats(q: StatsQuery): Promise<GroupSums[]> {
    const cols = safeIndicators(q.indicators);
    const groups = new Map<string, GroupSums>();
    for (const r of this.rows.values()) {
      if (r.symbol !== q.symbol || r.interval !== q.interval || r.signalTime < q.sinceMs) continue;
      if (!q.includeStrategies && r.source !== "candle") continue;
      const key = [r.pattern, r.direction, ...cols.map((c) => r[c])].join("|");
      let g = groups.get(key);
      if (!g) {
        g = { pattern: r.pattern, direction: r.direction, buckets: Object.fromEntries(cols.map((c) => [c, r[c]])), n: 0, wins: 0, sumWinR: 0, sumNonWinR: 0 };
        groups.set(key, g);
      }
      const { win, netR } = netROf(r, q.targetR);
      g.n++;
      if (win) {
        g.wins++;
        g.sumWinR += netR;
      } else g.sumNonWinR += netR;
    }
    return [...groups.values()];
  }

  async deleteOlderThan(cutoffMs: number): Promise<void> {
    for (const [k, r] of this.rows) if (r.signalTime < cutoffMs) this.rows.delete(k);
  }
}
