import { describe, expect, it } from "vitest";
import worker from "../index";
import { validateStatus } from "../lib/bot-status";
import { InMemoryManualOrderStore, validateNewOrder } from "../lib/manual-orders";

const env = { INGEST_TOKEN: "ing", ADMIN_TOKEN: "adm", ALLOW_MEMORY_STORE: "true" };
let ip = 0;
const call = async (path: string, token: string, method = "GET", body?: unknown) => {
  const r = await worker.fetch(
    new Request(`https://w.test${path}`, { method, headers: { "CF-Connecting-IP": `10.55.0.${++ip}`, "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined }),
    env
  );
  return { status: r.status, body: (await r.json()) as any };
};
const control = (c: object) => call("/api/bot/control", "adm", "PUT", { control: { halt: "none", disconnect: false, stopAll: false, mode: null, ...c } });
const open = { symbol: "BTCUSDT", direction: "LONG", valueUsd: 200, interval: "15m" };
const order = (o: object, token = "adm") => call("/api/bot/paper-order", token, "POST", { order: o });
const abort = { action: "close", symbol: "TODAS" };

describe("abortar operação", () => {
  it("vale fora do Paper e na emergência, onde entrada é recusada; só com ADMIN", async () => {
    await control({ stopAll: true, halt: "emergency", disconnect: true });
    expect((await order(abort)).status).toBe(409); // desligado: já fechou tudo
    await control({ stopAll: true, halt: "emergency", disconnect: true, mode: "testnet" });
    expect((await control({ halt: "pause", mode: "testnet" })).status).toBe(200);
    expect((await order(open)).status).toBe(409);
    expect((await order(abort, "ing")).status).toBe(401);
    expect((await order(abort)).status).toBe(200);
    await control({ halt: "emergency", mode: "testnet" });
    expect((await order({ action: "close", symbol: "BTCUSDT" })).status).toBe(200);
    expect((await call("/api/bot/control", "ing")).body.orders.map((o: { action: string }) => o.action)).toEqual(["close", "close"]);
  });

  it("fila cheia de entradas não impede abortar, e abortar é entregue primeiro", async () => {
    const s = new InMemoryManualOrderStore();
    const make = (o: object) => {
      const v = validateNewOrder(o, 1000);
      if (!v.ok) throw new Error(v.error);
      return v.order;
    };
    for (let i = 0; i < 3; i++) expect(await s.add(make(open), 1000 + i)).not.toBeNull();
    expect(await s.add(make(open), 1005)).toBeNull();
    expect(await s.add(make(abort), 1006)).not.toBeNull();
    expect((await s.pending(1010))[0].action).toBe("close");
  });
});

describe("operações ao vivo no status", () => {
  const base = { botId: "B", mode: "paper", state: "running", symbols: ["BTCUSDT"], intervals: ["15m"], strategies: [], openPositions: 1, startedAt: 1 };
  const p = { symbol: "BTCUSDT", direction: "LONG", quantity: 0.1, entryPrice: 1, stop: 0.9, target: 1.2, interval: "15m", strategyId: "sr_candle", openedAt: 5 };
  it("aceita, tolera connector antigo e recusa lixo", () => {
    const v = validateStatus({ ...base, positions: [{ ...p, extra: "<script>" }] });
    expect(v.ok && v.status.positions).toEqual([p]);
    const old = validateStatus(base);
    expect(old.ok && old.status.positions).toEqual([]);
    const ai = { names: ["Gemini"], used: 1, max: 40, error: null, claude: { key: true, usd: 0.12, limit: 2 } };
    const withAi = validateStatus({ ...base, ai: { ...ai, chave: "sk-segredo" } });
    expect(withAi.ok && withAi.status.ai).toEqual(ai);
    for (const bad of [[{ ...p, symbol: "<b>" }], [{ ...p, quantity: "1" }], [null], "x"]) expect(validateStatus({ ...base, positions: bad }).ok).toBe(false);
  });
});
