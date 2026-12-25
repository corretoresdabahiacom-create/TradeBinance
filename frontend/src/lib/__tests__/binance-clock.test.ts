import { describe, expect, it } from "vitest";
import { fmtCountdown, nextCandleBoundary } from "../binance-clock";

describe("contagem regressiva", () => {
  it("formata minutos:segundos.milésimos", () => {
    expect(fmtCountdown(299_873)).toBe("04:59.873");
    expect(fmtCountdown(7)).toBe("00:00.007");
    expect(fmtCountdown(-5)).toBe("00:00.000");
    expect(fmtCountdown(3_723_456)).toBe("1:02:03.456");
  });
  it("fim da vela de 5 min", () => {
    expect(nextCandleBoundary(Date.UTC(2026, 9, 8, 14, 32, 10), 300_000)).toBe(Date.UTC(2026, 9, 8, 14, 35));
    expect(nextCandleBoundary(Date.UTC(2026, 9, 8, 14, 35), 300_000)).toBe(Date.UTC(2026, 9, 8, 14, 40));
  });
});
