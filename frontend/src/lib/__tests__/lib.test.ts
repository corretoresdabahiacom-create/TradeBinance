import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resolveWorkerBase } from "../api";
import { fmtAge, fmtNum, fmtPrice, fmtSigned } from "../format";
import { SETTINGS_LIMITS } from "../../types/bot-settings";

describe("endereço do Worker", () => {
  it("aceita barra no final e caminho; recusa valor inválido com mensagem clara", () => {
    expect(resolveWorkerBase("https://w.dev/").base).toBe("https://w.dev");
    expect(resolveWorkerBase("https://x.com/worker/").base).toBe("https://x.com/worker");
    expect(resolveWorkerBase("").base).toBe("http://localhost:8787");
    const bad = resolveWorkerBase("w.dev sem protocolo");
    expect(bad.base).toBeNull();
    expect(bad.error).toMatch(/VITE_WORKER_URL/);
  });
});

describe("formatação pt-BR", () => {
  it("preço, sinais, infinito e idade", () => {
    expect(fmtPrice(65123.4)).toBe("65.123,40");
    expect(fmtNum(12.496999999999993, 3, 3)).toBe("12,497");
    expect(fmtSigned(-0.5, 2)).toBe("−0,50");
    expect(fmtNum(Infinity)).toBe("∞");
    expect(fmtNum(null)).toBe("—");
    expect(fmtAge(12_000)).toBe("há 12 s");
    expect(fmtAge(180_000)).toBe("há 3 min");
  });
});

describe("limites do editor = limites do Worker", () => {
  it("o painel não aceita nada que o Worker recusaria (e vice-versa)", () => {
    const worker = readFileSync(resolve(__dirname, "../../../../worker/src/lib/bot-settings.ts"), "utf8");
    const block = worker.slice(worker.indexOf("export const SETTINGS_LIMITS"), worker.indexOf("};", worker.indexOf("export const SETTINGS_LIMITS")));
    expect(block).toContain(`targetR: { min: ${SETTINGS_LIMITS.targetR.min}, max: ${SETTINGS_LIMITS.targetR.max} }`);
    expect(block).toContain(`minWinRatePct: { min: ${SETTINGS_LIMITS.minWinRatePct.min}, max: ${SETTINGS_LIMITS.minWinRatePct.max} }`);
    expect(block).toContain(`minSamples: { min: ${SETTINGS_LIMITS.minSamples.min}, max: ${SETTINGS_LIMITS.minSamples.max} }`);
    expect(block).toContain(`maxIndicators: ${SETTINGS_LIMITS.maxIndicators}`);
  });
});
