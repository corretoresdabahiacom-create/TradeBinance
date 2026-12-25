import { expect, it } from "vitest";
import worker from "../index";

it("cota diária do D1 esgotada responde 503 com o motivo, sem vazar outros erros internos", async () => {
  const post = async (message: string) => {
    const fail = () => Promise.reject(new Error(message));
    const stmt: any = { bind: () => stmt, run: fail, first: fail, all: fail };
    const env = { INGEST_TOKEN: "ing", DB: { prepare: () => stmt, batch: fail } } as any;
    const event = { ts: 1, mode: "paper", symbol: "BTCUSDT", type: "signal", severity: "info", message: "x" };
    const r = await worker.fetch(new Request("https://w.test/api/ingest/bot-events", { method: "POST", headers: { Authorization: "Bearer ing" }, body: JSON.stringify({ events: [event] }) }), env);
    return { status: r.status, error: ((await r.json()) as { error: string }).error };
  };
  const quota = await post("D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade to a paid plan");
  expect(quota.status).toBe(503);
  expect(quota.error).toContain("21:00");
  const other = await post("segredo interno");
  expect(other.status).toBe(500);
  expect(other.error).not.toContain("segredo");
});
