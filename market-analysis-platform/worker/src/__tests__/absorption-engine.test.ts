import { describe, expect, it } from "vitest";
import { detectAbsorptionEvents, type AbsorptionConfig } from "../engines/absorption-exhaustion/absorption-engine";
import type { OrderFlowCandle } from "../engines/order-flow/order-flow-engine";

let ws = 0;
function candle(overrides: Partial<OrderFlowCandle>): OrderFlowCandle {
  ws += 1000;
  return {
    windowStart: ws,
    windowEnd: ws + 1000,
    open: 100,
    high: 100,
    low: 100,
    close: 100,
    totalVolume: 0,
    buyVolume: 0,
    sellVolume: 0,
    delta: 0,
    cumulativeDelta: 0,
    tradeCount: 1,
    ...overrides,
  };
}

const config: AbsorptionConfig = {
  minAggressiveVolume: 50,
  maxPriceDisplacement: 0.5,
  minRepetition: 3,
  priceBinSize: 1,
};

const FORBIDDEN_CERTAINTY_TERMS = ["garantid", "certeza", "100%", "sinal certo", "confirmad"];

function expectNoCertaintyLanguage(text: string) {
  const lower = text.toLowerCase();
  for (const term of FORBIDDEN_CERTAINTY_TERMS) {
    expect(lower).not.toContain(term);
  }
}

describe("detectAbsorptionEvents — SELL absorption (agressão compradora absorvida)", () => {
  it("emite POSSIBLE_SELL_ABSORPTION quando a condição se repete minRepetition vezes na mesma região", () => {
    const candles = [
      candle({ open: 100, close: 100.1, buyVolume: 60, sellVolume: 5 }),
      candle({ open: 100.1, close: 100.2, buyVolume: 55, sellVolume: 5 }),
      candle({ open: 100.2, close: 100.3, buyVolume: 70, sellVolume: 5 }), // 3ª repetição -> emite
    ];
    const events = detectAbsorptionEvents(candles, config);

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("POSSIBLE_SELL_ABSORPTION");
    expect(events[0].metrics.repetitionCount).toBe(3);
    expect(events[0].timestamp).toBe(candles[2].windowEnd);
    expect(events[0].thresholds).toEqual(config);
  });

  it("não emite evento se a repetição não atingir o mínimo configurado", () => {
    const candles = [
      candle({ open: 100, close: 100.1, buyVolume: 60, sellVolume: 5 }),
      candle({ open: 100.1, close: 100.2, buyVolume: 55, sellVolume: 5 }), // só 2 repetições
    ];
    expect(detectAbsorptionEvents(candles, config)).toHaveLength(0);
  });

  it("reseta a contagem quando o deslocamento deixa de ser limitado", () => {
    const candles = [
      candle({ open: 100, close: 100.1, buyVolume: 60, sellVolume: 5 }),
      candle({ open: 100.1, close: 100.2, buyVolume: 55, sellVolume: 5 }),
      candle({ open: 100.2, close: 105, buyVolume: 70, sellVolume: 5 }), // deslocamento grande -> quebra streak
      candle({ open: 105, close: 105.1, buyVolume: 60, sellVolume: 5 }), // reinicia contagem (streak=1)
    ];
    expect(detectAbsorptionEvents(candles, config)).toHaveLength(0);
  });

  it("emite apenas uma vez, mesmo que a repetição continue além do mínimo", () => {
    const candles = [
      candle({ open: 100, close: 100.1, buyVolume: 60, sellVolume: 5 }),
      candle({ open: 100.1, close: 100.2, buyVolume: 55, sellVolume: 5 }),
      candle({ open: 100.2, close: 100.3, buyVolume: 70, sellVolume: 5 }), // 3ª -> emite
      candle({ open: 100.3, close: 100.4, buyVolume: 65, sellVolume: 5 }), // 4ª -> não reemite
    ];
    expect(detectAbsorptionEvents(candles, config)).toHaveLength(1);
  });
});

describe("detectAbsorptionEvents — BUY absorption (agressão vendedora absorvida)", () => {
  it("emite POSSIBLE_BUY_ABSORPTION quando a condição simétrica se repete", () => {
    const candles = [
      candle({ open: 100, close: 99.9, buyVolume: 5, sellVolume: 60 }),
      candle({ open: 99.9, close: 99.8, buyVolume: 5, sellVolume: 55 }),
      candle({ open: 99.8, close: 99.7, buyVolume: 5, sellVolume: 70 }),
    ];
    const events = detectAbsorptionEvents(candles, config);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("POSSIBLE_BUY_ABSORPTION");
  });
});

describe("detectAbsorptionEvents — linguagem sempre de hipótese, nunca de certeza", () => {
  it("a explicação nunca contém termos de certeza/garantia", () => {
    const candles = [
      candle({ open: 100, close: 100.1, buyVolume: 60, sellVolume: 5 }),
      candle({ open: 100.1, close: 100.2, buyVolume: 55, sellVolume: 5 }),
      candle({ open: 100.2, close: 100.3, buyVolume: 70, sellVolume: 5 }),
    ];
    const events = detectAbsorptionEvents(candles, config);
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expectNoCertaintyLanguage(event.explanation);
    }
  });
});

describe("detectAbsorptionEvents — casos vazios", () => {
  it("retorna array vazio para lista de candles vazia", () => {
    expect(detectAbsorptionEvents([], config)).toEqual([]);
  });
});
