import { describe, expect, it } from "vitest";
import { ClaudeBudget, NotCharged, type SpendStore } from "../ai/budget";
import { AiDesk } from "../ai/desk";
import type { AiProvider, Arbiter } from "../ai/providers";
import type { FuturesClient } from "../exchange/futures-client";
import type { Candle, StrategySignal } from "../signals/types";

const NOW = Date.UTC(2026, 11, 25);
function store(initial: { month: string; usd: number } | null = null, broken = false) {
  const s = { saved: initial, history: [] as number[] };
  const api: SpendStore = {
    load: async () => s.saved,
    save: async (month, usd) => {
      if (broken) throw new Error("banco fora");
      s.saved = { month, usd };
      s.history.push(usd);
    },
  };
  return { s, api };
}
const candles: Candle[] = Array.from({ length: 80 }, (_, i) => ({ openTime: i * 9e5, closeTime: (i + 1) * 9e5 - 1, open: 100 + (i % 5), high: 106, low: 99, close: 101 + (i % 4), volume: 10 }));
const market = { klines: async () => candles, serverNow: () => 80 * 9e5 + 5_000 } as unknown as FuturesClient;
const signal: StrategySignal = { strategyId: "sr_candle", strategyName: "Teste", symbol: "BTCUSDT", interval: "15m", direction: "LONG", entryReference: 101, stopLoss: 99, takeProfit: 105, rewardRisk: 2, candleCloseTime: 1, reasons: ["r"], metrics: {} };
const says = (decisao: string, certeza: string): AiProvider => ({ name: `${decisao}-${certeza}`, model: "t", ask: async () => ({ decisao, certeza, motivo: "m" }) });

function claude(decisao: string, over: Partial<Arbiter> = {}, st = store()) {
  const asked: string[] = [];
  const arbiter: Arbiter = {
    model: "t",
    worstUsd: () => 0.06,
    ask: async (_s, u) => {
      asked.push(u);
      return { usd: 0.02, value: () => ({ decisao, certeza: "ALTA", motivo: "m" }) };
    },
    ...over,
  };
  return { asked, st, both: { arbiter, budget: new ClaudeBudget(st.api, () => NOW) } };
}
const review = (ps: AiProvider[], c: ReturnType<typeof claude> | null, claudeMaxUsd = 2) => new AiDesk(ps, 40, c?.both ?? null).review(market, signal, candles, 0, { claudeMaxUsd });

describe("Claude só na dúvida", () => {
  it("certeza de todas, a favor ou contra: a Claude não é consultada", async () => {
    const c = claude("VENDA");
    expect((await review([says("COMPRA", "ALTA"), says("COMPRA", "ALTA")], c)).approved).toBe(true);
    expect((await review([says("AGUARDAR", "ALTA"), says("AGUARDAR", "DUVIDA")], c)).approved).toBe(false);
    expect(c.asked).toEqual([]);
  });

  it("divergência ou falta de certeza: a Claude decide, nos dois sentidos", async () => {
    for (const ps of [[says("COMPRA", "ALTA"), says("AGUARDAR", "ALTA")], [says("COMPRA", "DUVIDA")], [says("AGUARDAR", "DUVIDA")]]) {
      for (const [d, want] of [["COMPRA", true], ["AGUARDAR", false], ["VENDA", false]] as const) {
        const c = claude(d);
        const r = await review(ps, c);
        expect([r.approved, r.doubt, c.asked.length]).toEqual([want, true, 1]);
        expect(r.opinions.at(-1)!.ai).toBe("Claude");
      }
    }
  });

  it("dúvida sem chave, com limite 0, ou só com a Claude configurada: não aprova", async () => {
    const c = claude("COMPRA");
    expect((await review([says("COMPRA", "DUVIDA")], null)).approved).toBe(false);
    expect((await review([says("COMPRA", "DUVIDA")], c, 0)).approved).toBe(false);
    const alone = await review([], c);
    expect(alone.approved).toBeNull();
    expect(alone.errors[0]).toContain("falta a chave do Gemini");
    expect(c.asked).toEqual([]);
  });
});

describe("limite de gasto da Claude", () => {
  const doubt = [says("COMPRA", "DUVIDA")];

  it("nunca passa do limite, nem com consultas ao mesmo tempo, e o gasto sobrevive a um reinício", async () => {
    const st = store();
    const c = claude("COMPRA", {}, st);
    await Promise.all(Array.from({ length: 20 }, () => review(doubt, c, 0.2)));
    expect(c.asked).toHaveLength(8); // 0,14 + 0,06 ainda cabe em 0,20; 0,16 + 0,06 não
    expect(Math.max(...st.s.history)).toBeLessThanOrEqual(0.2 + 1e-9);
    const again = claude("COMPRA", {}, st);
    const r = await review(doubt, again, 0.2);
    expect(again.asked).toEqual([]);
    expect(r.approved).toBe(false);
    expect(r.errors[0]).toContain("limite de US$ 0.20 por mês");
  });

  it("mês novo zera; sem conseguir gravar o gasto, não consulta", async () => {
    const c = claude("COMPRA", {}, store({ month: "2026-11", usd: 99 }));
    expect((await review(doubt, c)).approved).toBe(true);
    const off = claude("COMPRA", {}, store(null, true));
    expect((await review(doubt, off)).approved).toBe(false);
    expect(off.asked).toEqual([]);
  });

  it("recusa da API não é cobrada; queda no meio conta o pior custo; resposta cortada conta o custo real", async () => {
    for (const [ask, usd] of [
      [async () => Promise.reject(new NotCharged("HTTP 401")), 0],
      [async () => Promise.reject(new Error("timeout")), 0.06],
      [async () => ({ usd: 0.04, value: () => { throw new Error("cortada"); } }), 0.04],
    ] as Array<[Arbiter["ask"], number]>) {
      const c = claude("COMPRA", { ask });
      expect((await review(doubt, c)).approved).toBe(false);
      expect(c.st.s.saved!.usd).toBeCloseTo(usd, 9);
    }
  });
});
