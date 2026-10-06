import { describe, expect, it } from "vitest";
import { TradeSequenceTracker } from "../gateway/trade-sequence-tracker";

describe("TradeSequenceTracker — deduplicação e ordenação", () => {
  it("aceita o primeiro trade recebido sem gap", () => {
    const tracker = new TradeSequenceTracker();
    const result = tracker.next(100, "100");

    expect(result.accepted).toBe(true);
    expect(result.duplicate).toBe(false);
    expect(result.gap).toBeNull();
    expect(tracker.getLastTradeId()).toBe(100);
  });

  it("aceita trades estritamente sequenciais sem gerar gap", () => {
    const tracker = new TradeSequenceTracker();
    tracker.next(100, "100");
    const r2 = tracker.next(101, "101");
    const r3 = tracker.next(102, "102");

    expect(r2.accepted).toBe(true);
    expect(r2.gap).toBeNull();
    expect(r3.accepted).toBe(true);
    expect(r3.gap).toBeNull();
    expect(tracker.getLastTradeId()).toBe(102);
  });

  it("rejeita um tradeId duplicado (igual ao último processado)", () => {
    const tracker = new TradeSequenceTracker();
    tracker.next(100, "100");
    const result = tracker.next(100, "100");

    expect(result.accepted).toBe(false);
    expect(result.duplicate).toBe(true);
    // Estado não deve mudar após rejeição.
    expect(tracker.getLastTradeId()).toBe(100);
  });

  it("rejeita um tradeId fora de ordem (menor que o último processado)", () => {
    const tracker = new TradeSequenceTracker();
    tracker.next(200, "200");
    const result = tracker.next(150, "150");

    expect(result.accepted).toBe(false);
    expect(result.duplicate).toBe(true);
    expect(tracker.getLastTradeId()).toBe(200);
  });

  it("detecta um gap quando há salto na sequência e calcula missingCount corretamente", () => {
    const tracker = new TradeSequenceTracker(100);
    const result = tracker.next(105, "105");

    expect(result.accepted).toBe(true);
    expect(result.gap).not.toBeNull();
    expect(result.gap?.fromTradeId).toBe("100");
    expect(result.gap?.toTradeId).toBe("105");
    expect(result.gap?.missingCount).toBe(4); // 101,102,103,104 ausentes
    expect(tracker.getLastTradeId()).toBe(105);
  });

  it("não reporta gap para diferença de exatamente 1 (sequência normal)", () => {
    const tracker = new TradeSequenceTracker(100);
    const result = tracker.next(101, "101");
    expect(result.gap).toBeNull();
  });

  it("restore() reidrata o estado como se viesse do storage persistente", () => {
    const tracker = new TradeSequenceTracker();
    tracker.restore(500);
    expect(tracker.getLastTradeId()).toBe(500);

    const result = tracker.next(501, "501");
    expect(result.accepted).toBe(true);
    expect(result.gap).toBeNull();
  });

  it("reset() limpa o estado, permitindo que o próximo trade seja tratado como o primeiro", () => {
    const tracker = new TradeSequenceTracker(999);
    tracker.reset();
    const result = tracker.next(1, "1");

    expect(result.accepted).toBe(true);
    expect(result.gap).toBeNull(); // sem "último" conhecido, não há gap a reportar
  });

  it("usa o clock injetado para o timestamp de detecção do gap (determinístico em teste)", () => {
    const fixedNow = 1_700_000_000_000;
    const tracker = new TradeSequenceTracker(10, () => fixedNow);
    const result = tracker.next(12, "12");

    expect(result.gap?.detectedAt).toBe(fixedNow);
  });

  it("simula uma sequência real com um gap no meio e trades duplicados chegando por retry de rede", () => {
    const tracker = new TradeSequenceTracker();
    const accepted: number[] = [];

    const incoming = [1, 2, 2, 3, 7, 7, 8]; // 2 duplicado, gap 4-6, 7 duplicado
    const gaps: Array<{ from: string; to: string; missing: number }> = [];

    for (const id of incoming) {
      const r = tracker.next(id, String(id));
      if (r.accepted) accepted.push(id);
      if (r.gap) gaps.push({ from: r.gap.fromTradeId, to: r.gap.toTradeId, missing: r.gap.missingCount });
    }

    expect(accepted).toEqual([1, 2, 3, 7, 8]);
    expect(gaps).toEqual([{ from: "3", to: "7", missing: 3 }]);
  });
});
