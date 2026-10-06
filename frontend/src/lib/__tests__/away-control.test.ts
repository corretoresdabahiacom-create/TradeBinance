import { describe, expect, it } from "vitest";
import type { BotEvent } from "../../hooks/useBotEvents";
import { fmtVol } from "../format";
import { fmtDuration, summarizeAway } from "../away";
import { describeControl } from "../../types/bot-control";

const ev = (ts: number, type: string, over: Partial<BotEvent> = {}): BotEvent => ({
  ts,
  mode: "paper",
  symbol: "BTCUSDT",
  type,
  severity: "info",
  message: type,
  ...over,
});

describe("resumo de ausência", () => {
  const events = [
    ev(900, "control_applied", { severity: "critical", message: "EMERGÊNCIA" }),
    ev(800, "position_closed", { data: { resultUsd: -12.5 } }),
    ev(700, "position_closed", { data: { resultUsd: 30 } }),
    ev(600, "position_opened"),
    ev(500, "signal"),
    ev(400, "entry_rejected"),
    ev(300, "protection_failed", { severity: "critical", message: "stop sumiu" }),
    ev(100, "bot_started"),
  ];
  it("conta só o que aconteceu depois da última visita", () => {
    const s = summarizeAway(events, 350);
    expect(s).toMatchObject({ signals: 1, rejected: 1, opened: 1, closed: 2, restarts: 0 });
    expect(s.resultUsd).toBeCloseTo(17.5);
    expect(s.controls).toHaveLength(1);
    expect(s.alerts).toHaveLength(0); // o crítico de ts 300 é anterior; o de emergência aparece em "controles"
  });
  it("alertas críticos aparecem; reinícios contam", () => {
    const s = summarizeAway(events, 50);
    expect(s.alerts.map((a) => a.message)).toEqual(["stop sumiu"]);
    expect(s.restarts).toBe(1);
  });
  it("avisa quando a lista pode estar cortada", () => {
    expect(summarizeAway(events, 50, 8).truncated).toBe(true);
    expect(summarizeAway(events, 50, 200).truncated).toBe(false);
  });
  it("duração legível", () => {
    expect(fmtDuration(25 * 60_000)).toBe("25 min");
    expect(fmtDuration(5 * 3_600_000 + 10 * 60_000)).toBe("5 h 10 min");
    expect(fmtDuration(50 * 3_600_000)).toBe("2 d 2 h");
  });
});

describe("estado do controle e formatação", () => {
  it("rótulos", () => {
    expect(describeControl({ halt: "none", disconnect: false }).tone).toBe("ok");
    expect(describeControl({ halt: "pause", disconnect: false }).tone).toBe("warn");
    expect(describeControl({ halt: "emergency", disconnect: false }).text).toMatch(/EMERGÊNCIA/);
    expect(describeControl({ halt: "emergency", disconnect: true }).text).toMatch(/desconectada/);
  });
  it("volume sempre com 3 casas", () => {
    expect(fmtVol(0.5)).toBe("0,500");
    expect(fmtVol(19.308)).toBe("19,308");
    expect(fmtVol(1234.5)).toBe("1.234,500");
  });
});
