import { describe, expect, it } from "vitest";
import { benjaminiHochberg, meanPValue, studentTail } from "../backtest/multiple-testing";
import { evaluateEligibility, rejectLuckyResults, type BacktestTrade } from "../backtest/engine";

function rng(seed: number) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}
const trade = (entryTime: number, netR: number) => ({ entryTime, exitTime: entryTime, netR, netPct: netR, riskPct: 1 }) as BacktestTrade;
/** 200 operações de alvo 2R / stop 1R com a chance de acerto dada (1/3 = nenhuma vantagem). */
const combo = (rand: () => number, win: number) => evaluateEligibility(Array.from({ length: 200 }, (_, i) => trade(i, rand() < win ? 2 : -1)), 0, 200);

describe("correção por múltiplos testes", () => {
  it("cauda da t de Student confere com a tabela", () => {
    expect(studentTail(1, 1)).toBeCloseTo(0.25, 6);
    expect(studentTail(1.8125, 10)).toBeCloseTo(0.05, 4);
    expect(studentTail(-1.8125, 10)).toBeCloseTo(0.95, 4);
    expect(studentTail(1.6449, 5000)).toBeCloseTo(0.05, 3);
    expect(meanPValue(1, null, 1)).toBe(1);
  });

  it("Benjamini-Hochberg aprova até o maior p que cabe na sua posição", () => {
    // limites com q=0,05 e m=5: 0,01 0,02 0,03 0,04 0,05 → 0,025 falha na posição 2, mas 0,029 passa na 3 e leva junto
    expect(benjaminiHochberg([0.029, 0.005, 0.6, 0.025, 0.9], 0.05)).toEqual([true, true, false, true, false]);
    expect(benjaminiHochberg([], 0.1)).toEqual([]);
  });

  it("sem vantagem real, reprova quase tudo que o critério individual deixava passar; com vantagem real, aprova", () => {
    const rand = rng(7);
    let before = 0;
    let after = 0;
    for (let run = 0; run < 40; run++) {
      const noise = Array.from({ length: 30 }, () => combo(rand, 1 / 3));
      before += noise.filter((r) => r.eligible).length;
      after += rejectLuckyResults(noise).filter((r) => r.eligible).length;
    }
    expect(before).toBeGreaterThan(30);
    expect(after).toBeLessThan(before / 5);
    const mixed = rejectLuckyResults([...Array.from({ length: 29 }, () => combo(rand, 1 / 3)), combo(rand, 0.65)]);
    expect(mixed[29].eligible).toBe(true);
  });

  it("nunca aprova quem já estava reprovado", () => {
    const bad = evaluateEligibility(Array.from({ length: 100 }, (_, i) => trade(i, i < 60 ? -1 : 2)), 0, 100);
    expect(bad.eligible).toBe(false);
    expect(rejectLuckyResults([bad])[0]).toEqual(bad);
  });
});
