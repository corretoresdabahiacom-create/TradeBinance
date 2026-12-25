import { describe, expect, it } from "vitest";
import { forwardTest } from "../forward-test";
import { catalogHoldout, catalogSlots, buildList } from "../time-catalog";
import type { CatalogRow } from "../signal-catalog";
import type { ChartCandle } from "../chart-overlays";

const M15 = 900_000;
const T0 = Date.UTC(2026, 9, 1);
const candle = (i: number, h: number, l: number, c = 100, closed = true): ChartCandle => ({ t: T0 + i * M15, o: 100, h, l, c, v: 1, closed });
const signal = (i: number, over: Partial<CatalogRow> = {}): CatalogRow => ({
  ts: T0 + i * M15 + 3_000, kind: "signal", symbol: "BTCUSDT", interval: "15m", strategy: "A", direction: "LONG",
  entry: 100, stop: 99, target: 102, approved: false, traded: false, resultUsd: null, exitReason: null, ...over,
});
const run = (rows: CatalogRow[], cs: ChartCandle[]) => forwardTest(rows, () => cs);

describe("teste em frente dos sinais", () => {
  it("alvo, stop e venda, com custos em R", () => {
    expect(run([signal(0)], [candle(0, 101, 99.5), candle(1, 102, 100)])[0]).toMatchObject({ n: 1, wins: 1, avgR: expect.closeTo(1.86, 6) });
    expect(run([signal(0)], [candle(0, 101, 99)])[0].avgR).toBeCloseTo(-1.19, 6);
    expect(run([signal(0, { direction: "SHORT", stop: 101, target: 98 })], [candle(0, 100.5, 98)])[0].avgR).toBeCloseTo(1.86, 6);
  });
  it("stop e alvo na mesma vela: conta o stop", () => {
    expect(run([signal(0)], [candle(0, 103, 98)])[0]).toMatchObject({ n: 1, wins: 0 });
  });
  it("não usa a vela anterior ao sinal nem vela ainda aberta", () => {
    expect(run([signal(1)], [candle(0, 103, 99.5), candle(1, 100.5, 99.5), candle(2, 103, 99.5, 100, false)])[0]).toMatchObject({ n: 0, open: 1 });
  });
  it("sinal sobreposto não conta duas vezes; depois da saída volta a contar", () => {
    const cs = [candle(0, 101, 99.5), candle(1, 101, 99.5), candle(2, 102, 99.5), candle(3, 102, 99.5)];
    expect(run([signal(0), signal(1), signal(2), signal(3)], cs)[0].n).toBe(2);
  });
  it("encerra no fechamento após 48 velas", () => {
    const g = run([signal(0)], Array.from({ length: 60 }, (_, i) => candle(i, 101, 99.5, 100.5)))[0];
    expect(g.avgR).toBeCloseTo(0.36, 6);
  });
  it("separa aprovados de reprovados e só conclui com 300 operações", () => {
    const cs = Array.from({ length: 400 }, (_, i) => candle(i, i % 3 ? 102 : 101, i % 3 ? 99.5 : 99));
    const g = run([signal(0, { approved: true }), ...Array.from({ length: 299 }, (_, i) => signal(i))], cs);
    expect(g.map((x) => [x.approved, x.n, x.verdict])).toEqual([[false, 299, "coletando"], [true, 1, "coletando"]]);
    expect(run(Array.from({ length: 300 }, (_, i) => signal(i)), cs)[0].verdict).toBe("vantagem");
  });
});

/** 40 dias de 15 min em ruído; às 14:00 UTC (11:00 em Brasília), opcionalmente, alta real de ~1,5%. */
function market(edge: boolean): ChartCandle[] {
  let s = 11;
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: 40 * 96 }, (_, i) => {
    const c = 100 * (1 + (r() - 0.5) * 0.02 + (edge && i % 96 === 56 ? 0.015 : 0));
    return candle(i, Math.max(100, c), Math.min(100, c), c);
  });
}

describe("catálogo: sorte ou padrão?", () => {
  const p = { minWinPct: 55, minSamples: 10, costPct: 0.14 };
  it("em ruído puro vários horários passam nos filtros, mas nenhum resiste e a prova fora da amostra perde", () => {
    const st = catalogSlots(market(false), p);
    expect(st.filter((x) => x.direction).length).toBeGreaterThan(3);
    expect(st.filter((x) => x.robust)).toEqual([]);
    expect(catalogHoldout(market(false), p)!.avgNetPct).toBeLessThan(0);
  });
  it("um padrão de verdade resiste, e a lista pode conter só ele", () => {
    const st = catalogSlots(market(true), p);
    expect(st.filter((x) => x.robust).map((x) => [x.slot, x.direction])).toEqual([["11:00", "LONG"]]);
    const list = buildList(st, { date: "2026-12-25", from: "00:00", to: "23:59", interval: "15m", symbol: "BTCUSDT", onlyRobust: true });
    expect(list).toHaveLength(1);
  });
  it("sem velas não inventa resultado", () => expect(catalogHoldout([], p)).toBeNull());
});
