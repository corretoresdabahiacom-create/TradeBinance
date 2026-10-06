import { describe, expect, it } from "vitest";
import { driftPct, earlyTarget, estimateCosts, LatencyTracker, netEdgeProblem, volPerMinuteFromAtr } from "../bot/latency";

describe("medidor de tempos", () => {
  it("calcula p50/p95 e usa o padrão sem medidas suficientes", () => {
    const t = new LatencyTracker();
    expect(t.p95("order", 300)).toBe(300);
    for (let i = 1; i <= 100; i++) t.add("order", i);
    expect(t.stat("order")).toMatchObject({ n: 100, p50: 50, p95: 95, last: 100 });
    expect(t.p95("order", 300)).toBe(95);
    t.add("rest", Number.NaN);
    expect(t.stat("rest").n).toBe(0);
  });
  it("guarda só as últimas 300 medidas", () => {
    const t = new LatencyTracker();
    for (let i = 0; i < 400; i++) t.add("stream", i);
    expect(t.stat("stream").n).toBe(300);
    expect(t.stat("stream").p50).toBe(249);
  });
});

describe("modelo de custo com atraso", () => {
  it("deslocamento cresce com a raiz do tempo", () => {
    expect(driftPct(0.1, 60_000)).toBeCloseTo(0.165, 6);
    expect(driftPct(0.1, 15_000)).toBeCloseTo(0.0825, 6);
    expect(driftPct(0.1, 0)).toBe(0);
  });
  it("custos: taxa + meio spread + deslocamento; slippage medido maior prevalece na entrada", () => {
    const base = { volPctPerMin: 0.06, entryLatencyMs: 400, exitLatencyMs: 200, spreadPct: 0.002, feePctPerSide: 0.05, measuredSlippagePct: 0 };
    const c = estimateCosts(base);
    expect(c.entryPct).toBeCloseTo(0.05 + 0.001 + driftPct(0.06, 400), 9);
    expect(c.totalPct).toBeCloseTo(c.entryPct + c.exitPct, 9);
    expect(estimateCosts({ ...base, measuredSlippagePct: 0.08 }).entryPct).toBeCloseTo(0.13, 9);
  });
  it("recusa quando o alvo não paga custos ou os custos comem mais da metade do alvo", () => {
    const costs = estimateCosts({ volPctPerMin: 0.05, entryLatencyMs: 20_000, exitLatencyMs: 500, spreadPct: 0.01, feePctPerSide: 0.05, measuredSlippagePct: 0 });
    expect(netEdgeProblem(0.1, 0.5, costs)).toMatch(/não paga/);
    expect(netEdgeProblem(costs.totalPct * 1.5, 0.5, costs)).toMatch(/comeriam/);
    expect(netEdgeProblem(3, 1, costs)).toBeNull();
  });
  it("alvo antecipado só quando a saída escorrega além do que o backtest supõe", () => {
    const small = estimateCosts({ volPctPerMin: 0.01, entryLatencyMs: 100, exitLatencyMs: 50, spreadPct: 0.002, feePctPerSide: 0.05, measuredSlippagePct: 0 });
    expect(earlyTarget("LONG", 70_000, small, 0.05, 0.02)).toBe(70_000);
    const big = estimateCosts({ volPctPerMin: 0.2, entryLatencyMs: 100, exitLatencyMs: 2_000, spreadPct: 0.02, feePctPerSide: 0.05, measuredSlippagePct: 0 });
    const extra = big.exitPct - 0.05 - 0.02;
    expect(earlyTarget("LONG", 70_000, big, 0.05, 0.02)).toBeCloseTo(70_000 * (1 - extra / 100), 6);
    expect(earlyTarget("SHORT", 60_000, big, 0.05, 0.02)).toBeCloseTo(60_000 * (1 + extra / 100), 6);
  });
  it("volatilidade por minuto a partir do ATR", () => {
    expect(volPerMinuteFromAtr(600, 900_000, 60_000)).toBeCloseTo((600 / Math.sqrt(15) / 60_000) * 100, 9);
    expect(volPerMinuteFromAtr(0, 900_000, 60_000)).toBe(0);
  });
});

import { chaseProblem } from "../bot/bot";

describe("comparação de preço na entrada", () => {
  it("recusa entrada atrasada (a favor > 0,3R) e preço contra (> 0,5R rumo ao stop)", () => {
    // LONG: sinal em 100, stop 99 (1R = 1)
    expect(chaseProblem("LONG", 100, 99, 100.2)).toBeNull();
    expect(chaseProblem("LONG", 100, 99, 100.4)).toMatch(/atrasada/);
    expect(chaseProblem("LONG", 100, 99, 99.4)).toMatch(/contra/);
    // SHORT: sinal em 100, stop 101
    expect(chaseProblem("SHORT", 100, 101, 99.8)).toBeNull();
    expect(chaseProblem("SHORT", 100, 101, 99.5)).toMatch(/atrasada/);
    expect(chaseProblem("SHORT", 100, 101, 100.6)).toMatch(/contra/);
  });
});
