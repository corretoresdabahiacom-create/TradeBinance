import { describe, expect, it } from "vitest";
import { buildOrderFlowCandles } from "../engines/order-flow/order-flow-engine";
import type { MarketTrade } from "../types/market-data";

let seq = 0;
function trade(price: number, quantity: number, side: "buy" | "sell", timestamp: number): MarketTrade {
  seq += 1;
  return { tradeId: String(seq), symbol: "BTCUSDT", price, quantity, timestamp, side };
}

describe("buildOrderFlowCandles — casos básicos", () => {
  it("retorna array vazio quando não há trades", () => {
    expect(buildOrderFlowCandles([], { windowMs: 60_000, resetMode: { kind: "never" } })).toEqual([]);
  });

  it("lança erro para windowMs não positivo", () => {
    expect(() => buildOrderFlowCandles([trade(100, 1, "buy", 0)], { windowMs: 0, resetMode: { kind: "never" } })).toThrow();
  });
});

describe("buildOrderFlowCandles — identidades matemáticas obrigatórias", () => {
  // Dataset com múltiplas janelas e volumes variados, deliberadamente com
  // buy e sell misturados para validar as identidades em todas as janelas.
  const trades = [
    trade(100, 2, "buy", 0),
    trade(101, 3, "sell", 500),
    trade(102, 1, "buy", 999),
    trade(103, 5, "sell", 1000), // nova janela (windowMs=1000)
    trade(104, 4, "buy", 1800),
    trade(105, 2, "sell", 2500), // outra janela
  ];

  const candles = buildOrderFlowCandles(trades, { windowMs: 1000, resetMode: { kind: "never" } });

  it("Buy Volume + Sell Volume = Total Volume em toda janela", () => {
    for (const c of candles) {
      expect(c.buyVolume + c.sellVolume).toBeCloseTo(c.totalVolume, 10);
    }
  });

  it("Delta = Buy Volume - Sell Volume em toda janela", () => {
    for (const c of candles) {
      expect(c.delta).toBeCloseTo(c.buyVolume - c.sellVolume, 10);
    }
  });

  it("gera exatamente 3 janelas para este dataset (0, 1000, 2000)", () => {
    expect(candles.map((c) => c.windowStart)).toEqual([0, 1000, 2000]);
  });
});

describe("buildOrderFlowCandles — OHLC verificado à mão", () => {
  it("calcula open/high/low/close corretamente dentro de uma janela", () => {
    // Janela única (windowMs grande o bastante para agrupar tudo).
    // Ordem de chegada por timestamp: 100 (open) -> 105 (high) -> 98 (low) -> 102 (close)
    const trades = [
      trade(100, 1, "buy", 0),
      trade(105, 1, "buy", 10),
      trade(98, 1, "sell", 20),
      trade(102, 1, "sell", 30),
    ];
    const [candle] = buildOrderFlowCandles(trades, { windowMs: 100_000, resetMode: { kind: "never" } });

    expect(candle.open).toBe(100);
    expect(candle.high).toBe(105);
    expect(candle.low).toBe(98);
    expect(candle.close).toBe(102);
    expect(candle.totalVolume).toBe(4);
    expect(candle.tradeCount).toBe(4);
  });

  it("usa o timestamp real para ordenar, mesmo se os trades chegarem fora de ordem", () => {
    const trades = [
      trade(102, 1, "buy", 30), // chega primeiro no array, mas é o último no tempo
      trade(100, 1, "buy", 0),
      trade(105, 1, "sell", 10),
    ];
    const [candle] = buildOrderFlowCandles(trades, { windowMs: 100_000, resetMode: { kind: "never" } });

    expect(candle.open).toBe(100); // timestamp 0
    expect(candle.close).toBe(102); // timestamp 30
  });
});

describe("buildOrderFlowCandles — gaps nunca são preenchidos artificialmente", () => {
  it("não gera candle para uma janela sem nenhum trade real", () => {
    const trades = [
      trade(100, 1, "buy", 0), // janela 0
      // janela 1000-2000 (índice 1) sem nenhum trade -> não deve aparecer
      trade(103, 1, "sell", 2500), // janela 2000
    ];
    const candles = buildOrderFlowCandles(trades, { windowMs: 1000, resetMode: { kind: "never" } });

    expect(candles).toHaveLength(2);
    expect(candles.map((c) => c.windowStart)).toEqual([0, 2000]);
  });
});

describe("buildOrderFlowCandles — Cumulative Delta", () => {
  it("acumula delta continuamente quando resetMode = never", () => {
    const trades = [
      trade(100, 10, "buy", 0), // delta +10
      trade(100, 4, "sell", 1000), // delta -4
      trade(100, 6, "buy", 2000), // delta +6
    ];
    const candles = buildOrderFlowCandles(trades, { windowMs: 1000, resetMode: { kind: "never" } });

    expect(candles.map((c) => c.delta)).toEqual([10, -4, 6]);
    expect(candles.map((c) => c.cumulativeDelta)).toEqual([10, 6, 12]);
  });

  it("reseta o cumulative delta ao cruzar a fronteira diária (UTC)", () => {
    const endOfDay1 = Date.UTC(2024, 0, 1, 23, 59, 0);
    const startOfDay2 = Date.UTC(2024, 0, 2, 0, 1, 0);

    const trades = [
      trade(100, 5, "buy", endOfDay1),
      trade(100, 3, "buy", startOfDay2),
    ];
    const candles = buildOrderFlowCandles(trades, {
      windowMs: 60_000,
      resetMode: { kind: "daily" },
    });

    expect(candles[0].cumulativeDelta).toBe(5);
    // Se não tivesse resetado, seria 8. Como cruzou a meia-noite, reseta e soma só o delta do novo dia.
    expect(candles[1].cumulativeDelta).toBe(3);
  });

  it("reseta o cumulative delta ao cruzar uma fronteira de sessão configurada", () => {
    const trades = [
      trade(100, 5, "buy", 0), // janela 0
      trade(100, 3, "buy", 3000), // janela 3000, ainda antes da fronteira (5000)
      trade(100, 2, "buy", 6000), // janela 6000, depois de cruzar a fronteira em 5000
    ];
    const candles = buildOrderFlowCandles(trades, {
      windowMs: 1000,
      resetMode: { kind: "session", sessionBoundariesMs: [5000] },
    });

    expect(candles.map((c) => c.delta)).toEqual([5, 3, 2]);
    // Sem reset seria [5, 8, 10]. Com reset ao cruzar 5000: [5, 8, 2].
    expect(candles.map((c) => c.cumulativeDelta)).toEqual([5, 8, 2]);
  });
});
