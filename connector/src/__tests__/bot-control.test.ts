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

async function waitFor(pred: () => boolean, ms = 4000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error("tempo esgotado esperando evento");
    await new Promise((r) => setTimeout(r, 10));
  }
}

afterEach(() => vi.unstubAllGlobals());

const cfgEnv = {
  TRADING_MODE: "paper",
  BOT_SYMBOLS: "BTCUSDT",
  BOT_INTERVALS: "15m",
  BOT_STRATEGIES: "range_breakout",
  REQUIRE_ELIGIBILITY: "false",
  PAPER_START_BALANCE: "10000",
};

/** Worker falso só com o botão de emergência; o teste muda `state` quando quiser. */
function workerWithControl(state: { halt: string; disconnect: boolean }) {
  const fetchImpl = (async (input: string) => {
    const url = new URL(input);
    if (url.pathname === "/api/bot/control") return new Response(JSON.stringify({ control: state, updatedAt: 1 }));
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { workerUrl: "https://worker.fake", token: "t", fetchImpl, controlPollMs: 20 };
}

describe("botão de emergência no robô", () => {
  it("pausado: o sinal aparece, mas nenhuma posição é aberta", async () => {
    vi.stubGlobal("fetch", stubBinance(Date.now(), 66500).fake);
    const events = new CapturingReporter();
    const bot = new TradingBot(loadBotConfig(cfgEnv), events, workerWithControl({ halt: "pause", disconnect: false }));
    await bot.start();
    await waitFor(() => events.captured.some((e) => e.type === "entry_rejected" && /pausado/i.test(e.message)));
    await bot.stop();
    expect(events.captured.some((e) => e.type === "position_opened")).toBe(false);
    expect(events.captured.some((e) => e.type === "control_applied")).toBe(true);
  });

  it("emergência com posição aberta: fecha a do robô e não abre outra", async () => {
    vi.stubGlobal("fetch", stubBinance(Date.now(), 66500).fake);
    const state = { halt: "none", disconnect: false };
    const events = new CapturingReporter();
    const bot = new TradingBot(loadBotConfig(cfgEnv), events, workerWithControl(state));
    await bot.start();
    await waitFor(() => events.captured.some((e) => e.type === "position_opened"));
    state.halt = "emergency";
    await waitFor(() => events.captured.some((e) => e.type === "position_closed"));
    await bot.stop();
    const closed = events.captured.find((e) => e.type === "position_closed")!;
    expect((closed.data as { exitReason: string }).exitReason).toBe("emergencia");
    expect(events.captured.filter((e) => e.type === "position_opened")).toHaveLength(1);
    expect(events.captured.some((e) => e.type === "control_applied" && e.severity === "critical" && /EMERGÊNCIA/.test(e.message))).toBe(true);
  });

  it("desconectado desde o início: não opera e avisa; ao reconectar, volta a operar", async () => {
    vi.stubGlobal("fetch", stubBinance(Date.now(), 66500).fake);
    const state = { halt: "emergency", disconnect: true };
    const events = new CapturingReporter();
    const bot = new TradingBot(loadBotConfig(cfgEnv), events, workerWithControl(state));
    await bot.start();
    await waitFor(() => events.captured.some((e) => e.type === "entry_rejected" && /desconectada/i.test(e.message)));
    expect(events.captured.some((e) => e.type === "position_opened")).toBe(false);
    state.halt = "none";
    state.disconnect = false;
    await waitFor(() => events.captured.some((e) => e.type === "control_applied" && /reconectada/i.test(e.message)));
    await bot.stop();
  });
});
