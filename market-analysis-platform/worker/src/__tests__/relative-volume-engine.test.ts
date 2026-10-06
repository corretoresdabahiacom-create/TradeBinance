import { describe, expect, it } from "vitest";
import { computeRelativeVolume } from "../engines/relative-volume/relative-volume-engine";
import type { OrderFlowCandle } from "../engines/order-flow/order-flow-engine";

let ws = 0;
function candle(totalVolume: number): OrderFlowCandle {
  ws += 1000;
  return {
    windowStart: ws,
    windowEnd: ws + 1000,
    open: 100,
    high: 100,
    low: 100,
    close: 100,
    totalVolume,
    buyVolume: totalVolume / 2,
    sellVolume: totalVolume / 2,
    delta: 0,
    cumulativeDelta: 0,
    tradeCount: 1,
  };
}

describe("computeRelativeVolume", () => {
  it("calcula a razão entre o volume atual e a média do histórico (verificado à mão)", () => {
    // histórico: 10, 20, 30 (média=20); atual: 40 -> relativeVolume = 40/20 = 2
    const candles = [candle(10), candle(20), candle(30), candle(40)];
    const result = computeRelativeVolume(candles, 3);

    expect(result.averageVolume).toBeCloseTo(20, 10);
    expect(result.relativeVolume).toBeCloseTo(2, 10);
    expect(result.insufficientData).toBe(false);
  });

  it("respeita o lookback, usando só os N candles anteriores mais recentes", () => {
    // histórico completo seria [10,20,30], mas lookback=1 usa só [30]
    const candles = [candle(10), candle(20), candle(30), candle(60)];
    const result = computeRelativeVolume(candles, 1);
    expect(result.averageVolume).toBeCloseTo(30, 10);
    expect(result.relativeVolume).toBeCloseTo(2, 10);
  });

  it("retorna insuficiente com menos de 2 candles no total", () => {
    expect(computeRelativeVolume([candle(10)], 5).insufficientData).toBe(true);
    expect(computeRelativeVolume([], 5).insufficientData).toBe(true);
  });

  it("retorna insuficiente quando a média histórica é exatamente zero (evita divisão por zero)", () => {
    const candles = [candle(0), candle(0), candle(10)];
    const result = computeRelativeVolume(candles, 2);
    expect(result.insufficientData).toBe(true);
    expect(result.relativeVolume).toBeNull();
  });

  it("lança erro para lookback não positivo", () => {
    expect(() => computeRelativeVolume([candle(1), candle(2)], 0)).toThrow();
    expect(() => computeRelativeVolume([candle(1), candle(2)], -1)).toThrow();
  });
});
