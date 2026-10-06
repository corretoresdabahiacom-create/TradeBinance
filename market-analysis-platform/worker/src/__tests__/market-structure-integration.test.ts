import { describe, expect, it } from "vitest";
import { analyzeMarketStructure } from "../engines/market-structure/market-structure-engine";
import type { OrderFlowCandle } from "../engines/order-flow/order-flow-engine";

let ws = 0;
function candle(high: number, low = 1): OrderFlowCandle {
  ws += 1000;
  return {
    windowStart: ws,
    windowEnd: ws + 1000,
    open: high,
    high,
    low,
    close: high,
    totalVolume: 1,
    buyVolume: 0.5,
    sellVolume: 0.5,
    delta: 0,
    cumulativeDelta: 0,
    tradeCount: 1,
  };
}

describe("analyzeMarketStructure — integração findPivots + classifyStructure", () => {
  // Lows constantes (todos =1) garantem que nenhum pivô de mínima seja
  // detectado, isolando o teste apenas na sequência de máximas.
  //
  // highs: 90, 100, 95, 110, 98, 105, 92, 120, 99  (pivotLength=1)
  // Pivôs de máxima esperados (índices 1,3,5,7): 100, 110, 105, 120
  //   idx1=100 -> primeiro pivô, sem evento
  //   idx3=110 -> HH (100->110) -> BOS, neutral->bullish
  //   idx5=105 -> LH (110->105) -> informativo, continua bullish
  //   idx7=120 -> HH (105->120) -> BOS de continuação, continua bullish
  it("reproduz a sequência HH->BOS, LH, HH->BOS documentada no código", () => {
    const highs = [90, 100, 95, 110, 98, 105, 92, 120, 99];
    const candles = highs.map((h) => candle(h));

    const result = analyzeMarketStructure(candles, { pivotLength: 1 });

    expect(result.events.map((e) => ({ type: e.type, label: e.label, price: e.price }))).toEqual([
      { type: "BOS", label: "HH", price: 110 },
      { type: "LH", label: "LH", price: 105 },
      { type: "BOS", label: "HH", price: 120 },
    ]);
    expect(result.finalDirection).toBe("bullish");
  });

  it("não gera nenhum evento nem direção quando não há candles suficientes para um pivô", () => {
    const candles = [candle(100), candle(105)];
    const result = analyzeMarketStructure(candles, { pivotLength: 2 });
    expect(result.events).toEqual([]);
    expect(result.finalDirection).toBe("neutral");
  });
});
