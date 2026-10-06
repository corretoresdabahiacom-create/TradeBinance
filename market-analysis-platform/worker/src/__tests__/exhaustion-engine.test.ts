import { describe, expect, it } from "vitest";
import { detectExhaustionEvents, type ExhaustionConfig } from "../engines/absorption-exhaustion/exhaustion-engine";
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

const config: ExhaustionConfig = {
  minAbsDelta: 20,
  minVolume: 30,
  displacementShrinkRatio: 0.7,
  minConsecutiveShrinks: 3,
};

const FORBIDDEN_CERTAINTY_TERMS = ["garantid", "certeza", "100%", "sinal certo", "confirmad"];

function expectNoCertaintyLanguage(text: string) {
  const lower = text.toLowerCase();
  for (const term of FORBIDDEN_CERTAINTY_TERMS) {
    expect(lower).not.toContain(term);
  }
}

describe("detectExhaustionEvents — movimento de alta perdendo força", () => {
  it("emite POSSIBLE_BULLISH_EXHAUSTION quando o deslocamento encolhe por candles consecutivos com delta extremo", () => {
    // Deslocamentos: 10 (base) -> 6 -> 4 -> 2 (cada um <= 70% do anterior)
    const candles = [
      candle({ open: 100, close: 110, delta: 40, totalVolume: 50 }), // displacement=10 (base, sem comparação)
      candle({ open: 110, close: 116, delta: 35, totalVolume: 45 }), // displacement=6 <= 10*0.7=7 -> streak=1
      candle({ open: 116, close: 120, delta: 30, totalVolume: 40 }), // displacement=4 <= 6*0.7=4.2 -> streak=2
      candle({ open: 120, close: 122, delta: 25, totalVolume: 35 }), // displacement=2 <= 4*0.7=2.8 -> streak=3 -> emite
    ];
    const events = detectExhaustionEvents(candles, config);

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("POSSIBLE_BULLISH_EXHAUSTION");
    expect(events[0].metrics.consecutiveShrinks).toBe(3);
    expect(events[0].timestamp).toBe(candles[3].windowEnd);
  });

  it("emite POSSIBLE_BEARISH_EXHAUSTION para o caso simétrico de movimento de baixa", () => {
    const candles = [
      candle({ open: 120, close: 110, delta: -40, totalVolume: 50 }), // displacement=10
      candle({ open: 110, close: 104, delta: -35, totalVolume: 45 }), // displacement=6
      candle({ open: 104, close: 100, delta: -30, totalVolume: 40 }), // displacement=4
      candle({ open: 100, close: 98, delta: -25, totalVolume: 35 }), // displacement=2 -> emite
    ];
    const events = detectExhaustionEvents(candles, config);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("POSSIBLE_BEARISH_EXHAUSTION");
  });
});

describe("detectExhaustionEvents — não emite quando as condições não se sustentam", () => {
  it("não emite se o volume/delta não é extremo", () => {
    const candles = [
      candle({ open: 100, close: 110, delta: 5, totalVolume: 5 }),
      candle({ open: 110, close: 116, delta: 4, totalVolume: 4 }),
      candle({ open: 116, close: 120, delta: 3, totalVolume: 3 }),
    ];
    expect(detectExhaustionEvents(candles, config)).toEqual([]);
  });

  it("não emite se o deslocamento não está encolhendo (follow-through mantido)", () => {
    const candles = [
      candle({ open: 100, close: 110, delta: 40, totalVolume: 50 }), // displacement=10
      candle({ open: 110, close: 122, delta: 35, totalVolume: 45 }), // displacement=12 (cresceu)
      candle({ open: 122, close: 134, delta: 30, totalVolume: 40 }), // displacement=12
    ];
    expect(detectExhaustionEvents(candles, config)).toEqual([]);
  });

  it("quebra o streak quando a direção do delta se inverte", () => {
    const candles = [
      candle({ open: 100, close: 110, delta: 40, totalVolume: 50 }), // displacement=10, bullish
      candle({ open: 110, close: 116, delta: 35, totalVolume: 45 }), // displacement=6, bullish, streak=1
      candle({ open: 116, close: 112, delta: -30, totalVolume: 40 }), // displacement=4, bearish -> reinicia streak=1 (bearish)
      candle({ open: 112, close: 110, delta: 25, totalVolume: 35 }), // displacement=2, bullish de novo -> reinicia streak=1
    ];
    // Nenhuma direção sustenta 3 candles consecutivos -> nenhum evento.
    expect(detectExhaustionEvents(candles, config)).toEqual([]);
  });

  it("retorna array vazio para lista de candles vazia", () => {
    expect(detectExhaustionEvents([], config)).toEqual([]);
  });
});

describe("detectExhaustionEvents — linguagem sempre de hipótese, nunca de certeza", () => {
  it("a explicação nunca contém termos de certeza/garantia", () => {
    const candles = [
      candle({ open: 100, close: 110, delta: 40, totalVolume: 50 }),
      candle({ open: 110, close: 116, delta: 35, totalVolume: 45 }),
      candle({ open: 116, close: 120, delta: 30, totalVolume: 40 }),
      candle({ open: 120, close: 122, delta: 25, totalVolume: 35 }),
    ];
    const events = detectExhaustionEvents(candles, config);
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expectNoCertaintyLanguage(event.explanation);
    }
  });
});
