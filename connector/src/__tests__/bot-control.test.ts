import { paperRoute } from "./fake-paper-route";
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
  BOT_DEFAULT_TRADE_VALUE_USDT: "1000000",
};

/** Worker falso só com o botão de emergência; o teste muda `state` quando quiser. */
function workerWithControl(state: { halt: string; disconnect: boolean; stopAll?: boolean; mode?: string | null }, counter?: { gets: number }) {
  const paper = paperRoute();
  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const demo = await paper(url, init);
    if (demo) return demo;
    if (url.pathname === "/api/bot/control") {
      if (counter) counter.gets++;
      return new Response(JSON.stringify({ control: state, updatedAt: 1 }));
    }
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

describe("PARAR TUDO no robô", () => {
  const publicCalls = (calls: string[]) => calls.filter((c) => c === "/fapi/v1/klines").length;

  it("com posição aberta: fecha a do robô, para de ler candles e, ao religar, volta a ler", async () => {
    const stub = stubBinance(Date.now(), 66500);
    vi.stubGlobal("fetch", stub.fake);
    const state: { halt: string; disconnect: boolean; stopAll: boolean } = { halt: "none", disconnect: false, stopAll: false };
    const events = new CapturingReporter();
    const bot = new TradingBot(loadBotConfig(cfgEnv), events, workerWithControl(state));
    await bot.start();
    await waitFor(() => events.captured.some((e) => e.type === "position_opened"));
    expect(bot.snapshot()).toMatchObject({ mode: "paper", state: "running", openPositions: 1, symbols: ["BTCUSDT"], intervals: ["15m"] });

    state.stopAll = true;
    await waitFor(() => events.captured.some((e) => e.type === "position_closed"));
    await waitFor(() => bot.snapshot().state === "stopped");
    expect((events.captured.find((e) => e.type === "position_closed")!.data as { exitReason: string }).exitReason).toBe("emergencia");
    expect(events.captured.some((e) => e.type === "control_applied" && /TUDO PARADO/.test(e.message))).toBe(true);
    expect(bot.controlState.stopAll).toBe(true);

    // Parado: nenhuma leitura de candle por um bom tempo (vários ciclos de controle de 20 ms).
    await new Promise((r) => setTimeout(r, 150));
    const frozen = publicCalls(stub.calls);
    await new Promise((r) => setTimeout(r, 250));
    expect(publicCalls(stub.calls)).toBe(frozen);

    state.stopAll = false;
    state.halt = "none";
    state.disconnect = false;
    await waitFor(() => publicCalls(stub.calls) > frozen);
    await waitFor(() => events.captured.some((e) => e.type === "control_applied" && /reconectada|liberado/i.test(e.message)));
    expect(bot.snapshot().state).toBe("running");
    await bot.stop();
  });

  it("subir já em PARAR TUDO: nenhuma leitura de mercado até religarem", async () => {
    const stub = stubBinance(Date.now(), 66500);
    vi.stubGlobal("fetch", stub.fake);
    const state = { halt: "emergency", disconnect: true, stopAll: true };
    const events = new CapturingReporter();
    const bot = new TradingBot(loadBotConfig(cfgEnv), events, workerWithControl(state));
    await bot.start();
    await new Promise((r) => setTimeout(r, 200));
    expect(stub.calls).toEqual([]);
    expect(bot.snapshot().state).toBe("stopped");

    state.halt = "none";
    state.disconnect = false;
    state.stopAll = false;
    await waitFor(() => events.captured.some((e) => e.type === "position_opened"));
    expect(stub.calls).toContain("/fapi/v1/exchangeInfo");
    await bot.stop();
  });

  it("mudar só o modo no controle não dispara 'liberado' nem mexe no robô", async () => {
    vi.stubGlobal("fetch", stubBinance(Date.now(), 66500).fake);
    const state: { halt: string; disconnect: boolean; mode: string | null } = { halt: "pause", disconnect: false, mode: null };
    const events = new CapturingReporter();
    const bot = new TradingBot(loadBotConfig(cfgEnv), events, workerWithControl(state));
    await bot.start();
    await waitFor(() => events.captured.some((e) => e.type === "control_applied"));
    const before = events.captured.filter((e) => e.type === "control_applied").length;
    state.mode = "testnet";
    await new Promise((r) => setTimeout(r, 200));
    expect(events.captured.filter((e) => e.type === "control_applied")).toHaveLength(before);
    expect(bot.controlState.mode).toBe("testnet");
    expect(bot.snapshot().state).toBe("paused");
    await bot.stop();
  });
});

describe("depois de 1 minuto parado, o robô para de perguntar ao painel", () => {
  it("janela esgotada: nenhuma consulta nova; só reiniciando (ou com STOP_WAKE) ele volta", async () => {
    vi.stubGlobal("fetch", stubBinance(Date.now(), 66500).fake);
    const state: { halt: string; disconnect: boolean; stopAll: boolean } = { halt: "emergency", disconnect: true, stopAll: true };
    const counter = { gets: 0 };
    const events = new CapturingReporter();
    // janela de 120 ms no lugar de 60 s, só para o teste não demorar um minuto
    const bot = new TradingBot(loadBotConfig(cfgEnv), events, { ...workerWithControl(state, counter), stopPollWindowMs: 120 });
    await bot.start();
    expect(bot.snapshot().state).toBe("stopped");
    await new Promise((r) => setTimeout(r, 300));
    expect(bot.isDormant()).toBe(true);
    const frozen = counter.gets;
    state.halt = "pause";
    state.disconnect = false;
    state.stopAll = false; // o usuário clicou Religar tudo, mas o robô já não está perguntando
    await new Promise((r) => setTimeout(r, 300));
    expect(counter.gets).toBe(frozen);
    expect(bot.snapshot().state).toBe("stopped");
    await bot.stop();
  });

  it("com STOP_WAKE configurado, espia o painel de vez em quando e religa PAUSADO (não opera sozinho)", async () => {
    vi.stubGlobal("fetch", stubBinance(Date.now(), 66500).fake);
    const state: { halt: string; disconnect: boolean; stopAll: boolean } = { halt: "emergency", disconnect: true, stopAll: true };
    const events = new CapturingReporter();
    const bot = new TradingBot(loadBotConfig(cfgEnv), events, { ...workerWithControl(state), stopPollWindowMs: 60, stopWakeMs: 150 });
    await bot.start();
    await new Promise((r) => setTimeout(r, 200));
    expect(bot.isDormant()).toBe(true);
    state.halt = "pause";
    state.disconnect = false;
    state.stopAll = false;
    await waitFor(() => bot.snapshot().state === "paused");
    await new Promise((r) => setTimeout(r, 200));
    expect(events.captured.some((e) => e.type === "position_opened")).toBe(false); // religou pausado: nada opera sozinho
    await bot.stop();
  });
});

describe("chaves por modo", () => {
  const base = { BOT_SYMBOLS: "BTCUSDT", BOT_INTERVALS: "15m" };
  it("testnet usa as chaves da testnet quando existem; sem elas, cai no par antigo", () => {
    const a = loadBotConfig({ ...base, TRADING_MODE: "testnet", BINANCE_TESTNET_API_KEY: "tk", BINANCE_TESTNET_API_SECRET: "ts", BINANCE_API_KEY: "rk", BINANCE_API_SECRET: "rs" });
    expect(a.apiKey).toBe("tk");
    const b = loadBotConfig({ ...base, TRADING_MODE: "testnet", BINANCE_API_KEY: "rk", BINANCE_API_SECRET: "rs" });
    expect(b.apiKey).toBe("rk");
    expect(() => loadBotConfig({ ...base, TRADING_MODE: "testnet", BINANCE_TESTNET_API_KEY: "tk" })).toThrow(/juntas/);
  });

  it("real nunca usa a chave da testnet e exige a confirmação no connector", () => {
    const env = { ...base, BINANCE_TESTNET_API_KEY: "tk", BINANCE_TESTNET_API_SECRET: "ts" };
    expect(() => loadBotConfig({ ...env, TRADING_MODE: "live", LIVE_TRADING_CONFIRM: "EU_ENTENDO_QUE_E_DINHEIRO_REAL" })).toThrow(/BINANCE_API_KEY/);
    expect(() => loadBotConfig({ ...env, BINANCE_API_KEY: "rk", BINANCE_API_SECRET: "rs" }, "live")).toThrow(/LIVE_TRADING_CONFIRM/);
    const ok = loadBotConfig({ ...env, BINANCE_API_KEY: "rk", BINANCE_API_SECRET: "rs", LIVE_TRADING_CONFIRM: "EU_ENTENDO_QUE_E_DINHEIRO_REAL" }, "live");
    expect(ok.mode).toBe("live");
    expect(ok.apiKey).toBe("rk");
  });

  it("o modo pedido pelo aplicativo vale sobre o TRADING_MODE", () => {
    expect(loadBotConfig({ ...base, TRADING_MODE: "testnet", BINANCE_API_KEY: "k", BINANCE_API_SECRET: "s" }, "paper").mode).toBe("paper");
  });
});
