import { describe, expect, it } from "vitest";
import { deriveAdaptiveThresholds, percentile } from "../analysis/adaptive-thresholds";
import type { OrderFlowCandle } from "../engines/order-flow/order-flow-engine";

let ws = 0;
function candle(totalVolume: number, delta: number, open: number, close: number): OrderFlowCandle {
  ws += 1000;
  return {
    windowStart: ws,
    windowEnd: ws + 1000,
    open,
    high: Math.max(open, close),
    low: Math.min(open, close),
    close,
    totalVolume,
    buyVolume: totalVolume / 2 + delta / 2,
    sellVolume: totalVolume / 2 - delta / 2,
    delta,
    cumulativeDelta: delta,
    tradeCount: 1,
  };
}

describe("percentile", () => {
  it("calcula a mediana corretamente (array par)", () => {
    expect(percentile([1, 2, 3, 4], 0.5)).toBeCloseTo(2.5, 10);
  });

  it("calcula o mínimo e o máximo nos extremos", () => {
    const values = [5, 10, 15, 20];
    expect(percentile(values, 0)).toBe(5);
    expect(percentile(values, 1)).toBe(20);
  });

  it("retorna 0 para array vazio e o único valor para array de tamanho 1", () => {
    expect(percentile([], 0.5)).toBe(0);
    expect(percentile([42], 0.9)).toBe(42);
  });
});

describe("deriveAdaptiveThresholds", () => {
  it("usa fallback conservador quando há menos de 5 candles", () => {
    const candles = [candle(10, 1, 100, 101), candle(20, 2, 101, 102)];
    const result = deriveAdaptiveThresholds(candles);
    expect(result.source).toBe("fallback");
  });

  it("deriva thresholds da distribuição real (verificado à mão)", () => {
    // volumes: 10,20,30,40,50 (ordenado) -> p50=30, p75=40, p90=46
    // deltas absolutos: 1,2,3,4,5 -> p90=4.6
    // deslocamentos: todos = 1 -> p50=1 -> maxDisplacement = 0.5
    const candles = [
      candle(10, 1, 100, 101),
      candle(20, -2, 100, 101),
      candle(30, 3, 100, 101),
      candle(40, -4, 100, 101),
      candle(50, 5, 100, 101),
    ];
    const result = deriveAdaptiveThresholds(candles);

    expect(result.source).toBe("adaptive");
    expect(result.imbalanceMinVolume).toBeCloseTo(30, 10);
    // absorção compara o volume de UM lado: lados = 4.5,5.5,9,11,13.5,16.5,18,22,22.5,27.5 → p75 = 21
    expect(result.absorptionMinAggressiveVolume).toBeCloseTo(21, 10);
    expect(result.exhaustionMinVolume).toBeCloseTo(46, 10);
    expect(result.exhaustionMinAbsDelta).toBeCloseTo(4.6, 10);
    expect(result.absorptionMaxPriceDisplacement).toBeCloseTo(0.5, 10);
  });

  it("imbalance usa o volume dos NÍVEIS de preço (mesma grandeza que compara), não o do candle", () => {
    const candles = [10, 20, 30, 40, 50].map((v, i) => candle(v, i, 100, 101));
    const levels = [1, 2, 3, 4, 100].map((v, i) => ({ price: i, totalVolume: v, buyVolume: v / 2, sellVolume: v / 2, delta: 0, tradeCount: 1 }));
    expect(deriveAdaptiveThresholds(candles, levels).imbalanceMinVolume).toBeCloseTo(3, 10);
  });

  it("cai para o fallback de deslocamento quando todos os candles têm deslocamento zero", () => {
    const candles = Array.from({ length: 6 }, (_, i) => candle(10 + i, i, 100, 100)); // open===close
    const result = deriveAdaptiveThresholds(candles);
    expect(result.absorptionMaxPriceDisplacement).toBeGreaterThan(0); // usou fallback, não ficou 0
  });
});
