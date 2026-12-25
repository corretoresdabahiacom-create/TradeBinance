import { describe, expect, it } from "vitest";
import worker from "../index";
import { validateSubscription } from "../lib/push-store";

const env = { INGEST_TOKEN: "ingest-secreto", ADMIN_TOKEN: "admin-secreto", READ_TOKEN: "leitura", VAPID_PUBLIC_KEY: "BPUB", ALLOW_MEMORY_STORE: "true" };
let n = 0;
const req = (path: string, init: RequestInit = {}, token = "leitura") =>
  new Request(`https://w.test${path}`, { ...init, headers: { "CF-Connecting-IP": `10.9.0.${++n}`, Authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "P", auth: "A" } };

describe("presença do aplicativo", () => {
  it("o painel avisa que está aberto e o robô lê a hora em /api/bot/control", async () => {
    const before = (await (await worker.fetch(req("/api/bot/control", {}, "ingest-secreto"), env)).json()) as { appSeenAt: number | null };
    expect(before.appSeenAt).toBeNull();
    expect((await worker.fetch(req("/api/bot/presence", { method: "POST" }), env)).status).toBe(200);
    const after = (await (await worker.fetch(req("/api/bot/control", {}, "ingest-secreto"), env)).json()) as { appSeenAt: number };
    expect(Date.now() - after.appSeenAt).toBeLessThan(5000);
  });
  it("sem a senha de leitura a presença é recusada", async () => {
    expect((await worker.fetch(req("/api/bot/presence", { method: "POST" }, "errada"), env)).status).toBe(401);
  });
});

describe("inscrições de notificação", () => {
  it("validador exige https e chaves", () => {
    expect(validateSubscription(sub).ok).toBe(true);
    expect(validateSubscription({ ...sub, endpoint: "http://x" }).ok).toBe(false);
    expect(validateSubscription({ endpoint: sub.endpoint, keys: {} }).ok).toBe(false);
    expect(validateSubscription(null).ok).toBe(false);
  });
  it("só o ADMIN_TOKEN inscreve; o connector lista e remove expiradas", async () => {
    const body = JSON.stringify({ subscription: sub });
    expect((await worker.fetch(req("/api/push/subscribe", { method: "POST", body }, "leitura"), env)).status).toBe(401);
    expect((await worker.fetch(req("/api/push/subscribe", { method: "POST", body }, "admin-secreto"), env)).status).toBe(200);
    const list = (await (await worker.fetch(req("/api/ingest/push-subscriptions", {}, "ingest-secreto"), env)).json()) as { subscriptions: unknown[] };
    expect(list.subscriptions).toHaveLength(1);
    expect((await worker.fetch(req("/api/ingest/push-subscriptions", {}, "leitura"), env)).status).toBe(401); // leitura não lista as chaves
    await worker.fetch(req("/api/ingest/push-gone", { method: "POST", body: JSON.stringify({ endpoints: [sub.endpoint] }) }, "ingest-secreto"), env);
    const after = (await (await worker.fetch(req("/api/ingest/push-subscriptions", {}, "ingest-secreto"), env)).json()) as { subscriptions: unknown[] };
    expect(after.subscriptions).toHaveLength(0);
  });
  it("config entrega a chave pública para quem pode ler", async () => {
    const c = (await (await worker.fetch(req("/api/push/config"), env)).json()) as { publicKey: string };
    expect(c.publicKey).toBe("BPUB");
  });
});
