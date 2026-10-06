import { describe, expect, it } from "vitest";
import worker from "../index";
import { aggregateTradesToBars, BAR_MS } from "../engines/bars/minute-bars";
import { validateNewOrder, validateResult } from "../lib/manual-orders";
import type { MarketTrade } from "../types/market-data";

const env = { INGEST_TOKEN: "ing", ADMIN_TOKEN: "adm", ALLOW_MEMORY_STORE: "true" };
let ip = 0;
const req = (path: string, init: RequestInit = {}) =>
  new Request(`https://w.test${path}`, { ...init, headers: { "CF-Connecting-IP": `10.12.0.${++ip}`, "Content-Type": "application/json", ...(init.headers as Record<string, string> | undefined) } });
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const setControl = (c: unknown) => worker.fetch(req("/api/bot/control", { method: "PUT", headers: as("adm"), body: JSON.stringify({ control: c }) }), env);
const postOrder = (order: unknown, token = "adm") => worker.fetch(req("/api/bot/paper-order", { method: "POST", headers: as(token), body: JSON.stringify({ order }) }), env);
const good = { symbol: "BTCUSDT", direction: "LONG", valueUsd: 500, interval: "15m" };

describe("entrada manual na conta demo", () => {
  it("valida a ordem e o resultado", () => {
    expect(validateNewOrder(good).ok).toBe(true);
    expect(validateNewOrder({ ...good, valueUsd: 5 }).ok).toBe(false);
    expect(validateNewOrder({ ...good, interval: "4h" }).ok).toBe(false);
    expect(validateNewOrder({ ...good, direction: "BUY" }).ok).toBe(false);
    expect(validateNewOrder({ ...good, symbol: "btc;" }).ok).toBe(false);
    expect(validateNewOrder({ ...good, refPrice: 65000, maxSlippagePct: 0.15 }).ok).toBe(true);
    expect(validateNewOrder({ ...good, refPrice: -1 }).ok).toBe(false);
    expect(validateNewOrder({ ...good, maxSlippagePct: 9 }).ok).toBe(false);
    expect(validateResult({ id: "abcdefgh-1", status: "done", message: "ok" }).ok).toBe(true);
    expect(validateResult({ id: "x", status: "done", message: "ok" }).ok).toBe(false);
  });

  it("fluxo: painel pede (ADMIN) → robô vê no controle → robô responde (INGEST) → painel lista", async () => {
    await setControl({ halt: "none", disconnect: false, stopAll: false, mode: null });
    expect((await postOrder(good, "ing")).status).toBe(401); // INGEST não pode pedir entrada
    const created = (await (await postOrder({ ...good, refPrice: 65000.5, maxSlippagePct: 0.2 })).json()) as { order: { id: string; status: string } };
    expect(created.order.status).toBe("pending");
    const ctl = (await (await worker.fetch(req("/api/bot/control", { headers: as("ing") }), env)).json()) as { orders: Array<{ id: string; valueUsd: number; refPrice?: number }> };
    expect(ctl.orders.map((o) => o.id)).toContain(created.order.id);
    expect(ctl.orders.find((o) => o.id === created.order.id)).toMatchObject({ refPrice: 65000.5, maxSlippagePct: 0.2 });
    // painel (READ/ADMIN) não pode dar o resultado
    const denied = await worker.fetch(req("/api/ingest/paper-orders/result", { method: "POST", headers: as("adm"), body: JSON.stringify({ id: created.order.id, status: "done", message: "x" }) }), env);
    expect(denied.status).toBe(401);
    const res = await worker.fetch(req("/api/ingest/paper-orders/result", { method: "POST", headers: as("ing"), body: JSON.stringify({ id: created.order.id, status: "done", message: "LONG aberto" }) }), env);
    expect(res.status).toBe(200);
    const list = (await (await worker.fetch(req("/api/bot/paper-orders", { headers: as("adm") }), env)).json()) as { orders: Array<{ id: string; status: string; message: string }> };
    expect(list.orders.find((o) => o.id === created.order.id)).toMatchObject({ status: "done", message: "LONG aberto" });
    const again = (await (await worker.fetch(req("/api/bot/control", { headers: as("ing") }), env)).json()) as { orders: unknown[] };
    expect(again.orders).toHaveLength(0); // já resolvida: não volta para o robô
  });

  it("recusa com tudo parado, em emergência e fora do Paper", async () => {
    await setControl({ halt: "emergency", disconnect: true, stopAll: true, mode: null });
    expect((await postOrder(good)).status).toBe(409);
    await setControl({ halt: "pause", disconnect: false, stopAll: false, mode: null });
    expect((await postOrder(good)).status).toBe(200); // pausado: o usuário decide à mão
    await setControl({ halt: "emergency", disconnect: false, stopAll: false, mode: null });
    expect((await postOrder(good)).status).toBe(409);
    await setControl({ halt: "emergency", disconnect: true, stopAll: true, mode: "testnet" });
    await setControl({ halt: "pause", disconnect: false, stopAll: false, mode: "testnet" });
    const r = await postOrder(good);
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: string }).error).toContain("Paper");
    await setControl({ halt: "emergency", disconnect: true, stopAll: true, mode: null });
    await setControl({ halt: "pause", disconnect: false, stopAll: false, mode: null });
  });
});

describe("velas reais para o gráfico", () => {
  it("monta velas de 15m das barras de 1 minuto e marca a última como em formação", async () => {
    const now = Date.now();
    const start = Math.floor(now / BAR_MS) * BAR_MS - 40 * BAR_MS;
    let a = 3;
    const rnd = () => ((a = (a * 1103515245 + 12345) % 2147483648) / 2147483648);
    let price = 65000;
    const trades: MarketTrade[] = [];
    for (let m = 0; m < 41; m++) for (let k = 0; k < 30; k++) {
      price += (rnd() - 0.5) * 6;
      trades.push({ tradeId: String(m * 100 + k + 1), symbol: "BTCUSDT", price: Math.round(price * 10) / 10, quantity: 0.01 + rnd() / 10, timestamp: start + m * BAR_MS + k * 1000, side: rnd() < 0.5 ? "buy" : "sell" });
    }
    const bars = aggregateTradesToBars("BTCUSDT", trades, 1).filter((b) => b.lastTradeTs <= now);
    await worker.fetch(req("/api/ingest/BTCUSDT/bars", { method: "POST", headers: as("ing"), body: JSON.stringify({ bars: bars.slice(0, 60) }) }), env);
    const r = await worker.fetch(req("/api/market/BTCUSDT/candles?interval=15m&limit=20", { headers: as("adm") }), env);
    expect(r.status).toBe(200);
    const body = (await r.json()) as { interval: string; candles: Array<{ t: number; o: number; h: number; l: number; c: number; closed: boolean }> };
    expect(body.interval).toBe("15m");
    expect(body.candles.length).toBeGreaterThan(0);
    for (const c of body.candles) {
      expect(c.t % 900_000).toBe(0);
      expect(c.h).toBeGreaterThanOrEqual(Math.max(c.o, c.c));
      expect(c.l).toBeLessThanOrEqual(Math.min(c.o, c.c));
    }
    expect(body.candles[body.candles.length - 1].closed).toBe(false);
    expect((await worker.fetch(req("/api/market/ETHUSDT/candles", { headers: as("adm") }), env)).status).toBe(400);
  });
});
