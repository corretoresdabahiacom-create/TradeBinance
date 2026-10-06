import { afterEach, describe, expect, it, vi } from "vitest";
import { loadBotConfig } from "../bot/config";
import { EventReporter, type BotEvent } from "../bot/events";
import { TradingBot } from "../bot/bot";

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

/** Binance pública falsa: 40 candles laterais + 1 rompimento recém-fechado + 1 candle em formação. */
function stubBinance(now: number, mark: number) {
  const lastClose = now - 5_000;
  const firstOpen = lastClose + 1 - 41 * M15;
  const rows: unknown[][] = [];
  for (let k = 0; k < 40; k++) {
    const o = firstOpen + k * M15;
    rows.push([o, "65000", "65300", "64700", k % 2 ? "64950" : "65050", "100", o + M15 - 1]);
  }
  const bo = firstOpen + 40 * M15;
  rows.push([bo, "65200", "66600", "65150", "66500", "450", bo + M15 - 1]); // rompimento com volume
  rows.push([bo + M15, "66500", "66700", "66400", "66600", "20", bo + 2 * M15 - 1]); // em formação: deve ser ignorado

  const calls: string[] = [];
  const fake = (async (input: string) => {
    const url = new URL(input);
    calls.push(url.pathname);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    switch (url.pathname) {
      case "/fapi/v1/exchangeInfo":
        return json({
          symbols: [
            {
              symbol: "BTCUSDT",
              status: "TRADING",
              contractType: "PERPETUAL",
              quoteAsset: "USDT",
              filters: [
                { filterType: "PRICE_FILTER", tickSize: "0.10" },
                { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" },
                { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "120" },
                { filterType: "MIN_NOTIONAL", notional: "100" },
              ],
            },
          ],
        });
      case "/fapi/v1/klines":
        return json(rows);
      case "/fapi/v1/premiumIndex":
        return json({ markPrice: String(mark), lastFundingRate: "0.0001" });
      case "/fapi/v1/fundingRate":
        return json([]);
      default:
        return new Response(JSON.stringify({ code: -1, msg: `não simulado: ${url.pathname}` }), { status: 404 });
    }
  }) as unknown as typeof fetch;
  return { fake, calls };
}

async function waitFor(pred: () => boolean, ms = 3000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error("tempo esgotado esperando evento");
    await new Promise((r) => setTimeout(r, 10));
  }
}

afterEach(() => vi.unstubAllGlobals());

describe("TradingBot — ponta a ponta em papel", () => {
  it("detecta o rompimento no candle FECHADO, dimensiona pelo risco e abre a posição simulada", async () => {
    const now = Date.now();
    const { fake, calls } = stubBinance(now, 66500);
    vi.stubGlobal("fetch", fake);

    const cfg = loadBotConfig({
      TRADING_MODE: "paper",
      BOT_SYMBOLS: "BTCUSDT",
      BOT_INTERVALS: "15m",
      BOT_STRATEGIES: "range_breakout",
      REQUIRE_ELIGIBILITY: "false",
      PAPER_START_BALANCE: "10000",
      BOT_DEFAULT_TRADE_VALUE_USDT: "1000000",
    });
    const events = new CapturingReporter();
    const bot = new TradingBot(cfg, events);
    await bot.start();
    await waitFor(() => events.captured.some((e) => e.type === "position_opened"));
    bot.stop();

    const signal = events.captured.find((e) => e.type === "signal")!;
    const sig = (signal.data as { signal: { direction: string; reasons: string[]; candleCloseTime: number } }).signal;
    expect(sig.direction).toBe("LONG");
    expect(sig.reasons.length).toBeGreaterThan(0);
    expect(sig.candleCloseTime).toBe(now - 5_000); // o candle em formação foi ignorado

    const opened = events.captured.find((e) => e.type === "position_opened")!;
    const p = (opened.data as { plan: { quantity: string; riskUsd: number } }).plan;
    expect(Number(p.quantity)).toBeGreaterThan(0);
    expect(p.riskUsd).toBeLessThanOrEqual(10000 * 0.005 + 1e-6); // nunca acima de 0,5% do saldo

    // Modo papel nunca chama endpoints autenticados.
    expect(calls.some((c) => /order|balance|positionRisk|leverage|marginType|income/.test(c))).toBe(false);
  });

  it("com exigência de backtest, sinal sem evidência é publicado mas NÃO operado", async () => {
    const now = Date.now();
    const { fake } = stubBinance(now, 66500);
    vi.stubGlobal("fetch", fake);

    const cfg = loadBotConfig({
      TRADING_MODE: "paper",
      BOT_SYMBOLS: "BTCUSDT",
      BOT_INTERVALS: "15m",
      BOT_STRATEGIES: "range_breakout",
      PAPER_START_BALANCE: "10000",
      BOT_DEFAULT_TRADE_VALUE_USDT: "1000000",
    });
    const events = new CapturingReporter();
    const bot = new TradingBot(cfg, events);
    await bot.start();
    await waitFor(() => events.captured.some((e) => e.type === "entry_rejected"));
    bot.stop();

    const report = events.captured.find((e) => e.type === "eligibility_report")!;
    expect(report.message).toMatch(/0 de 1 combinações elegíveis/);
    expect(events.captured.some((e) => e.type === "signal")).toBe(true);
    expect(events.captured.some((e) => e.type === "position_opened")).toBe(false);
    expect(events.captured.find((e) => e.type === "entry_rejected")!.message).toMatch(/backtest/);
  });
});
