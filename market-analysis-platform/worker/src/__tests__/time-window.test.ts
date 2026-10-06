import { describe, expect, it } from "vitest";
import { filterTradesByWindow } from "../engines/volume-profile/time-window";
import type { MarketTrade } from "../types/market-data";

function trade(tradeId: string, timestamp: number): MarketTrade {
  return { tradeId, symbol: "BTCUSDT", price: 100, quantity: 1, timestamp, side: "buy" };
}

describe("filterTradesByWindow", () => {
  const trades = [
    trade("1", 1000),
    trade("2", 2000),
    trade("3", 3000),
    trade("4", 4000),
  ];

  it("filtra por período customizado (inclusive nos dois extremos)", () => {
    const result = filterTradesByWindow(trades, { kind: "custom", fromMs: 2000, toMs: 3000 });
    expect(result.map((t) => t.tradeId)).toEqual(["2", "3"]);
  });

  it("filtra por sessão (mesma semântica do período customizado)", () => {
    const result = filterTradesByWindow(trades, {
      kind: "session",
      sessionStartMs: 1000,
      sessionEndMs: 2000,
    });
    expect(result.map((t) => t.tradeId)).toEqual(["1", "2"]);
  });

  it("filtra por últimas X horas usando um 'now' injetado (determinístico)", () => {
    const now = 10 * 60 * 60 * 1000; // 10h em ms
    const hourly = [
      trade("a", now - 5 * 60 * 60 * 1000), // 5h atrás
      trade("b", now - 1 * 60 * 60 * 1000), // 1h atrás
    ];
    const result = filterTradesByWindow(hourly, { kind: "lastHours", hours: 2, now });
    expect(result.map((t) => t.tradeId)).toEqual(["b"]);
  });

  it("retorna vazio quando nenhum trade cai na janela — nunca inventa um trade", () => {
    const result = filterTradesByWindow(trades, { kind: "custom", fromMs: 9000, toMs: 9500 });
    expect(result).toEqual([]);
  });

  it("lança erro para janela inválida (início depois do fim)", () => {
    expect(() =>
      filterTradesByWindow(trades, { kind: "custom", fromMs: 5000, toMs: 1000 })
    ).toThrow();
  });
});
