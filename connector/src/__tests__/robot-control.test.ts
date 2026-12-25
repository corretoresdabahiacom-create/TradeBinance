import { afterEach, describe, expect, it, vi } from "vitest";
import { finalCandles, TradingBot } from "../bot/bot";
import { loadBotConfig, LIVE_CONFIRM_PHRASE } from "../bot/config";
import { EventReporter, type BotEvent } from "../bot/events";
import { DEFAULT_SETTINGS, RISK_PROFILES } from "../patterns/settings";
import { turtleBreakout } from "../signals/strategies";
import type { Candle } from "../signals/types";
import { AiDesk } from "../ai/desk";
import type { AiProvider } from "../ai/providers";
import { paperRoute } from "./fake-paper-route";

const M15 = 900_000;
class Reporter extends EventReporter {
  captured: BotEvent[] = [];
  constructor() {
    super("paper", "https://w.fake", "t", (async () => new Response("{}")) as unknown as typeof fetch);
  }
  override emit(...a: Parameters<EventReporter["emit"]>): BotEvent {
    const e = super.emit(...a);
    this.captured.push(e);
    return e;
  }
}
const until = async (ok: () => boolean) => {
  const t = Date.now();
  while (!ok()) {
    if (Date.now() - t > 4000) throw new Error("tempo esgotado");
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** Dois pares com rompimento recém-fechado: o robô abre os dois sozinho. */
function binance() {
  const first = Date.now() - 5_000 + 1 - 41 * M15;
  const rows: unknown[][] = Array.from({ length: 40 }, (_, k) => [first + k * M15, "65000", "65300", "64700", k % 2 ? "64950" : "65050", "100", first + (k + 1) * M15 - 1]);
  rows.push([first + 40 * M15, "65200", "66600", "65150", "66500", "450", first + 41 * M15 - 1]);
  rows.push([first + 41 * M15, "66500", "66700", "66400", "66600", "20", first + 42 * M15 - 1]);
  const filters = [
    { filterType: "PRICE_FILTER", tickSize: "0.10" },
    { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" },
    { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "120" },
    { filterType: "MIN_NOTIONAL", notional: "100" },
  ];
  const body: Record<string, unknown> = {
    "/fapi/v1/exchangeInfo": { symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT"].map((symbol) => ({ symbol, status: "TRADING", contractType: "PERPETUAL", quoteAsset: "USDT", filters })) },
    "/fapi/v1/klines": rows,
    "/fapi/v1/premiumIndex": { markPrice: "66500", lastFundingRate: "0.0001" },
    "/fapi/v1/fundingRate": [],
  };
  return (async (input: string) => {
    const p = new URL(input).pathname;
    return new Response(JSON.stringify(body[p] ?? { code: -1 }), { status: body[p] ? 200 : 404 });
  }) as unknown as typeof fetch;
}

async function start(operation: object, desk: AiDesk | null = null, waitOpen = true) {
  vi.stubGlobal("fetch", binance());
  const s = { settings: { ...DEFAULT_SETTINGS, operation: { ...DEFAULT_SETTINGS.operation, tradeValueUsd: 1_000, ...operation } }, orders: [] as object[], results: [] as Array<{ id: string; status: string; message: string }> };
  const paper = paperRoute();
  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const demo = await paper(url, init);
    if (demo) return demo;
    if (url.pathname === "/api/bot/control") return new Response(JSON.stringify({ control: { halt: "none", disconnect: false, stopAll: false, mode: null }, updatedAt: 1, orders: s.orders }));
    if (url.pathname === "/api/bot/settings") return new Response(JSON.stringify({ settings: s.settings, updatedAt: Date.now() }));
    if (url.pathname.endsWith("/paper-orders/result")) s.results.push(JSON.parse(String(init?.body)));
    return new Response("{}");
  }) as unknown as typeof fetch;
  const events = new Reporter();
  const cfg = loadBotConfig({ BOT_SYMBOLS: "BTCUSDT,ETHUSDT", BOT_INTERVALS: "15m", BOT_STRATEGIES: "range_breakout", REQUIRE_ELIGIBILITY: "false", PAPER_START_BALANCE: "10000", EARLY_BACKTEST_DAYS: "0" });
  const bot = new TradingBot(cfg, events, { workerUrl: "https://w.fake", token: "t", fetchImpl, controlPollMs: 20 }, desk);
  await bot.start();
  if (waitOpen) await until(() => events.captured.some((e) => e.type === "position_opened"));
  await (bot as unknown as { tickInFlight: Promise<void> }).tickInFlight;
  return { bot, events, s };
}

afterEach(() => vi.unstubAllGlobals());

describe("modelos do robô", () => {
  it("moderado abre dois pares; conservador só um e com metade do risco", async () => {
    const m = await start({ profile: "moderado", tradeValueUsd: 1_000_000 });
    const c = await start({ profile: "conservador", tradeValueUsd: 1_000_000 });
    expect(m.bot.snapshot().positions.map((p) => p.symbol)).toEqual(["BTCUSDT", "ETHUSDT"]);
    expect(c.bot.snapshot().positions).toHaveLength(1);
    expect(m.bot.snapshot().positions[0].quantity / c.bot.snapshot().positions[0].quantity).toBeCloseTo(2, 0);
    await Promise.all([m.bot.stop(), c.bot.stop()]);
  });

  it("nenhum modelo passa do teto padrão do Railway", () => {
    const cfg = loadBotConfig({});
    for (const p of Object.values(RISK_PROFILES)) {
      expect(p.riskPerTradePct).toBeLessThanOrEqual(cfg.riskPerTradePct);
      expect(p.maxDailyLossPct).toBeLessThanOrEqual(cfg.maxDailyLossPct);
      expect(p.maxOpenPositions).toBeLessThanOrEqual(cfg.maxOpenPositions);
    }
  });

  it("a entrada nunca passa do saldo da banca", async () => {
    const { bot } = await start({ profile: "agressivo", tradeValueUsd: 10_000_000 });
    expect(bot.snapshot().positions.reduce((a, p) => a + p.quantity * p.entryPrice, 0)).toBeLessThan(10_000);
    await bot.stop();
  });
});

describe("abortar e desligar por horário", () => {
  it("abortar uma fecha só ela; abortar todas fecha o resto; sem nada aberto avisa", async () => {
    const { bot, s } = await start({});
    const close = (id: string, symbol: string) => ({ id, action: "close", symbol, direction: "LONG", valueUsd: 0, interval: "15m", createdAt: Date.now(), refPrice: null, maxSlippagePct: null, executeAt: null, exitAt: null });
    s.orders = [close("abort-001", "ETHUSDT")];
    await until(() => s.results.length === 1);
    expect(bot.snapshot().positions.map((p) => p.symbol)).toEqual(["BTCUSDT"]);
    s.orders = [close("abort-002", "TODAS")];
    await until(() => s.results.length === 2);
    expect(bot.snapshot().positions).toEqual([]);
    s.orders = [close("abort-003", "TODAS")];
    await until(() => s.results.length === 3);
    expect(s.results.map((r) => r.status)).toEqual(["done", "done", "rejected"]);
    await bot.stop();
  });

  it("fim do horário: fecha só se a opção estiver marcada", async () => {
    const hhmm = (ms: number) => new Date(ms - 3 * 3_600_000).toISOString().slice(11, 16);
    const over = { enabled: true, start: hhmm(Date.now() + 2 * 3_600_000), end: hhmm(Date.now() + 3 * 3_600_000) };
    for (const closeAtEnd of [false, true]) {
      const { bot, events, s } = await start({});
      s.settings = { ...s.settings, operation: { ...s.settings.operation, schedule: over, closeAtEnd } };
      const inner = bot as unknown as { settingsAt: number; tick(): Promise<void> };
      inner.settingsAt = 0;
      await inner.tick();
      expect(bot.snapshot().positions).toHaveLength(closeAtEnd ? 0 : 2);
      expect(events.captured.filter((e) => e.type === "position_closed").every((e) => e.data!.exitReason === "fim_do_horario")).toBe(true);
      await bot.stop();
    }
  });
});

describe("dinheiro real: permissões da chave", () => {
  const check = (perms: object | null) => {
    vi.stubGlobal("fetch", (async (url: string) => {
      expect(String(url)).toContain("https://api.binance.com/sapi/v1/account/apiRestrictions");
      return new Response(JSON.stringify(perms ?? {}), { status: perms ? 200 : 500 });
    }) as unknown as typeof fetch);
    const events = new Reporter();
    const bot = new TradingBot(loadBotConfig({ TRADING_MODE: "live", BINANCE_API_KEY: "k", BINANCE_API_SECRET: "s", LIVE_TRADING_CONFIRM: LIVE_CONFIRM_PHRASE }), events);
    return { events, run: (bot as unknown as { checkKeyPermissions(): Promise<void> }).checkKeyPermissions() };
  };
  const ok = { ipRestrict: true, enableWithdrawals: false, enableMargin: false };

  it("recusa chave que saca ou toma empréstimo; aceita a restrita; avisa se não conseguiu conferir", async () => {
    await expect(check({ ...ok, enableWithdrawals: true }).run).rejects.toThrow("saque");
    await expect(check({ ...ok, enableMargin: true }).run).rejects.toThrow("margem");
    const good = check(ok);
    await good.run;
    expect(good.events.captured).toEqual([]);
    for (const p of [{ ...ok, ipRestrict: false }, null]) {
      const r = check(p);
      await r.run;
      expect(r.events.captured).toHaveLength(1);
    }
  });
});

const bar = (i: number, close: number): Candle => ({ openTime: i * M15, open: close, high: close + 1, low: close - 1, close, volume: 1, closeTime: (i + 1) * M15 - 1 });

describe("vela definitiva sem esperar à toa", () => {
  it("com a vela seguinte na resposta decide na hora; sem ela espera 1 s", () => {
    const cs = [bar(0, 100), bar(1, 100), bar(2, 100)];
    const justClosed = 2 * M15 + 50;
    expect(finalCandles(cs, justClosed)).toHaveLength(2);
    expect(finalCandles(cs.slice(0, 2), justClosed)).toHaveLength(1);
    expect(finalCandles(cs.slice(0, 2), justClosed + 1_000)).toHaveLength(2);
  });
});

describe("rompimento das Tartarugas", () => {
  const flat = Array.from({ length: 60 }, (_, i) => bar(i, 100));
  const ctx = { symbol: "X", interval: "1h" };
  it("dispara no primeiro fechamento fora do canal de 55, com stop de 2 ATR e alvo 3R, dos dois lados", () => {
    const up = turtleBreakout.detect([...flat, bar(60, 103)], ctx)!;
    expect(up.direction).toBe("LONG");
    expect(up.entryReference - up.stopLoss).toBeCloseTo(2 * up.metrics.atr);
    expect(up.takeProfit - up.entryReference).toBeCloseTo(3 * (up.entryReference - up.stopLoss));
    expect(turtleBreakout.detect([...flat, bar(60, 97)], ctx)!.direction).toBe("SHORT");
  });
  it("não persegue: segundo fechamento seguido fora do canal e mercado parado não disparam", () => {
    expect(turtleBreakout.detect([...flat, bar(60, 103), bar(61, 106)], ctx)).toBeNull();
    expect(turtleBreakout.detect(flat, ctx)).toBeNull();
  });
});

describe("IAs decidem a entrada do robô", () => {
  const says = (name: AiProvider["name"], decisao: string | Error, asked: string[] = []): AiProvider => ({
    name,
    model: "teste",
    ask: async (_s, user) => {
      asked.push(user);
      if (decisao instanceof Error) throw decisao;
      return { tendencia: "alta", suporte_resistencia: "livre", velas: "marubozu", indicadores: "RSI 60", decisao, certeza: "ALTA", motivo: "porque sim" };
    },
  });
  const reads = (e: Reporter) => e.captured.filter((x) => x.type === "ai_read");

  it("todas aprovam: estudam velas, níveis e indicadores ANTES, e só então o robô entra", async () => {
    const asked: string[] = [];
    const { bot, events } = await start({}, new AiDesk([says("Claude", "COMPRA", asked), says("ChatGPT", "COMPRA")]));
    for (const w of ["suportes_resistencias", "formas_possiveis_da_vela", "rsi14", "ema50", "atr14", "Gráfico 1h"]) expect(asked[0]).toContain(w);
    const kinds = events.captured.filter((e) => e.symbol === "BTCUSDT").map((e) => e.type);
    expect(kinds.indexOf("ai_read")).toBeLessThan(kinds.indexOf("position_opened"));
    expect(reads(events)[0].data).toMatchObject({ robot: true, approved: true, opinions: [{ ai: "Claude" }, { ai: "ChatGPT" }] });
    expect(bot.snapshot().ai).toMatchObject({ names: ["Claude", "ChatGPT"], error: null });
    await bot.stop();
  });

  it("uma recusa, todas falham ou o teto acaba: o robô NÃO entra", async () => {
    for (const desk of [new AiDesk([says("Claude", "COMPRA"), says("ChatGPT", "AGUARDAR")]), new AiDesk([says("Claude", new Error("HTTP 401 (chave inválida)"))]), new AiDesk([says("Claude", "COMPRA")], 0)]) {
      const { bot, events } = await start({}, desk, false);
      await until(() => reads(events).length === 2);
      await new Promise((r) => setTimeout(r, 50));
      expect(bot.snapshot().positions).toEqual([]);
      expect(reads(events)[0].data!.approved).not.toBe(true);
      await bot.stop();
    }
  });

  it("robô impedido (valor 0) não entra, mas o sinal é estudado para quem opera à mão", async () => {
    const { bot, events } = await start({ tradeValueUsd: 0, symbols: ["BTCUSDT"] }, new AiDesk([says("Gemini", "COMPRA")]), false);
    await until(() => reads(events).length === 1);
    expect(events.captured.find((e) => e.type === "signal")!.data!.aiPending).toBe(true);
    expect(reads(events)[0].data).toMatchObject({ approved: true, willTrade: false, entry: { direction: "LONG", symbol: "BTCUSDT" } });
    await new Promise((r) => setTimeout(r, 50));
    expect(bot.snapshot().positions).toEqual([]);
    await bot.stop();
  });

  it("IA lenta não trava o robô, e pausar enquanto ela pensa impede a entrada", async () => {
    let answer: (() => void) | null = null;
    const slow: AiProvider = { name: "Claude", model: "t", ask: () => new Promise((r) => (answer = () => r({ decisao: "COMPRA", certeza: "ALTA", motivo: "ok" }))) };
    const { bot, events } = await start({ symbols: ["BTCUSDT"] }, new AiDesk([slow]), false);
    await until(() => answer !== null);
    await (bot as unknown as { tickInFlight: Promise<void> }).tickInFlight; // o ciclo terminou sem esperar a IA
    (bot as unknown as { pollControl: () => Promise<void> }).pollControl = async () => undefined;
    (bot as unknown as { control: object }).control = { halt: "pause", disconnect: false, stopAll: false, mode: null };
    answer!();
    await until(() => reads(events).length === 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(bot.snapshot().positions).toEqual([]);
    await bot.stop();
  });
});

describe("moedas escolhidas no painel", () => {
  type Inner = { settingsAt: number; tick(): Promise<void>; symbolsBusy: boolean; symbolsRetryAt: number };
  const change = async (bot: TradingBot, s: { settings: { operation: object } }, symbols: string[]) => {
    s.settings = { ...s.settings, operation: { ...s.settings.operation, symbols } } as never;
    const inner = bot as unknown as Inner;
    [inner.settingsAt, inner.symbolsRetryAt] = [0, 0];
    await inner.tick();
    await until(() => !inner.symbolsBusy);
  };

  it("começa com a lista do painel, não com a do Railway", async () => {
    const { bot } = await start({ symbols: ["SOLUSDT"] });
    expect(bot.snapshot().symbols).toEqual(["SOLUSDT"]);
    expect(bot.snapshot().positions.map((p) => p.symbol)).toEqual(["SOLUSDT"]);
    await bot.stop();
  });

  it("inclui sem reiniciar; não larga moeda com operação aberta; moeda inexistente fica fora com aviso", async () => {
    const { bot, events, s } = await start({ profile: "conservador" });
    expect(bot.snapshot().positions.map((p) => p.symbol)).toEqual(["BTCUSDT"]);
    await change(bot, s as never, ["BTCUSDT", "ETHUSDT", "SOLUSDT", "NAOEXISTEUSDT"]);
    expect(bot.snapshot().symbols).toEqual(["BTCUSDT", "ETHUSDT", "SOLUSDT"]);
    expect(events.captured.some((e) => e.symbol === "NAOEXISTEUSDT" && e.type === "error")).toBe(true);
    await change(bot, s as never, ["SOLUSDT"]);
    expect(bot.snapshot().symbols).toContain("BTCUSDT");
    expect(events.captured.some((e) => /esperando a operação em BTCUSDT/.test(e.message))).toBe(true);
    await bot.stop();
  });
});
