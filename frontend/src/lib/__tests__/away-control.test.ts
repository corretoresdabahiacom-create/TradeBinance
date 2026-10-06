import { describe, expect, it } from "vitest";
import type { BotEvent } from "../../hooks/useBotEvents";
import { fmtVol } from "../format";
import { fmtDuration, summarizeAway } from "../away";
import { DEFAULT_CONTROL, MODE_NAME, ago, describeBots, describeControl, modeMismatch, normalizeControl, type BotStatusRow } from "../../types/bot-control";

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
    expect(describeControl(DEFAULT_CONTROL).tone).toBe("ok");
    expect(describeControl({ ...DEFAULT_CONTROL, halt: "pause" }).tone).toBe("warn");
    expect(describeControl({ ...DEFAULT_CONTROL, halt: "emergency" }).text).toMatch(/EMERGÊNCIA/);
    expect(describeControl({ ...DEFAULT_CONTROL, halt: "emergency", disconnect: true }).text).toMatch(/desconectada/);
  });
  it("volume sempre com 3 casas", () => {
    expect(fmtVol(0.5)).toBe("0,500");
    expect(fmtVol(19.308)).toBe("19,308");
    expect(fmtVol(1234.5)).toBe("1.234,500");
  });
});

const bot = (over: Partial<BotStatusRow> = {}): BotStatusRow => ({
  botId: "BTCUSDT",
  mode: "paper",
  state: "running",
  symbols: ["BTCUSDT"],
  intervals: ["15m", "1h"],
  strategies: ["pattern_memory", "range_breakout"],
  openPositions: 1,
  startedAt: 1,
  seenAt: 1_000_000,
  ...over,
});

describe("PARAR TUDO, modo e robô trabalhando", () => {
  it("descreve PARAR TUDO acima de tudo e aceita o formato antigo do Worker", () => {
    expect(describeControl({ ...DEFAULT_CONTROL, halt: "emergency", disconnect: true, stopAll: true })).toMatchObject({ tone: "danger", text: expect.stringMatching(/TUDO PARADO/) });
    expect(normalizeControl({ halt: "pause", disconnect: false })).toEqual({ halt: "pause", disconnect: false, stopAll: false, mode: null });
    expect(MODE_NAME).toEqual({ paper: "Paper", testnet: "Testnet", live: "Real" });
  });

  it("mostra o robô que está trabalhando, com modo, símbolo, intervalos e posições", () => {
    const [l] = describeBots([bot()], 1_005_000, DEFAULT_CONTROL);
    expect(l.text).toBe("Paper · operando · BTCUSDT · 15m, 1h · 2 estratégias · 1 posição");
    expect(l).toMatchObject({ tone: "ok", stale: false, seen: "visto há 5s" });
  });

  it("sem aviso há mais de 2 min vira 'sem sinal de vida'; parado de propósito não é alarme", () => {
    const [l] = describeBots([bot()], 1_000_000 + 300_000, DEFAULT_CONTROL);
    expect(l).toMatchObject({ stale: true, tone: "warn", seen: "sem sinal de vida há 5 min" });
    const stoppedCtl = { ...DEFAULT_CONTROL, halt: "emergency" as const, disconnect: true, stopAll: true };
    const [p] = describeBots([bot({ state: "stopped" })], 1_000_000 + 3_600_000, stoppedCtl);
    expect(p).toMatchObject({ stale: false, tone: "muted", seen: "parou há 60 min" });
    expect(p.text).toBe("BTCUSDT · Paper · parado");
  });

  it("detecta quando o modo pedido ainda não é o que o robô roda", () => {
    const c = { ...DEFAULT_CONTROL, mode: "testnet" as const };
    expect(modeMismatch(c, [bot()], 1_005_000)).toEqual({ wanted: "testnet", running: "paper" });
    expect(modeMismatch(c, [bot({ mode: "testnet" })], 1_005_000)).toBeNull();
    expect(modeMismatch({ ...c, mode: null }, [bot()], 1_005_000)).toBeNull();
    expect(modeMismatch({ ...c, stopAll: true }, [bot()], 1_005_000)).toBeNull();
    expect(modeMismatch(c, [bot()], 1_000_000 + 600_000)).toBeNull(); // robô sumiu: não é "troca pendente"
  });

  it("formata o tempo decorrido", () => {
    expect(ago(5000)).toBe("5s");
    expect(ago(5 * 60_000)).toBe("5 min");
    expect(ago(5 * 3_600_000)).toBe("5 h");
  });
});
