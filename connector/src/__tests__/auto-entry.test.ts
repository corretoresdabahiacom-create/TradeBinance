import { afterEach, describe, expect, it, vi } from "vitest";
import { decideArrow, decisionLeadMs, nextBoundary, previewLeadMs, type ArrowCandidate } from "../bot/auto-entry";
import { parseAutoEntry } from "../bot/control";
import { loadBotConfig } from "../bot/config";
import { EventReporter, type BotEvent } from "../bot/events";
import { TradingBot } from "../bot/bot";
import { strategyById } from "../signals/strategies";
import { paperRoute } from "./fake-paper-route";

const c = (direction: "LONG" | "SHORT", approved = true, name = "Rompimento"): ArrowCandidate => ({ strategyId: "range_breakout", strategyName: name, direction, approved, reason: null });

describe("decisão da seta", () => {
  it("sem seta, conflito, não aprovada e autorizada", () => {
    expect(decideArrow([], true)).toMatchObject({ authorized: false, direction: null });
    expect(decideArrow([c("LONG"), c("SHORT")], true)).toMatchObject({ authorized: false, reason: expect.stringMatching(/conflito/) });
    expect(decideArrow([c("SHORT", false)], true)).toMatchObject({ authorized: false, direction: "SHORT", reason: expect.stringMatching(/não autorizada/) });
    expect(decideArrow([c("SHORT", false)], false)).toMatchObject({ authorized: true, direction: "SHORT" });
    expect(decideArrow([c("LONG", false), c("LONG", true, "Varredura")], true)).toMatchObject({ authorized: true, direction: "LONG", chosen: { strategyName: "Varredura" } });
  });

  it("tempos: fim da vela, antecedência da decisão e prévia", () => {
    expect(nextBoundary(1_000, 300_000)).toBe(300_000);
    expect(nextBoundary(300_000, 300_000)).toBe(600_000);
    expect(decisionLeadMs(0)).toBe(80);
    expect(decisionLeadMs(250)).toBe(290);
    expect(decisionLeadMs(9_000)).toBe(1_500);
    expect(previewLeadMs(300_000)).toBe(20_000);
    expect(previewLeadMs(30_000)).toBe(10_000);
  });

  it("lê o programador vindo do Worker (só ativo, valor ≥ 10)", () => {
    const ok = { enabled: true, symbol: "BTCUSDT", interval: "5m", valueUsd: 200, maxSlippagePct: 0.2, exitAtClose: true, requireApproved: true };
    expect(parseAutoEntry(ok)).toMatchObject({ interval: "5m", valueUsd: 200 });
    expect(parseAutoEntry({ ...ok, enabled: false })).toBeNull();
    expect(parseAutoEntry({ ...ok, valueUsd: 0 })).toBeNull();
    expect(parseAutoEntry({ ...ok, interval: "4h" })).toBeNull();
    expect(parseAutoEntry(null)).toBeNull();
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

const M5 = 300_000;
/** Binance falsa cujo relógio está a ~1,6 s do fim de uma vela de 5 min (para o teste não esperar 5 minutos). */
function stubBinance(offset: number) {
  return (async (input: string) => {
    const u = new URL(input);
    const j = (b: unknown) => new Response(JSON.stringify(b));
    const now = Date.now() + offset;
    if (u.pathname === "/fapi/v1/time") return j({ serverTime: now });
    if (u.pathname === "/fapi/v1/exchangeInfo")
      return j({ symbols: [{ symbol: "BTCUSDT", status: "TRADING", contractType: "PERPETUAL", quoteAsset: "USDT", filters: [{ filterType: "PRICE_FILTER", tickSize: "0.10" }, { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" }, { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "120" }, { filterType: "MIN_NOTIONAL", notional: "100" }] }] });
    if (u.pathname === "/fapi/v1/klines") {
      const step = u.searchParams.get("interval") === "15m" ? 900_000 : M5;
      const cur = Math.floor(now / step) * step; // vela em formação
      return j(Array.from({ length: 60 }, (_, k) => {
        const o = cur - (59 - k) * step;
        return [o, "65000", "65300", "64700", k % 2 ? "64950" : "65050", "100", o + step - 1];
      }));
    }
    if (u.pathname === "/fapi/v1/premiumIndex") return j({ markPrice: "65000", lastFundingRate: "0" });
    if (u.pathname === "/fapi/v1/fundingRate") return j([]);
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function runBot(detectDir: "LONG" | "SHORT" | null, auto: Record<string, unknown>, halt = "none") {
  const real = Date.now();
  const boundary = Math.floor(real / M5) * M5 + M5;
  const offset = boundary - 1_600 - real + M5 * Math.ceil(1); // servidor a 1,6 s do fim de uma vela futura
  vi.stubGlobal("fetch", stubBinance(offset));
  const strat = strategyById("range_breakout")!;
  vi.spyOn(strat, "detect").mockImplementation((candles, ctx) =>
    detectDir && ctx.interval === "5m"
      ? ({ strategyId: "range_breakout", strategyName: "Rompimento de faixa", symbol: ctx.symbol, interval: ctx.interval, direction: detectDir, entryReference: 65000, stopLoss: 64000, takeProfit: 67000, candleCloseTime: candles[candles.length - 1].closeTime, reasons: ["teste"] } as never)
      : null
  );
  const paper = paperRoute();
  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const demo = await paper(url, init);
    if (demo) return demo;
    if (url.pathname === "/api/bot/control") return new Response(JSON.stringify({ control: { halt, disconnect: false, stopAll: false, mode: null }, updatedAt: 1, orders: [], autoEntry: auto }));
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  const events = new Reporter();
  const bot = new TradingBot(
    loadBotConfig({ TRADING_MODE: "paper", BOT_SYMBOLS: "BTCUSDT", BOT_INTERVALS: "15m", BOT_STRATEGIES: "range_breakout", REQUIRE_ELIGIBILITY: "false", PAPER_START_BALANCE: "10000", EARLY_BACKTEST_DAYS: "0" }),
    events,
    { workerUrl: "https://worker.fake", token: "t", fetchImpl, controlPollMs: 50 }
  );
  await bot.start();
  const t0 = Date.now();
  while (!events.captured.some((e) => e.type === "auto_entry" && (e.data as { stage?: string }).stage === "decision") && Date.now() - t0 < 6_000) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 100));
  await bot.stop();
  const decision = events.captured.find((e) => e.type === "auto_entry" && (e.data as { stage?: string }).stage === "decision");
  return { events: events.captured, decision: decision as BotEvent & { data: Record<string, unknown> }, offset };
}

const AUTO = { enabled: true, symbol: "BTCUSDT", interval: "5m", valueUsd: 1000, maxSlippagePct: 0.5, exitAtClose: true, requireApproved: false };

describe("programador de entrada no robô (Paper)", () => {
  it("fim da contagem + seta autorizada → entra pela seta (5m, fora de BOT_INTERVALS) com saída no fim da vela", async () => {
    const { events, decision } = await runBot("SHORT", AUTO);
    expect(events.some((e) => e.type === "auto_entry" && (e.data as { stage: string }).stage === "armed")).toBe(true);
    expect(decision, "sem decisão").toBeDefined();
    expect(decision.data).toMatchObject({ entered: true, direction: "SHORT", authorized: true, interval: "5m" });
    // Decidiu no último instante: no máximo ~0,3 s antes do fim da vela, nunca depois de 2 s.
    expect(decision.data.offsetMs as number).toBeGreaterThan(-400);
    expect(decision.data.offsetMs as number).toBeLessThan(2_000);
    const opened = events.find((e) => e.type === "position_opened");
    expect(opened?.data).toMatchObject({ manual: true, auto: true, position: { direction: "SHORT", interval: "5m" } });
  }, 15_000);

  it("sem seta → não entra; espera a próxima contagem", async () => {
    const { events, decision } = await runBot(null, AUTO);
    expect(decision.data).toMatchObject({ entered: false, direction: null });
    expect(String(decision.data.reason)).toMatch(/Sem seta/);
    expect(events.some((e) => e.type === "position_opened")).toBe(false);
  }, 15_000);

  it("'só aprovadas' ligado e estratégia não aprovada → seta não autorizada", async () => {
    const { events, decision } = await runBot("LONG", { ...AUTO, requireApproved: true });
    expect(decision.data).toMatchObject({ entered: false, direction: "LONG", authorized: false });
    expect(events.some((e) => e.type === "position_opened")).toBe(false);
  }, 15_000);

  it("robô pausado → não entra", async () => {
    const { decision } = await runBot("LONG", AUTO, "pause");
    expect(decision.data).toMatchObject({ entered: false });
    expect(String(decision.data.reason)).toMatch(/pausado/i);
  }, 15_000);
});
