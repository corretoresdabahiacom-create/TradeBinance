import { describe, expect, it } from "vitest";
import { buildOverlays, type ChartCandle } from "../chart-overlays";
import type { BotEvent } from "../../hooks/useBotEvents";

const M = 900_000;
const T0 = 1_000 * M;
const candles: ChartCandle[] = Array.from({ length: 20 }, (_, k) => ({ t: T0 + k * M, o: 65000, h: 65100, l: 64900, c: 65050, v: 10, closed: true }));
const NOW = T0 + 20 * M + 10_000;
const ev = (type: string, ts: number, data: Record<string, unknown>): BotEvent => ({ ts, mode: "paper", symbol: "BTCUSDT", type, severity: "info", message: "", data });
const pos = { direction: "LONG", entryPrice: 65010, stopTrigger: "64500.0", targetTrigger: "66000.0", interval: "15m" };
const sig = (eligible: boolean) => ({ eligible, signal: { interval: "15m", direction: "SHORT", entryReference: 65000, stopLoss: 65500, takeProfit: 64000 } });

describe("sobreposições do gráfico", () => {
  it("entradas e saídas viram marcadores; manual é identificado", () => {
    const events = [
      ev("position_closed", T0 + 8 * M, { exitPrice: 65500, direction: "LONG", resultUsd: 12, exitReason: "target" }),
      ev("position_opened", T0 + 5 * M, { position: pos, manual: true }),
    ];
    const o = buildOverlays(events, "BTCUSDT", "15m", candles, NOW);
    expect(o.markers.map((m) => m.kind)).toEqual(["entry", "exit"]);
    expect(o.markers[0].manual).toBe(true);
    expect(o.markers[1].win).toBe(true);
    expect(o.zone).toBeNull(); // fechou: não há posição aberta
  });

  it("posição aberta mostra entrada, stop e alvo", () => {
    const o = buildOverlays([ev("position_opened", T0 + 5 * M, { position: pos })], "BTCUSDT", "15m", candles, NOW);
    expect(o.zone).toMatchObject({ kind: "position", entry: 65010, stop: 64500, target: 66000 });
  });

  it("sinal recente sem entrada mostra 'onde entrar'; sinal velho ou já operado não", () => {
    const fresh = ev("signal", NOW - 5 * 60_000, sig(true));
    expect(buildOverlays([fresh], "BTCUSDT", "15m", candles, NOW).zone).toMatchObject({ kind: "signal", direction: "SHORT", entry: 65000 });
    expect(buildOverlays([ev("signal", NOW - 3 * M, sig(true))], "BTCUSDT", "15m", candles, NOW).zone).toBeNull();
    const entered = [ev("position_closed", NOW - 1000, { exitPrice: 65000, direction: "SHORT", resultUsd: -1 }), ev("position_opened", NOW - 2 * 60_000, { position: { ...pos, direction: "SHORT" } }), fresh];
    expect(buildOverlays(entered, "BTCUSDT", "15m", candles, NOW).zone).toBeNull();
  });

  it("sinal não aprovado no backtest é marcado como só informativo", () => {
    const o = buildOverlays([ev("signal", NOW - 60_000, sig(false))], "BTCUSDT", "15m", candles, NOW);
    expect(o.zone?.kind).toBe("signal");
    expect(o.zoneNote).toMatch(/NÃO opera/);
  });

  it("ignora outro símbolo, outro tempo gráfico e dados malformados", () => {
    const other = { ...ev("signal", NOW - 60_000, sig(true)), symbol: "ETHUSDT" };
    expect(buildOverlays([other], "BTCUSDT", "15m", candles, NOW).zone).toBeNull();
    expect(buildOverlays([ev("signal", NOW - 60_000, sig(true))], "BTCUSDT", "1h", candles, NOW).zone).toBeNull();
    expect(buildOverlays([ev("position_opened", T0 + M, { position: { direction: "LONG" } })], "BTCUSDT", "15m", candles, NOW).markers).toEqual([]);
  });

  it("pré-sinal da vela em movimento vira faixa enquanto a vela não fecha", () => {
    const open = T0 + 20 * M;
    const pre = ev("pre_signal", open + 6 * 60_000, { interval: "15m", direction: "LONG", candleOpenTime: open, price: 65100, stopLoss: 64800, takeProfit: 65700, validated: false });
    const during = buildOverlays([pre], "BTCUSDT", "15m", candles, open + 7 * 60_000);
    expect(during.zone).toMatchObject({ kind: "signal", direction: "LONG", entry: 65100 });
    expect(during.zoneNote).toMatch(/NÃO aprovada/);
    expect(buildOverlays([pre], "BTCUSDT", "15m", candles, open + M + 1).zone).toBeNull(); // vela fechou
  });
});
