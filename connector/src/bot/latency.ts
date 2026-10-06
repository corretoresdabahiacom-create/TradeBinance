/**
 * TEMPOS REAIS medidos durante a operação — nada é suposto quando há medida:
 *
 *  - signal:   fechamento da vela na Binance → robô decidir (o robô só vê a vela depois que ela fecha);
 *  - rest:     ida e volta de uma consulta pública à Binance (base do tempo de execução no Paper);
 *  - order:    envio da ordem a mercado → resposta da Binance (Testnet/Real);
 *  - stream:   negócio acontece na Binance → chega ao connector (já descontada a diferença de relógio);
 *  - slippage: preço executado pior que o de referência na decisão, em % (positivo = pior);
 *  - exit:     saída executada pior que o gatilho (stop/alvo), em % (positivo = pior).
 *
 * Com essas medidas o robô estima quanto o preço pode andar contra ele enquanto a ordem viaja, e só entra quando o lucro
 * esperado cobre taxas + spread + esse deslocamento. Medida não é garantia: o mercado pode andar mais que o p95.
 */
export type LatencyKind = "signal" | "rest" | "order" | "stream" | "slippage" | "exit";
export const LATENCY_KINDS: LatencyKind[] = ["signal", "rest", "order", "stream", "slippage", "exit"];

export interface LatencyStat {
  n: number;
  p50: number | null;
  p95: number | null;
  last: number | null;
}

export type LatencySnapshot = Record<LatencyKind, LatencyStat> & { clockOffsetMs: number | null };

const MAX_SAMPLES = 300;

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export class LatencyTracker {
  private readonly samples: Record<LatencyKind, number[]> = { signal: [], rest: [], order: [], stream: [], slippage: [], exit: [] };
  /** Relógio da Binance − relógio local (ms), da última sincronização. */
  clockOffsetMs: number | null = null;

  add(kind: LatencyKind, value: number): void {
    if (!Number.isFinite(value)) return;
    const arr = this.samples[kind];
    arr.push(value);
    if (arr.length > MAX_SAMPLES) arr.splice(0, arr.length - MAX_SAMPLES);
  }

  stat(kind: LatencyKind): LatencyStat {
    const arr = this.samples[kind];
    const sorted = [...arr].sort((a, b) => a - b);
    return { n: arr.length, p50: percentile(sorted, 50), p95: percentile(sorted, 95), last: arr.length ? arr[arr.length - 1] : null };
  }

  /** p95 do tipo pedido, ou o padrão quando ainda não há medida suficiente. */
  p95(kind: LatencyKind, fallback: number, minSamples = 5): number {
    const s = this.stat(kind);
    return s.n >= minSamples && s.p95 !== null ? s.p95 : fallback;
  }

  snapshot(): LatencySnapshot {
    const out = { clockOffsetMs: this.clockOffsetMs } as LatencySnapshot;
    for (const k of LATENCY_KINDS) {
      const s = this.stat(k);
      const round = (v: number | null) => (v === null ? null : k === "slippage" || k === "exit" ? Math.round(v * 10_000) / 10_000 : Math.round(v));
      out[k] = { n: s.n, p50: round(s.p50), p95: round(s.p95), last: round(s.last) };
    }
    return out;
  }
}

/** Um só medidor para o processo (coletor + robô). */
export const latency = new LatencyTracker();

// ═══════════════════════════ modelo de custo ═══════════════════════════

export interface CostInput {
  /** Volatilidade típica por minuto, em % do preço (ex.: ATR de 1 min / preço × 100). */
  volPctPerMin: number;
  /** Tempo entre decidir e a ordem executar (ms). */
  entryLatencyMs: number;
  /** Tempo entre o preço tocar o alvo/stop e a saída executar (ms). */
  exitLatencyMs: number;
  /** Spread atual (ask − bid) em % do preço; 0 se desconhecido. */
  spreadPct: number;
  /** Taxa por lado em % (taker 0,05%). */
  feePctPerSide: number;
  /** Slippage p95 medido em % (0 se ainda não há medida). */
  measuredSlippagePct: number;
}

export interface CostEstimate {
  /** Deslocamento esperado contra nós durante a viagem da ordem de entrada (%, p95). */
  entryDriftPct: number;
  exitDriftPct: number;
  /** Custo de entrar (taxa + meio spread + deslocamento, ou o slippage medido se for maior). */
  entryPct: number;
  exitPct: number;
  totalPct: number;
}

/** Fator de 95% (unilateral) para o deslocamento aleatório no tempo de latência. */
const Z95 = 1.65;

/** Quanto o preço pode andar em `ms` (p95), com volatilidade por minuto `volPctPerMin` (passeio aleatório: cresce com √t). */
export function driftPct(volPctPerMin: number, ms: number): number {
  if (!(volPctPerMin > 0) || !(ms > 0)) return 0;
  return Z95 * volPctPerMin * Math.sqrt(ms / 60_000);
}

export function estimateCosts(i: CostInput): CostEstimate {
  const half = Math.max(0, i.spreadPct) / 2;
  const entryDriftPct = driftPct(i.volPctPerMin, i.entryLatencyMs);
  const exitDriftPct = driftPct(i.volPctPerMin, i.exitLatencyMs);
  const entryPct = i.feePctPerSide + Math.max(half + entryDriftPct, i.measuredSlippagePct);
  const exitPct = i.feePctPerSide + half + exitDriftPct;
  return { entryDriftPct, exitDriftPct, entryPct, exitPct, totalPct: entryPct + exitPct };
}

/**
 * Ganho LÍQUIDO esperado: o alvo precisa pagar os custos e atrasos medidos e ainda sobrar pelo menos metade do ganho bruto
 * (custos podem consumir no máximo `maxCostShare` do alvo). Devolve o motivo da recusa (em português) ou null se compensa.
 */
export function netEdgeProblem(rewardPct: number, riskPct: number, costs: CostEstimate, maxCostShare = 0.5): string | null {
  const netReward = rewardPct - costs.totalPct;
  if (netReward <= 0) {
    return `O alvo (${rewardPct.toFixed(2)}%) não paga os custos e atrasos medidos (${costs.totalPct.toFixed(2)}%): sem lucro possível.`;
  }
  if (costs.totalPct > rewardPct * maxCostShare) {
    return `Custos e atrasos medidos (${costs.totalPct.toFixed(2)}%) comeriam mais de ${Math.round(maxCostShare * 100)}% do alvo (${rewardPct.toFixed(2)}%); risco no stop ${(riskPct + costs.totalPct).toFixed(2)}%.`;
  }
  return null;
}

/**
 * "Sair antes": puxa o alvo para dentro pelo tanto que a saída pode escorregar ALÉM do que o backtest já considera
 * (`assumedExitPct`). Assim a ordem de alvo executa antes de o preço voltar, sem mudar o que foi medido no backtest.
 */
export function earlyTarget(direction: "LONG" | "SHORT", target: number, costs: CostEstimate, feePctPerSide: number, assumedExitPct: number): number {
  const extra = Math.max(0, costs.exitPct - feePctPerSide - assumedExitPct);
  if (extra <= 0) return target;
  return direction === "LONG" ? target * (1 - extra / 100) : target * (1 + extra / 100);
}

/** Volatilidade por minuto (%) a partir do ATR do tempo gráfico: ATR/√(minutos da vela)/preço. */
export function volPerMinuteFromAtr(atr: number, intervalMs: number, price: number): number {
  if (!(atr > 0) || !(price > 0) || !(intervalMs > 0)) return 0;
  return (atr / Math.sqrt(intervalMs / 60_000) / price) * 100;
}
