import { describe, expect, it } from "vitest";
import { FuturesClient } from "../exchange/futures-client";
import { PaperExecutor } from "../bot/executors";
import { freshAccount, type PaperAccountState, type PaperAccountStore } from "../bot/paper-account";
import type { OrderPlan } from "../bot/sizing";
import type { Candle, StrategySignal } from "../signals/types";

const signal = {
  strategyId: "range_breakout", strategyName: "x", symbol: "BTCUSDT", interval: "15m", direction: "LONG",
  entryReference: 65000, stopLoss: 64000, takeProfit: 67000, rewardRisk: 2, candleCloseTime: 1_000,
  reasons: [], metrics: {},
} as unknown as StrategySignal;
const plan = (over: Partial<OrderPlan> = {}): OrderPlan => ({
  side: "BUY", closeSide: "SELL", quantity: "0.05", notional: "3250", leverage: 1,
  stopTrigger: "64000", targetTrigger: "67000", riskUsd: 50, riskPct: 1.5, ...over,
});

interface Env { mark: number; asks?: Array<[string, string]>; bids?: Array<[string, string]>; funding?: Array<{ fundingTime: number; fundingRate: string }>; depth404?: boolean }
const market = (env: Env) =>
  new FuturesClient({
    baseUrl: "https://fake",
    fetchImpl: (async (input: string) => {
      const u = new URL(input);
      if (u.pathname.endsWith("/depth")) {
        if (env.depth404) return new Response("{}", { status: 404 });
        return new Response(JSON.stringify({ asks: env.asks ?? [], bids: env.bids ?? [] }));
      }
      if (u.pathname.endsWith("/fundingRate")) return new Response(JSON.stringify(env.funding ?? []));
      return new Response(JSON.stringify({ markPrice: String(env.mark), lastFundingRate: "0" }));
    }) as unknown as typeof fetch,
  });

class MemStore implements PaperAccountStore {
  saved: PaperAccountState | null = null;
  async load() { return this.saved ? structuredClone(this.saved) : null; }
  async save(s: PaperAccountState) { this.saved = structuredClone(s); return {}; }
}
const H = 900_000;

describe("conta demo (PaperExecutor)", () => {
  it("entra pelo livro de ofertas real: média ponderada, não o preço de referência", async () => {
    const ex = new PaperExecutor(market({ mark: 65000, asks: [["65000", "0.02"], ["65100", "0.05"]] }), 10_000, 0.05, 0.02, 0.05, { now: () => 5 });
    const out = await ex.open(signal, plan());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const vwap = (65000 * 0.02 + 65100 * 0.03) / 0.05;
    expect(out.position.entryPrice).toBeCloseTo(vwap * 1.0001, 4);
  });

  it("sem livro (404) usa o slippage fixo", async () => {
    const ex = new PaperExecutor(market({ mark: 65000, depth404: true }), 10_000, 0.05, 0.02);
    const out = await ex.open(signal, plan());
    if (!out.ok) throw new Error("falhou");
    expect(out.position.entryPrice).toBeCloseTo(65000 * 1.0002, 6);
  });

  it("recusa a entrada quando falta margem e não mexe no saldo", async () => {
    const ex = new PaperExecutor(market({ mark: 65000, depth404: true }), 1_000, 0.05, 0);
    const out = await ex.open(signal, plan());
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toMatch(/Margem insuficiente/);
    expect(await ex.balance()).toBe(1_000);
  });

  it("margem em uso sai do saldo livre; saldo livre volta ao fechar", async () => {
    const ex = new PaperExecutor(market({ mark: 65000, depth404: true }), 10_000, 0, 0);
    await ex.open(signal, plan({ leverage: 5 }));
    expect(await ex.balance()).toBeCloseTo(10_000 - 3250 / 5, 6);
    expect(ex.snapshot()?.marginUsedUsd).toBeCloseTo(650, 6);
  });

  it("liquidação: preço passa do preço de liquidação e a margem inteira se perde", async () => {
    const ex = new PaperExecutor(market({ mark: 65000, depth404: true }), 10_000, 0, 0);
    const out = await ex.open(signal, plan({ leverage: 10, stopTrigger: "50000" }));
    if (!out.ok) throw new Error("falhou");
    const pos = { ...out.position, openedAt: 1_000 * H + 10 };
    const candles: Candle[] = [{ openTime: 1001 * H, open: 65000, high: 65000, low: 50000, close: 55000, volume: 1, closeTime: 1002 * H - 1 }];
    const res = await ex.check(pos, candles);
    if (!res.closed) throw new Error("devia ter fechado");
    expect(res.exitReason).toBe("liquidacao");
    expect(res.resultUsd).toBeCloseTo(-325, 6); // margem = 3250/10
    expect(await ex.balance()).toBeCloseTo(10_000 - 325, 6);
  });

  it("funding real: long paga quando a taxa é positiva", async () => {
    const t0 = 8 * 3_600_000 * 100 + 1000; // logo depois de um horário de funding
    const next = 8 * 3_600_000 * 101;
    let now = t0;
    const ex = new PaperExecutor(market({ mark: 65000, depth404: true, funding: [{ fundingTime: next, fundingRate: "0.0001" }] }), 10_000, 0, 0, 0.05, { now: () => now });
    const out = await ex.open(signal, plan());
    if (!out.ok) throw new Error("falhou");
    now = next + 60_000;
    const res = await ex.check({ ...out.position }, []);
    expect(res.closed).toBe(false);
    expect(ex.snapshot()?.fundingUsd).toBeCloseTo(-0.05 * 65000 * 0.0001, 6);
  });

  it("persiste e restaura: saldo, taxas e posição aberta voltam depois de reiniciar", async () => {
    const store = new MemStore();
    const a = new PaperExecutor(market({ mark: 65000, depth404: true }), 10_000, 0.05, 0, 0.05, { store, now: () => 1234 });
    await a.reload();
    const out = await a.open(signal, plan());
    if (!out.ok) throw new Error("falhou");
    const b = new PaperExecutor(market({ mark: 65000, depth404: true }), 99, 0.05, 0, 0.05, { store });
    const restored = await b.reload();
    expect(restored).toHaveLength(1);
    expect(restored[0].recovered).toBe(true);
    expect(restored[0].entryPrice).toBe(out.position.entryPrice);
    expect(b.snapshot()?.startBalance).toBe(10_000); // não recomeça do saldo inicial novo
    expect(await b.balance()).toBeCloseTo(await a.balance(), 6);
  });

  it("não consegue ler a conta guardada: recusa em vez de recomeçar do zero", async () => {
    const bad: PaperAccountStore = { load: async () => { throw new Error("HTTP 500"); }, save: async () => ({}) };
    const ex = new PaperExecutor(market({ mark: 65000 }), 10_000, 0.05, 0, 0.05, { store: bad });
    await expect(ex.reload()).rejects.toThrow(/não consegui ler o saldo/);
  });

  it("conta zerada em outro lugar: adota a conta nova", async () => {
    const fresh = freshAccount(5_000, 1);
    const store: PaperAccountStore = { load: async () => null, save: async () => ({ stale: { ...fresh, resetAt: 9 } }) };
    const ex = new PaperExecutor(market({ mark: 65000, depth404: true }), 10_000, 0, 0, 0.05, { store });
    await ex.reload();
    expect(ex.snapshot()?.startBalance).toBe(5_000);
  });
});
