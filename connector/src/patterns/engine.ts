import type { Candle, Direction, StrategyDefinition, StrategySignal } from "../signals/types";
import { detectCandlePatterns, PATTERN_LABELS, type CandlePatternId } from "../signals/candle-patterns";
import { computeFeatures, WARMUP_CANDLES, type ContextBuckets } from "./features";
import {
  buildStats,
  CALIBRATION_THRESHOLDS,
  DEFAULT_COSTS,
  evaluateGate,
  extendOccurrence,
  openOccurrence,
  PATTERN_ELIGIBILITY,
  patternEligibility,
  pooledWinRates,
  poolKeyOf,
  signatureOf,
  STABILITY_LOOKBACK_DAYS,
  walkForward,
  type CostModel,
  type GateResult,
  type PatternOccurrence,
  type WalkForwardSummary,
} from "./memory";
import { benjaminiHochberg, meanPValue } from "../backtest/multiple-testing";
import { PROFILE_IDS, type BotSettings, type ProfileId } from "./settings";

/** Ocorrência formada no fechamento de um candle, aguardando o candle de entrada. */
export type PendingBase = Omit<
  PatternOccurrence,
  "entry" | "riskPct" | "runningMfe" | "closeTimes" | "stoppedAt" | "stopR" | "lastCloseR" | "done"
> & { label: string; reasons: string[]; referencePrice: number };

/** Folga do stop além do extremo do padrão, em ATR. */
export const STOP_BUFFER_ATR = 0.1;
/**
 * Distância MÍNIMA do stop da memória: o maior entre 1,2 ATR e 0,6% do
 * preço. Auditoria (out/2026): com o stop no extremo do padrão (mediana
 * ~0,4% no 15m), taxas e slippage custavam ~0,36R por operação — o alvo
 * de 0,5R precisava de ~93% de acerto só para empatar. Com 0,6%, o custo
 * cai para ~0,23R.
 */
export const PATTERN_STOP_ATR = 1.2;
/** Repetição do mesmo padrão a menos de 3 candles da anterior não vira nova amostra. */
export const MIN_CANDLES_BETWEEN_REPEATS = 3;
export const PATTERN_MIN_STOP_PCT = 0.6;

/** Afasta o stop até a distância mínima (nunca o aproxima). */
export function widenStop(direction: Direction, stop: number, reference: number, atr: number): number {
  const minDist = Math.max(PATTERN_STOP_ATR * atr, (reference * PATTERN_MIN_STOP_PCT) / 100);
  return direction === "LONG" ? Math.min(stop, reference - minDist) : Math.max(stop, reference + minDist);
}

/**
 * Bases (padrões de vela + sinais de estratégia) que terminam no índice
 * `i`, usando só candles 0..i. Função pura — usada igual no histórico e
 * ao vivo, para que a memória aprenda exatamente com o que o robô veria.
 */
export function basesAt(
  symbol: string,
  interval: string,
  candles: Candle[],
  i: number,
  atr: number,
  buckets: ContextBuckets | null,
  strategies: StrategyDefinition[],
  fundingRate: number | undefined
): PendingBase[] {
  if (!buckets || !(atr > 0)) return [];
  const out: PendingBase[] = [];
  const c = candles[i];
  const window3 = candles.slice(Math.max(0, i - 2), i + 1);
  for (const m of detectCandlePatterns(window3, atr)) {
    const span = candles.slice(i - m.span + 1, i + 1);
    const structural =
      m.direction === "LONG"
        ? Math.min(...span.map((k) => k.low)) - STOP_BUFFER_ATR * atr
        : Math.max(...span.map((k) => k.high)) + STOP_BUFFER_ATR * atr;
    const stop = widenStop(m.direction, structural, c.close, atr);
    out.push({
      symbol,
      interval,
      source: "candle",
      pattern: m.pattern,
      direction: m.direction,
      signalTime: c.closeTime,
      buckets,
      stop,
      label: PATTERN_LABELS[m.pattern as CandlePatternId],
      reasons: [
        `Padrão de vela: ${PATTERN_LABELS[m.pattern]} (${m.direction}).`,
        `Stop além do extremo do padrão, a no mínimo ${PATTERN_STOP_ATR} ATR / ${PATTERN_MIN_STOP_PCT}% do preço (para as taxas não dominarem).`,
      ],
      referencePrice: c.close,
    });
  }
  for (const st of strategies) {
    if (i + 1 < st.lookback) continue;
    const sig = st.detect(candles.slice(i - st.lookback + 1, i + 1), { symbol, interval, fundingRate });
    if (!sig) continue;
    out.push({
      symbol,
      interval,
      source: "strategy",
      pattern: `strategy:${st.id}`,
      direction: sig.direction,
      signalTime: c.closeTime,
      buckets,
      stop: widenStop(sig.direction, sig.stopLoss, c.close, atr),
      label: st.name,
      reasons: sig.reasons,
      referencePrice: c.close,
    });
  }
  return out;
}

/** Constrói a memória a partir de candles históricos reais (todos fechados). */
export function buildOccurrencesFromHistory(
  symbol: string,
  interval: string,
  candles: Candle[],
  fundingAt: (t: number) => number | undefined,
  strategies: StrategyDefinition[]
): PatternOccurrence[] {
  const feats = computeFeatures(candles, fundingAt);
  const occs: PatternOccurrence[] = [];
  const lastIndex = new Map<string, number>();
  for (let i = WARMUP_CANDLES; i < candles.length - 1; i++) {
    const bases = basesAt(symbol, interval, candles, i, feats.atr[i], feats.buckets[i], strategies, fundingAt(candles[i].closeTime));
    for (const base of bases) {
      // O mesmo padrão disparando em candles seguidos (ex.: varredura que
      // dura 3 candles) é UMA situação, não três amostras independentes.
      const k = `${base.pattern}|${base.direction}`;
      if (i - (lastIndex.get(k) ?? -Infinity) < MIN_CANDLES_BETWEEN_REPEATS) continue;
      const occ = openOccurrence(stripMeta(base), candles[i + 1]);
      if (!occ) continue;
      for (let j = i + 2; j < candles.length && !occ.done; j++) extendOccurrence(occ, candles[j]);
      occs.push(occ);
      lastIndex.set(k, i);
    }
  }
  return occs;
}

function stripMeta(b: PendingBase) {
  const { label: _l, reasons: _r, referencePrice: _p, ...rest } = b;
  return rest;
}

export interface PatternDecision {
  base: PendingBase;
  signature: string;
  gate: GateResult;
  profile: ProfileId;
  targetR: number;
}

/** Converte uma decisão aprovada no mesmo formato de sinal que o robô já opera. */
export function decisionToSignal(d: PatternDecision): StrategySignal {
  const { base, gate, targetR } = d;
  const entry = base.referencePrice;
  const risk = base.direction === "LONG" ? entry - base.stop : base.stop - entry;
  const takeProfit = base.direction === "LONG" ? entry + risk * targetR : entry - risk * targetR;
  return {
    strategyId: "pattern_memory",
    strategyName: `Memória de padrões · ${base.label}`,
    symbol: base.symbol,
    interval: base.interval,
    direction: base.direction,
    entryReference: entry,
    stopLoss: base.stop,
    takeProfit,
    rewardRisk: targetR,
    candleCloseTime: base.signalTime,
    reasons: [
      ...base.reasons,
      `Este padrão, neste contexto, apareceu ${gate.n} vezes: acerto ${gate.winRatePct.toFixed(0)}% (ajustado ${gate.adjustedWinRatePct.toFixed(0)}%, mínimo provável ${gate.wilsonLowerPct.toFixed(0)}%; empate ${gate.breakevenPct.toFixed(0)}%), resultado médio ${gate.expectancyR.toFixed(2)}R após custos.`,
    ],
    metrics: {
      samples: gate.n,
      winRatePct: gate.winRatePct,
      adjustedWinRatePct: gate.adjustedWinRatePct,
      wilsonLowerPct: gate.wilsonLowerPct,
      breakevenPct: gate.breakevenPct,
      expectancyR: gate.expectancyR,
      riskPct: (Math.abs(risk) / entry) * 100,
    },
  };
}

export interface ComboReport {
  symbol: string;
  interval: string;
  candles: number;
  occurrences: number;
  resolved: number;
  profiles: Record<
    ProfileId,
    { summary: WalkForwardSummary; eligible: boolean; reason: string; calibration: Array<{ minWinRatePct: number; summary: WalkForwardSummary }> }
  >;
  topSignatures: Array<{ signature: string; pass: boolean; reason: string; n: number; winRatePct: number; adjustedWinRatePct: number; wilsonLowerPct: number; breakevenPct: number; expectancyR: number }>;
}

interface ComboState {
  symbol: string;
  interval: string;
  intervalMs: number;
  candles: Candle[];
  occs: PatternOccurrence[];
  pending: PendingBase[];
  uploaded: WeakSet<PatternOccurrence>;
}

/**
 * Mantém a memória viva: recebe candles fechados, cria ocorrências,
 * acompanha o desfecho e decide se um padrão que acabou de se repetir
 * vira sinal de entrada.
 */
export class PatternEngine {
  private readonly combos = new Map<string, ComboState>();

  constructor(
    private readonly strategies: () => StrategyDefinition[],
    private readonly maxCandles: number,
    private readonly costs: CostModel = DEFAULT_COSTS
  ) {}

  private key(symbol: string, interval: string) {
    return `${symbol}|${interval}`;
  }

  /** (Re)carrega um par a partir do histórico real. */
  load(symbol: string, interval: string, intervalMs: number, candles: Candle[], fundingAt: (t: number) => number | undefined): void {
    const trimmed = candles.slice(-this.maxCandles);
    // Padrões do último candle carregado entram como pendentes (abrem no próximo candle).
    const feats = computeFeatures(trimmed, fundingAt);
    const i = trimmed.length - 1;
    const pending =
      i >= 0
        ? basesAt(symbol, interval, trimmed, i, feats.atr[i], feats.buckets[i], this.strategies(), fundingAt(trimmed[i].closeTime))
        : [];
    this.combos.set(this.key(symbol, interval), {
      symbol,
      interval,
      intervalMs,
      candles: trimmed,
      occs: buildOccurrencesFromHistory(symbol, interval, trimmed, fundingAt, this.strategies()),
      pending,
      uploaded: new WeakSet(),
    });
  }

  /** Moeda que saiu da lista do robô. */
  forget(symbol: string): void {
    for (const [k, st] of this.combos) if (st.symbol === symbol) this.combos.delete(k);
  }

  /** Bases formadas no último candle conhecido (ainda aguardando o candle de entrada). */
  pending(symbol: string, interval: string): PendingBase[] {
    return this.combos.get(this.key(symbol, interval))?.pending ?? [];
  }

  has(symbol: string, interval: string): boolean {
    return this.combos.has(this.key(symbol, interval));
  }

  lastCloseTime(symbol: string, interval: string): number | null {
    const st = this.combos.get(this.key(symbol, interval));
    return st?.candles[st.candles.length - 1]?.closeTime ?? null;
  }

  /**
   * Acrescenta candles FECHADOS novos. Devolve "gap" se houver buraco na
   * série (o chamador recarrega o histórico — nunca inventa candle) ou as
   * bases formadas no ÚLTIMO candle acrescentado.
   */
  append(symbol: string, interval: string, closed: Candle[], fundingAt: (t: number) => number | undefined): "gap" | PendingBase[] {
    const st = this.combos.get(this.key(symbol, interval));
    if (!st) return "gap";
    const lastOpen = st.candles[st.candles.length - 1]?.openTime ?? -Infinity;
    const fresh = closed.filter((c) => c.openTime > lastOpen).sort((a, b) => a.openTime - b.openTime);
    if (fresh.length === 0) return [];
    if (st.candles.length && fresh[0].openTime !== lastOpen + st.intervalMs) return "gap";

    let latestBases: PendingBase[] = [];
    for (const c of fresh) {
      // 1) Ocorrências já abertas andam um candle.
      for (const occ of st.occs) if (!occ.done) extendOccurrence(occ, c);
      // 2) Padrões do candle anterior entram agora (abertura deste candle) —
      //    exceto se o mesmo padrão disparou há menos de 3 candles (amostra dependente).
      for (const base of st.pending) {
        const minGap = MIN_CANDLES_BETWEEN_REPEATS * st.intervalMs;
        const busy = st.occs.some((o) => o.pattern === base.pattern && o.direction === base.direction && base.signalTime - o.signalTime < minGap);
        if (busy) continue;
        const occ = openOccurrence(stripMeta(base), c);
        if (occ) st.occs.push(occ);
      }
      st.candles.push(c);
      // 3) Padrões que terminam neste candle.
      const feats = computeFeatures(st.candles, fundingAt);
      const i = st.candles.length - 1;
      latestBases = basesAt(symbol, interval, st.candles, i, feats.atr[i], feats.buckets[i], this.strategies(), fundingAt(c.closeTime));
      st.pending = latestBases;
    }

    // Janela deslizante: descarta o que ficou mais velho que o histórico configurado.
    if (st.candles.length > this.maxCandles) {
      st.candles = st.candles.slice(-this.maxCandles);
      const oldest = st.candles[0].openTime;
      st.occs = st.occs.filter((o) => o.signalTime >= oldest);
    }
    return latestBases;
  }

  /** Avalia, com o histórico encerrado ATÉ AGORA, se cada base vira sinal. */
  decide(symbol: string, interval: string, bases: PendingBase[], settings: BotSettings, nowMs: number): PatternDecision[] {
    const st = this.combos.get(this.key(symbol, interval));
    if (!st || bases.length === 0) return [];
    const profileId = settings.patternMemory.activeProfile;
    const profile = settings.profiles[profileId];
    const occs = settings.patternMemory.learnFromStrategies ? st.occs : st.occs.filter((o) => o.source === "candle");
    const stats = buildStats(occs, settings.patternMemory.indicators, profile.targetR, nowMs, this.costs);
    const pooled = pooledWinRates(stats);
    return bases
      .filter((b) => settings.patternMemory.learnFromStrategies || b.source === "candle")
      .map((base) => {
        const signature = signatureOf(base, settings.patternMemory.indicators);
        const s = stats.get(signature);
        const gate: GateResult = s
          ? evaluateGate(s, profile, pooled.get(poolKeyOf(signature)) ?? null)
          : { pass: false, reason: "padrão nunca visto neste contexto", n: 0, winRatePct: 0, adjustedWinRatePct: 0, wilsonLowerPct: 0, breakevenPct: 0, expectancyR: 0 };
        return { base, signature, gate, profile: profileId, targetR: profile.targetR };
      });
  }

  report(settings: BotSettings, nowMs: number): ComboReport[] {
    const out: ComboReport[] = [];
    for (const st of this.combos.values()) {
      const occs = settings.patternMemory.learnFromStrategies ? st.occs : st.occs.filter((o) => o.source === "candle");
      const ind = settings.patternMemory.indicators;
      const profiles = {} as ComboReport["profiles"];
      for (const id of PROFILE_IDS) {
        const profile = settings.profiles[id];
        const { summary } = walkForward(occs, ind, profile, this.costs, nowMs);
        // Aprovação estável: passa hoje e também "7 e 14 dias atrás".
        let el = patternEligibility(summary);
        for (const days of STABILITY_LOOKBACK_DAYS.slice(1)) {
          if (!el.eligible) break;
          const past = patternEligibility(walkForward(occs, ind, profile, this.costs, nowMs - days * 86_400_000).summary);
          if (!past.eligible) el = { eligible: false, reason: `Aprovado hoje, mas não ${days} dias atrás (${past.reason}) — aguardando aprovação estável.` };
        }
        profiles[id] = {
          summary,
          eligible: el.eligible,
          reason: el.reason,
          calibration: CALIBRATION_THRESHOLDS.map((t) => ({
            minWinRatePct: t,
            summary: walkForward(occs, ind, { ...profile, minWinRatePct: t }, this.costs, nowMs).summary,
          })),
        };
      }
      const active = settings.profiles[settings.patternMemory.activeProfile];
      const stats = buildStats(occs, ind, active.targetR, nowMs, this.costs);
      const pooled = pooledWinRates(stats);
      const topSignatures = [...stats.entries()]
        .map(([signature, s]) => ({ signature, ...evaluateGate(s, active, pooled.get(poolKeyOf(signature)) ?? null) }))
        .sort((a, b) => Number(b.pass) - Number(a.pass) || b.n - a.n)
        .slice(0, 25);
      out.push({
        symbol: st.symbol,
        interval: st.interval,
        candles: st.candles.length,
        occurrences: st.occs.length,
        resolved: st.occs.filter((o) => o.done).length,
        profiles,
        topSignatures,
      });
    }
    // Vários pares/tempos testados: reprova a aprovação que o acaso explicaria.
    for (const id of PROFILE_IDS) {
      const tested = out.map((r) => r.profiles[id]).filter((p) => p.summary.trades >= PATTERN_ELIGIBILITY.minTrades);
      const passed = benjaminiHochberg(tested.map((p) => meanPValue(p.summary.expectancyR ?? 0, p.summary.stdR, p.summary.trades)));
      tested.forEach((p, i) => {
        if (p.eligible && !passed[i]) {
          p.eligible = false;
          p.reason = `Bom isoladamente, mas não resiste à correção por ${tested.length} combinações testadas: pode ser sorte.`;
        }
      });
    }
    return out;
  }

  /** Ocorrências encerradas ainda não enviadas ao Worker (para salvar no banco). */
  drainDone(limit = 500): PatternOccurrence[] {
    const out: PatternOccurrence[] = [];
    for (const st of this.combos.values()) {
      for (const occ of st.occs) {
        if (out.length >= limit) return out;
        if (occ.done && !st.uploaded.has(occ)) {
          st.uploaded.add(occ);
          out.push(occ);
        }
      }
    }
    return out;
  }

  /** Devolve à fila ocorrências cujo envio falhou. */
  requeue(occs: PatternOccurrence[]): void {
    for (const st of this.combos.values()) for (const o of occs) st.uploaded.delete(o);
  }

  occurrences(symbol: string, interval: string): PatternOccurrence[] {
    return this.combos.get(this.key(symbol, interval))?.occs ?? [];
  }
}

export function directionLabel(d: Direction) {
  return d === "LONG" ? "COMPRA" : "VENDA";
}
