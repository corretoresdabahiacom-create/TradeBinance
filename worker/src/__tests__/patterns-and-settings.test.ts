import { describe, expect, it } from "vitest";
import worker from "../index";
import { DEFAULT_SETTINGS, validateSettings } from "../lib/bot-settings";
import {
  D1PatternStore,
  evaluateGroup,
  InMemoryPatternStore,
  netROf,
  parseOccurrence,
  wilsonLower,
  type OccurrenceRow,
} from "../lib/pattern-repository";

// Módulos do Node acessados em tempo de execução (o tsconfig do Worker só conhece os tipos da Cloudflare).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const nodeMod = (id: string): any => (globalThis as any).process.getBuiltinModule(id);
const readFileSync = (p: string, enc: string): string => nodeMod("node:fs").readFileSync(p, enc);
const here = new URL(".", (import.meta as unknown as { url: string }).url).pathname;
const resolve = (_base: string, rel: string): string => nodeMod("node:path").resolve(here, rel);
const __dirname = here;

const row = (i: number, over: Partial<OccurrenceRow> = {}): OccurrenceRow => ({
  symbol: "BTCUSDT",
  interval: "15m",
  source: "candle",
  pattern: "hammer",
  direction: "LONG",
  signalTime: Date.now() - (1000 - i) * 900_000,
  trend: "alta",
  rsi: "neutro",
  volatility: "normal",
  volume: "alto",
  rangepos: "meio",
  funding: "normal",
  riskPct: 1,
  mfeR: i % 4 === 0 ? 0.3 : 1.6, // 75% chegam a 1,6R antes do stop
  stopped: i % 4 === 0,
  stopR: -1,
  endR: 0.2,
  holdCandles: 10,
  ...over,
});

describe("validador de configurações — Worker e connector são idênticos", () => {
  it("as duas cópias têm o mesmo código (fora o cabeçalho e o import)", () => {
    const body = (p: string) => {
      const t = readFileSync(p, "utf8");
      const start = t.indexOf("export type ProfileId");
      const end = t.indexOf("// ── Armazenamento");
      return t.slice(start, end === -1 ? undefined : end).trim();
    };
    const w = body(resolve(__dirname, "../lib/bot-settings.ts"));
    const c = body(resolve(__dirname, "../../../connector/src/patterns/settings.ts"));
    expect(w).toBe(c);
  });
  it("aceita o padrão e recusa fora dos limites", () => {
    expect(validateSettings(DEFAULT_SETTINGS).ok).toBe(true);
    expect(validateSettings({ ...DEFAULT_SETTINGS, profiles: { ...DEFAULT_SETTINGS.profiles, equilibrado: { targetR: 9, minWinRatePct: 70, minSamples: 20 } } }).ok).toBe(false);
  });
});

describe("controle de emergência — cópias do validador", () => {
  it("as duas cópias do validador são idênticas", () => {
    const body = (p: string) => {
      const t = readFileSync(p, "utf8");
      const start = t.indexOf("export type HaltMode");
      const end = t.indexOf("export interface ControlStore");
      const stop = end === -1 ? t.indexOf("export class ControlSource") : end;
      return t.slice(start, stop).trim();
    };
    expect(body(resolve(__dirname, "../lib/bot-control.ts"))).toBe(body(resolve(__dirname, "../../../connector/src/bot/control.ts")));
  });
});

describe("ocorrências de padrão — validação e cálculo", () => {
  it("recusa linha malformada (nunca grava lixo)", () => {
    expect(parseOccurrence(row(1))).not.toBeNull();
    expect(parseOccurrence({ ...row(1), pattern: "DROP TABLE" })).toBeNull();
    expect(parseOccurrence({ ...row(1), trend: "alta; --" })).toBeNull();
    expect(parseOccurrence({ ...row(1), riskPct: 0 })).toBeNull();
  });
  it("o mesmo histórico responde a qualquer alvo", () => {
    const r = row(1); // mfe 1,6R, sem stop
    expect(netROf(r, 1).win).toBe(true);
    expect(netROf(r, 2)).toEqual({ win: false, netR: 0.2 - 0.14 });
    expect(netROf(row(0), 1).netR).toBeCloseTo(-1 - 0.14 - 0.05, 10);
  });
  it("Wilson igual ao do connector (95%)", () => {
    expect(wilsonLower(7, 10)).toBeCloseTo(0.4417, 3);
    expect(wilsonLower(7, 10, 1.2816)).toBeCloseTo(0.4973, 3);
  });
  it("alvo atingido com prejuízo (stop curto demais) NÃO conta como acerto", () => {
    // stop a 0,2% do preço: custo 0,14/0,2 = 0,7R; alvo 0,5R − 0,7R = −0,2R
    const r = netROf(row(1, { riskPct: 0.2 }), 0.5);
    expect(r.win).toBe(false);
    expect(r.netR).toBeCloseTo(-0.2, 10);
  });
});

/** Adaptador mínimo de D1 sobre SQLite real (node:sqlite) — testa o SQL de verdade. */
async function sqliteD1() {
  const { DatabaseSync } = nodeMod("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(resolve(__dirname, "../../schema.sql"), "utf8"));
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    all: async () => ({ results: db.prepare(sql).all(...(args as never[])) }),
    first: async () => db.prepare(sql).get(...(args as never[])) ?? null,
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } }),
  });
  return {
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run())),
  } as unknown as D1Database;
}

describe("D1PatternStore — SQL real (SQLite) = cálculo em memória", () => {
  it("agrega por assinatura igual ao fallback e ignora reenvio", async () => {
    const d1 = new D1PatternStore(await sqliteD1());
    const mem = new InMemoryPatternStore();
    const rows = [
      ...Array.from({ length: 40 }, (_, i) => row(i)),
      ...Array.from({ length: 12 }, (_, i) => row(100 + i, { trend: "baixa", mfeR: 0.1, stopped: true })),
      ...Array.from({ length: 8 }, (_, i) => row(200 + i, { source: "strategy", pattern: "strategy:range_breakout" })),
    ];
    expect(await d1.insertBatch(rows)).toBe(60);
    expect(await d1.insertBatch(rows.slice(0, 10))).toBe(0); // repetidas: ignoradas
    await mem.insertBatch(rows);

    const q = { symbol: "BTCUSDT", interval: "15m", targetR: 1, indicators: ["trend" as const], sinceMs: 0, includeStrategies: false };
    const a = (await d1.groupStats(q)).sort((x, y) => x.n - y.n);
    const b = (await mem.groupStats(q)).sort((x, y) => x.n - y.n);
    expect(a).toHaveLength(2);
    for (let i = 0; i < a.length; i++) {
      expect(a[i].n).toBe(b[i].n);
      expect(a[i].wins).toBe(b[i].wins);
      expect(a[i].sumWinR).toBeCloseTo(b[i].sumWinR, 9);
      expect(a[i].sumNonWinR).toBeCloseTo(b[i].sumNonWinR, 9);
      expect(a[i].buckets).toEqual(b[i].buckets);
    }
    const alta = evaluateGroup(a.find((g) => g.buckets.trend === "alta")!, DEFAULT_SETTINGS.profiles.equilibrado);
    expect(alta.n).toBe(40);
    expect(alta.winRatePct).toBe(75);
    expect(alta.pass).toBe(true);
    const baixa = evaluateGroup(a.find((g) => g.buckets.trend === "baixa")!, DEFAULT_SETTINGS.profiles.equilibrado);
    expect(baixa.pass).toBe(false);
    await d1.deleteOlderThan(Date.now() + 1);
    expect(await d1.groupStats(q)).toHaveLength(0); // retenção apaga
  });
});

describe("rotas de padrões e configurações", () => {
  const env = { INGEST_TOKEN: "ingest-secreto", ADMIN_TOKEN: "admin-secreto", ALLOW_MEMORY_STORE: "true" };
  const req = (path: string, init: RequestInit = {}, ip = "10.1.0.1") =>
    new Request(`https://w.test${path}`, { ...init, headers: { "CF-Connecting-IP": ip, ...(init.headers ?? {}) } });

  it("salva ocorrências (com token) e devolve a estatística com n", async () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(i, { symbol: "ETHUSDT" }));
    const post = await worker.fetch(
      req("/api/ingest/pattern-occurrences", {
        method: "POST",
        headers: { Authorization: "Bearer ingest-secreto" },
        body: JSON.stringify({ occurrences: rows }),
      }),
      env
    );
    expect(await post.json()).toMatchObject({ received: 40, inserted: 40 });
    const get = await worker.fetch(req("/api/patterns/stats?symbol=ETHUSDT&interval=15m&indicators=trend"), env);
    const body = (await get.json()) as { signatures: Array<{ n: number; winRatePct: number; pass: boolean }>; totalOccurrences: number };
    expect(body.totalOccurrences).toBe(40);
    expect(body.signatures[0]).toMatchObject({ n: 40, winRatePct: 75, pass: true });
  });

  it("ingest de padrões sem token é recusado", async () => {
    const r = await worker.fetch(
      req("/api/ingest/pattern-occurrences", { method: "POST", body: JSON.stringify({ occurrences: [row(1)] }) }, "10.1.0.2"),
      env
    );
    expect(r.status).toBe(401);
  });

  it("editar configurações exige ADMIN_TOKEN; o token do connector NÃO serve", async () => {
    const body = JSON.stringify({ settings: { ...DEFAULT_SETTINGS, patternMemory: { ...DEFAULT_SETTINGS.patternMemory, trade: true } } });
    const asIngest = await worker.fetch(req("/api/bot/settings", { method: "PUT", headers: { Authorization: "Bearer ingest-secreto" }, body }, "10.1.0.3"), env);
    expect(asIngest.status).toBe(401);
    const ok = await worker.fetch(req("/api/bot/settings", { method: "PUT", headers: { Authorization: "Bearer admin-secreto" }, body }, "10.1.0.3"), env);
    expect(ok.status).toBe(200);
    const read = (await (await worker.fetch(req("/api/bot/settings", {}, "10.1.0.3"), env)).json()) as {
      settings: typeof DEFAULT_SETTINGS;
      editable: boolean;
    };
    expect(read.settings.patternMemory.trade).toBe(true);
    expect(read.editable).toBe(true);
  });

  it("configuração inválida é recusada com a lista de erros", async () => {
    const bad = { ...DEFAULT_SETTINGS, patternMemory: { ...DEFAULT_SETTINGS.patternMemory, indicators: ["inventado"] } };
    const r = await worker.fetch(
      req("/api/bot/settings", { method: "PUT", headers: { Authorization: "Bearer admin-secreto" }, body: JSON.stringify({ settings: bad }) }, "10.1.0.4"),
      env
    );
    expect(r.status).toBe(400);
    expect(((await r.json()) as { errors: string[] }).errors.length).toBeGreaterThan(0);
  });

  it("sem ADMIN_TOKEN (ou igual ao INGEST_TOKEN) a edição fica desligada", async () => {
    const r = await worker.fetch(
      req("/api/bot/settings", { method: "PUT", headers: { Authorization: "Bearer x" }, body: "{}" }, "10.1.0.5"),
      { INGEST_TOKEN: "x", ADMIN_TOKEN: "x", ALLOW_MEMORY_STORE: "true" }
    );
    expect(r.status).toBe(503);
  });

  describe("controle de emergência (rotas)", () => {
    const put = (control: unknown, token = "admin-secreto", ip = "10.2.0.1") =>
      worker.fetch(req("/api/bot/control", { method: "PUT", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ control }) }, ip), env);

    it("só o ADMIN_TOKEN muda o controle; o do connector não serve", async () => {
      expect((await put({ halt: "emergency", disconnect: false }, "ingest-secreto")).status).toBe(401);
      expect((await put({ halt: "emergency", disconnect: false })).status).toBe(200);
      const read = (await (await worker.fetch(req("/api/bot/control", {}, "10.2.0.2"), env)).json()) as { control: { halt: string }; updatedAt: number };
      expect(read.control.halt).toBe("emergency");
      expect(read.updatedAt).toBeGreaterThan(0);
    });

    it("desconectar implica emergência e valores inválidos são recusados", async () => {
      const r = (await (await put({ halt: "none", disconnect: true }, "admin-secreto", "10.2.0.3")).json()) as { control: { halt: string; disconnect: boolean } };
      expect(r.control).toEqual({ halt: "emergency", disconnect: true });
      expect((await put({ halt: "talvez", disconnect: false }, "admin-secreto", "10.2.0.4")).status).toBe(400);
      expect((await put({ halt: "none" }, "admin-secreto", "10.2.0.5")).status).toBe(400);
      await put({ halt: "none", disconnect: false }, "admin-secreto", "10.2.0.6"); // deixa liberado
    });
  });
});
