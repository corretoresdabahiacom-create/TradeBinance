import { describe, expect, it } from "vitest";
import { computeBackoffMs } from "../gateway/backoff";

describe("computeBackoffMs — estratégia de reconexão", () => {
  it("retorna o valor base na primeira tentativa (attempt <= 0)", () => {
    expect(computeBackoffMs(0)).toBe(1000);
    expect(computeBackoffMs(-1)).toBe(1000);
  });

  it("dobra o delay a cada tentativa (crescimento exponencial determinístico)", () => {
    expect(computeBackoffMs(1)).toBe(2000);
    expect(computeBackoffMs(2)).toBe(4000);
    expect(computeBackoffMs(3)).toBe(8000);
    expect(computeBackoffMs(4)).toBe(16000);
  });

  it("nunca ultrapassa o teto configurado (30s por padrão)", () => {
    expect(computeBackoffMs(5)).toBe(30000); // 1000*2^5=32000 -> limitado a 30000
    expect(computeBackoffMs(10)).toBe(30000);
    expect(computeBackoffMs(100)).toBe(30000);
  });

  it("respeita base e teto customizados", () => {
    expect(computeBackoffMs(1, 500, 2000)).toBe(1000);
    expect(computeBackoffMs(3, 500, 2000)).toBe(2000); // 500*8=4000 -> limitado a 2000
  });

  it("é uma função pura e determinística (mesma entrada, mesma saída)", () => {
    const a = computeBackoffMs(3);
    const b = computeBackoffMs(3);
    expect(a).toBe(b);
  });
});
