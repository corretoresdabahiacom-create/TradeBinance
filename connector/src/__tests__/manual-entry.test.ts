import { afterEach, describe, expect, it, vi } from "vitest";
import { loadBotConfig } from "../bot/config";
import { EventReporter, type BotEvent } from "../bot/events";
import { TradingBot } from "../bot/bot";
import { planManualEntry } from "../bot/manual-entry";
import { paperRoute } from "./fake-paper-route";
import type { SymbolRules } from "../exchange/filters";
import type { Candle } from "../signals/types";

const rules: SymbolRules = { symbol: "BTCUSDT", status: "TRADING", contractType: "PERPETUAL", quoteAsset: "USDT", tickSize: "0.10", marketStepSize: "0.001", marketMinQty: "0.001", marketMaxQty: "120", minNotional: "100" };
const M15 = 900_000;
const candles = (n: number, range = 300): Candle[] =>
  Array.from({ length: n }, (_, k) => ({ openTime: k * M15, open: 65000, high: 65000 + range / 2, low: 65000 - range / 2, close: k % 2 ? 64980 : 65020, volume: 10, closeTime: k * M15 + M15 - 1 }));
const base = { symbol: "BTCUSDT", interval: "15m", direction: "LONG" as const, valueUsd: 1000, entryPrice: 65000, candles: candles(40), rules, freeBalance: 10_000, maxLeverage: 5, now: 1 };

describe("planManualEntry", () => {
  it("LONG: stop 1,5×ATR abaixo, alvo 2× o risco acima, tamanho pelo valor informado", () => {
    const p = planManualEntry(base);
    if (!p.ok) throw new Error(p.reason);
    expect(Number(p.plan.stopTrigger)).toBeLessThan(65000);
    expect(Number(p.plan.targetTrigger) - 65000).toBeCloseTo((65000 - Number(p.plan.stopTrigger)) * 2, 0);
    expect(Number(p.plan.notional)).toBeLessThanOrEqual(1000);
    expect(Number(p.plan.notional)).toBeGreaterThan(1000 - 65); // arredondado para baixo ao passo mínimo (0,001 BTC)
    expect(p.plan.leverage).toBe(1);
    expect(p.signal.strategyId).toBe("manual");
  });

  it("SHORT inverte stop e alvo", () => {
    const p = planManualEntry({ ...base, direction: "SHORT" });
    if (!p.ok) throw new Error(p.reason);
    expect(Number(p.plan.stopTrigger)).toBeGreaterThan(65000);
    expect(Number(p.plan.targetTrigger)).toBeLessThan(65000);
    expect(p.plan.side).toBe("SELL");
  });

  it("recusa: poucos candles, valor pequeno demais, valor acima do saldo×alavancagem", () => {
    expect(planManualEntry({ ...base, candles: candles(5) }).ok).toBe(false);
    expect(planManualEntry({ ...base, valueUsd: 20 }).ok).toBe(false); // abaixo do mínimo da Binance (100)
    const big = planManualEntry({ ...base, valueUsd: 200_000 });
    expect(big.ok).toBe(false);
    if (!big.ok) expect(big.reason).toMatch(/passa do que há na banca/);
  });

  it("stop nunca fica colado: mínimo de 0,3% do preço mesmo com ATR minúsculo", () => {
    const p = planManualEntry({ ...base, candles: candles(40, 2) });
    if (!p.ok) throw new Error(p.reason);
    expect((65000 - Number(p.plan.stopTrigger)) / 65000).toBeGreaterThanOrEqual(0.0029);
  });
});

class Reporter extends EventReporter {
  captured: BotEvent[] = [];
  constructor() {
    super("paper", "https://worker.fake", "t", (async () => new Response("{}")) as unknown as typeof fetch);
  }
  override emit(...a: Parameters<EventReporter["emit"]>): BotEvent {
    const e = super.emit(...a);
    this.captured.push(e);
    return e;
  }
}

function stubBinance(now: number) {
  const lastClose = now - 5_000;
  const first = lastClose + 1 - 41 * M15;
  const rows: unknown[][] = Array.from({ length: 41 }, (_, k) => {
    const o = first + k * M15;
    return [o, "65000", "65300", "64700", k % 2 ? "64950" : "65050", "100", o + M15 - 1];
  });
  return (async (input: string) => {
    const u = new URL(input);
    const j = (b: unknown) => new Response(JSON.stringify(b));
    if (u.pathname === "/fapi/v1/exchangeInfo")
      return j({ symbols: [{ symbol: "BTCUSDT", status: "TRADING", contractType: "PERPETUAL", quoteAsset: "USDT", filters: [{ filterType: "PRICE_FILTER", tickSize: "0.10" }, { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" }, { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "120" }, { filterType: "MIN_NOTIONAL", notional: "100" }] }] });
    if (u.pathname === "/fapi/v1/klines") return j(rows);
    if (u.pathname === "/fapi/v1/premiumIndex") return j({ markPrice: "65000", lastFundingRate: "0" });
    if (u.pathname === "/fapi/v1/fundingRate") return j([]);
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("entrada manual no robô (Paper)", () => {
  it("executa o pedido do painel uma única vez, mesmo pausado, e devolve o resultado", async () => {
    vi.stubGlobal("fetch", stubBinance(Date.now()));
    const results: Array<{ id: string; status: string; message: string }> = [];
    const order = { id: "order-0001", symbol: "BTCUSDT", direction: "LONG", valueUsd: 1000, interval: "15m", createdAt: Date.now() };
    const paper = paperRoute();
    const fetchImpl = (async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const demo = await paper(url, init);
      if (demo) return demo;
      if (url.pathname === "/api/bot/control") return new Response(JSON.stringify({ control: { halt: "pause", disconnect: false, stopAll: false, mode: null }, updatedAt: 1, orders: results.length ? [] : [order] }));
      if (url.pathname === "/api/ingest/paper-orders/result") {
        results.push(JSON.parse(String(init?.body)));
        return new Response("{}");
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const events = new Reporter();
    const bot = new TradingBot(
      loadBotConfig({ TRADING_MODE: "paper", BOT_SYMBOLS: "BTCUSDT", BOT_INTERVALS: "15m", BOT_STRATEGIES: "range_breakout", REQUIRE_ELIGIBILITY: "false", PAPER_START_BALANCE: "10000" }),
      events,
      { workerUrl: "https://worker.fake", token: "t", fetchImpl, controlPollMs: 20 }
    );
    await bot.start();
    const start = Date.now();
    while (results.length === 0 && Date.now() - start < 4000) await new Promise((r) => setTimeout(r, 10));
    expect(results[0].message).not.toMatch(/^$/);
    expect(results[0], results[0].message).toMatchObject({ id: "order-0001", status: "done" });
    expect(results[0].message).toMatch(/LONG aberto/);
    const opened = events.captured.filter((e) => e.type === "position_opened");
    expect(opened).toHaveLength(1);
    expect((opened[0].data as { manual: boolean }).manual).toBe(true);
    expect(bot.snapshot().openPositions).toBe(1);
    await bot.stop();
  });

  it("pedido antigo (> 2 min) é recusado sem abrir nada", async () => {
    vi.stubGlobal("fetch", stubBinance(Date.now()));
    const results: Array<{ status: string; message: string }> = [];
    const order = { id: "order-0002", symbol: "BTCUSDT", direction: "SHORT", valueUsd: 1000, interval: "15m", createdAt: Date.now() - 300_000 };
    const paper = paperRoute();
    const fetchImpl = (async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const demo = await paper(url, init);
      if (demo) return demo;
      if (url.pathname === "/api/bot/control") return new Response(JSON.stringify({ control: { halt: "none", disconnect: false, stopAll: false, mode: null }, updatedAt: 1, orders: [order] }));
      if (url.pathname === "/api/ingest/paper-orders/result") {
        results.push(JSON.parse(String(init?.body)));
        return new Response("{}");
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const events = new Reporter();
    const bot = new TradingBot(
      loadBotConfig({ TRADING_MODE: "paper", BOT_SYMBOLS: "BTCUSDT", BOT_INTERVALS: "15m", BOT_STRATEGIES: "range_breakout", REQUIRE_ELIGIBILITY: "false", PAPER_START_BALANCE: "10000" }),
      events,
      { workerUrl: "https://worker.fake", token: "t", fetchImpl, controlPollMs: 20 }
    );
    await bot.start();
    const start = Date.now();
    while (results.length === 0 && Date.now() - start < 4000) await new Promise((r) => setTimeout(r, 10));
    expect(results[0].status).toBe("rejected");
    expect(results[0].message).toMatch(/antigo/);
    expect(events.captured.some((e) => e.type === "position_opened")).toBe(false);
    await bot.stop();
  });

  it("proteção do preço do clique: mercado andou contra além da tolerância → não entra", async () => {
    vi.stubGlobal("fetch", stubBinance(Date.now()));
    const results: Array<{ status: string; message: string }> = [];
    // Você viu 64.800 e clicou COMPRAR; agora está 65.000 (+0,31% contra você), tolerância 0,15%.
    const order = { id: "order-0003", symbol: "BTCUSDT", direction: "LONG", valueUsd: 1000, interval: "15m", createdAt: Date.now(), refPrice: 64_800, maxSlippagePct: 0.15 };
    const paper = paperRoute();
    const fetchImpl = (async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const demo = await paper(url, init);
      if (demo) return demo;
      if (url.pathname === "/api/bot/control") return new Response(JSON.stringify({ control: { halt: "pause", disconnect: false, stopAll: false, mode: null }, updatedAt: 1, orders: results.length ? [] : [order] }));
      if (url.pathname === "/api/ingest/paper-orders/result") {
        results.push(JSON.parse(String(init?.body)));
        return new Response("{}");
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const events = new Reporter();
    const bot = new TradingBot(
      loadBotConfig({ TRADING_MODE: "paper", BOT_SYMBOLS: "BTCUSDT", BOT_INTERVALS: "15m", BOT_STRATEGIES: "range_breakout", REQUIRE_ELIGIBILITY: "false", PAPER_START_BALANCE: "10000" }),
      events,
      { workerUrl: "https://worker.fake", token: "t", fetchImpl, controlPollMs: 20 }
    );
    await bot.start();
    const start = Date.now();
    while (results.length === 0 && Date.now() - start < 4000) await new Promise((r) => setTimeout(r, 10));
    expect(results[0].status).toBe("rejected");
    expect(results[0].message).toMatch(/andou 0\.3\d+% contra você/);
    expect(events.captured.some((e) => e.type === "position_opened")).toBe(false);
    await bot.stop();
  });

  it("execução manual informa custos+atrasos e o tempo do pedido até a execução", async () => {
    vi.stubGlobal("fetch", stubBinance(Date.now()));
    const results: Array<{ status: string; message: string }> = [];
    const order = { id: "order-0004", symbol: "BTCUSDT", direction: "LONG", valueUsd: 1000, interval: "15m", createdAt: Date.now(), refPrice: 65_000, maxSlippagePct: 0.15 };
    const paper = paperRoute();
    const fetchImpl = (async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const demo = await paper(url, init);
      if (demo) return demo;
      if (url.pathname === "/api/bot/control") return new Response(JSON.stringify({ control: { halt: "pause", disconnect: false, stopAll: false, mode: null }, updatedAt: 1, orders: results.length ? [] : [order] }));
      if (url.pathname === "/api/ingest/paper-orders/result") {
        results.push(JSON.parse(String(init?.body)));
        return new Response("{}");
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const events = new Reporter();
    const bot = new TradingBot(
      loadBotConfig({ TRADING_MODE: "paper", BOT_SYMBOLS: "BTCUSDT", BOT_INTERVALS: "15m", BOT_STRATEGIES: "range_breakout", REQUIRE_ELIGIBILITY: "false", PAPER_START_BALANCE: "10000" }),
      events,
      { workerUrl: "https://worker.fake", token: "t", fetchImpl, controlPollMs: 20 }
    );
    await bot.start();
    const start = Date.now();
    while (results.length === 0 && Date.now() - start < 4000) await new Promise((r) => setTimeout(r, 10));
    expect(results[0].status, results[0].message).toBe("done");
    expect(results[0].message).toMatch(/custos\+atrasos estimados \d+\.\d{3}% · pedido→execução \d+\.\d s/);
    const snap = bot.snapshot();
    expect(snap.latency.rest.n).toBeGreaterThan(0);
    await bot.stop();
  });

  it("agendada: espera o horário, entra, e sai sozinha no horário de saída; 'fechar' encerra a posição", async () => {
    vi.stubGlobal("fetch", stubBinance(Date.now()));
    const results: Array<{ id: string; status: string; message: string }> = [];
    const t0 = Date.now();
    const queue: Array<Record<string, unknown>> = [
      { id: "sched-0001", action: "open", symbol: "BTCUSDT", direction: "LONG", valueUsd: 1000, interval: "15m", createdAt: t0, refPrice: null, maxSlippagePct: 0.15, executeAt: t0 + 400, exitAt: t0 + 900 },
    ];
    const paper = paperRoute();
    const fetchImpl = (async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const demo = await paper(url, init);
      if (demo) return demo;
      if (url.pathname === "/api/bot/control") return new Response(JSON.stringify({ control: { halt: "pause", disconnect: false, stopAll: false, mode: null }, updatedAt: 1, orders: queue.filter((q) => !results.some((r) => r.id === q.id)) }));
      if (url.pathname === "/api/ingest/paper-orders/result") {
        results.push(JSON.parse(String(init?.body)));
        return new Response("{}");
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const events = new Reporter();
    const bot = new TradingBot(
      loadBotConfig({ TRADING_MODE: "paper", BOT_SYMBOLS: "BTCUSDT", BOT_INTERVALS: "15m", BOT_STRATEGIES: "range_breakout", REQUIRE_ELIGIBILITY: "false", PAPER_START_BALANCE: "10000", EARLY_BACKTEST_DAYS: "0" }),
      events,
      { workerUrl: "https://worker.fake", token: "t", fetchImpl, controlPollMs: 20 }
    );
    await bot.start();
    const wait = async (pred: () => boolean) => {
      const s0 = Date.now();
      while (!pred() && Date.now() - s0 < 4000) await new Promise((r) => setTimeout(r, 10));
    };
    await wait(() => results.length > 0);
    const opened = events.captured.find((e) => e.type === "position_opened");
    expect(results[0]).toMatchObject({ id: "sched-0001", status: "done" });
    expect(opened!.ts).toBeGreaterThanOrEqual(t0 + 400); // não entrou antes do horário
    await wait(() => events.captured.some((e) => e.type === "position_closed"));
    const closed = events.captured.find((e) => e.type === "position_closed")!;
    expect((closed.data as { exitReason: string }).exitReason).toBe("saida_agendada");
    // nova entrada agora e fechamento manual
    queue.push({ id: "now-00000002", action: "open", symbol: "BTCUSDT", direction: "SHORT", valueUsd: 1000, interval: "15m", createdAt: Date.now(), refPrice: null, maxSlippagePct: 0.15, executeAt: null, exitAt: null });
    await wait(() => results.length > 1);
    queue.push({ id: "close-0000003", action: "close", symbol: "BTCUSDT", direction: "LONG", valueUsd: 0, interval: "15m", createdAt: Date.now(), refPrice: null, maxSlippagePct: null, executeAt: null, exitAt: null });
    await wait(() => results.length > 2);
    expect(results[2]).toMatchObject({ id: "close-0000003", status: "done" });
    expect(results[2].message).toMatch(/SHORT fechado/);
    expect(bot.snapshot().openPositions).toBe(0);
    await bot.stop();
  });
});
