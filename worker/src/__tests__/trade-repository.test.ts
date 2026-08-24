import { describe, expect, it } from "vitest";
import { InMemoryTradeStore } from "../lib/trade-repository";
import type { MarketTrade } from "../types/market-data";

function trade(tradeId: string, timestamp: number, price = 100): MarketTrade {
  return { tradeId, symbol: "BTCUSDT", price, quantity: 1, timestamp, side: "buy" };
}

describe("InMemoryTradeStore", () => {
  it("insere e recupera trades dentro do intervalo solicitado", async () => {
    const store = new InMemoryTradeStore();
    await store.insertBatch("BTCUSDT", [trade("1", 1000), trade("2", 2000), trade("3", 3000)]);

    const result = await store.queryRange("BTCUSDT", 1500, 2500);
    expect(result.map((t) => t.tradeId)).toEqual(["2"]);
  });

  it("retorna os trades ordenados por timestamp, mesmo se inseridos fora de ordem", async () => {
    const store = new InMemoryTradeStore();
    await store.insertBatch("BTCUSDT", [trade("3", 3000), trade("1", 1000), trade("2", 2000)]);

    const result = await store.queryRange("BTCUSDT", 0, 10000);
    expect(result.map((t) => t.tradeId)).toEqual(["1", "2", "3"]);
  });

  it("ignora trades duplicados (mesmo tradeId) em inserções repetidas", async () => {
    const store = new InMemoryTradeStore();
    await store.insertBatch("BTCUSDT", [trade("1", 1000)]);
    await store.insertBatch("BTCUSDT", [trade("1", 1000)]); // duplicado

    const result = await store.queryRange("BTCUSDT", 0, 10000);
    expect(result).toHaveLength(1);
  });

  it("mantém símbolos diferentes isolados entre si", async () => {
    const store = new InMemoryTradeStore();
    await store.insertBatch("BTCUSDT", [trade("1", 1000)]);
    await store.insertBatch("ETHUSDT", [trade("1", 1000)]); // mesmo tradeId, símbolo diferente

    const btc = await store.queryRange("BTCUSDT", 0, 10000);
    const eth = await store.queryRange("ETHUSDT", 0, 10000);
    expect(btc).toHaveLength(1);
    expect(eth).toHaveLength(1);
  });

  it("retorna array vazio quando não há trades no intervalo (nunca inventa dado)", async () => {
    const store = new InMemoryTradeStore();
    await store.insertBatch("BTCUSDT", [trade("1", 1000)]);
    const result = await store.queryRange("BTCUSDT", 5000, 6000);
    expect(result).toEqual([]);
  });
});
