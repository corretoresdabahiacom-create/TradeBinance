import { paperRoute } from "./fake-paper-route";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadBotConfig } from "../bot/config";
import { EventReporter, type BotEvent } from "../bot/events";
import { TradingBot } from "../bot/bot";
import { DEFAULT_SETTINGS, type BotSettings } from "../patterns/settings";

class CapturingReporter extends EventReporter {
  captured: BotEvent[] = [];
  constructor() {
    super("paper", "https://worker.fake", "token", (async () => new Response("{}")) as unknown as typeof fetch);
  }
  override emit(...args: Parameters<EventReporter["emit"]>): BotEvent {
    const e = super.emit(...args);
    this.captured.push(e);
    return e;
  }
}

const M15 = 900_000;

/**
 * Binance falsa com um mercado "ensinável": a cada 10 candles aparece um
 * martelo e o candle seguinte sobe além de 1R. O último candle fechado é
 * um martelo. A memória precisa aprender sozinha que esse padrão se repete
 * e emitir o sinal de entrada.
 */
function stubMarket(now: number) {
  const N = 400;
  const lastClose = now - 5_000;
  const firstOpen = lastClose + 1 - N * M15;
  const rows: unknown[][] = [];
  const isHammer = (k: number) => (N - 1 - k) % 10 === 0;
  for (let k = 0; k < N; k++) {
    const o = firstOpen + k * M15;
    let c: [number, number, number, number];
    if (isHammer(k)) c = [100, 100.4, 98.6, 100.3];
    else if (k > 0 && isHammer(k - 1)) c = [100.3, 102.5, 100.2, 100.3];
    else c = [100, 100.5, 99.5, 100.02];
    rows.push([o, ...c.map(String), "100", o + M15 - 1]);
  }
  const formingOpen = firstOpen + N * M15;
  rows.push([formingOpen, "100.3", "100.4", "100.2", "100.3", "5", formingOpen + M15 - 1]);

  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  const binance = (async (input: string) => {
    const url = new URL(input);
    switch (url.pathname) {
      case "/fapi/v1/exchangeInfo":
        return json({
          symbols: [
            {
              symbol: "TESTUSDT",
              status: "TRADING",
              contractType: "PERPETUAL",
              quoteAsset: "USDT",
              filters: [
                { filterType: "PRICE_FILTER", tickSize: "0.01" },
                { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "100000" },
                { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "100000" },
                { filterType: "MIN_NOTIONAL", notional: "5" },
              ],
            },
          ],
        });
      case "/fapi/v1/klines":
        return json(rows);
      case "/fapi/v1/premiumIndex":
        return json({ markPrice: "100.3", lastFundingRate: "0.0001" });
      case "/fapi/v1/fundingRate":
        return json([]);
      default:
        return json({ code: -1, msg: `não simulado: ${url.pathname}` }, 404);
    }
  }) as unknown as typeof fetch;
  return binance;
}

function workerWith(settings: BotSettings) {
  const uploads: number[] = [];
  const paper = paperRoute();
  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const demo = await paper(url, init);
    if (demo) return demo;
    if (url.pathname === "/api/bot/settings") return new Response(JSON.stringify({ settings, updatedAt: 1 }));
    if (url.pathname === "/api/ingest/pattern-occurrences") {
      uploads.push((JSON.parse(String(init?.body)) as { occurrences: unknown[] }).occurrences.length);
      return new Response(JSON.stringify({ inserted: 0 }));
    }
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { fetchImpl, uploads };
}

async function waitFor(pred: () => boolean, ms = 5000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error("tempo esgotado esperando evento");
    await new Promise((r) => setTimeout(r, 10));
  }
}

afterEach(() => vi.unstubAllGlobals());

const cfgEnv = {
  TRADING_MODE: "paper",
  BOT_SYMBOLS: "TESTUSDT",
  BOT_INTERVALS: "15m",
  BOT_STRATEGIES: "range_breakout",
  REQUIRE_ELIGIBILITY: "false",
  PAPER_START_BALANCE: "10000",
  BOT_DEFAULT_TRADE_VALUE_USDT: "1000000",
  PATTERN_HISTORY_DAYS: "30",
};

const teachable: BotSettings = {
  ...DEFAULT_SETTINGS,
  patternMemory: { ...DEFAULT_SETTINGS.patternMemory, indicators: [], learnFromStrategies: false },
  // o mercado de teste tem ~28 martelos após o aquecimento dos indicadores
  profiles: { ...DEFAULT_SETTINGS.profiles, equilibrado: { ...DEFAULT_SETTINGS.profiles.equilibrado, minSamples: 20 } },
  operation: { ...DEFAULT_SETTINGS.operation, tradeValueUsd: 1_000_000 },
  strategies: [],
};

describe("TradingBot + memória de padrões (papel)", () => {
  it("aprende que o padrão se repete, emite SINAL DE ENTRADA e, com 'operar' ligado, entra", async () => {
    vi.stubGlobal("fetch", stubMarket(Date.now()));
    const settings: BotSettings = { ...teachable, patternMemory: { ...teachable.patternMemory, trade: true } };
    const { fetchImpl, uploads } = workerWith(settings);
    const events = new CapturingReporter();
    const bot = new TradingBot(loadBotConfig(cfgEnv), events, { workerUrl: "https://worker.fake", token: "t", fetchImpl });
    await bot.start();
    await waitFor(() => events.captured.some((e) => e.type === "position_opened"));
    bot.stop();

    const sig = events.captured.find((e) => e.type === "pattern_signal")!;
    expect(sig.message).toMatch(/SINAL DE COMPRA — Martelo/);
    const gate = (sig.data as { gate: { n: number; winRatePct: number } }).gate;
    expect(gate.n).toBeGreaterThanOrEqual(20);
    expect(gate.winRatePct).toBe(100);
    const opened = events.captured.find((e) => e.type === "position_opened")!;
    expect((opened.data as { position: { strategyId: string } }).position.strategyId).toBe("pattern_memory");
    expect(events.captured.some((e) => e.type === "pattern_report")).toBe(true);
    await waitFor(() => uploads.length > 0); // ocorrências salvas no Worker
  });

  it("com 'operar' desligado (padrão), só sinaliza — nunca abre posição pela memória", async () => {
    vi.stubGlobal("fetch", stubMarket(Date.now()));
    const { fetchImpl } = workerWith(teachable);
    const events = new CapturingReporter();
    const bot = new TradingBot(loadBotConfig(cfgEnv), events, { workerUrl: "https://worker.fake", token: "t", fetchImpl });
    await bot.start();
    await waitFor(() => events.captured.some((e) => e.type === "pattern_signal"));
    await new Promise((r) => setTimeout(r, 50));
    bot.stop();
    const sig = events.captured.find((e) => e.type === "pattern_signal")!;
    expect((sig.data as { willTrade: boolean; whyNotTrade: string }).willTrade).toBe(false);
    expect((sig.data as { whyNotTrade: string }).whyNotTrade).toMatch(/só sinal/);
    expect(events.captured.some((e) => e.type === "position_opened")).toBe(false);
  });

  it("em testnet/real, o botão do aplicativo sozinho não basta: precisa de PATTERN_TRADING_ALLOWED no .env", () => {
    const cfg = loadBotConfig({ ...cfgEnv, TRADING_MODE: "testnet", BINANCE_API_KEY: "k", BINANCE_API_SECRET: "s", REQUIRE_ELIGIBILITY: "true" });
    expect(cfg.patternTradingAllowed).toBe(false);
    expect(loadBotConfig({ ...cfgEnv }).patternTradingAllowed).toBe(true);
  });
});
