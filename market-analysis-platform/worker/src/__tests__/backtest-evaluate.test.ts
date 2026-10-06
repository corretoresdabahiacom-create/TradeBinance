import { describe, expect, it } from "vitest";
import { evaluateSetupAtHorizon } from "../engines/backtesting/backtest-engine";
import type { BacktestSetup } from "../engines/backtesting/backtest-engine";
import type { OrderFlowCandle } from "../engines/order-flow/order-flow-engine";

let ws = 0;
function candle(open: number, high: number, low: number, close: number): OrderFlowCandle {
  ws += 1000;
  return {
    windowStart: ws,
    windowEnd: ws + 1000,
    open,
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

function setup(overrides: Partial<BacktestSetup> = {}): BacktestSetup {
  return {
    symbol: "BTCUSDT",
    timestamp: 0,
    entryPrice: 100,
    direction: "bullish",
    score: 5,
    confluenceFactors: [],
    poc: null,
    vah: null,
    val: null,
    delta: 0,
    imbalanceSummary: null,
    marketStructureDirection: "bullish",
    candleIndex: 0,
    ...overrides,
  };
}

describe("evaluateSetupAtHorizon — prevenção de lookahead bias", () => {
  it("retorna null quando não há candles suficientes à frente para o horizonte", () => {
    const candles = [candle(100, 100, 100, 100), candle(101, 101, 101, 101)];
    const s = setup({ candleIndex: 0 });
    // horizonte 3, mas só existe 1 candle depois do índice 0
    expect(evaluateSetupAtHorizon(s, candles, 3, { kind: "excursionOnly" })).toBeNull();
  });

  it("nunca usa o próprio candle de sinal (candleIndex) na avaliação", () => {
    // Candle de sinal com valores extremos que, se usados, distorceriam o resultado.
    const candles = [
      candle(100, 99999, -99999, 100), // candleIndex=0, valores absurdos de propósito
      candle(100, 105, 95, 102),
    ];
    const s = setup({ candleIndex: 0, entryPrice: 100 });
    const result = evaluateSetupAtHorizon(s, candles, 1, { kind: "excursionOnly" });
    expect(result).not.toBeNull();
    expect(result!.favorableExcursionPct).toBeCloseTo(5, 10); // baseado só no candle 1 (high=105)
    expect(result!.adverseExcursionPct).toBeCloseTo(5, 10); // baseado só no candle 1 (low=95)
  });
});

describe("evaluateSetupAtHorizon — modo excursionOnly (verificado à mão)", () => {
  it("calcula retorno, MFE e MAE corretamente para um setup bullish", () => {
    const candles = [
      candle(100, 100, 100, 100), // índice 0: sinal, entry=100
      candle(100, 108, 97, 104), // índice 1
      candle(104, 110, 102, 103), // índice 2
      candle(103, 106, 99, 105), // índice 3 (fecha o horizonte=3)
    ];
    const s = setup({ candleIndex: 0, entryPrice: 100, direction: "bullish" });
    const result = evaluateSetupAtHorizon(s, candles, 3, { kind: "excursionOnly" });

    // path = candles[1..3]; maxHigh=110 (idx2), minLow=97 (idx1); exit=close do idx3=105
    expect(result!.exitPrice).toBe(105);
    expect(result!.returnPct).toBeCloseTo(5, 10); // (105-100)/100*100
    expect(result!.favorableExcursionPct).toBeCloseTo(10, 10); // (110-100)/100*100
    expect(result!.adverseExcursionPct).toBeCloseTo(3, 10); // (100-97)/100*100
    expect(result!.outcome).toBe("win");
  });

  it("calcula corretamente para um setup bearish (caso simétrico)", () => {
    const candles = [
      candle(100, 100, 100, 100),
      candle(100, 103, 92, 96),
      candle(96, 105, 90, 98),
      candle(98, 101, 94, 95),
    ];
    const s = setup({ candleIndex: 0, entryPrice: 100, direction: "bearish" });
    const result = evaluateSetupAtHorizon(s, candles, 3, { kind: "excursionOnly" });

    // path=[1..3]; maxHigh=105(idx2), minLow=90(idx2); exit=close idx3=95
    expect(result!.exitPrice).toBe(95);
    expect(result!.returnPct).toBeCloseTo(5, 10); // bearish: (100-95)/100*100 = 5
    expect(result!.favorableExcursionPct).toBeCloseTo(10, 10); // (100-90)/100*100
    expect(result!.adverseExcursionPct).toBeCloseTo(5, 10); // (105-100)/100*100
    expect(result!.outcome).toBe("win");
  });

  it("classifica outcome=loss quando o retorno final é negativo", () => {
    const candles = [candle(100, 100, 100, 100), candle(100, 101, 95, 96)];
    const s = setup({ candleIndex: 0, entryPrice: 100, direction: "bullish" });
    const result = evaluateSetupAtHorizon(s, candles, 1, { kind: "excursionOnly" });
    expect(result!.outcome).toBe("loss");
    expect(result!.returnPct).toBeCloseTo(-4, 10);
  });
});

describe("evaluateSetupAtHorizon — modo stopTarget", () => {
  const exitRule = { kind: "stopTarget" as const, stopDistance: 5, rMultiple: 2 }; // stop=5, target=10

  it("detecta target atingido (bullish) e retorna o outcome win com o retorno correto", () => {
    const candles = [
      candle(100, 100, 100, 100), // sinal
      candle(100, 108, 98, 104), // não atinge target(110) nem stop(95)
      candle(104, 111, 103, 109), // atinge target (high=111 >= 110)
    ];
    const s = setup({ candleIndex: 0, entryPrice: 100, direction: "bullish" });
    const result = evaluateSetupAtHorizon(s, candles, 2, exitRule);

    expect(result!.outcome).toBe("win");
    expect(result!.exitPrice).toBe(110);
    expect(result!.returnPct).toBeCloseTo(10, 10);
  });

  it("detecta stop atingido (bullish) e retorna o outcome loss com o retorno correto", () => {
    const candles = [
      candle(100, 100, 100, 100),
      candle(100, 103, 94, 96), // atinge stop (low=94 <= 95)
    ];
    const s = setup({ candleIndex: 0, entryPrice: 100, direction: "bullish" });
    const result = evaluateSetupAtHorizon(s, candles, 1, exitRule);

    expect(result!.outcome).toBe("loss");
    expect(result!.exitPrice).toBe(95);
    expect(result!.returnPct).toBeCloseTo(-5, 10);
  });

  it("convenção conservadora: se stop e target são atingidos no mesmo candle, o stop prevalece", () => {
    const candles = [
      candle(100, 100, 100, 100),
      candle(100, 120, 80, 100), // low=80 (stop) E high=120 (target) no mesmo candle
    ];
    const s = setup({ candleIndex: 0, entryPrice: 100, direction: "bullish" });
    const result = evaluateSetupAtHorizon(s, candles, 1, exitRule);

    expect(result!.outcome).toBe("loss");
    expect(result!.exitPrice).toBe(95); // stopPrice, não targetPrice
  });

  it("retorna outcome='none' quando nem stop nem target são atingidos no horizonte", () => {
    const candles = [
      candle(100, 100, 100, 100),
      candle(100, 102, 98, 101),
      candle(101, 103, 99, 102),
    ];
    const s = setup({ candleIndex: 0, entryPrice: 100, direction: "bullish" });
    const result = evaluateSetupAtHorizon(s, candles, 2, exitRule);

    expect(result!.outcome).toBe("none");
    expect(result!.exitPrice).toBe(102); // close do último candle do horizonte
  });

  it("funciona simetricamente para setups bearish", () => {
    const candles = [
      candle(100, 100, 100, 100),
      candle(100, 106, 89, 90), // atinge stop bearish (high=106 >= 105)
    ];
    const s = setup({ candleIndex: 0, entryPrice: 100, direction: "bearish" });
    const result = evaluateSetupAtHorizon(s, candles, 1, exitRule);

    expect(result!.outcome).toBe("loss");
    expect(result!.exitPrice).toBe(105);
    expect(result!.returnPct).toBeCloseTo(-5, 10);
  });
});
