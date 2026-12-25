// @ts-nocheck — usa node:sqlite (só existe no Node dos testes, não no Worker).
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import worker from "../index";
import { validateSubscription } from "../lib/push-store";
import { D1ManualOrderStore } from "../lib/manual-orders";
import { AUTH_FAIL_WINDOW_MS, corsHeaders, D1AuditStore, D1AuthGuard, InMemoryAuditStore, InMemoryAuthGuard, lockMsFor, originAllowed, anonymousKey } from "../lib/security";

const env = { INGEST_TOKEN: "ing-secreto", ADMIN_TOKEN: "adm-secreto", ALLOW_MEMORY_STORE: "true" };
let n = 0;
const req = (path: string, init: RequestInit = {}, ip = `10.50.0.${++n}`) =>
  new Request(`https://w.example${path}`, { ...init, headers: { "CF-Connecting-IP": ip, "Content-Type": "application/json", ...(init.headers as Record<string, string> | undefined) } });
let guess = 0; // cada tentativa é uma senha diferente: repetir a mesma não conta como palpite novo
const bad = (ip: string) => worker.fetch(req("/api/bot/control", { method: "PUT", headers: { Authorization: `Bearer errada-${++guess}` }, body: "{}" }, ip), env);

describe("cabeçalhos de segurança", () => {
  it("toda resposta da API leva nosniff, no-store, frame-ancestors none e HSTS", async () => {
    for (const r of [await worker.fetch(req("/api/health"), env), await worker.fetch(req("/api/nada"), env)]) {
      expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(r.headers.get("Cache-Control")).toBe("no-store");
      expect(r.headers.get("X-Frame-Options")).toBe("DENY");
      expect(r.headers.get("Content-Security-Policy")).toMatch(/frame-ancestors 'none'/);
      expect(r.headers.get("Strict-Transport-Security")).toMatch(/max-age=/);
      expect(r.headers.get("Referrer-Policy")).toBe("no-referrer");
    }
  });
  it("/api/health anônimo não revela configuração; com senha válida revela", async () => {
    const anon = (await (await worker.fetch(req("/api/health"), env)).json()) as Record<string, unknown>;
    expect(anon.adminConfigured).toBeUndefined();
    expect(anon.readProtected).toBeUndefined();
    const own = (await (await worker.fetch(req("/api/health", { headers: { Authorization: "Bearer adm-secreto" } }), env)).json()) as Record<string, unknown>;
    expect(own.adminConfigured).toBe(true);
  });
  it("o 404 não lista as rotas", async () => {
    const body = (await (await worker.fetch(req("/api/xyz"), env)).json()) as Record<string, unknown>;
    expect(body.routes).toBeUndefined();
  });
});

describe("CORS por lista de origens", () => {
  it("aceita o painel, as prévias e o computador local; recusa outros sites", () => {
    expect(originAllowed("https://painel-sinais-ba.pages.dev")).toBe(true);
    expect(originAllowed("https://abc123.painel-sinais-ba.pages.dev")).toBe(true);
    expect(originAllowed("https://painel-sinais-ba.pages.dev.evil.example")).toBe(false);
    expect(originAllowed("https://tradebinance.pages.dev")).toBe(true);
    expect(originAllowed("https://abc123.tradebinance.pages.dev")).toBe(true);
    expect(originAllowed("http://localhost:5173")).toBe(true);
    expect(originAllowed("https://evil.example")).toBe(false);
    expect(originAllowed("https://tradebinance.pages.dev.evil.example")).toBe(false);
    expect(originAllowed("https://xtradebinance.pages.dev")).toBe(false);
    expect(originAllowed(null)).toBe(false);
  });
  it("ALLOWED_ORIGINS acrescenta sites (inclusive com curinga de subdomínio)", () => {
    expect(originAllowed("https://painel.meusite.com", "https://painel.meusite.com")).toBe(true);
    expect(originAllowed("https://a.meusite.com", "https://*.meusite.com")).toBe(true);
    expect(originAllowed("https://meusite.com.evil.io", "https://*.meusite.com")).toBe(false);
    expect(originAllowed("https://qualquer.com", "*")).toBe(true);
  });
  it("só devolve Allow-Origin para origem permitida", async () => {
    expect(corsHeaders("https://evil.example")["Access-Control-Allow-Origin"]).toBeUndefined();
    const ok = await worker.fetch(req("/api/health", { headers: { Origin: "https://tradebinance.pages.dev" } }), env);
    expect(ok.headers.get("Access-Control-Allow-Origin")).toBe("https://tradebinance.pages.dev");
    const no = await worker.fetch(req("/api/health", { headers: { Origin: "https://evil.example" } }), env);
    expect(no.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});

describe("bloqueio progressivo de senha errada", () => {
  it("escala o tempo e tem teto de 1 hora", () => {
    expect([1, 4, 5, 8, 12, 20, 500].map(lockMsFor)).toEqual([0, 0, 60_000, 300_000, 1_800_000, 3_600_000, 3_600_000]);
  });
  it("depois de 5 erros recusa até a senha CERTA (429) e não afeta outro cliente", async () => {
    const ip = "10.99.1.1";
    for (let i = 0; i < 5; i++) expect((await bad(ip)).status).toBe(401);
    const certa = await worker.fetch(req("/api/admin/check", { method: "POST", headers: { Authorization: "Bearer adm-secreto" }, body: "{}" }, ip), env);
    expect(certa.status).toBe(429);
    expect(Number(certa.headers.get("Retry-After"))).toBeGreaterThan(0);
    const outro = await worker.fetch(req("/api/admin/check", { method: "POST", headers: { Authorization: "Bearer adm-secreto" }, body: "{}" }, "10.99.1.2"), env);
    expect(outro.status).toBe(200);
  });
  it("requisição SEM senha nunca conta como tentativa", async () => {
    const ip = "10.99.2.1";
    for (let i = 0; i < 8; i++) await worker.fetch(req("/api/ingest/BTCUSDT/bars", { method: "POST", body: "{}" }, ip), env);
    const r = await worker.fetch(req("/api/admin/check", { method: "POST", headers: { Authorization: "Bearer adm-secreto" }, body: "{}" }, ip), env);
    expect(r.status).toBe(200);
  });
  it("a senha certa conferida em /admin/check zera o contador", async () => {
    const ip = "10.99.3.1";
    for (let i = 0; i < 3; i++) await bad(ip);
    await worker.fetch(req("/api/admin/check", { method: "POST", headers: { Authorization: "Bearer adm-secreto" }, body: "{}" }, ip), env);
    for (let i = 0; i < 4; i++) expect((await bad(ip)).status).toBe(401); // sem o zerar, a 2ª já bloquearia
  });
  it("memória: janela de 1 h zera o contador", async () => {
    const g = new InMemoryAuthGuard();
    for (let i = 0; i < 4; i++) await g.registerFailure("k", 1000);
    const r = await g.registerFailure("k", 1000 + AUTH_FAIL_WINDOW_MS + 1);
    expect(r.fails).toBe(1);
  });
});

describe("trilha de auditoria", () => {
  it("registra escritas de admin, falhas e bloqueio — sem senha e sem IP", async () => {
    const ip = "10.99.4.1";
    const put = await worker.fetch(req("/api/bot/control", { method: "PUT", headers: { Authorization: "Bearer adm-secreto" }, body: JSON.stringify({ control: { halt: "pause", stopAll: false, disconnect: false } }) }, ip), env);
    for (let i = 0; i < 5; i++) await bad(ip);
    const aud = (await (await worker.fetch(req("/api/admin/audit?limit=50", { headers: { Authorization: "Bearer adm-secreto" } }), env)).json()) as { entries: { action: string; outcome: string; ipHash: string; detail: string }[] };
    expect(put.status).toBeLessThan(500);
    const txt = JSON.stringify(aud);
    expect(aud.entries.some((e) => e.action === "auth.falha")).toBe(true);
    expect(aud.entries.some((e) => e.action === "auth.bloqueio")).toBe(true);
    expect(aud.entries.some((e) => e.action === "PUT /api/bot/control")).toBe(true);
    expect(txt).not.toContain("adm-secreto");
    expect(txt).not.toContain(ip);
    expect(txt).not.toContain("errada");
  });
  it("só o administrador lê a trilha", async () => {
    expect((await worker.fetch(req("/api/admin/audit"), env)).status).toBe(401);
    expect((await worker.fetch(req("/api/admin/audit", { headers: { Authorization: "Bearer ing-secreto" } }), env)).status).toBe(401);
  });
  it("a chave anônima não é o IP e depende do segredo", async () => {
    const a = await anonymousKey("s1", "1.2.3.4");
    expect(a).not.toContain("1.2.3.4");
    expect(a).toBe(await anonymousKey("s1", "1.2.3.4"));
    expect(a).not.toBe(await anonymousKey("s2", "1.2.3.4"));
  });
  it("memória: retenção apaga o antigo", async () => {
    const s = new InMemoryAuditStore();
    await s.add({ ts: 1, actor: "admin", action: "x", outcome: "ok", ipHash: null, detail: "a\nb" });
    await s.add({ ts: 100, actor: "admin", action: "y", outcome: "ok", ipHash: null, detail: null });
    await s.deleteOlderThan(50);
    const r = await s.recent(10);
    expect(r.map((x) => x.action)).toEqual(["y"]);
  });
});

describe("provedores de push", () => {
  const keys = { p256dh: "P", auth: "A" };
  it("aceita só provedores oficiais e recusa destinos arbitrários", () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x", "https://wns2-par02p.notify.windows.com/w/?token=x"]) {
      expect(validateSubscription({ endpoint: ok, keys }).ok).toBe(true);
    }
    for (const bad of ["https://evil.example/x", "https://fcm.googleapis.com.evil.example/x", "https://127.0.0.1/x", "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://169.254.169.254/latest"]) {
      expect(validateSubscription({ endpoint: bad, keys }).ok).toBe(false);
    }
  });
});

// SQL real: o D1 é SQLite, então rodamos as mesmas instruções num SQLite de verdade (node:sqlite).
describe("D1 (SQL executado num SQLite real)", () => {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (p: string) => { prepare(s: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): unknown; all(...a: unknown[]): unknown[] } } };
  const fakeD1 = () => {
    const db = new DatabaseSync(":memory:");
    const stmt = (sql: string, args: unknown[] = []) => ({
      bind: (...a: unknown[]) => stmt(sql, a),
      run: async () => ({ meta: { changes: Number((db.prepare(sql).run(...args) as { changes: number }).changes) } }),
      first: async () => (db.prepare(sql).get(...args) as unknown) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...args) }),
    });
    return { prepare: (sql: string) => stmt(sql) } as unknown as D1Database;
  };
  it("fila de ordens: o limite é conferido na própria gravação", async () => {
    const s = new D1ManualOrderStore(fakeD1());
    const o = { action: "open", symbol: "BTCUSDT", direction: "LONG", valueUsd: 100, interval: "15m", refPrice: null, maxSlippagePct: null, exitAt: null };
    const now = 1_000_000_000;
    const agora = await Promise.all(Array.from({ length: 10 }, () => s.add({ ...o, executeAt: null }, now)));
    expect(agora.filter(Boolean)).toHaveLength(3);
    const agendadas = await Promise.all(Array.from({ length: 70 }, () => s.add({ ...o, executeAt: now + 600_000 }, now)));
    expect(agendadas.filter(Boolean)).toHaveLength(57); // 60 no total, contando as 3 imediatas
    expect(await s.add({ ...o, executeAt: null }, now + 121_000)).not.toBeNull(); // as vencidas liberam a vaga
  });
  it("contador progressivo, bloqueio, zerar e limpeza", async () => {
    const g = new D1AuthGuard(fakeD1());
    const t = 1_000_000;
    for (let i = 1; i <= 4; i++) expect((await g.registerFailure("k", t)).lockedUntil).toBe(0);
    const f5 = await g.registerFailure("k", t);
    expect(f5).toMatchObject({ fails: 5, lockedUntil: t + 60_000, newlyLocked: true });
    expect(await g.lockedUntil("k", t + 1)).toBe(t + 60_000);
    expect(await g.lockedUntil("k", t + 60_001)).toBe(0);
    expect(await g.lockedUntil("outro", t)).toBe(0);
    await g.clear("k");
    expect(await g.lockedUntil("k", t)).toBe(0);
    await g.registerFailure("velho", 10);
    await g.deleteOlderThan(1000);
    expect((await g.registerFailure("velho", 20_000)).fails).toBe(1);
  });
  it("auditoria: grava, lista do mais novo e apaga o antigo", async () => {
    const a = new D1AuditStore(fakeD1());
    await a.add({ ts: 10, actor: "admin", action: "PUT /x", outcome: "ok", ipHash: "h", detail: "linha1\nlinha2" });
    await a.add({ ts: 20, actor: "anonimo", action: "auth.falha", outcome: "negado", ipHash: "h", detail: null });
    const r = await a.recent(10);
    expect(r.map((x) => x.action)).toEqual(["auth.falha", "PUT /x"]);
    expect(r[1].detail).toBe("linha1 linha2");
    await a.deleteOlderThan(15);
    expect((await a.recent(10)).length).toBe(1);
  });
});
