import { afterEach, describe, expect, it, vi } from "vitest";
import { loadBotConfig } from "../bot/config";
import { EventReporter, type BotEvent } from "../bot/events";
import { TradingBot } from "../bot/bot";
import { DEFAULT_SETTINGS } from "../patterns/settings";
import { paperRoute } from "./fake-paper-route";

const M15 = 900_000;
const MIN = 60_000;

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

/**
 * Binance falsa com o relógio do servidor 6 min dentro da vela de 15 min: 40 velas laterais fechadas e, na vela em
 * formação, 5 minutos de rompimento com volume (o que a estratégia de rompimento procura).
 */
function stub() {
  const serverNow = Math.floor(Date.now() / M15) * M15 + 6 * MIN + 30_000;
  const barOpen = Math.floor(serverNow / M15) * M15;
  const rows: unknown[][] = [];
  for (let k = 40; k >= 1; k--) {
    const o = barOpen - k * M15;
    rows.push([o, "65000", "65300", "64700", k % 2 ? "64950" : "65050", "100", o + M15 - 1]);
  }
  rows.push([barOpen, "65200", "66600", "65150", "66500", "450", barOpen + M15 - 1]); // em formação
  const minute = (i: number, o: string, h: string, l: string, c: string, v: string) => [barOpen + i * MIN, o, h, l, c, v, barOpen + (i + 1) * MIN - 1];
  const minutes = [
    minute(0, "65200", "65400", "65150", "65350", "60"),
    minute(1, "65350", "65800", "65300", "65750", "90"),
    minute(2, "65750", "66200", "65700", "66150", "100"),
    minute(3, "66150", "66600", "66100", "66450", "110"),
    minute(4, "66450", "66550", "66350", "66500", "90"),
    minute(5, "66500", "66520", "66400", "66480", "40"),
  ];
  return (async (input: string) => {
    const u = new URL(input);
    const j = (b: unknown) => new Response(JSON.stringify(b));
    switch (u.pathname) {
      case "/fapi/v1/time":
        return j({ serverTime: serverNow + (Date.now() - Date.now()) });
      case "/fapi/v1/exchangeInfo":
        return j({ symbols: [{ symbol: "BTCUSDT", status: "TRADING", contractType: "PERPETUAL", quoteAsset: "USDT", filters: [{ filterType: "PRICE_FILTER", tickSize: "0.10" }, { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" }, { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "120" }, { filterType: "MIN_NOTIONAL", notional: "100" }] }] });
      case "/fapi/v1/klines":
        return j(u.searchParams.get("interval") === "1m" ? minutes : rows);
      case "/fapi/v1/premiumIndex":
        return j({ markPrice: "66500", lastFundingRate: "0.0001" });
      case "/fapi/v1/fundingRate":
        return j([]);
      default:
        return new Response("{}", { status: 404 });
    }
  }) as unknown as typeof fetch;
}

function worker(earlyEntry: boolean) {
  const paper = paperRoute();
  const settings = { ...DEFAULT_SETTINGS, operation: { tradeValueUsd: 1_000_000, schedule: { enabled: false, start: "09:00", end: "18:00" }, earlyEntry } };
  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const demo = await paper(url, init);
    if (demo) return demo;
    if (url.pathname === "/api/bot/settings") return new Response(JSON.stringify({ settings, updatedAt: 1 }));
    if (url.pathname === "/api/bot/control") return new Response(JSON.stringify({ control: { halt: "none", disconnect: false, stopAll: false, mode: null }, updatedAt: 1 }));
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { workerUrl: "https://worker.fake", token: "t", fetchImpl, controlPollMs: 50 };
}

const env = { TRADING_MODE: "paper", BOT_SYMBOLS: "BTCUSDT", BOT_INTERVALS: "15m", BOT_STRATEGIES: "range_breakout", REQUIRE_ELIGIBILITY: "false", PAPER_START_BALANCE: "10000", EARLY_BACKTEST_DAYS: "0" };

async function waitFor(pred: () => boolean, ms = 5000) {
  const t = Date.now();
  while (!pred()) {
    if (Date.now() - t > ms) throw new Error("tempo esgotado");
    await new Promise((r) => setTimeout(r, 10));
  }
}

afterEach(() => vi.unstubAllGlobals());

describe("vela em movimento no robô", () => {
  it("emite PRÉ-SINAL antes do fechamento; sem aprovação no teste de 1 min, NÃO entra", async () => {
    vi.stubGlobal("fetch", stub());
    const events = new Reporter();
    const bot = new TradingBot(loadBotConfig(env), events, worker(true));
    await bot.start();
    await waitFor(() => events.captured.some((e) => e.type === "pre_signal"));
    const pre = events.captured.find((e) => e.type === "pre_signal")!;
    expect(pre.data).toMatchObject({ direction: "LONG", interval: "15m", checkpointMin: 5, validated: false });
    await new Promise((r) => setTimeout(r, 200));
    expect(events.captured.some((e) => e.type === "position_opened")).toBe(false);
    await bot.stop();
  });

  it("combinação aprovada + opção ligada: entra com a vela em movimento (uma vez por vela)", async () => {
    vi.stubGlobal("fetch", stub());
    const events = new Reporter();
    const bot = new TradingBot(loadBotConfig(env), events, worker(true));
    (bot as unknown as { earlyEligible: Set<string> }).earlyEligible = new Set(["BTCUSDT|15m|range_breakout"]);
    await bot.start();
    await waitFor(() => events.captured.some((e) => e.type === "position_opened"));
    expect(events.captured.filter((e) => e.type === "position_opened")).toHaveLength(1);
    expect(events.captured.find((e) => e.type === "pre_signal")?.data).toMatchObject({ validated: true });
    await bot.stop();
  });

  it("aprovada, mas opção desligada no aplicativo: só pré-sinal", async () => {
    vi.stubGlobal("fetch", stub());
    const events = new Reporter();
    const bot = new TradingBot(loadBotConfig(env), events, worker(false));
    (bot as unknown as { earlyEligible: Set<string> }).earlyEligible = new Set(["BTCUSDT|15m|range_breakout"]);
    await bot.start();
    await waitFor(() => events.captured.some((e) => e.type === "pre_signal"));
    await new Promise((r) => setTimeout(r, 200));
    expect(events.captured.some((e) => e.type === "position_opened")).toBe(false);
    await bot.stop();
  });
});
