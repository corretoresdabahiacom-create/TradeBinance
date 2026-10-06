import { describe, expect, it } from "vitest";
import worker from "../index";
import { InMemoryBotStatusStore, validateStatus } from "../lib/bot-status";

const env = { INGEST_TOKEN: "ingest-secreto", ADMIN_TOKEN: "admin-secreto", ALLOW_MEMORY_STORE: "true" };
const req = (path: string, init: RequestInit = {}, ip = "10.9.0.1") =>
  new Request(`https://w.example${path}`, { ...init, headers: { "CF-Connecting-IP": ip, "Content-Type": "application/json", ...(init.headers as Record<string, string> | undefined) } });

const status = (over: Record<string, unknown> = {}) => ({
  botId: "BTCUSDT",
  mode: "paper",
  state: "running",
  symbols: ["BTCUSDT"],
  intervals: ["15m", "1h"],
  strategies: ["pattern_memory"],
  openPositions: 0,
  startedAt: 1_700_000_000_000,
  ...over,
});

describe("status dos robôs", () => {
  it("valida o formato e recusa lixo", () => {
    expect(validateStatus(status()).ok).toBe(true);
    expect(validateStatus(status({ mode: null, state: "collecting" })).ok).toBe(true);
    expect(validateStatus(status({ botId: "a b" })).ok).toBe(false);
    expect(validateStatus(status({ state: "dormindo" })).ok).toBe(false);
    expect(validateStatus(status({ mode: "producao" })).ok).toBe(false);
    expect(validateStatus(status({ symbols: ["BTC; DROP TABLE"] })).ok).toBe(false);
    expect(validateStatus(status({ openPositions: -1 })).ok).toBe(false);
  });

  it("guarda uma linha por robô e limita a 10", async () => {
    const s = new InMemoryBotStatusStore();
    for (let i = 0; i < 12; i++) await s.put(status({ botId: `B${i}` }) as never, 1000 + i);
    const rows = await s.list(2000);
    expect(rows).toHaveLength(10);
    expect(rows.find((r) => r.botId === "B0")).toBeUndefined();
  });

  it("só o connector (INGEST_TOKEN) envia; o painel lê junto com o controle", async () => {
    const send = (token: string, body: unknown, ip: string) =>
      worker.fetch(req("/api/ingest/bot-status", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }, ip), env);
    expect((await send("admin-secreto", { status: status() }, "10.9.0.2")).status).toBe(401);
    expect((await send("ingest-secreto", { status: status({ state: "dormindo" }) }, "10.9.0.3")).status).toBe(400);
    expect((await send("ingest-secreto", { status: status() }, "10.9.0.4")).status).toBe(200);
    const read = (await (await worker.fetch(req("/api/bot/control", {}, "10.9.0.5"), env)).json()) as { bots: Array<{ botId: string; mode: string; seenAt: number }> };
    expect(read.bots).toHaveLength(1);
    expect(read.bots[0]).toMatchObject({ botId: "BTCUSDT", mode: "paper" });
    expect(read.bots[0].seenAt).toBeGreaterThan(0);
  });
});
