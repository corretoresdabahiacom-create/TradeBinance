import { describe, expect, it } from "vitest";
import { CumulativeDeltaAccumulator, dayKey } from "../engines/order-flow/cumulative-reset";

describe("dayKey", () => {
  it("retorna a mesma chave para timestamps do mesmo dia UTC", () => {
    const morning = Date.UTC(2024, 0, 1, 1, 0, 0);
    const night = Date.UTC(2024, 0, 1, 23, 0, 0);
    expect(dayKey(morning)).toBe(dayKey(night));
  });

  it("retorna chaves diferentes ao cruzar a meia-noite UTC", () => {
    const day1 = Date.UTC(2024, 0, 1, 23, 59, 0);
    const day2 = Date.UTC(2024, 0, 2, 0, 1, 0);
    expect(dayKey(day2)).toBe(dayKey(day1) + 1);
  });
});

describe("CumulativeDeltaAccumulator — modo 'never'", () => {
  it("nunca reseta, mesmo cruzando dias", () => {
    const acc = new CumulativeDeltaAccumulator({ kind: "never" });
    expect(acc.add(0, 10)).toBe(10);
    expect(acc.add(Date.UTC(2099, 0, 1), 5)).toBe(15);
  });
});

describe("CumulativeDeltaAccumulator — modo 'daily'", () => {
  it("mantém acumulação dentro do mesmo dia", () => {
    const acc = new CumulativeDeltaAccumulator({ kind: "daily" });
    const t1 = Date.UTC(2024, 0, 1, 1, 0, 0);
    const t2 = Date.UTC(2024, 0, 1, 12, 0, 0);
    expect(acc.add(t1, 10)).toBe(10);
    expect(acc.add(t2, 5)).toBe(15);
  });

  it("reseta ao cruzar a meia-noite UTC", () => {
    const acc = new CumulativeDeltaAccumulator({ kind: "daily" });
    const day1 = Date.UTC(2024, 0, 1, 23, 0, 0);
    const day2 = Date.UTC(2024, 0, 2, 1, 0, 0);
    expect(acc.add(day1, 10)).toBe(10);
    expect(acc.add(day2, 4)).toBe(4); // resetou, não 14
  });
});

describe("CumulativeDeltaAccumulator — modo 'session'", () => {
  it("reseta exatamente ao cruzar cada fronteira de sessão configurada", () => {
    const acc = new CumulativeDeltaAccumulator({
      kind: "session",
      sessionBoundariesMs: [1000, 3000],
    });

    expect(acc.add(0, 5)).toBe(5); // antes da 1ª fronteira
    expect(acc.add(500, 2)).toBe(7); // ainda antes da 1ª fronteira
    expect(acc.add(1500, 3)).toBe(3); // cruzou a fronteira em 1000 -> reset
    expect(acc.add(2500, 1)).toBe(4); // ainda antes da 2ª fronteira
    expect(acc.add(3500, 6)).toBe(6); // cruzou a fronteira em 3000 -> reset
  });

  it("não reseta se nenhuma fronteira for cruzada entre duas janelas", () => {
    const acc = new CumulativeDeltaAccumulator({ kind: "session", sessionBoundariesMs: [10_000] });
    expect(acc.add(0, 5)).toBe(5);
    expect(acc.add(100, 3)).toBe(8);
    expect(acc.add(9999, 2)).toBe(10);
  });
});
