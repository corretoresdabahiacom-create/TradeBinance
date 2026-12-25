import { expect, it } from "vitest";
import worker from "../index";

it("gasto da Claude: só o robô lê e grava; valor inválido é recusado", async () => {
  const env = { INGEST_TOKEN: "ing", READ_TOKEN: "ler", ADMIN_TOKEN: "adm", ALLOW_MEMORY_STORE: "true" } as any;
  const call = (token: string, body?: unknown) =>
    worker.fetch(new Request("https://w.test/api/ingest/ai-spend", { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) }), env);
  expect((await call("ler")).status).toBe(401);
  expect((await call("ing", { month: "2026-13", usd: 1 })).status).toBe(400);
  expect((await call("ing", { month: "2026-12", usd: -1 })).status).toBe(400);
  expect((await call("ing", { month: "2026-12", usd: 0.35 })).status).toBe(200);
  expect(await (await call("ing")).json()).toEqual({ spend: { month: "2026-12", usd: 0.35 } });
});
