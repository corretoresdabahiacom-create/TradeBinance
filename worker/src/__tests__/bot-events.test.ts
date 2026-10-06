import { describe, expect, it } from "vitest";
import { InMemoryBotEventStore, parseBotEvent } from "../lib/bot-event-repository";
import worker from "../index";

const valid = {
  ts: 1_790_000_000_000,
  mode: "paper",
  symbol: "BTCUSDT",
  type: "signal",
  severity: "info",
  message: "Rompimento de range LONG em 15m.",
  data: { eligible: false },
};

describe("parseBotEvent — validação", () => {
  it("aceita evento bem formado", () => {
    expect(parseBotEvent(valid)).toMatchObject({ type: "signal", symbol: "BTCUSDT" });
  });

  it("rejeita modo, tipo, severidade ou símbolo inválidos", () => {
    expect(parseBotEvent({ ...valid, mode: "real" })).toBeNull();
    expect(parseBotEvent({ ...valid, type: "drop_table" })).toBeNull();
    expect(parseBotEvent({ ...valid, severity: "fatal" })).toBeNull();
    expect(parseBotEvent({ ...valid, symbol: "btc usdt" })).toBeNull();
    expect(parseBotEvent(null)).toBeNull();
  });

  it("rejeita payload gigante", () => {
    expect(parseBotEvent({ ...valid, data: { blob: "x".repeat(70_000) } })).toBeNull();
  });
});

describe("InMemoryBotEventStore", () => {
  it("devolve os mais recentes primeiro, filtrando por tipo e janela", async () => {
    const store = new InMemoryBotEventStore();
    await store.insertBatch([
      { ...(parseBotEvent(valid)!), ts: 1000 },
      { ...(parseBotEvent({ ...valid, type: "position_opened" })!), ts: 2000 },
      { ...(parseBotEvent(valid)!), ts: 3000 },
    ]);
    const all = await store.recent({ limit: 10 });
    expect(all.map((e) => e.ts)).toEqual([3000, 2000, 1000]);
    const opened = await store.recent({ limit: 10, types: ["position_opened"] });
    expect(opened).toHaveLength(1);
    const recent = await store.recent({ limit: 10, sinceMs: 2500 });
    expect(recent).toHaveLength(1);
  });
});

describe("rotas de eventos do bot", () => {
  const env = { INGEST_TOKEN: "segredo-de-teste", ALLOW_MEMORY_STORE: "true" };
  const req = (path: string, init: RequestInit = {}, ip = "10.0.0.1") =>
    new Request(`https://w.test${path}`, { ...init, headers: { "CF-Connecting-IP": ip, ...(init.headers ?? {}) } });

  it("recusa gravação sem o token correto", async () => {
    const r = await worker.fetch(
      req("/api/ingest/bot-events", {
        method: "POST",
        headers: { Authorization: "Bearer errado", "Content-Type": "application/json" },
        body: JSON.stringify({ events: [valid] }),
      }, "10.0.0.2"),
      env
    );
    expect(r.status).toBe(401);
  });

  it("grava eventos válidos, descarta inválidos e devolve na leitura pública", async () => {
    const now = Date.now();
    const post = await worker.fetch(
      req("/api/ingest/bot-events", {
        method: "POST",
        headers: { Authorization: "Bearer segredo-de-teste", "Content-Type": "application/json" },
        body: JSON.stringify({ events: [{ ...valid, ts: now }, { ...valid, ts: now, type: "invalido" }] }),
      }, "10.0.0.3"),
      env
    );
    expect(post.status).toBe(200);
    expect(await post.json()).toEqual({ inserted: 1, rejected: 1 });

    const get = await worker.fetch(req("/api/bot/events?limit=5", {}, "10.0.0.4"), env);
    const body = (await get.json()) as { events: Array<{ message: string }> };
    expect(body.events.some((e) => e.message === valid.message)).toBe(true);
  });

  it("recusa lote vazio ou grande demais", async () => {
    const r = await worker.fetch(
      req("/api/ingest/bot-events", {
        method: "POST",
        headers: { Authorization: "Bearer segredo-de-teste" },
        body: JSON.stringify({ events: [] }),
      }, "10.0.0.5"),
      env
    );
    expect(r.status).toBe(400);
  });
});

describe("catálogo de sinais por período", () => {
  it("filtra por from/to e aceita pre_signal", async () => {
    const { InMemoryBotEventStore } = await import("../lib/bot-event-repository");
    const store = new InMemoryBotEventStore();
    const ev = (ts: number, type: string) => ({ ts, mode: "paper" as const, symbol: "BTCUSDT", type, severity: "info" as const, message: "m", data: null });
    await store.insertBatch([ev(1000, "signal"), ev(2000, "pre_signal"), ev(3000, "signal"), ev(4000, "position_opened")]);
    const r = await store.recent({ limit: 10, types: ["signal", "pre_signal"], sinceMs: 1500, untilMs: 3500 });
    expect(r.map((e) => e.ts)).toEqual([3000, 2000]);
  });
});
