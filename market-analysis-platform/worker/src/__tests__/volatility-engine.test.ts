import { describe, expect, it } from "vitest";
import { computeVolatility } from "../engines/volatility/volatility-engine";
import type { OrderFlowCandle } from "../engines/order-flow/order-flow-engine";

let ws = 0;
function candle(high: number, low: number, close: number): OrderFlowCandle {
  ws += 1000;
  return {
    windowStart: ws,
    windowEnd: ws + 1000,
    open: close,
    high,
    low,
    close,
    totalVolume: 1,
    buyVolume: 0.5,
    sellVolume: 0.5,
    delta: 0,
    cumulativeDelta: 0,
    tradeCount: 1,
  };
}

describe("computeVolatility", () => {
  it("calcula o ATR% médio corretamente (verificado à mão)", () => {
    // candle1: (110-90)/100*100 = 20%; candle2: (105-95)/100*100 = 10%
    const candles = [candle(110, 90, 100), candle(105, 95, 100)];
    const result = computeVolatility(candles, 2);
    expect(result.averageTrueRangePct).toBeCloseTo(15, 10); // média de 20% e 10%
    expect(result.insufficientData).toBe(false);
  });

  it("respeita o lookback, usando só os candles mais recentes", () => {
    const candles = [candle(200, 0, 100), candle(101, 99, 100)]; // primeiro tem ATR% enorme
    const result = computeVolatility(candles, 1);
    expect(result.averageTrueRangePct).toBeCloseTo(2, 10); // só o segundo candle conta
  });

  it("retorna insuficiente para lista vazia de candles", () => {
    const result = computeVolatility([], 5);
    expect(result.insufficientData).toBe(true);
    expect(result.averageTrueRangePct).toBeNull();
  });

  it("lança erro para lookback não positivo", () => {
    expect(() => computeVolatility([candle(1, 1, 1)], 0)).toThrow();
  });
});
