import { describe, expect, it } from "vitest";
import { FuturesClient } from "../exchange/futures-client";
import { clientOrderIdFor, ExchangeExecutor, PaperExecutor, type ManagedPosition } from "../bot/executors";
import type { OrderPlan } from "../bot/sizing";
import type { SymbolRules } from "../exchange/filters";
import type { Candle, StrategySignal } from "../signals/types";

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

type Behavior = {
  entry?: "ok" | "reject" | "network";
  queryStatus?: string;
  stopFailures?: number; // quantas tentativas de stop falham
  stopCode?: number;
  tpFails?: boolean;
  tpCode?: number;
  closeFails?: boolean;
  /** Após a entrada, toda leitura de posição falha. */
  positionReadFailsAfterEntry?: boolean;
  /** DELETE de ordens condicionais não remove nada. */
  cancelIgnored?: boolean;
  /** Receita ainda não publicada pela Binance. */
  incomeEmpty?: boolean;
  entryStatus?: number;
};

/** Binance falsa: guarda posição e ordens condicionais, e registra cada chamada. */
function fakeBinance(b: Behavior) {
  const calls: string[] = [];
  let position = 0;
  let stopAttempts = 0;
  let entered = false;
  const algos: Array<{ clientAlgoId: string; orderType: string }> = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const p = url.searchParams;
    const key = `${init?.method} ${url.pathname}`;
    calls.push(`${key}${p.get("type") ? ` ${p.get("type")}` : ""}${p.get("reduceOnly") ? " reduceOnly" : ""}`);

    if (key === "POST /fapi/v1/order") {
      if (p.get("reduceOnly") === "true") {
        if (b.closeFails) return json({ code: -1001, msg: "Internal error" }, 500);
        position = 0;
        return json({ orderId: 2, status: "FILLED", avgPrice: "64990", executedQty: p.get("quantity") });
      }
      if (b.entry === "reject") return json({ code: -2019, msg: "Margin is insufficient." }, 400);
      position = Number(p.get("quantity"));
      entered = true;
      if (b.entryStatus) return json({ code: -1007, msg: "Timeout" }, b.entryStatus);
      if (b.entry === "network") throw new TypeError("fetch failed");
      return json({ orderId: 1, status: "FILLED", avgPrice: "65010", executedQty: p.get("quantity") });
    }
    if (key === "GET /fapi/v1/order") return json({ status: b.queryStatus ?? "FILLED", avgPrice: "65010", executedQty: "0.05" });
    if (key === "GET /fapi/v3/positionRisk") {
      if (entered && b.positionReadFailsAfterEntry) throw new TypeError("fetch failed");
      return json([{ symbol: "BTCUSDT", positionAmt: String(position), entryPrice: position ? "65010" : "0" }]);
    }
    if (key === "POST /fapi/v1/algoOrder") {
      const type = p.get("type")!;
      if (type === "STOP_MARKET") {
        stopAttempts++;
        if (stopAttempts <= (b.stopFailures ?? 0)) return json({ code: b.stopCode ?? -1001, msg: "fail" }, b.stopCode ? 400 : 500);
      }
      if (type === "TAKE_PROFIT_MARKET" && b.tpCode) return json({ code: b.tpCode, msg: "would immediately trigger" }, 400);
      if (type === "TAKE_PROFIT_MARKET" && b.tpFails) return json({ code: -1001, msg: "fail" }, 500);
      algos.push({ clientAlgoId: p.get("clientAlgoId")!, orderType: type });
      return json({ algoId: algos.length });
    }
    if (key === "GET /fapi/v1/openAlgoOrders") return json(algos);
    if (key === "DELETE /fapi/v1/algoOpenOrders") {
      if (!b.cancelIgnored) algos.length = 0;
      return json({ code: 200 });
    }
    if (key === "GET /fapi/v1/income") {
      if (b.incomeEmpty) return json([]);
      return json([
        { incomeType: "REALIZED_PNL", income: "-50" },
        { incomeType: "COMMISSION", income: "-3.2" },
        { incomeType: "TRANSFER", income: "999" }, // não entra no resultado
      ]);
    }
    return json({ code: -1, msg: `rota não simulada: ${key}` }, 404);
  }) as unknown as typeof fetch;

  const client = new FuturesClient({ baseUrl: "https://fake", apiKey: "k", apiSecret: "s", fetchImpl });
  return {
    exec: new ExchangeExecutor("testnet", client, "USDT", async () => {}),
    calls,
    algos,
    setPosition: (v: number) => (position = v),
    getPosition: () => position,
  };
}

describe("ExchangeExecutor — abertura protegida", () => {
  it("caminho feliz: entra a mercado, coloca stop e alvo (closePosition) e usa o preço real de entrada", async () => {
    const f = fakeBinance({ entry: "ok" });
    const out = await f.exec.open(signal, plan, rules);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.position.entryPrice).toBe(65010);
    expect(out.position.quantity).toBe("0.05");
    expect(f.algos.map((a) => a.orderType)).toEqual(["STOP_MARKET", "TAKE_PROFIT_MARKET"]);
    expect(f.calls.indexOf("POST /fapi/v1/algoOrder STOP_MARKET")).toBeLessThan(
      f.calls.indexOf("POST /fapi/v1/algoOrder TAKE_PROFIT_MARKET")
    );
  });

  it("entrada recusada pela Binance (4xx): não tenta stop nem nada depois", async () => {
    const f = fakeBinance({ entry: "reject" });
    const out = await f.exec.open(signal, plan, rules);
    expect(out).toMatchObject({ ok: false, severity: "warning" });
    expect(f.calls.some((c) => c.includes("algoOrder"))).toBe(false);
  });

  it("resposta perdida na rede: não reenvia, protege com stop e decide pela POSIÇÃO real", async () => {
    const f = fakeBinance({ entry: "network" });
    const out = await f.exec.open(signal, plan, rules);
    expect(out.ok).toBe(true);
    expect(f.calls.filter((c) => c === "POST /fapi/v1/order MARKET")).toHaveLength(1); // nunca reenviou
    expect(f.calls).not.toContain("GET /fapi/v1/order"); // status de ordem não decide nada
  });

  it("HTTP 408 na entrada é estado desconhecido (não 'recusa'): segue protegendo", async () => {
    const f = fakeBinance({ entry: "ok", entryStatus: 408 });
    const out = await f.exec.open(signal, plan, rules);
    expect(out.ok).toBe(true);
    expect(f.algos.some((a) => a.orderType === "STOP_MARKET")).toBe(true);
  });

  it("o stop é colocado ANTES de ler a posição pós-entrada", async () => {
    const f = fakeBinance({ entry: "ok" });
    await f.exec.open(signal, plan, rules);
    const entry = f.calls.indexOf("POST /fapi/v1/order MARKET");
    const stop = f.calls.indexOf("POST /fapi/v1/algoOrder STOP_MARKET");
    const readAfter = f.calls.findIndex((c, i) => i > entry && c === "GET /fapi/v3/positionRisk");
    expect(stop).toBeGreaterThan(entry);
    expect(stop).toBeLessThan(readAfter);
  });

  it("posição ilegível após a entrada → crítico (símbolo será bloqueado), mas o stop já está na exchange", async () => {
    const f = fakeBinance({ entry: "network", positionReadFailsAfterEntry: true });
    const out = await f.exec.open(signal, plan, rules);
    expect(out).toMatchObject({ ok: false, severity: "critical" });
    expect(f.algos.some((a) => a.orderType === "STOP_MARKET")).toBe(true);
  });

  it("ordens condicionais órfãs são canceladas antes de entrar", async () => {
    const f = fakeBinance({ entry: "ok" });
    f.algos.push({ clientAlgoId: "velha-tp", orderType: "TAKE_PROFIT_MARKET" });
    const out = await f.exec.open(signal, plan, rules);
    expect(out.ok).toBe(true);
    expect(f.algos.some((a) => a.clientAlgoId === "velha-tp")).toBe(false);
  });

  it("órfãs que não saem → entrada recusada (nenhuma ordem enviada)", async () => {
    const f = fakeBinance({ entry: "ok", cancelIgnored: true });
    f.algos.push({ clientAlgoId: "velha-tp", orderType: "TAKE_PROFIT_MARKET" });
    const out = await f.exec.open(signal, plan, rules);
    expect(out).toMatchObject({ ok: false, severity: "warning" });
    expect(f.calls).not.toContain("POST /fapi/v1/order MARKET");
  });

  it("já existe posição no símbolo → não entra", async () => {
    const f = fakeBinance({ entry: "ok" });
    f.setPosition(0.02);
    const out = await f.exec.open(signal, plan, rules);
    expect(out).toMatchObject({ ok: false, severity: "warning" });
    expect(f.calls).not.toContain("POST /fapi/v1/order MARKET");
  });

  it("alvo já ultrapassado (-2021) → abre protegido e pede saída imediata", async () => {
    const f = fakeBinance({ entry: "ok", tpCode: -2021 });
    const out = await f.exec.open(signal, plan, rules);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.exitNow).toBe("alvo_ja_atingido");
  });

  it("stop falha duas vezes → fecha a posição a mercado na hora (crítico)", async () => {
    const f = fakeBinance({ entry: "ok", stopFailures: 2 });
    const out = await f.exec.open(signal, plan, rules);
    expect(out).toMatchObject({ ok: false, severity: "critical" });
    expect(f.calls).toContain("POST /fapi/v1/order MARKET reduceOnly");
    expect(f.getPosition()).toBe(0);
  });

  it("stop falha uma vez e passa na segunda tentativa → posição aberta e protegida", async () => {
    const f = fakeBinance({ entry: "ok", stopFailures: 1 });
    const out = await f.exec.open(signal, plan, rules);
    expect(out.ok).toBe(true);
    expect(f.algos.some((a) => a.orderType === "STOP_MARKET")).toBe(true);
  });

  it("gatilho já ultrapassado (-2021): não insiste, fecha a posição", async () => {
    const f = fakeBinance({ entry: "ok", stopFailures: 5, stopCode: -2021 });
    const out = await f.exec.open(signal, plan, rules);
    expect(out).toMatchObject({ ok: false, severity: "critical" });
    expect(f.calls.filter((c) => c === "POST /fapi/v1/algoOrder STOP_MARKET")).toHaveLength(1);
    expect(f.getPosition()).toBe(0);
  });

  it("stop E fechamento de emergência falham → mensagem exige intervenção manual", async () => {
    const f = fakeBinance({ entry: "ok", stopFailures: 5, closeFails: true });
    const out = await f.exec.open(signal, plan, rules);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.severity).toBe("critical");
    expect(out.reason).toMatch(/confira na Binance/);
    expect(out.ticket).toBeDefined(); // o robô continua vigiando o símbolo
  });

  it("alvo falha → posição mantida (já protegida pelo stop) com aviso", async () => {
    const f = fakeBinance({ entry: "ok", tpFails: true });
    const out = await f.exec.open(signal, plan, rules);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.warnings[0]).toMatch(/protegida pelo stop/);
  });
});

describe("ExchangeExecutor — acompanhamento", () => {
  const position: ManagedPosition = {
    symbol: "BTCUSDT",
    interval: "15m",
    strategyId: "range_breakout",
    direction: "LONG",
    quantity: "0.05",
    entryPrice: 65010,
    stopTrigger: "64000",
    targetTrigger: "67000",
    openedAt: Date.now() - 60_000,
    riskUsd: 50.5,
    clientOrderId: "tbt-rb15m-abc-123456",
    signalCloseTime: 0,
    entryFeeUsd: 0,
  };

  it("posição zerada na exchange → cancela a ordem irmã e usa o resultado real (PnL + comissão)", async () => {
    const f = fakeBinance({});
    f.algos.push({ clientAlgoId: "x-tp", orderType: "TAKE_PROFIT_MARKET" });
    const out = await f.exec.check(position);
    expect(out).toEqual({ closed: true, resultUsd: -53.2, exitReason: "stop_ou_alvo_na_exchange" });
    expect(f.calls).toContain("DELETE /fapi/v1/algoOpenOrders");
    expect(f.algos).toHaveLength(0);
  });

  it("stop sumiu da exchange com posição aberta → recoloca o stop", async () => {
    const f = fakeBinance({});
    f.setPosition(0.05);
    const out = await f.exec.check(position);
    expect(out.closed).toBe(false);
    expect(!out.closed && out.alert?.message).toMatch(/recolocado/);
    expect(f.algos.some((a) => a.orderType === "STOP_MARKET")).toBe(true);
  });

  it("stop presente → nada a fazer", async () => {
    const f = fakeBinance({});
    f.setPosition(0.05);
    f.algos.push({ clientAlgoId: `${position.clientOrderId.slice(0, 26)}-sl`, orderType: "STOP_MARKET" });
    expect(await f.exec.check(position)).toEqual({ closed: false });
  });

  it("stop de OUTRA operação não conta como proteção desta posição", async () => {
    const f = fakeBinance({});
    f.setPosition(0.05);
    f.algos.push({ clientAlgoId: "manual-stop", orderType: "STOP_MARKET" });
    const out = await f.exec.check(position);
    expect(!out.closed && out.alert?.message).toMatch(/recolocado/);
  });

  it("receita ainda não publicada → estimativa conservadora (perda no stop + taxas), marcada como estimada", async () => {
    const f = fakeBinance({ incomeEmpty: true });
    const out = await f.exec.check(position);
    expect(out.closed).toBe(true);
    if (!out.closed) return;
    expect(out.estimated).toBe(true);
    expect(out.resultUsd).toBeLessThan(-position.riskUsd);
  });
});

describe("PaperExecutor", () => {
  const market = (mark: number) =>
    new FuturesClient({
      baseUrl: "https://fake",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ markPrice: String(mark), lastFundingRate: "0" }), { status: 200 })) as unknown as typeof fetch,
    });
  const H = 900_000;

  it("abre com custo e fecha no alvo com resultado líquido coerente", async () => {
    const ex = new PaperExecutor(market(65000), 10000, 0.05, 0);
    const out = await ex.open(signal, plan);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const pos = { ...out.position, openedAt: 1_000 * H + 10 };
    const candles: Candle[] = [
      { openTime: 1001 * H, open: 65100, high: 67100, low: 65000, close: 67000, volume: 1, closeTime: 1002 * H - 1 },
    ];
    const res = await ex.check(pos, candles);
    expect(res.closed).toBe(true);
    if (!res.closed) return;
    expect(res.exitReason).toBe("target");
    // 0,05 × (67000 − 65000) = 100, menos taxas de 0,05% em cada lado (~1,625 + 1,675)
    expect(res.resultUsd).toBeCloseTo(100 - 0.05 * 65000 * 0.0005 - 0.05 * 67000 * 0.0005, 6);
  });

  it("no candle que contém a entrada, só o stop conta (nunca o alvo)", async () => {
    const ex = new PaperExecutor(market(65000), 10000, 0, 0);
    const out = await ex.open(signal, plan);
    if (!out.ok) throw new Error("abertura falhou");
    const pos = { ...out.position, openedAt: 1000 * H + 300_000 }; // no meio do candle
    const candles: Candle[] = [
      { openTime: 1000 * H, open: 65000, high: 67500, low: 64900, close: 65100, volume: 1, closeTime: 1001 * H - 1 },
    ];
    const res = await ex.check(pos, candles);
    expect(res.closed).toBe(false); // alvo tocado antes da entrada não vale
  });
});

describe("ids de ordem", () => {
  it("respeitam o limite de 36 caracteres e o charset da Binance, com folga para sufixos", () => {
    for (const mode of ["paper", "testnet", "live"] as const) {
      const id = clientOrderIdFor(mode, { ...signal, symbol: "1000PEPEUSDT" });
      expect(id.length).toBeLessThanOrEqual(30);
      expect(`${id}-sl2`).toMatch(/^[.A-Z:/a-z0-9_-]{1,36}$/);
    }
  });
});
