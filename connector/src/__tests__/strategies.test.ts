import { describe, expect, it } from "vitest";
import {
  ALL_STRATEGIES,
  capitulationReversal,
  detectAll,
  fundingExtreme,
  liquiditySweep,
  rangeBreakout,
  volatilitySqueeze,
} from "../signals/strategies";
import { averageTrueRange, closedCandlesOnly } from "../signals/indicators";
import type { Candle } from "../signals/types";

const ctx = { symbol: "BTCUSDT", interval: "1h" };
const H = 3_600_000;

function candle(i: number, o: number, h: number, l: number, c: number, v = 100): Candle {
  return { openTime: i * H, open: o, high: h, low: l, close: c, volume: v, closeTime: (i + 1) * H - 1 };
}

/** Série lateral estável: oscila ±0,5 em torno de 100 (largura ~1%). */
function flat(n: number, start = 0, base = 100): Candle[] {
  return Array.from({ length: n }, (_, k) => {
    const i = start + k;
    const o = base + (k % 2 === 0 ? -0.2 : 0.2);
    const c = base + (k % 2 === 0 ? 0.2 : -0.2);
    return candle(i, o, base + 0.5, base - 0.5, c);
  });
}

describe("indicadores", () => {
  it("ATR de candles com range fixo de 1 converge para 1", () => {
    expect(averageTrueRange(flat(30), 14)).toBeCloseTo(1, 5);
  });

  it("remove o candle ainda em formação (último da Binance)", () => {
    const cs = flat(5);
    const now = cs[3].closeTime + 10; // candle 4 ainda aberto
    expect(closedCandlesOnly(cs, now)).toHaveLength(4);
  });
});

describe("rompimento de range", () => {
  it("dispara LONG quando fecha acima do range com volume alto, com alvo = 2× o risco real", () => {
    const cs = flat(39);
    cs.push(candle(39, 100.3, 102.2, 100.2, 102, 400));
    const s = rangeBreakout.detect(cs, ctx);
    expect(s).not.toBeNull();
    expect(s!.direction).toBe("LONG");
    const risk = s!.entryReference - s!.stopLoss;
    expect(risk).toBeGreaterThan(0);
    expect(s!.takeProfit).toBeCloseTo(s!.entryReference + 2 * risk, 8);
    expect(s!.candleCloseTime).toBe(cs[39].closeTime);
  });

  it("não dispara sem volume", () => {
    const cs = flat(39);
    cs.push(candle(39, 100.3, 102.2, 100.2, 102, 100));
    expect(rangeBreakout.detect(cs, ctx)).toBeNull();
  });

  it("não dispara dentro do range", () => {
    expect(rangeBreakout.detect(flat(40), ctx)).toBeNull();
  });
});

describe("varredura de liquidez", () => {
  it("dispara SHORT quando passa da máxima com volume e fecha de volta para dentro", () => {
    const cs = flat(38);
    cs.push(candle(38, 100, 101.5, 99.8, 100.4, 300)); // passou de 100.5
    cs.push(candle(39, 100.4, 100.6, 99.7, 99.9, 120)); // fecha abaixo de 100.5
    const s = liquiditySweep.detect(cs, ctx);
    expect(s?.direction).toBe("SHORT");
    expect(s!.stopLoss).toBeGreaterThan(101.5); // além do extremo da varredura
  });

  it("não dispara se o preço continua acima do nível (rompimento real)", () => {
    const cs = flat(38);
    cs.push(candle(38, 100, 101.5, 99.8, 101.2, 300));
    cs.push(candle(39, 101.2, 101.8, 101, 101.6, 120));
    expect(liquiditySweep.detect(cs, ctx)).toBeNull();
  });
});

describe("funding extremo", () => {
  it("dispara SHORT com funding ≥ 0,10% e candle de baixa", () => {
    const cs = flat(29);
    cs.push(candle(29, 100.4, 100.5, 99.5, 99.6));
    const s = fundingExtreme.detect(cs, { ...ctx, fundingRate: 0.0012 });
    expect(s?.direction).toBe("SHORT");
  });

  it("não dispara se o candle ainda anda a favor da multidão", () => {
    const cs = flat(29);
    cs.push(candle(29, 99.6, 100.5, 99.5, 100.4));
    expect(fundingExtreme.detect(cs, { ...ctx, fundingRate: 0.0012 })).toBeNull();
  });

  it("não dispara sem dado de funding (nunca assume um valor)", () => {
    const cs = flat(30);
    expect(fundingExtreme.detect(cs, ctx)).toBeNull();
  });
});

describe("reversão após capitulação", () => {
  it("dispara LONG após 5 candles de queda com corpo 3× maior", () => {
    const cs = flat(25);
    let p = 100;
    for (let k = 0; k < 5; k++) {
      cs.push(candle(25 + k, p, p + 0.1, p - 2.1, p - 2));
      p -= 2;
    }
    const s = capitulationReversal.detect(cs, ctx);
    expect(s?.direction).toBe("LONG");
    expect(s!.rewardRisk).toBe(1.5);
  });

  it("não dispara com movimento normal", () => {
    expect(capitulationReversal.detect(flat(30), ctx)).toBeNull();
  });
});

describe("compressão de volatilidade", () => {
  it("dispara no rompimento após candles muito estreitos", () => {
    const cs: Candle[] = [];
    for (let i = 0; i < 40; i++) cs.push(candle(i, 100, 101, 99, 100.2)); // ATR normal ~2
    for (let i = 40; i < 49; i++) cs.push(candle(i, 100, 100.3, 99.8, 100.1)); // comprimido
    cs.push(candle(49, 100.1, 101.6, 100, 101.5)); // corpo 1.4 > 0.5 ATR
    const s = volatilitySqueeze.detect(cs, ctx);
    expect(s?.direction).toBe("LONG");
  });

  it("não dispara sem compressão", () => {
    const cs: Candle[] = [];
    for (let i = 0; i < 50; i++) cs.push(candle(i, 100, 101, 99, 100.2));
    expect(volatilitySqueeze.detect(cs, ctx)).toBeNull();
  });
});

describe("regras comuns", () => {
  it("nenhuma estratégia dispara num mercado lateral sem eventos", () => {
    expect(detectAll(flat(60), { ...ctx, fundingRate: 0.0001 })).toEqual([]);
  });

  it("todo sinal traz explicação e stop do lado correto", () => {
    const cs = flat(39);
    cs.push(candle(39, 100.3, 102.2, 100.2, 102, 400));
    for (const s of detectAll(cs, ctx, ALL_STRATEGIES)) {
      expect(s.reasons.length).toBeGreaterThan(0);
      if (s.direction === "LONG") expect(s.stopLoss).toBeLessThan(s.entryReference);
      else expect(s.stopLoss).toBeGreaterThan(s.entryReference);
    }
  });

  it("nenhum texto promete resultado", () => {
    const cs = flat(39);
    cs.push(candle(39, 100.3, 102.2, 100.2, 102, 400));
    const text = detectAll(cs, ctx).flatMap((s) => s.reasons).join(" ").toLowerCase();
    for (const forbidden of ["garantid", "100%", "certeza", "sinal certo"]) {
      expect(text).not.toContain(forbidden);
    }
  });
});
