import type { Candle, Direction } from "../signals/types";
import { checkRiskDistance, DEFAULT_RISK_DISTANCE, type RiskDistanceConfig } from "../signals/risk-distance";
import type { ContextBuckets, IndicatorId } from "./features";
import type { PatternProfile } from "./settings";

/**
 * MEMÓRIA DE PADRÕES — o "aprender com o histórico".
 *
 * Cada vez que um padrão de vela (ou um sinal de estratégia) aparece num
 * candle fechado, vira uma OCORRÊNCIA. A partir do candle seguinte, a
 * memória acompanha o que o preço REALMENTE fez:
 *
 *   - entrada = abertura do candle seguinte ao sinal (como o robô);
 *   - stop = além do extremo do padrão (ou o stop da estratégia);
 *   - guarda a maior excursão a favor, em R, ANTES de o stop ser tocado;
 *   - no candle em que o stop é tocado, o lado favorável NÃO conta
 *     (OHLC não diz o que veio primeiro — assume-se o pior);
 *   - até 48 candles (mesmo limite do backtest e do robô).
 *
 * Guardando a excursão (e não "ganhou/perdeu" para um alvo fixo), o mesmo
 * histórico responde a QUALQUER alvo: com alvo T, a ocorrência ganhou se
 * a excursão antes do stop chegou a T. Por isso dá para mudar o alvo no
 * aplicativo e a estatística se recalcula na hora, com os mesmos dados
 * reais.
 *
 * Quando um padrão se repete, a decisão usa SÓ ocorrências que já tinham
 * terminado antes daquele momento — nada do futuro.
 */

export const PATTERN_MAX_HOLD = 48;

export interface CostModel {
  /** Taxa de ida e volta + slippage de entrada e saída, em % do preço. */
  roundTripPct: number;
  /** Slippage adicional numa saída por stop, em % do preço. */
  extraStopPct: number;
}

export const DEFAULT_COSTS: CostModel = { roundTripPct: 0.14, extraStopPct: 0.05 };

export interface PatternOccurrence {
  symbol: string;
  interval: string;
  source: "candle" | "strategy";
  /** CandlePatternId ou "strategy:<id>". */
  pattern: string;
  direction: Direction;
  /** closeTime do candle que formou o padrão. */
  signalTime: number;
  buckets: ContextBuckets;
  entry: number;
  stop: number;
  riskPct: number;
  /** Maior excursão favorável (em R) acumulada até cada candle do caminho, sem contar o candle do stop. */
  runningMfe: number[];
  closeTimes: number[];
  /** Índice (no caminho) do candle em que o stop foi tocado, ou null. */
  stoppedAt: number | null;
  /** R realizado no stop: −1, ou pior se o candle abriu além do stop (gap). */
  stopR: number;
  /** R no fechamento do último candle do caminho (só faz sentido se não houve stop). */
  lastCloseR: number;
  done: boolean;
}

/**
 * Cria a ocorrência no momento em que o candle de entrada (i+1) existe.
 * Devolve null se o robô recusaria a operação (stop do lado errado da
 * entrada ou distância fora dos limites) — assim a memória só aprende
 * com operações que poderiam de fato acontecer.
 */
export function openOccurrence(
  base: Omit<PatternOccurrence, "entry" | "riskPct" | "runningMfe" | "closeTimes" | "stoppedAt" | "stopR" | "lastCloseR" | "done">,
  entryCandle: Candle,
  riskCfg: RiskDistanceConfig = DEFAULT_RISK_DISTANCE
): PatternOccurrence | null {
  const entry = entryCandle.open;
  const risk = base.direction === "LONG" ? entry - base.stop : base.stop - entry;
  if (!(risk > 0)) return null;
  // Alvo fictício de 1R só para reaproveitar a mesma regra de distância do robô.
  const target = base.direction === "LONG" ? entry + risk : entry - risk;
  const check = checkRiskDistance(base.direction, entry, base.stop, target, riskCfg);
  if (!check.ok) return null;
  const occ: PatternOccurrence = {
    ...base,
    entry,
    riskPct: check.riskPct,
    runningMfe: [],
    closeTimes: [],
    stoppedAt: null,
    stopR: -1,
    lastCloseR: 0,
    done: false,
  };
  extendOccurrence(occ, entryCandle);
  return occ;
}

/** Acrescenta um candle fechado ao caminho da ocorrência. */
export function extendOccurrence(occ: PatternOccurrence, c: Candle, maxHold = PATTERN_MAX_HOLD): void {
  if (occ.done) return;
  const isLong = occ.direction === "LONG";
  const risk = Math.abs(occ.entry - occ.stop);
  const prevMfe = occ.runningMfe.length ? occ.runningMfe[occ.runningMfe.length - 1] : 0;
  const stopHit = isLong ? c.low <= occ.stop : c.high >= occ.stop;
  const idx = occ.runningMfe.length;
  occ.closeTimes.push(c.closeTime);
  if (stopHit) {
    const isEntryCandle = idx === 0;
    const gapped = !isEntryCandle && (isLong ? c.open < occ.stop : c.open > occ.stop);
    const exit = gapped ? c.open : occ.stop;
    occ.stopR = (isLong ? exit - occ.entry : occ.entry - exit) / risk;
    occ.runningMfe.push(prevMfe);
    occ.stoppedAt = idx;
    occ.lastCloseR = occ.stopR;
    occ.done = true;
    return;
  }
  const fav = (isLong ? c.high - occ.entry : occ.entry - c.low) / risk;
  occ.runningMfe.push(Math.max(prevMfe, fav));
  occ.lastCloseR = (isLong ? c.close - occ.entry : occ.entry - c.close) / risk;
  if (occ.runningMfe.length >= maxHold) occ.done = true;
}

export type OutcomeStatus = "win" | "loss" | "timeout" | "pending";

export interface Outcome {
  status: OutcomeStatus;
  /** R líquido de custos (taxas + slippage). */
  netR: number;
  exitTime: number;
}

/**
 * Resultado da ocorrência para um alvo de `targetR`, com custos.
 * "Acerto" = o alvo foi atingido E o resultado líquido foi POSITIVO — com
 * stop muito curto, bater um alvo pequeno ainda pode dar prejuízo depois
 * das taxas, e isso não pode contar como acerto.
 */
export function outcomeFor(occ: PatternOccurrence, targetR: number, costs: CostModel = DEFAULT_COSTS): Outcome {
  const costR = costs.roundTripPct / occ.riskPct;
  for (let k = 0; k < occ.runningMfe.length; k++) {
    if (occ.stoppedAt === k) {
      return { status: "loss", netR: occ.stopR - costR - costs.extraStopPct / occ.riskPct, exitTime: occ.closeTimes[k] };
    }
    if (occ.runningMfe[k] >= targetR) {
      const net = targetR - costR;
      return { status: net > 0 ? "win" : "loss", netR: net, exitTime: occ.closeTimes[k] };
    }
  }
  if (occ.done) {
    const last = occ.closeTimes.length - 1;
    return { status: "timeout", netR: occ.lastCloseR - costR, exitTime: occ.closeTimes[last] };
  }
  return { status: "pending", netR: 0, exitTime: Number.POSITIVE_INFINITY };
}

export function signatureOf(o: { pattern: string; direction: Direction; buckets: ContextBuckets }, indicators: IndicatorId[]): string {
  return [o.pattern, o.direction, ...indicators.map((k) => `${k}=${o.buckets[k]}`)].join("|");
}

/** "padrão|direção" de uma assinatura — a chave da média usada no encolhimento. */
export function poolKeyOf(signature: string): string {
  const [pattern, direction] = signature.split("|");
  return `${pattern}|${direction}`;
}

/** Taxa de acerto média de cada padrão+direção, somando todos os contextos. */
export function pooledWinRates(stats: Map<string, SignatureStats>): Map<string, number> {
  const acc = new Map<string, { wins: number; n: number }>();
  for (const [sig, s] of stats) {
    const k = poolKeyOf(sig);
    const a = acc.get(k) ?? { wins: 0, n: 0 };
    a.wins += s.wins;
    a.n += s.n;
    acc.set(k, a);
  }
  return new Map([...acc].map(([k, a]) => [k, a.n ? a.wins / a.n : 0]));
}

// ═════════════════════════════════════════════════════════════════════════
// Estatística por assinatura
// ═════════════════════════════════════════════════════════════════════════

export class SignatureStats {
  n = 0;
  wins = 0;
  sumR = 0;
  sumR2 = 0;
  sumWinR = 0;
  sumNonWinR = 0;

  add(o: Outcome): void {
    if (o.status === "pending") return;
    this.n++;
    this.sumR += o.netR;
    this.sumR2 += o.netR * o.netR;
    if (o.status === "win") {
      this.wins++;
      this.sumWinR += o.netR;
    } else this.sumNonWinR += o.netR;
  }

  get winRate(): number {
    return this.n ? this.wins / this.n : 0;
  }
  get expectancyR(): number {
    return this.n ? this.sumR / this.n : 0;
  }
}

/**
 * z unilateral de 95%. Era 90% (1,2816); a auditoria mostrou que, com
 * centenas de combinações testadas e reavaliação a cada hora, 90% deixava
 * passar padrões sem vantagem real com frequência demais.
 */
export const CONFIDENCE_Z = 1.645;

/**
 * Força do "encolhimento" (em ocorrências fictícias): a taxa de acerto de
 * uma combinação é puxada para a média do mesmo padrão em TODOS os
 * contextos. Com 20 ocorrências reais, metade do peso vem da média — um
 * 80% observado por sorte vira algo mais perto do que o padrão realmente
 * entrega. Escolher a melhor entre centenas de combinações infla a taxa;
 * isto desfaz parte dessa inflação.
 */
export const PRIOR_STRENGTH = 20;

/**
 * Limite inferior de Wilson (unilateral 90%) para a taxa de acerto.
 * Com 7 acertos em 10, a taxa observada é 70%, mas o limite inferior é
 * ~49% — é ESTE número que diz o quanto dá para confiar nos 70%.
 */
export function wilsonLower(wins: number, n: number, z = CONFIDENCE_Z): number {
  if (n === 0) return 0;
  const p = wins / n;
  const z2 = z * z;
  const center = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return Math.max(0, (center - margin) / (1 + z2 / n));
}

/**
 * Taxa de acerto de EMPATE para esta assinatura, com o resultado médio
 * real dos acertos e dos não-acertos (já com custos). Sem não-acertos
 * ainda, assume perda cheia de 1R + custo do alvo.
 */
export function breakevenWinRate(s: SignatureStats, targetR: number): number {
  const avgWin = s.wins ? s.sumWinR / s.wins : targetR;
  const nonWins = s.n - s.wins;
  const avgNonWin = nonWins ? s.sumNonWinR / nonWins : -1 - (targetR - avgWin);
  if (avgWin <= 0) return 1;
  if (avgNonWin >= 0) return 0;
  return -avgNonWin / (avgWin - avgNonWin);
}

export interface GateResult {
  pass: boolean;
  reason: string;
  n: number;
  /** Taxa observada nesta combinação. */
  winRatePct: number;
  /** Taxa ajustada (encolhida para a média do padrão) — a mais honesta para exibir. */
  adjustedWinRatePct: number;
  /** Limite inferior (Wilson, 95%) da taxa ajustada. */
  wilsonLowerPct: number;
  breakevenPct: number;
  expectancyR: number;
}

/**
 * Regra para um padrão repetido virar SINAL DE ENTRADA:
 *  1. amostra ≥ mínimo do perfil (ocorrências já encerradas);
 *  2. taxa de acerto observada ≥ mínima do perfil (o número que você define);
 *  3. o limite inferior de confiança da taxa (Wilson 90%) acima da taxa
 *     de EMPATE — senão o "acerto alto" pode ser só sorte da amostra;
 *  4. resultado médio por operação positivo DEPOIS de taxas e slippage.
 * O 3 e o 4 impedem o "acerto alto com prejuízo" (alvo curto demais).
 */
export function evaluateGate(s: SignatureStats, profile: PatternProfile, priorWinRate: number | null = null): GateResult {
  const winRatePct = s.winRate * 100;
  const prior = priorWinRate ?? s.winRate;
  const adjWins = s.wins + PRIOR_STRENGTH * prior;
  const adjN = s.n + PRIOR_STRENGTH;
  const adjustedWinRatePct = (adjWins / adjN) * 100;
  const wl = wilsonLower(adjWins, adjN) * 100;
  const be = breakevenWinRate(s, profile.targetR) * 100;
  const base = { n: s.n, winRatePct, adjustedWinRatePct, wilsonLowerPct: wl, breakevenPct: be, expectancyR: s.expectancyR };
  if (s.n < profile.minSamples) return { pass: false, reason: `amostra ${s.n} < ${profile.minSamples}`, ...base };
  if (winRatePct < profile.minWinRatePct) {
    return { pass: false, reason: `acerto ${winRatePct.toFixed(0)}% < ${profile.minWinRatePct}%`, ...base };
  }
  if (wl <= be) {
    return { pass: false, reason: `confiança baixa: mínimo provável ${wl.toFixed(0)}% ≤ empate ${be.toFixed(0)}%`, ...base };
  }
  if (s.expectancyR <= 0) return { pass: false, reason: `resultado médio ${s.expectancyR.toFixed(2)}R ≤ 0 após custos`, ...base };
  return { pass: true, reason: "padrão com histórico suficiente", ...base };
}

/** Estatística de cada assinatura considerando só ocorrências encerradas até `asOf`. */
export function buildStats(
  occs: PatternOccurrence[],
  indicators: IndicatorId[],
  targetR: number,
  asOf: number,
  costs: CostModel = DEFAULT_COSTS
): Map<string, SignatureStats> {
  const map = new Map<string, SignatureStats>();
  for (const occ of occs) {
    const out = outcomeFor(occ, targetR, costs);
    if (out.status === "pending" || out.exitTime > asOf) continue;
    const key = signatureOf(occ, indicators);
    let s = map.get(key);
    if (!s) map.set(key, (s = new SignatureStats()));
    s.add(out);
  }
  return map;
}

// ═════════════════════════════════════════════════════════════════════════
// Walk-forward: "se o robô tivesse usado a memória desde o início"
// ═════════════════════════════════════════════════════════════════════════

export interface WalkForwardTrade {
  signalTime: number;
  exitTime: number;
  signature: string;
  status: OutcomeStatus;
  netR: number;
  predictedWinRatePct: number;
}

export interface WalkForwardSummary {
  trades: number;
  wins: number;
  winRatePct: number | null;
  /** Acerto que a memória "prometia" em média no momento de cada entrada — para comparar com o realizado. */
  predictedWinRatePct: number | null;
  expectancyR: number | null;
  expectancyLowerR: number | null;
  /** Desvio-padrão do resultado por operação (R). */
  stdR: number | null;
  profitFactor: number | null;
  totalR: number;
  maxDrawdownR: number;
  tradesPerWeek: number;
  spanDays: number;
}

/**
 * Percorre as ocorrências em ordem cronológica. Em cada uma, a memória só
 * conhece as ocorrências que já tinham TERMINADO antes daquele instante;
 * se a assinatura passa no filtro e não há operação aberta, "opera" e
 * registra o resultado real. É a medida honesta de quanto o filtro
 * acerta FORA da amostra que o formou.
 */
export function walkForward(
  occs: PatternOccurrence[],
  indicators: IndicatorId[],
  profile: PatternProfile,
  costs: CostModel = DEFAULT_COSTS,
  /** Simula como se "hoje" fosse `asOfMs` (nada depois disso é conhecido). */
  asOfMs: number = Number.POSITIVE_INFINITY
): { trades: WalkForwardTrade[]; summary: WalkForwardSummary } {
  const decisions = occs.filter((o) => o.signalTime < asOfMs).sort((a, b) => a.signalTime - b.signalTime);
  const known = (occ: PatternOccurrence) => {
    const out = outcomeFor(occ, profile.targetR, costs);
    return out.status !== "pending" && out.exitTime <= asOfMs ? out : ({ status: "pending", netR: 0, exitTime: Infinity } as Outcome);
  };
  const resolved = decisions
    .map((occ) => ({ occ, out: known(occ) }))
    .filter((r) => r.out.status !== "pending")
    .sort((a, b) => a.out.exitTime - b.out.exitTime);

  const stats = new Map<string, SignatureStats>();
  const pooled = new Map<string, { wins: number; n: number }>();
  const trades: WalkForwardTrade[] = [];
  let ptr = 0;
  let busyUntil = -Infinity;

  for (const occ of decisions) {
    while (ptr < resolved.length && resolved[ptr].out.exitTime <= occ.signalTime) {
      const { occ: r, out } = resolved[ptr++];
      const key = signatureOf(r, indicators);
      let s = stats.get(key);
      if (!s) stats.set(key, (s = new SignatureStats()));
      s.add(out);
      const pk = poolKeyOf(key);
      const p = pooled.get(pk) ?? { wins: 0, n: 0 };
      p.n++;
      if (out.status === "win") p.wins++;
      pooled.set(pk, p);
    }
    if (occ.signalTime < busyUntil) continue; // uma operação por vez
    const key = signatureOf(occ, indicators);
    const s = stats.get(key);
    if (!s) continue;
    const p = pooled.get(poolKeyOf(key));
    const gate = evaluateGate(s, profile, p && p.n ? p.wins / p.n : null);
    if (!gate.pass) continue;
    const out = known(occ);
    if (out.status === "pending") continue; // sem desfecho ainda: não entra na conta
    trades.push({
      signalTime: occ.signalTime,
      exitTime: out.exitTime,
      signature: key,
      status: out.status,
      netR: out.netR,
      predictedWinRatePct: gate.adjustedWinRatePct,
    });
    busyUntil = out.exitTime;
  }

  const first = decisions[0]?.signalTime ?? 0;
  const last = decisions[decisions.length - 1]?.signalTime ?? 0;
  // (asOfMs já limita `decisions`)
  return { trades, summary: summarizeWalkForward(trades, Math.max(0, last - first)) };
}

export function summarizeWalkForward(trades: WalkForwardTrade[], spanMs: number): WalkForwardSummary {
  const spanDays = spanMs / 86_400_000;
  const n = trades.length;
  if (n === 0) {
    return {
      trades: 0,
      wins: 0,
      winRatePct: null,
      predictedWinRatePct: null,
      expectancyR: null,
      expectancyLowerR: null,
      stdR: null,
      profitFactor: null,
      totalR: 0,
      maxDrawdownR: 0,
      tradesPerWeek: 0,
      spanDays,
    };
  }
  let wins = 0;
  let sum = 0;
  let gw = 0;
  let gl = 0;
  let eq = 0;
  let peak = 0;
  let dd = 0;
  let pred = 0;
  for (const t of trades) {
    if (t.status === "win") wins++;
    sum += t.netR;
    if (t.netR > 0) gw += t.netR;
    else gl -= t.netR;
    eq += t.netR;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
    pred += t.predictedWinRatePct;
  }
  const mean = sum / n;
  const sd = n > 1 ? Math.sqrt(trades.reduce((a, t) => a + (t.netR - mean) ** 2, 0) / (n - 1)) : null;
  return {
    trades: n,
    wins,
    winRatePct: (wins / n) * 100,
    predictedWinRatePct: pred / n,
    expectancyR: mean,
    expectancyLowerR: sd === null ? null : mean - (CONFIDENCE_Z * sd) / Math.sqrt(n),
    stdR: sd,
    profitFactor: gl > 0 ? gw / gl : gw > 0 ? Infinity : null,
    totalR: eq,
    maxDrawdownR: dd,
    tradesPerWeek: spanDays > 0 ? n / (spanDays / 7) : 0,
    spanDays,
  };
}

/** Mesmos critérios das estratégias clássicas, aplicados ao walk-forward (que já é fora da amostra). */
export const PATTERN_ELIGIBILITY = { minTrades: 30, minProfitFactor: 1.1 };

export function patternEligibility(s: WalkForwardSummary): { eligible: boolean; reason: string } {
  if (s.trades < PATTERN_ELIGIBILITY.minTrades) {
    return { eligible: false, reason: `Walk-forward com só ${s.trades} operações (< ${PATTERN_ELIGIBILITY.minTrades}).` };
  }
  if ((s.profitFactor ?? 0) < PATTERN_ELIGIBILITY.minProfitFactor) {
    return { eligible: false, reason: `Profit factor do walk-forward ${(s.profitFactor ?? 0).toFixed(2)} < ${PATTERN_ELIGIBILITY.minProfitFactor}.` };
  }
  if ((s.expectancyLowerR ?? 0) <= 0) {
    return { eligible: false, reason: "Resultado do walk-forward sem confiança estatística (limite inferior de E[R] ≤ 0)." };
  }
  return { eligible: true, reason: "Walk-forward aprovado (fora da amostra, com custos)." };
}

export const CALIBRATION_THRESHOLDS = [50, 60, 70, 80, 90];

/**
 * Aprovação ESTÁVEL: o walk-forward precisa passar hoje E também como se
 * hoje fosse 7 e 14 dias atrás. Reavaliar a cada hora dava muitas chances
 * para um padrão sem vantagem passar por sorte em algum momento; exigir
 * três pontos separados no tempo corta isso sem atrasar quem é bom de fato.
 */
export const STABILITY_LOOKBACK_DAYS = [0, 7, 14];
