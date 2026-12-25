import { describe, expect, it } from "vitest";
import { exitNow } from "../live-position";
import type { LivePosition } from "../../types/bot-control";

const p: LivePosition = { symbol: "BTCUSDT", direction: "LONG", quantity: 2, entryPrice: 100, stop: 98, target: 106, interval: "15m", strategyId: "sr_candle", openedAt: 1 };

describe("resultado se sair agora", () => {
  it("comprado sai no bid e paga as duas taxas", () => {
    const r = exitNow(p, { bid: 102, ask: 103 })!;
    expect(r.price).toBe(102);
    expect(r.usd).toBeCloseTo(4 - 202 * 2 * 0.0005, 9);
    expect(r.progress).toBeCloseTo(0.5);
  });
  it("vendido sai no ask; passar do stop não estoura a barra", () => {
    const short = { ...p, direction: "SHORT" as const, stop: 102, target: 94 };
    const r = exitNow(short, { bid: 102.5, ask: 103 })!;
    expect(r.usd).toBeLessThan(-6);
    expect(r.progress).toBe(0);
    expect(exitNow(short, { bid: 97, ask: 98 })!.progress).toBeCloseTo(0.5);
  });
  it("sem preço não inventa resultado", () => {
    expect(exitNow(p, undefined)).toBeNull();
    expect(exitNow(p, { bid: 0, ask: 0 })).toBeNull();
  });
});
