import { describe, expect, it } from "vitest";
import { partialBar, runEarlyBacktest, detectEarly } from "../backtest/intrabar";
import type { Candle, StrategyDefinition } from "../signals/types";

const MIN = 60_000;
const M15 = 900_000;
const flat = (t: number, p: number, hi = p, lo = p): Candle => ({ openTime: t, open: p, high: hi, low: lo, close: p, volume: 1, closeTime: t + MIN - 1 });

/** Estratégia de teste: LONG quando a última vela (parcial) fecha acima de 101; stop 99, alvo 105. */
const fake: StrategyDefinition = {
  id: "range_breakout",
  name: "Teste",
  lookback: 2,
  detect: (w: Candle[]) => {
    const last = w[w.length - 1];
    if (last.close <= 101) return null;
    return { strategyId: "range_breakout", strategyName: "Teste", symbol: "X", interval: "15m", direction: "LONG", entryReference: last.close, stopLoss: 99, takeProfit: 105, rewardRisk: 2, candleCloseTime: last.closeTime, reasons: [], metrics: {} };
  },
} as unknown as StrategyDefinition;

function series(minutePrices: Array<[number, number, number]>, start = 0) {
  // [close, high, low] por minuto
  const minutes = minutePrices.map(([c, h, l], i) => ({ ...flat(start + i * MIN, c, h, l), open: i === 0 ? 100 : minutePrices[i - 1][0] }));
  const tf: Candle[] = [];
  for (let s = start; s + M15 <= start + minutes.length * MIN; s += M15) {
    const p = partialBar(new Map(minutes.map((m) => [m.openTime, m])), s, 15)!;
    tf.push({ ...p, closeTime: s + M15 - 1 });
  }
  return { minutes, tf };
}

describe("vela em movimento (velas de 1 min reais)", () => {
  it("vela parcial soma os minutos e não inventa minuto faltando", () => {
    const m = new Map([0, 1, 2].map((i) => [i * MIN, flat(i * MIN, 100 + i, 100 + i + 0.5, 100 + i - 0.5)]));
    expect(partialBar(m, 0, 3)).toMatchObject({ open: 100, high: 102.5, low: 99.5, close: 102, volume: 3, closeTime: 3 * MIN - 1 });
    m.delete(MIN);
    expect(partialBar(m, 0, 3)).toBeNull();
  });

  it("entra antes do fechamento quando a estratégia dispara na parcial e sai no alvo", () => {
    // 15 min em 100; na 2ª vela sobe para 102 nos primeiros minutos e depois 106.
    const prices: Array<[number, number, number]> = [];
    for (let i = 0; i < 15; i++) prices.push([100, 100.2, 99.8]);
    for (let i = 0; i < 15; i++) prices.push(i < 5 ? [100.5, 100.6, 100.4] : i < 10 ? [102, 102.2, 101.8] : [106, 106.2, 105.8]);
    for (let i = 0; i < 30; i++) prices.push([106, 106.1, 105.9]);
    const { minutes, tf } = series(prices);
    const trades = runEarlyBacktest(tf, minutes, fake, "X", "15m", () => undefined);
    expect(trades).toHaveLength(1);
    const t = trades[0];
    expect(t.entryTime).toBe(M15 + 10 * MIN); // checagem dos 10 min (aos 5 ainda estava em 100,5)
    expect(t.exitReason).toBe("target");
    expect(t.netR).toBeGreaterThan(0);
  });

  it("stop e alvo no mesmo minuto: conta o stop (pessimista)", () => {
    const prices: Array<[number, number, number]> = [];
    for (let i = 0; i < 15; i++) prices.push([100, 100.2, 99.8]);
    for (let i = 0; i < 15; i++) prices.push(i < 5 ? [102, 102.1, 101.9] : i === 5 ? [102, 106, 98] : [102, 102.1, 101.9]);
    for (let i = 0; i < 15; i++) prices.push([102, 102.1, 101.9]);
    const { minutes, tf } = series(prices);
    const [t] = runEarlyBacktest(tf, minutes, fake, "X", "15m", () => undefined);
    expect(t.exitReason).toBe("stop");
    expect(t.netR).toBeLessThan(-1); // perda do stop + custos
  });

  it("sem velas anteriores suficientes não detecta", () => {
    expect(detectEarly({ ...fake, lookback: 5 } as StrategyDefinition, [], flat(0, 110), "X", "15m")).toBeNull();
  });
});
