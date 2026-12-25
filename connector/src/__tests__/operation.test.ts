import { describe, expect, it } from "vitest";
import { brasiliaMinutes, DEFAULT_SETTINGS, insideSchedule, validateSettings } from "../patterns/settings";

describe("valor por operação e horário (painel)", () => {
  it("configuração antiga sem 'operation' vale o padrão: valor 0 (só sinaliza)", () => {
    const { operation: _omit, ...old } = DEFAULT_SETTINGS;
    const v = validateSettings(old);
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.settings.operation).toEqual({ tradeValueUsd: 0, schedule: { enabled: false, start: "09:00", end: "18:00" }, earlyEntry: false, profile: "moderado", closeAtEnd: false, symbols: [], claudeMaxUsd: 2 });
  });
  it("valida valor, horário e entrada antecipada", () => {
    const ok = validateSettings({ ...DEFAULT_SETTINGS, operation: { tradeValueUsd: 250.555, schedule: { enabled: true, start: "22:00", end: "02:00" }, earlyEntry: true } });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.settings.operation.tradeValueUsd).toBe(250.56);
    expect(validateSettings({ ...DEFAULT_SETTINGS, operation: { ...DEFAULT_SETTINGS.operation, tradeValueUsd: -1 } }).ok).toBe(false);
    expect(validateSettings({ ...DEFAULT_SETTINGS, operation: { ...DEFAULT_SETTINGS.operation, schedule: { enabled: true, start: "9h", end: "18:00" } } }).ok).toBe(false);
    expect(validateSettings({ ...DEFAULT_SETTINGS, operation: { ...DEFAULT_SETTINGS.operation, schedule: { enabled: true, start: "10:00", end: "10:00" } } }).ok).toBe(false);
    expect(validateSettings({ ...DEFAULT_SETTINGS, operation: { ...DEFAULT_SETTINGS.operation, earlyEntry: "sim" } }).ok).toBe(false);
    for (const bad of [{ profile: "suicida" }, { profile: "constructor" }, { closeAtEnd: "sim" }, { symbols: ["BTC"] }, { claudeMaxUsd: 51 }, { claudeMaxUsd: -1 }, { claudeMaxUsd: "2" }, { symbols: "BTCUSDT" }, { symbols: ["<b>USDT"] }, { symbols: ["AAUSDT", "ABUSDT", "ACUSDT", "ADUSDT", "AEUSDT", "AFUSDT"] }]) {
      expect(validateSettings({ ...DEFAULT_SETTINGS, operation: { ...DEFAULT_SETTINGS.operation, ...bad } }).ok).toBe(false);
    }
  });
  it("horário de Brasília (UTC−3) e janela que vira a meia-noite", () => {
    const at = (h: number, m: number) => Date.UTC(2026, 9, 6, h + 3, m); // hora de Brasília → UTC
    expect(brasiliaMinutes(at(9, 30))).toBe(570);
    const day = { enabled: true, start: "09:00", end: "18:00" };
    expect(insideSchedule(day, at(9, 0))).toBe(true);
    expect(insideSchedule(day, at(17, 59))).toBe(true);
    expect(insideSchedule(day, at(18, 0))).toBe(false);
    expect(insideSchedule(day, at(8, 59))).toBe(false);
    const night = { enabled: true, start: "22:00", end: "02:00" };
    expect(insideSchedule(night, at(23, 0))).toBe(true);
    expect(insideSchedule(night, at(1, 0))).toBe(true);
    expect(insideSchedule(night, at(12, 0))).toBe(false);
    expect(insideSchedule({ ...day, enabled: false }, at(3, 0))).toBe(true);
  });
});
