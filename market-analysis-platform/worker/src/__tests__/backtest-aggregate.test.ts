import { describe, expect, it } from "vitest";
import {
  aggregateOutcomes,
  runBacktest,
  runBacktestGrouped,
  splitDevelopmentValidation,
} from "../engines/backtesting/backtest-engine";
import type { BacktestSetup, SetupHorizonOutcome } from "../engines/backtesting/backtest-engine";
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

function outcome(overrides: Partial<SetupHorizonOutcome>): SetupHorizonOutcome {
  return {
    setup: setup(),
    horizon: 1,
    exitPrice: 100,
    returnPct: 0,
    favorableExcursionPct: 0,
    adverseExcursionPct: 0,
    outcome: "none",
    ...overrides,
  };
}

describe("aggregateOutcomes — nunca exibir taxa sem amostra", () => {
  it("retorna tudo null/zero para amostra vazia (nunca inventa uma taxa)", () => {
    const result = aggregateOutcomes([], 5);
    expect(result).toEqual({
      horizon: 5,
      sampleSize: 0,
      wins: 0,
      losses: 0,
      undetermined: 0,
      winRate: null,
      averageReturnPct: null,
      averageFavorableExcursionPct: null,
      averageAdverseExcursionPct: null,
      profitFactor: null,
    });
  });

  it("calcula winRate, retorno médio e profitFactor corretamente (verificado à mão)", () => {
    // 3 wins (+10, +5, +5) e 2 losses (-5, -5); undetermined=1 (0%)
    const outcomes = [
      outcome({ outcome: "win", returnPct: 10 }),
      outcome({ outcome: "win", returnPct: 5 }),
      outcome({ outcome: "win", returnPct: 5 }),
      outcome({ outcome: "loss", returnPct: -5 }),
      outcome({ outcome: "loss", returnPct: -5 }),
      outcome({ outcome: "none", returnPct: 0 }),
    ];
    const result = aggregateOutcomes(outcomes, 3);

    expect(result.sampleSize).toBe(6);
    expect(result.wins).toBe(3);
    expect(result.losses).toBe(2);
    expect(result.undetermined).toBe(1);
    expect(result.winRate).toBeCloseTo(3 / 5, 10); // undetermined fora do denominador
    expect(result.averageReturnPct).toBeCloseTo((10 + 5 + 5 - 5 - 5 + 0) / 6, 10);
    // grossProfit=20, grossLoss=10 -> profitFactor=2
    expect(result.profitFactor).toBeCloseTo(2, 10);
  });

  it("profitFactor é Infinity quando só há ganhos (sem dividir por zero)", () => {
    const outcomes = [outcome({ outcome: "win", returnPct: 5 }), outcome({ outcome: "win", returnPct: 3 })];
    const result = aggregateOutcomes(outcomes, 1);
    expect(result.profitFactor).toBe(Infinity);
  });

  it("profitFactor é null quando todos os retornos são exatamente zero (sem ganho nem perda)", () => {
    const outcomes = [outcome({ outcome: "none", returnPct: 0 }), outcome({ outcome: "none", returnPct: 0 })];
    const result = aggregateOutcomes(outcomes, 1);
    expect(result.profitFactor).toBeNull();
  });

  it("winRate é null quando não há nenhum win/loss decidido (só undetermined)", () => {
    const outcomes = [outcome({ outcome: "none" }), outcome({ outcome: "none" })];
    const result = aggregateOutcomes(outcomes, 1);
    expect(result.winRate).toBeNull();
    expect(result.sampleSize).toBe(2); // ainda conta na amostra
  });
});

describe("runBacktest — integração e exclusão de setups sem candles futuros suficientes", () => {
  it("reduz o sampleSize para horizontes maiores quando faltam candles futuros", () => {
    // 5 candles no total: índice 0 é o sinal de um único setup.
    // horizonte 1 -> tem candle futuro (índice 1). horizonte 10 -> não tem.
    const candles = [
      candle(100, 100, 100, 100),
      candle(100, 105, 98, 102),
      candle(102, 106, 100, 104),
    ];
    const setups = [setup({ candleIndex: 0, entryPrice: 100 })];
    const result = runBacktest(setups, candles, {
      horizons: [1, 10],
      exitRule: { kind: "excursionOnly" },
    });

    expect(result.totalSetups).toBe(1);
    expect(result.horizonResults[0].horizon).toBe(1);
    expect(result.horizonResults[0].sampleSize).toBe(1); // há candle suficiente
    expect(result.horizonResults[1].horizon).toBe(10);
    expect(result.horizonResults[1].sampleSize).toBe(0); // não há candles suficientes -> excluído, não inventado
  });

  it("mostra o tamanho da amostra corretamente com múltiplos setups", () => {
    const candles = Array.from({ length: 10 }, (_, i) => candle(100 + i, 100 + i + 1, 100 + i - 1, 100 + i));
    const setups = [
      setup({ candleIndex: 0, entryPrice: candles[0].close }),
      setup({ candleIndex: 5, entryPrice: candles[5].close }),
    ];
    const result = runBacktest(setups, candles, { horizons: [3], exitRule: { kind: "excursionOnly" } });
    expect(result.totalSetups).toBe(2);
    expect(result.horizonResults[0].sampleSize).toBe(2);
  });
});

describe("runBacktestGrouped — resultados por score/ativo/regime, genérico via keyFn", () => {
  it("agrupa corretamente e produz um BacktestResult independente por grupo", () => {
    const candles = Array.from({ length: 10 }, (_, i) => candle(100, 100 + i, 100 - i, 100 + (i % 2 === 0 ? 1 : -1)));
    const setups = [
      setup({ candleIndex: 0, symbol: "BTCUSDT", score: 8 }),
      setup({ candleIndex: 1, symbol: "BTCUSDT", score: 2 }),
      setup({ candleIndex: 2, symbol: "ETHUSDT", score: 8 }),
    ];

    const grouped = runBacktestGrouped(setups, candles, { horizons: [1], exitRule: { kind: "excursionOnly" } }, (s) => s.symbol);

    expect(Object.keys(grouped).sort()).toEqual(["BTCUSDT", "ETHUSDT"]);
    expect(grouped.BTCUSDT.totalSetups).toBe(2);
    expect(grouped.ETHUSDT.totalSetups).toBe(1);
  });

  it("também funciona agrupando por faixa de score (bucket definido pelo chamador)", () => {
    const candles = Array.from({ length: 5 }, (_, i) => candle(100, 101, 99, 100));
    const setups = [
      setup({ candleIndex: 0, score: 9 }),
      setup({ candleIndex: 1, score: 8 }),
      setup({ candleIndex: 2, score: 3 }),
    ];
    const grouped = runBacktestGrouped(
      setups,
      candles,
      { horizons: [1], exitRule: { kind: "excursionOnly" } },
      (s) => (s.score >= 7 ? "alto" : "baixo")
    );
    expect(grouped.alto.totalSetups).toBe(2);
    expect(grouped.baixo.totalSetups).toBe(1);
  });
});

describe("splitDevelopmentValidation — split cronológico para evitar lookahead na calibração", () => {
  it("divide setups em desenvolvimento (mais antigo) e validação (mais recente)", () => {
    const setups = [
      setup({ timestamp: 5 }),
      setup({ timestamp: 1 }),
      setup({ timestamp: 3 }),
      setup({ timestamp: 4 }),
      setup({ timestamp: 2 }),
    ];
    const { development, validation } = splitDevelopmentValidation(setups, 0.6);

    expect(development.map((s) => s.timestamp)).toEqual([1, 2, 3]);
    expect(validation.map((s) => s.timestamp)).toEqual([4, 5]);
  });

  it("garante que nenhum item de desenvolvimento é mais recente que o mais antigo item de validação", () => {
    const setups = Array.from({ length: 20 }, (_, i) => setup({ timestamp: i }));
    const { development, validation } = splitDevelopmentValidation(setups, 0.7);
    const maxDev = Math.max(...development.map((s) => s.timestamp));
    const minVal = Math.min(...validation.map((s) => s.timestamp));
    expect(maxDev).toBeLessThan(minVal);
  });

  it("lança erro para developmentRatio fora do intervalo (0,1)", () => {
    expect(() => splitDevelopmentValidation([setup()], 0)).toThrow();
    expect(() => splitDevelopmentValidation([setup()], 1)).toThrow();
    expect(() => splitDevelopmentValidation([setup()], 1.5)).toThrow();
  });
});
