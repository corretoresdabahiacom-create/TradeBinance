import { describe, expect, it } from "vitest";
import { InMemorySignalLogStore, type SignalLogEntry } from "../lib/signal-log-repository";

function signal(overrides: Partial<SignalLogEntry> = {}): SignalLogEntry {
  return {
    symbol: "BTCUSDT",
    timestamp: 1000,
    windowMs: 60_000,
    candleWindowStart: 0,
    entryPrice: 100,
    direction: "bullish",
    score: 6,
    confidenceLevel: "high",
    reasons: ["Estrutura bullish"],
    poc: 99,
    vah: 101,
    val: 98,
    delta: 5,
    imbalanceSummary: "BUY_IMBALANCE",
    marketStructureDirection: "bullish",
    ...overrides,
  };
}

describe("InMemorySignalLogStore", () => {
  it("insere e recupera sinais dentro do intervalo solicitado", async () => {
    const store = new InMemorySignalLogStore();
    await store.insert(signal({ timestamp: 1000 }));
    await store.insert(signal({ timestamp: 5000 }));

    const result = await store.queryRange("BTCUSDT", 0, 2000);
    expect(result).toHaveLength(1);
    expect(result[0].timestamp).toBe(1000);
  });

  it("latestTimestamp retorna null quando não há sinais para o símbolo", async () => {
    const store = new InMemorySignalLogStore();
    expect(await store.latestTimestamp("BTCUSDT")).toBeNull();
  });

  it("latestTimestamp retorna o timestamp mais recente entre múltiplos sinais", async () => {
    const store = new InMemorySignalLogStore();
    await store.insert(signal({ timestamp: 1000 }));
    await store.insert(signal({ timestamp: 5000 }));
    await store.insert(signal({ timestamp: 3000 }));

    expect(await store.latestTimestamp("BTCUSDT")).toBe(5000);
  });

  it("mantém símbolos diferentes isolados", async () => {
    const store = new InMemorySignalLogStore();
    await store.insert(signal({ symbol: "BTCUSDT", timestamp: 1000 }));
    await store.insert(signal({ symbol: "ETHUSDT", timestamp: 1000 }));

    expect(await store.latestTimestamp("BTCUSDT")).toBe(1000);
    const eth = await store.queryRange("ETHUSDT", 0, 2000);
    expect(eth).toHaveLength(1);
    const btc = await store.queryRange("BTCUSDT", 0, 2000);
    expect(btc).toHaveLength(1);
  });

  it("preserva todos os campos do sinal (reasons, poc/vah/val, etc.)", async () => {
    const store = new InMemorySignalLogStore();
    const original = signal({ reasons: ["a", "b", "c"] });
    await store.insert(original);

    const [retrieved] = await store.queryRange("BTCUSDT", 0, 10_000);
    expect(retrieved).toEqual(original);
  });
});
