import { describe, expect, it } from "vitest";
import { buildCatalog } from "../signal-catalog";
import type { BotEvent } from "../../hooks/useBotEvents";

const ev = (ts: number, type: string, data: Record<string, unknown>): BotEvent => ({ ts, mode: "paper", symbol: "BTCUSDT", type, severity: "info", message: "", data });
const sig = (ts: number, close: number, eligible: boolean) =>
  ev(ts, "signal", { eligible, signal: { strategyId: "range_breakout", strategyName: "Rompimento", interval: "15m", direction: "LONG", entryReference: 65000, stopLoss: 64500, takeProfit: 66000, candleCloseTime: close } });

describe("catálogo de sinais", () => {
  it("liga sinal → posição → resultado e resume", () => {
    const events = [
      sig(1000, 999, true),
      ev(1500, "position_opened", { position: { strategyId: "range_breakout", signalCloseTime: 999, openedAt: 1500 } }),
      ev(9000, "position_closed", { resultUsd: 12.5, exitReason: "target", openedAt: 1500 }),
      sig(20000, 19999, false),
      ev(25000, "pre_signal", { interval: "15m", direction: "SHORT", strategyName: "Engolfo", price: 65100, validated: false }),
    ];
    const { rows, summary } = buildCatalog(events);
    expect(rows.map((r) => r.kind)).toEqual(["pre_signal", "signal", "signal"]);
    const first = rows.find((r) => r.ts === 1000)!;
    expect(first).toMatchObject({ traded: true, resultUsd: 12.5, exitReason: "target", approved: true });
    expect(rows.find((r) => r.ts === 20000)).toMatchObject({ traded: false, approved: false, resultUsd: null });
    expect(summary).toMatchObject({ signals: 2, preSignals: 1, approved: 1, traded: 1, wins: 1, losses: 0, resultUsd: 12.5 });
  });

  it("recusas das IAs entram na lista para medir, mas não contam como sinal", () => {
    const signal = { strategyId: "sr_candle", strategyName: "IA recusou", interval: "15m", direction: "LONG", entryReference: 2, stopLoss: 1.9, takeProfit: 2.2, candleCloseTime: 999 };
    const { rows, summary } = buildCatalog([ev(1000, "ai_read", { ai: true, eligible: false, signal }), ev(2000, "ai_read", { errors: [] })]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "refused", strategy: "IA recusou", traded: false });
    expect(summary).toMatchObject({ signals: 0, preSignals: 0 });
  });
});
