import { describe, expect, it } from "vitest";
import { findPivots } from "../engines/market-structure/market-structure-engine";
import type { OrderFlowCandle } from "../engines/order-flow/order-flow-engine";

let ws = 0;
function candle(high: number, low: number): OrderFlowCandle {
  ws += 1000;
  return {
    windowStart: ws,
    windowEnd: ws + 1000,
    open: (high + low) / 2,
    high,
    low,
    close: (high + low) / 2,
    totalVolume: 1,
    buyVolume: 0.5,
    sellVolume: 0.5,
    delta: 0,
    cumulativeDelta: 0,
    tradeCount: 1,
  };
}

describe("findPivots — detecção básica", () => {
  it("detecta um pivô de máxima local com pivotLength=1", () => {
    // highs: 90, 100, 95 -> índice 1 é máxima local
    const candles = [candle(90, 1), candle(100, 1), candle(95, 1)];
    const pivots = findPivots(candles, 1);
    expect(pivots).toEqual([{ type: "high", index: 1, timestamp: candles[1].windowEnd, price: 100 }]);
  });

  it("detecta um pivô de mínima local com pivotLength=1", () => {
    // lows: 50, 40, 45 -> índice 1 é mínima local
    const candles = [candle(200, 50), candle(200, 40), candle(200, 45)];
    const pivots = findPivots(candles, 1);
    expect(pivots).toEqual([{ type: "low", index: 1, timestamp: candles[1].windowEnd, price: 40 }]);
  });

  it("um candle pode ser pivô de máxima e mínima simultaneamente (spike)", () => {
    const candles = [candle(100, 50), candle(150, 20), candle(100, 50)];
    const pivots = findPivots(candles, 1);
    expect(pivots).toHaveLength(2);
    expect(pivots.find((p) => p.type === "high")?.price).toBe(150);
    expect(pivots.find((p) => p.type === "low")?.price).toBe(20);
  });

  it("empate entre vizinhos impede a classificação como pivô (caso especial documentado)", () => {
    // highs: 100, 100, 95 -> índice 1 empata com índice 0, não é pivô
    const candles = [candle(100, 1), candle(100, 1), candle(95, 1)];
    const pivots = findPivots(candles, 1);
    expect(pivots.filter((p) => p.type === "high")).toEqual([]);
  });

  it("não encontra pivôs quando não há candles suficientes para a janela", () => {
    const candles = [candle(100, 1), candle(110, 1)];
    expect(findPivots(candles, 1)).toEqual([]);
  });

  it("retorna array vazio para lista de candles vazia", () => {
    expect(findPivots([], 1)).toEqual([]);
  });

  it("lança erro para pivotLength não positivo", () => {
    expect(() => findPivots([candle(100, 1)], 0)).toThrow();
    expect(() => findPivots([candle(100, 1)], -1)).toThrow();
  });

  it("respeita pivotLength maior que 1 (exige mais candles de cada lado)", () => {
    // Com pivotLength=2, o candle de índice 2 precisa ser máxima entre os 2 de cada lado.
    const highs = [80, 90, 100, 85, 70];
    const candles = highs.map((h) => candle(h, 1));
    const pivots = findPivots(candles, 2);
    expect(pivots).toEqual([{ type: "high", index: 2, timestamp: candles[2].windowEnd, price: 100 }]);
  });
});
