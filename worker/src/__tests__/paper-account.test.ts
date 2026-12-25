import { describe, expect, it } from "vitest";
import worker from "../index";
import { freshPaperAccount, validatePaperAccount } from "../lib/paper-account";

const env = { INGEST_TOKEN: "ingest-secreto", ADMIN_TOKEN: "admin-secreto", ALLOW_MEMORY_STORE: "true" };
const req = (path: string, init: RequestInit = {}, ip = "10.7.0.1") =>
  new Request(`https://w.example${path}`, { ...init, headers: { "CF-Connecting-IP": ip, "Content-Type": "application/json", ...(init.headers as Record<string, string> | undefined) } });
const as = (token: string) => ({ Authorization: `Bearer ${token}` });

const position = {
  symbol: "BTCUSDT", interval: "15m", strategyId: "range_breakout", direction: "LONG", quantity: "0.027", entryPrice: 66513.3, stopTrigger: "64831.3",
  targetTrigger: "69837.5", openedAt: 1, riskUsd: 45, clientOrderId: "tbp-rb15m-abc-123", signalCloseTime: 1, entryFeeUsd: 0.9, leverage: 2, marginUsd: 900,
  liqPrice: 33000, fundingCursor: 1, fundingUsd: 0, markPrice: 66600,
};

describe("conta demo (Paper)", () => {
  it("valida o formato: nada de lixo no banco", () => {
    const a = freshPaperAccount(1000, 5, null);
    expect(validatePaperAccount(a).ok).toBe(true);
    const now = Date.now(); // datas de verdade, não 1 e 5
    expect(validatePaperAccount({ ...freshPaperAccount(1000, now, now), positions: [{ ...position, openedAt: now, signalCloseTime: now, fundingCursor: now }] }).ok).toBe(true);
    expect(validatePaperAccount({ ...a, positions: [position] }).ok).toBe(true);
    expect(validatePaperAccount({ ...a, startBalance: 0 }).ok).toBe(false);
    expect(validatePaperAccount({ ...a, cash: "mil" }).ok).toBe(false);
    expect(validatePaperAccount({ ...a, trades: 1.5 }).ok).toBe(false);
    expect(validatePaperAccount({ ...a, positions: [{ ...position, symbol: "btc; drop" }] }).ok).toBe(false);
    expect(validatePaperAccount({ ...a, positions: Array(11).fill(position) }).ok).toBe(false);
  });

  it("o connector grava e o painel lê; só o connector escreve", async () => {
    const a = { ...freshPaperAccount(1000, 5, null), cash: 1012.5, trades: 3, wins: 2 };
    const post = (token: string, body: unknown, ip: string) => worker.fetch(req("/api/ingest/paper-account", { method: "POST", headers: as(token), body: JSON.stringify({ account: body }) }, ip), env);
    expect((await post("admin-secreto", a, "10.7.1.1")).status).toBe(401);
    expect((await post("ingest-secreto", { ...a, cash: "x" }, "10.7.1.2")).status).toBe(400);
    expect((await post("ingest-secreto", a, "10.7.1.3")).status).toBe(200);
    const read = (await (await worker.fetch(req("/api/bot/paper-account", {}, "10.7.1.4"), env)).json()) as { account: { cash: number; trades: number } };
    expect(read.account).toMatchObject({ cash: 1012.5, trades: 3 });
  });

  it("zerar: só com ADMIN_TOKEN e só com PARAR TUDO; escrita velha depois do zerar é recusada", async () => {
    const reset = (token: string, body: unknown, ip: string) => worker.fetch(req("/api/bot/paper-account/reset", { method: "POST", headers: as(token), body: JSON.stringify(body) }, ip), env);
    const control = (c: unknown, ip: string) => worker.fetch(req("/api/bot/control", { method: "PUT", headers: as("admin-secreto"), body: JSON.stringify({ control: c }) }, ip), env);
    expect((await reset("ingest-secreto", { startBalance: 5000 }, "10.7.2.1")).status).toBe(401);
    // rodando: recusa
    await control({ halt: "none", disconnect: false, stopAll: false, mode: null }, "10.7.2.2");
    const running = await reset("admin-secreto", { startBalance: 5000 }, "10.7.2.3");
    expect(running.status).toBe(409);
    expect(((await running.json()) as { error: string }).error).toContain("PARAR TUDO");
    // parado: zera
    await control({ halt: "emergency", disconnect: true, stopAll: true, mode: null }, "10.7.2.4");
    expect((await reset("admin-secreto", { startBalance: 0 }, "10.7.2.5")).status).toBe(400);
    const ok = (await (await reset("admin-secreto", { startBalance: 5000 }, "10.7.2.6")).json()) as { account: { cash: number; startBalance: number; resetAt: number; trades: number } };
    expect(ok.account).toMatchObject({ cash: 5000, startBalance: 5000, trades: 0 });
    expect(ok.account.resetAt).toBeGreaterThan(0);
    // um robô que não viu o zerar tenta gravar a conta antiga → 409 com a conta nova
    const stale = await worker.fetch(
      req("/api/ingest/paper-account", { method: "POST", headers: as("ingest-secreto"), body: JSON.stringify({ account: { ...freshPaperAccount(1000, 5, null), cash: 1100 } }) }, "10.7.2.7"),
      env
    );
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { account: { cash: number } }).account.cash).toBe(5000);
    // religa pausado (deixa o estado limpo)
    await control({ halt: "pause", disconnect: false, stopAll: false, mode: null }, "10.7.2.8");
    await control({ halt: "none", disconnect: false, stopAll: false, mode: null }, "10.7.2.9");
  });
});
