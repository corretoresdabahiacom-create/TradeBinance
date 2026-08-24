import { describe, expect, it } from "vitest";
import { classifyStructure } from "../engines/market-structure/market-structure-engine";
import type { Pivot } from "../engines/market-structure/market-structure-engine";

function pivot(type: "high" | "low", index: number, price: number): Pivot {
  return { type, index, timestamp: index * 1000, price };
}

describe("classifyStructure — primeiro pivô de cada tipo não gera evento", () => {
  it("um único pivô de máxima não gera nenhum evento", () => {
    const result = classifyStructure([pivot("high", 0, 100)]);
    expect(result.events).toEqual([]);
    expect(result.finalDirection).toBe("neutral");
  });

  it("um único pivô de mínima não gera nenhum evento", () => {
    const result = classifyStructure([pivot("low", 0, 50)]);
    expect(result.events).toEqual([]);
    expect(result.finalDirection).toBe("neutral");
  });
});

describe("classifyStructure — confirmação inicial a partir de neutral", () => {
  it("HH a partir de neutral gera BOS (não CHOCH) e direção vira bullish", () => {
    const result = classifyStructure([pivot("high", 0, 100), pivot("high", 1, 110)]);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      type: "BOS",
      label: "HH",
      price: 110,
      previousDirection: "neutral",
      newDirection: "bullish",
    });
    expect(result.finalDirection).toBe("bullish");
  });

  it("LL a partir de neutral gera BOS (não CHOCH) e direção vira bearish", () => {
    const result = classifyStructure([pivot("low", 0, 50), pivot("low", 1, 40)]);
    expect(result.events[0]).toMatchObject({
      type: "BOS",
      label: "LL",
      price: 40,
      previousDirection: "neutral",
      newDirection: "bearish",
    });
  });
});

describe("classifyStructure — continuação (BOS) e pivôs informativos (LH/HL)", () => {
  it("LH não muda a direção estabelecida", () => {
    const pivots = [
      pivot("high", 0, 100),
      pivot("high", 1, 110), // HH -> BOS, bullish
      pivot("high", 2, 105), // LH -> informativo
    ];
    const result = classifyStructure(pivots);
    expect(result.events[1]).toMatchObject({
      type: "LH",
      label: "LH",
      previousDirection: "bullish",
      newDirection: "bullish",
    });
    expect(result.finalDirection).toBe("bullish");
  });

  it("uma nova HH com direção já bullish gera BOS de continuação", () => {
    const pivots = [
      pivot("high", 0, 100),
      pivot("high", 1, 110), // HH -> BOS, bullish
      pivot("high", 2, 105), // LH
      pivot("high", 3, 120), // HH -> BOS continuação
    ];
    const result = classifyStructure(pivots);
    expect(result.events[2]).toMatchObject({ type: "BOS", label: "HH", previousDirection: "bullish", newDirection: "bullish" });
  });

  it("HL não muda a direção estabelecida (caso simétrico bearish)", () => {
    const pivots = [
      pivot("low", 0, 50),
      pivot("low", 1, 40), // LL -> BOS, bearish
      pivot("low", 2, 45), // HL -> informativo
    ];
    const result = classifyStructure(pivots);
    expect(result.events[1]).toMatchObject({ type: "HL", label: "HL", previousDirection: "bearish", newDirection: "bearish" });
  });
});

describe("classifyStructure — CHOCH (mudança de caráter)", () => {
  it("LL enquanto a direção é bullish gera CHOCH para bearish", () => {
    const pivots = [
      pivot("high", 0, 100),
      pivot("high", 1, 110), // HH -> BOS, bullish
      pivot("low", 2, 90),
      pivot("low", 3, 80), // LL -> CHOCH, bearish
    ];
    const result = classifyStructure(pivots);
    const chochEvent = result.events.find((e) => e.type === "CHOCH");
    expect(chochEvent).toMatchObject({
      type: "CHOCH",
      label: "LL",
      previousDirection: "bullish",
      newDirection: "bearish",
    });
    expect(result.finalDirection).toBe("bearish");
  });

  it("HH enquanto a direção é bearish gera CHOCH para bullish", () => {
    const pivots = [
      pivot("low", 0, 50),
      pivot("low", 1, 40), // LL -> BOS, bearish
      pivot("high", 2, 60),
      pivot("high", 3, 70), // HH -> CHOCH, bullish
    ];
    const result = classifyStructure(pivots);
    const chochEvent = result.events.find((e) => e.type === "CHOCH");
    expect(chochEvent).toMatchObject({
      type: "CHOCH",
      label: "HH",
      previousDirection: "bearish",
      newDirection: "bullish",
    });
    expect(result.finalDirection).toBe("bullish");
  });
});

describe("classifyStructure — empate de preço entre pivôs do mesmo tipo", () => {
  it("empate entre máximas é tratado como LH (não HH), sem mudar direção", () => {
    const pivots = [
      pivot("high", 0, 100),
      pivot("high", 1, 110), // HH -> BOS bullish
      pivot("high", 2, 110), // empate -> LH, sem mudança
    ];
    const result = classifyStructure(pivots);
    expect(result.events[1]).toMatchObject({ type: "LH", label: "LH" });
    expect(result.finalDirection).toBe("bullish");
  });

  it("empate entre mínimas é tratado como HL (não LL), sem mudar direção", () => {
    const pivots = [
      pivot("low", 0, 50),
      pivot("low", 1, 40), // LL -> BOS bearish
      pivot("low", 2, 40), // empate -> HL, sem mudança
    ];
    const result = classifyStructure(pivots);
    expect(result.events[1]).toMatchObject({ type: "HL", label: "HL" });
    expect(result.finalDirection).toBe("bearish");
  });
});

describe("classifyStructure — cada evento carrega os campos obrigatórios", () => {
  it("contém type, timestamp, price, relatedPivot, previousDirection e newDirection", () => {
    const p1 = pivot("high", 0, 100);
    const p2 = pivot("high", 1, 110);
    const result = classifyStructure([p1, p2]);
    const event = result.events[0];

    expect(event.timestamp).toBe(p2.timestamp);
    expect(event.price).toBe(p2.price);
    expect(event.relatedPivot).toEqual(p2);
    expect(event.previousDirection).toBe("neutral");
    expect(event.newDirection).toBe("bullish");
  });

  it("retorna resultado vazio e direção neutral para lista de pivôs vazia", () => {
    const result = classifyStructure([]);
    expect(result.events).toEqual([]);
    expect(result.finalDirection).toBe("neutral");
  });
});
