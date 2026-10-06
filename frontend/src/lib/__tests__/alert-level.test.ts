import { describe, expect, it } from "vitest";
import type { BotEvent } from "../../hooks/useBotEvents";
import { alertLevel } from "../alert-level";
import { urlBase64ToUint8Array } from "../push";

const NOW = 1_000_000_000;
const ev = (over: Partial<BotEvent>): BotEvent => ({ ts: NOW - 1000, mode: "paper", symbol: "BTCUSDT", type: "signal", severity: "info", message: "m", ...over });

describe("cor do ícone", () => {
  it("sem eventos recentes: normal", () => {
    expect(alertLevel([], NOW)).toBe("none");
    expect(alertLevel([ev({ ts: NOW - 3_600_000 })], NOW)).toBe("none");
  });
  it("sinal validado nos últimos 15 min: laranja; não validado ou antigo: nada", () => {
    expect(alertLevel([ev({ data: { eligible: true } })], NOW)).toBe("signal");
    expect(alertLevel([ev({ data: { eligible: false } })], NOW)).toBe("none");
    expect(alertLevel([ev({ ts: NOW - 20 * 60_000, data: { eligible: true } })], NOW)).toBe("none");
  });
  it("crítico ou operação em conta real: vermelho, e vermelho vence laranja", () => {
    expect(alertLevel([ev({ type: "protection_failed", severity: "critical" })], NOW)).toBe("alert");
    expect(alertLevel([ev({ type: "position_opened", mode: "live" })], NOW)).toBe("alert");
    expect(alertLevel([ev({ type: "position_opened", mode: "paper" })], NOW)).toBe("none");
    expect(alertLevel([ev({ data: { eligible: true } }), ev({ type: "error", severity: "critical" })], NOW)).toBe("alert");
  });
  it("o comando de emergência do próprio usuário não pinta de vermelho", () => {
    expect(alertLevel([ev({ type: "control_applied", severity: "critical" })], NOW)).toBe("none");
  });
});

describe("chave VAPID", () => {
  it("converte base64url em bytes", () => {
    expect(Array.from(urlBase64ToUint8Array("AQID"))).toEqual([1, 2, 3]);
    expect(Array.from(urlBase64ToUint8Array("-_8"))).toEqual([251, 255]);
  });
});
