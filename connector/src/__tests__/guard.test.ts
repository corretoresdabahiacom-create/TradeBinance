import { describe, expect, it } from "vitest";
import { FuturesClient } from "../exchange/futures-client";
import { clientOrderIdFor, ExchangeExecutor, PaperExecutor, parseClientOrderId, type GuardTicket, type ManagedPosition } from "../bot/executors";
import { loadBotConfig } from "../bot/config";
import type { OrderPlan } from "../bot/sizing";
import type { SymbolRules } from "../exchange/filters";
import type { Candle, StrategySignal } from "../signals/types";

/**
 * Regressões da auditoria independente (out/2026): posição sem stop após
 * falha de rede, leitura atrasada de positionRisk cancelando o stop,
 * reinício com posição aberta, posição sem dono.
 */

const rules: SymbolRules = {
  symbol: "BTCUSDT",
  status: "TRADING",
  contractType: "PERPETUAL",
  quoteAsset: "USDT",
  tickSize: "0.10",
  marketStepSize: "0.001",
  marketMinQty: "0.001",
  marketMaxQty: "120",
  minNotional: "100",
};

const signal: StrategySignal = {
  strategyId: "range_breakout",
  strategyName: "Rompimento de range",
  symbol: "BTCUSDT",
  interval: "15m",
  direction: "LONG",
  entryReference: 65000,
  stopLoss: 64000,
  takeProfit: 67000,
  rewardRisk: 2,
  candleCloseTime: 1_790_000_000_000,
  reasons: ["teste"],
  metrics: {},
};

const plan: OrderPlan = {
  side: "BUY",
  closeSide: "SELL",
  quantity: "0.05",
  notional: "3250",
  leverage: 1,
  stopTrigger: "64000",
  targetTrigger: "67000",
  riskUsd: 50,
  riskPct: 1.5,
};

interface Algo {
  clientAlgoId: string;
  orderType: string;
  side: string;
  triggerPrice: string;
}

/** Binance falsa com controle fino: leituras atrasadas, janelas de falha, ordens com lado/gatilho. */
function fake(opts: { staleZeroReads?: number; signedDownCalls?: number; entryResponseLost?: boolean; income?: Array<{ incomeType: string; income: string }> } = {}) {
  let position = 0;
  let entryPrice = 0;
  let staleLeft = 0;
  let downLeft = 0;
  const algos: Algo[] = [];
  const calls: string[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const p = url.searchParams;
    const key = `${init?.method} ${url.pathname}`;
    calls.push(`${key}${p.get("type") ? ` ${p.get("type")}` : ""}`);
    if (downLeft > 0 && url.pathname !== "/fapi/v1/order") {
      downLeft--;
      throw new TypeError("fetch failed");
    }
    if (key === "POST /fapi/v1/order") {
      const qty = Number(p.get("quantity"));
      if (p.get("reduceOnly") === "true") {
        position = 0;
        return json({ status: "FILLED", executedQty: p.get("quantity"), avgPrice: "64990" });
      }
      position = p.get("side") === "BUY" ? qty : -qty;
      entryPrice = 65010;
      staleLeft = opts.staleZeroReads ?? 0;
      downLeft = opts.signedDownCalls ?? 0;
      if (opts.entryResponseLost) throw new TypeError("fetch failed");
      return json({ status: "FILLED", executedQty: p.get("quantity"), avgPrice: "65010" });
    }
    if (key === "GET /fapi/v3/positionRisk") {
      if (staleLeft > 0) {
        staleLeft--;
        return json([]); // linha ausente = zero (atrasada)
      }
      return json(position ? [{ symbol: "BTCUSDT", positionAmt: String(position), entryPrice: String(entryPrice) }] : []);
    }
    if (key === "POST /fapi/v1/algoOrder") {
      const trig = Number(p.get("triggerPrice"));
      const type = p.get("type")!;
      const isLong = position > 0;
      // gatilho que dispararia já → -2021
      if (type === "STOP_MARKET" && position !== 0 && (isLong ? trig >= entryPrice : trig <= entryPrice)) {
        return json({ code: -2021, msg: "Order would immediately trigger." }, 400);
      }
      algos.push({ clientAlgoId: p.get("clientAlgoId")!, orderType: type, side: p.get("side")!, triggerPrice: p.get("triggerPrice")! });
      return json({ algoId: algos.length });
    }
    if (key === "GET /fapi/v1/openAlgoOrders") return json(algos);
    if (key === "DELETE /fapi/v1/algoOpenOrders") {
      algos.length = 0;
      return json({ code: 200 });
    }
    if (key === "GET /fapi/v1/income") return json(opts.income ?? []);
    return json({ code: -1, msg: `rota não simulada: ${key}` }, 404);
  }) as unknown as typeof fetch;

  const client = new FuturesClient({ baseUrl: "https://fake", apiKey: "k", apiSecret: "s", fetchImpl });
  return {
    exec: new ExchangeExecutor("testnet", client, "USDT", async () => {}),
    algos,
    calls,
    setPosition: (amt: number, price = 65010) => {
      position = amt;
      entryPrice = price;
    },
    position: () => position,
  };
}

function ticketOf(over: Partial<GuardTicket> = {}): GuardTicket {
  return {
    symbol: "BTCUSDT",
    origin: "orphan",
    direction: null,
    stopTrigger: null,
    targetTrigger: null,
    baseId: "tbg-btcusdt-abc",
    interval: null,
    strategyId: null,
    signalCloseTime: null,
    createdAt: Date.now(),
    incomeFromMs: 0,
    flatChecks: 0,
    stopAttempts: 0,
    ...over,
  };
}

describe("abertura com leituras atrasadas (positionRisk)", () => {
  it("duas leituras zeradas após uma entrada EXECUTADA não cancelam o stop", async () => {
    const f = fake({ staleZeroReads: 2 });
    const out = await f.exec.open(signal, plan, rules);
    expect(out.ok).toBe(true);
    expect(f.calls).not.toContain("DELETE /fapi/v1/algoOpenOrders");
    expect(f.algos.some((a) => a.orderType === "STOP_MARKET")).toBe(true);
  });

  it("leitura zerada persistente com entrada executada → não cancela o stop e devolve ficha de vigilância", async () => {
    const f = fake({ staleZeroReads: 50 });
    const out = await f.exec.open(signal, plan, rules);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.ticket).toBeDefined();
    expect(f.algos.some((a) => a.orderType === "STOP_MARKET")).toBe(true);
    expect(f.calls).not.toContain("DELETE /fapi/v1/algoOpenOrders");
  });
});

describe("vigilância (guard)", () => {
  it("queda de rede na entrada: a vigilância coloca o stop depois e assume a posição", async () => {
    const f = fake({ entryResponseLost: true, signedDownCalls: 40 });
    const out = await f.exec.open(signal, plan, rules);
    expect(out.ok).toBe(false);
    if (out.ok || !out.ticket) throw new Error("esperava ficha de vigilância");
    expect(f.position()).toBe(0.05); // a posição EXISTE na Binance
    expect(f.algos).toHaveLength(0); // e está sem stop

    // enquanto a rede está fora, a vigilância só espera; quando volta, protege
    let g = await f.exec.guard(out.ticket, rules, 2);
    for (let k = 0; k < 30 && g.kind === "pending"; k++) g = await f.exec.guard(out.ticket, rules, 2);
    expect(g.kind).toBe("protected");
    if (g.kind !== "protected" || !g.position) throw new Error("esperava posição assumida");
    expect(f.algos.find((a) => a.orderType === "STOP_MARKET")?.triggerPrice).toBe("64000");
    expect(g.position.targetPlaced).toBe(false);

    // o acompanhamento normal recoloca o alvo que faltou
    const c = await f.exec.check(g.position);
    expect(c.closed).toBe(false);
    expect(f.algos.some((a) => a.orderType === "TAKE_PROFIT_MARKET" && a.triggerPrice === "67000")).toBe(true);
  });

  it("posição sem dono e sem stop recebe stop de emergência a ORPHAN_STOP_PCT, mas não é gerenciada", async () => {
    const f = fake();
    f.setPosition(0.02, 60000);
    const g = await f.exec.guard(ticketOf(), rules, 2);
    expect(g.kind).toBe("protected");
    if (g.kind !== "protected") return;
    expect(g.position).toBeNull();
    const stop = f.algos.find((a) => a.orderType === "STOP_MARKET");
    expect(stop?.side).toBe("SELL");
    expect(Number(stop?.triggerPrice)).toBe(58800); // 60000 × (1 − 2%), arredondado para o lado conservador
  });

  it("short sem dono: stop de emergência ACIMA da entrada", async () => {
    const f = fake();
    f.setPosition(-0.02, 60000);
    await f.exec.guard(ticketOf(), rules, 2);
    const stop = f.algos.find((a) => a.orderType === "STOP_MARKET");
    expect(stop?.side).toBe("BUY");
    expect(Number(stop?.triggerPrice)).toBeCloseTo(61200, 6);
  });

  it("após reinício, posição com ids do próprio robô volta a ser gerenciada", async () => {
    const f = fake();
    f.setPosition(0.05);
    const id = clientOrderIdFor("testnet", signal);
    f.algos.push({ clientAlgoId: `${id}-sl`, orderType: "STOP_MARKET", side: "SELL", triggerPrice: "64000" });
    f.algos.push({ clientAlgoId: `${id}-tp`, orderType: "TAKE_PROFIT_MARKET", side: "SELL", triggerPrice: "67000" });
    const g = await f.exec.guard(ticketOf({ origin: "restart" }), rules, 2);
    expect(g.kind).toBe("protected");
    if (g.kind !== "protected" || !g.position) throw new Error("esperava posição recuperada");
    expect(g.position).toMatchObject({
      interval: "15m",
      strategyId: "range_breakout",
      stopTrigger: "64000",
      targetTrigger: "67000",
      clientOrderId: id,
      recovered: true,
      targetPlaced: true,
    });
    expect(f.algos).toHaveLength(2); // nenhum stop duplicado
  });

  it("zerada só é concluída após 3 leituras seguidas, com o resultado real da Binance", async () => {
    const f = fake({ income: [{ incomeType: "REALIZED_PNL", income: "-40" }, { incomeType: "COMMISSION", income: "-2" }] });
    const t = ticketOf({ origin: "entry", direction: "LONG" });
    expect((await f.exec.guard(t, rules, 2)).kind).toBe("pending");
    expect((await f.exec.guard(t, rules, 2)).kind).toBe("pending");
    const g = await f.exec.guard(t, rules, 2);
    expect(g).toEqual({ kind: "flat", resultUsd: -42 });
  });

  it("stop impossível (preço já além do gatilho) → fecha a mercado", async () => {
    const f = fake();
    f.setPosition(0.05);
    const g = await f.exec.guard(ticketOf({ origin: "entry", direction: "LONG", stopTrigger: "66000" }), rules, 2);
    expect(g.kind).toBe("pending"); // fechou; confirma zerado nos próximos ciclos
    expect(f.position()).toBe(0);
  });

  it("entrada que resultou no lado oposto é fechada, nunca gerenciada", async () => {
    const f = fake();
    f.setPosition(-0.05);
    const g = await f.exec.guard(ticketOf({ origin: "entry", direction: "LONG", stopTrigger: "64000" }), rules, 2);
    expect(g.kind).toBe("pending");
    expect(f.position()).toBe(0);
  });

  it("stop editado pelo usuário no app (outro id, lado certo) conta como proteção", async () => {
    const f = fake();
    f.setPosition(0.05);
    f.algos.push({ clientAlgoId: "web_abc123", orderType: "STOP_MARKET", side: "SELL", triggerPrice: "63500" });
    const pos = { symbol: "BTCUSDT", direction: "LONG", clientOrderId: clientOrderIdFor("testnet", signal), stopTrigger: "64000", targetTrigger: "" } as ManagedPosition;
    const c = await f.exec.check(pos);
    expect(c.closed).toBe(false);
    expect(f.algos.filter((a) => a.orderType === "STOP_MARKET")).toHaveLength(1); // não duplicou
  });
});

describe("segunda revisão: posições do usuário nunca são fechadas pelo robô", () => {
  it("posição manual protegida por stop-limite (STOP) ou móvel é reconhecida — sem stop extra, sem fechar", async () => {
    const f = fake();
    f.setPosition(0.02, 60000);
    f.algos.push({ clientAlgoId: "web_stoplimit", orderType: "STOP", side: "SELL", triggerPrice: "59400" });
    const g = await f.exec.guard(ticketOf(), rules, 2);
    expect(g.kind).toBe("protected");
    expect(f.position()).toBe(0.02);
    expect(f.algos).toHaveLength(1);
  });

  it("posição manual sem stop e stop de emergência impossível → alerta, NUNCA fecha", async () => {
    const f = fake();
    f.setPosition(0.02, 60000);
    // ORPHAN_STOP_PCT 0 → gatilho na própria entrada → a Binance recusa (-2021)
    const g = await f.exec.guard(ticketOf(), rules, 0);
    expect(g.kind).toBe("unprotected");
    expect(f.position()).toBe(0.02);
  });

  it("o robô avisa na hora quando coloca um stop de emergência", async () => {
    const f = fake();
    f.setPosition(0.02, 60000);
    const g = await f.exec.guard(ticketOf(), rules, 2);
    expect(g.kind === "protected" && g.notice).toMatch(/Stop de emergência colocado/);
  });

  it("posição invertida no app: o acompanhamento alerta e não coloca alvo do lado errado", async () => {
    const f = fake();
    f.setPosition(-0.05);
    const pos = { symbol: "BTCUSDT", direction: "LONG", clientOrderId: clientOrderIdFor("testnet", signal), stopTrigger: "64000", targetTrigger: "67000" } as ManagedPosition;
    const c = await f.exec.check(pos);
    expect(c.closed).toBe(false);
    expect(!c.closed && c.alert?.severity).toBe("critical");
    expect(f.algos.some((a) => a.orderType === "TAKE_PROFIT_MARKET")).toBe(false);
  });
});

describe("ids de ordem", () => {
  it("parseClientOrderId lê de volta estratégia, tempo gráfico e candle", () => {
    const id = clientOrderIdFor("live", { ...signal, strategyId: "pattern_memory", interval: "1h" });
    expect(parseClientOrderId(`${id}-sl`)).toEqual({ strategyId: "pattern_memory", interval: "1h", signalCloseTime: signal.candleCloseTime });
    expect(parseClientOrderId("web_123")).toBeNull();
  });
});

describe("configuração estrita", () => {
  const base = { TRADING_MODE: "paper" };
  it("BOT_KILL_SWITCH=on liga o freio (antes virava false em silêncio)", () => {
    expect(loadBotConfig({ ...base, BOT_KILL_SWITCH: "on" }).killSwitch).toBe(true);
  });
  it("valor booleano desconhecido é erro, não 'false'", () => {
    expect(() => loadBotConfig({ ...base, BOT_KILL_SWITCH: "talvez" })).toThrow(/BOT_KILL_SWITCH/);
  });
  it("recusa limites negativos ou absurdos", () => {
    expect(() => loadBotConfig({ ...base, MAX_POSITION_NOTIONAL_USDT: "-1" })).toThrow();
    expect(() => loadBotConfig({ ...base, COOLDOWN_AFTER_LOSS_MINUTES: "-5" })).toThrow();
    expect(() => loadBotConfig({ ...base, MAX_OPEN_POSITIONS: "99" })).toThrow();
  });
  it("testnet usa o endereço oficial atual por padrão", () => {
    expect(loadBotConfig(base).testnetUrl).toBe("https://demo-fapi.binance.com");
  });
});

describe("modo papel = regras do backtest", () => {
  it("candle que ABRE além do stop sai na abertura, com slippage extra de stop", async () => {
    const market = { premiumIndex: async () => ({ markPrice: 65000, lastFundingRate: 0 }) } as unknown as FuturesClient;
    const paper = new PaperExecutor(market, 10_000, 0, 0, 0.05);
    const pos: ManagedPosition = {
      symbol: "BTCUSDT",
      interval: "15m",
      strategyId: "range_breakout",
      direction: "LONG",
      quantity: "1",
      entryPrice: 65000,
      stopTrigger: "64000",
      targetTrigger: "67000",
      openedAt: 1000,
      riskUsd: 1000,
      clientOrderId: "x",
      signalCloseTime: 0,
      entryFeeUsd: 0,
    };
    const gap: Candle = { openTime: 2000, closeTime: 3000, open: 63000, high: 63500, low: 62900, close: 63200, volume: 1 };
    const out = await paper.check(pos, [gap]);
    expect(out.closed).toBe(true);
    if (!out.closed) return;
    expect(out.exitPrice).toBeCloseTo(63000 * (1 - 0.05 / 100), 6);
  });
});
