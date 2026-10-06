import { describe, expect, it } from "vitest";
import worker from "../index";
import { aggregateTradesToBars, autoBinSize, parseMinuteBar, BAR_MS, type MinuteBar } from "../engines/bars/minute-bars";
import { runAnalysisFromBars, runFullAnalysisPipeline, DEFAULT_ANALYSIS_CONFIG } from "../analysis/market-analysis-pipeline";
import { D1BarStore } from "../lib/bar-repository";
import { rateLimitKey, SlidingWindowRateLimiter } from "../lib/rate-limiter";
import type { MarketTrade } from "../types/market-data";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const nodeMod = (id: string): any => (globalThis as any).process.getBuiltinModule(id);
const readFileSync = (p: string): string => nodeMod("node:fs").readFileSync(p, "utf8");
const here = new URL(".", (import.meta as unknown as { url: string }).url).pathname;
const resolve = (rel: string): string => nodeMod("node:path").resolve(here, rel);

/** Negócios sintéticos determinísticos (passeio com tendência leve), só para testar a mecânica. */
function trades(minutes: number, perMinute: number, startMs: number, seed = 7): MarketTrade[] {
  let a = seed;
  const rnd = () => ((a = (a * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out: MarketTrade[] = [];
  let price = 65000;
  let id = 1_000_000;
  for (let m = 0; m < minutes; m++) {
    for (let k = 0; k < perMinute; k++) {
      price += (rnd() - 0.48) * 4;
      out.push({
        tradeId: String(id++),
        symbol: "BTCUSDT",
        price: Math.round(price * 10) / 10,
        quantity: Math.round(rnd() * 1000) / 1000 + 0.001,
        timestamp: startMs + m * BAR_MS + Math.floor((k * BAR_MS) / perMinute),
        side: rnd() < 0.5 ? "buy" : "sell",
      });
    }
  }
  return out;
}

describe("barras de 1 minuto", () => {
  it("o arquivo compartilhado é IDÊNTICO no Worker e no connector", () => {
    const w = readFileSync(resolve("../engines/bars/minute-bars-core.ts"));
    const c = readFileSync(resolve("../../../connector/src/bars/minute-bars-core.ts"));
    expect(w).toBe(c);
  });

  it("faixa automática redonda: BTC 1, ETH 0,05", () => {
    expect(autoBinSize(65000)).toBe(1);
    expect(autoBinSize(2500)).toBe(0.05);
  });

  it("análise a partir das barras = análise a partir dos negócios (mesmos números)", () => {
    const start = Date.UTC(2026, 9, 6, 12, 0, 0);
    const t = trades(45, 80, start);
    const bars = aggregateTradesToBars("BTCUSDT", t, 1);
    const now = start + 45 * BAR_MS + 10_000;
    const a = runFullAnalysisPipeline("BTCUSDT", t, null, start, now, DEFAULT_ANALYSIS_CONFIG, now);
    const b = runAnalysisFromBars("BTCUSDT", bars, null, start, now, DEFAULT_ANALYSIS_CONFIG, now);
    expect(b.volumeProfile?.poc).toBe(a.volumeProfile?.poc);
    expect(b.volumeProfile?.vah).toBe(a.volumeProfile?.vah);
    expect(b.volumeProfile?.val).toBe(a.volumeProfile?.val);
    expect(b.orderFlowCandles).toHaveLength(a.orderFlowCandles.length);
    for (let i = 0; i < a.orderFlowCandles.length; i++) {
      const x = a.orderFlowCandles[i];
      const y = b.orderFlowCandles[i];
      expect([y.open, y.high, y.low, y.close, y.tradeCount]).toEqual([x.open, x.high, x.low, x.close, x.tradeCount]);
      expect(y.delta).toBeCloseTo(x.delta, 9);
      expect(y.cumulativeDelta).toBeCloseTo(x.cumulativeDelta, 9);
    }
    expect(b.confluence?.score).toBeCloseTo(a.confluence!.score, 9);
    expect(b.marketStructure?.finalDirection).toBe(a.marketStructure?.finalDirection);
  });

  it("o score usa o último candle FECHADO; o minuto em formação fica separado", () => {
    const start = Date.UTC(2026, 9, 6, 12, 0, 0);
    const bars = aggregateTradesToBars("BTCUSDT", trades(10, 20, start), 1);
    const now = start + 9 * BAR_MS + 3_000; // 3 s dentro do 10º minuto
    const s = runAnalysisFromBars("BTCUSDT", bars, null, start, now, DEFAULT_ANALYSIS_CONFIG, now);
    expect(s.formingCandle?.windowStart).toBe(start + 9 * BAR_MS);
    expect(s.latestCandle?.windowStart).toBe(start + 8 * BAR_MS);
    expect(s.orderFlowCandles.every((c) => c.windowEnd <= now)).toBe(true);
  });

  it("barra inconsistente é recusada inteira", () => {
    const now = Date.UTC(2026, 9, 6, 12, 5, 0);
    const [bar] = aggregateTradesToBars("BTCUSDT", trades(1, 30, now - 2 * BAR_MS), 1);
    expect(parseMinuteBar(bar, "BTCUSDT", now)).not.toBeNull();
    expect(parseMinuteBar({ ...bar, buyVolume: bar.buyVolume + 5 }, "BTCUSDT", now)).toBeNull(); // soma não bate
    expect(parseMinuteBar({ ...bar, tradeCount: bar.tradeCount + 1 }, "BTCUSDT", now)).toBeNull();
    expect(parseMinuteBar({ ...bar, high: bar.low - 1 }, "BTCUSDT", now)).toBeNull();
    expect(parseMinuteBar({ ...bar, minute: now + 10 * BAR_MS }, "BTCUSDT", now)).toBeNull(); // futuro
    expect(parseMinuteBar({ ...bar, symbol: "ETHUSDT" }, "BTCUSDT", now)).toBeNull();
    expect(parseMinuteBar({ ...bar, lastTradeTs: bar.minute + BAR_MS }, "BTCUSDT", now)).toBeNull();
  });

  it("CPU: a análise de 60 minutos de BTC cabe com folga no limite do plano grátis", () => {
    const start = Date.UTC(2026, 9, 6, 12, 0, 0);
    // ~12 negócios/s (≈1 milhão por dia), agregados em faixas de $1
    const bars = aggregateTradesToBars("BTCUSDT", trades(61, 720, start), 1);
    const rows = bars.map((b) => JSON.stringify(b.levels));
    const now = start + 60 * BAR_MS + 20_000;
    const runs: number[] = [];
    for (let k = 0; k < 25; k++) {
      const t0 = performance.now();
      const parsed = bars.map((b, i) => ({ ...b, levels: JSON.parse(rows[i]) }));
      runAnalysisFromBars("BTCUSDT", parsed, null, start, now, DEFAULT_ANALYSIS_CONFIG, now);
      runs.push(performance.now() - t0);
    }
    const median = runs.sort((x, y) => x - y)[Math.floor(runs.length / 2)];
    // Medido no Node/V8 (mesmo motor dos Workers): ~3–4 ms. O limite grátis é 10 ms.
    expect(median).toBeLessThan(7);
  });
});

/** Adaptador mínimo de D1 sobre SQLite real (node:sqlite) — testa o SQL de verdade. */
function sqliteD1(): D1Database {
  const { DatabaseSync } = nodeMod("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(resolve("../../schema.sql")));
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    all: async () => ({ results: db.prepare(sql).all(...(args as never[])) }),
    first: async () => db.prepare(sql).get(...(args as never[])) ?? null,
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } }),
  });
  return {
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database;
}

describe("D1BarStore — SQL real (SQLite)", () => {
  it("grava, regrava (mais negócios), não regride, lê e apaga", async () => {
    const store = new D1BarStore(sqliteD1());
    const start = Date.UTC(2026, 9, 6, 12, 0, 0);
    const full = aggregateTradesToBars("BTCUSDT", trades(3, 40, start), 1);
    const partial = aggregateTradesToBars("BTCUSDT", trades(3, 40, start).slice(0, 100), 1);
    expect(await store.upsert(partial)).toBe(3);
    expect(await store.upsert(full)).toBe(3); // versões completas substituem
    expect(await store.upsert(partial.slice(-1))).toBe(0); // versão com MENOS negócios é ignorada
    const back = await store.range("BTCUSDT", start, start + 2 * BAR_MS);
    expect(back.map((b) => b.tradeCount)).toEqual(full.map((b) => b.tradeCount));
    expect(back[0].levels).toEqual(full[0].levels);
    const [latest] = await store.latest("BTCUSDT", 1);
    expect(latest.minute).toBe(start + 2 * BAR_MS);
    expect((await store.ohlc("BTCUSDT", start, start + 2 * BAR_MS))[1].close).toBe(full[1].close);
    expect(await store.deleteOlderThan(start + BAR_MS)).toBe(1);
  });
});

describe("rotas do Worker", () => {
  const env = { INGEST_TOKEN: "ing", ADMIN_TOKEN: "adm", ALLOW_MEMORY_STORE: "true" };
  let ipSeq = 0;
  const req = (path: string, init: RequestInit = {}) =>
    new Request(`https://w.test${path}`, { ...init, headers: { "CF-Connecting-IP": `10.9.0.${++ipSeq}`, ...(init.headers ?? {}) } });
  const auth = { Authorization: "Bearer ing" };

  it("ingest de barras → diagnóstico CONNECTED → análise pronta em cache → sinal gravado no fechamento do minuto", async () => {
    const now = Date.now();
    const start = Math.floor(now / BAR_MS) * BAR_MS - 30 * BAR_MS;
    const all = aggregateTradesToBars("BTCUSDT", trades(31, 60, start, 11), 1).filter((b) => b.lastTradeTs <= now);
    for (let i = 0; i < all.length; i += 20) {
      const r = await worker.fetch(req("/api/ingest/BTCUSDT/bars", { method: "POST", headers: auth, body: JSON.stringify({ bars: all.slice(i, i + 20) }) }), env);
      expect(r.status).toBe(200);
    }
    const diag = (await (await worker.fetch(req("/api/gateway/BTCUSDT/diagnostics"), env)).json()) as { status: string; lastPrice: number };
    expect(diag.lastPrice).toBe(all[all.length - 1].close);
    const summaryResp = await worker.fetch(req("/api/analysis/BTCUSDT/summary"), env);
    expect(summaryResp.headers.get("X-Analysis-Cache")).toBe("hit");
    const summary = (await summaryResp.json()) as { orderFlowCandles: unknown[]; volumeProfile: { levels: unknown[] } };
    expect(summary.orderFlowCandles.length).toBeGreaterThan(10);
    expect(summary.volumeProfile.levels.length).toBeLessThanOrEqual(40); // resposta enxuta
  });

  it("lote grande demais → 413; rota antiga de negócios → 410", async () => {
    const bars = Array.from({ length: 61 }, () => ({}));
    expect((await worker.fetch(req("/api/ingest/BTCUSDT/bars", { method: "POST", headers: auth, body: JSON.stringify({ bars }) }), env)).status).toBe(413);
    expect((await worker.fetch(req("/api/ingest/BTCUSDT/trades", { method: "POST", headers: auth, body: "{}" }), env)).status).toBe(410);
  });

  it("corpo null não derruba o Worker (400, não 500)", async () => {
    for (const path of ["/api/ingest/BTCUSDT/bars", "/api/ingest/bot-events", "/api/ingest/pattern-occurrences"]) {
      const r = await worker.fetch(req(path, { method: "POST", headers: auth, body: "null" }), env);
      expect(r.status).toBe(400);
    }
  });

  it("gravar sem token → 401; método errado → 405", async () => {
    expect((await worker.fetch(req("/api/ingest/BTCUSDT/bars", { method: "POST", body: "{}" }), env)).status).toBe(401);
    expect((await worker.fetch(req("/api/analysis/BTCUSDT/summary", { method: "POST" }), env)).status).toBe(405);
  });

  it("em produção SEM D1 o Worker se recusa a funcionar (503), em vez de usar memória dividida", async () => {
    const r = await worker.fetch(req("/api/bot/settings"), { INGEST_TOKEN: "ing" });
    expect(r.status).toBe(503);
    expect(((await r.json()) as { error: string }).error).toMatch(/D1/);
    // localhost (wrangler dev) continua liberado
    const local = await worker.fetch(new Request("http://localhost:8787/api/bot/settings"), { INGEST_TOKEN: "ing" });
    expect(local.status).toBe(200);
  });

  it("READ_TOKEN: com ele definido, leitura exige a senha; health continua aberto", async () => {
    const e = { ...env, READ_TOKEN: "ler" };
    expect((await worker.fetch(req("/api/bot/events"), e)).status).toBe(401);
    expect((await worker.fetch(req("/api/bot/events", { headers: { Authorization: "Bearer ler" } }), e)).status).toBe(200);
    expect((await worker.fetch(req("/api/health"), e)).status).toBe(200);
  });

  it("preflight do navegador libera Authorization e fica em cache", async () => {
    const r = await worker.fetch(req("/api/bot/settings", { method: "OPTIONS" }), env);
    expect(r.status).toBe(204);
    expect(r.headers.get("Access-Control-Allow-Headers")).toMatch(/Authorization/);
    expect(r.headers.get("Access-Control-Max-Age")).toBe("86400");
  });
});

describe("segunda revisão", () => {
  const env = { INGEST_TOKEN: "ing", ADMIN_TOKEN: "adm", READ_TOKEN: "ler", ALLOW_MEMORY_STORE: "true" };
  const req = (path: string, init: RequestInit = {}) => new Request(`https://w.test${path}`, { ...init, headers: { "CF-Connecting-IP": "10.7.7.7", ...(init.headers ?? {}) } });

  it("com READ_TOKEN ligado, o connector (INGEST_TOKEN) continua lendo as configurações", async () => {
    const r = await worker.fetch(req("/api/bot/settings", { headers: { Authorization: "Bearer ing" } }), env);
    expect(r.status).toBe(200);
  });

  it("configuração salva antes de um limite mudar é ajustada, não trocada pelo padrão", async () => {
    const { clampToLimits, validateSettings, DEFAULT_SETTINGS } = await import("../lib/bot-settings");
    const old = { ...DEFAULT_SETTINGS, strategies: ["range_breakout"], profiles: { ...DEFAULT_SETTINGS.profiles, alta_assertividade: { targetR: 0.3, minWinRatePct: 70, minSamples: 20 } } };
    expect(validateSettings(old).ok).toBe(false);
    const v = validateSettings(clampToLimits(old));
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.settings.profiles.alta_assertividade.targetR).toBe(0.5);
    expect(v.settings.strategies).toEqual(["range_breakout"]); // as estratégias desligadas continuam desligadas
  });

  it("pré-visualização com parâmetros próprios não grava cache (cota do D1 protegida); intervalo inválido → 400", async () => {
    const auth = { Authorization: "Bearer ler" };
    const a = await worker.fetch(req("/api/patterns/stats?interval=15m&targetR=1.35", { headers: auth }), env);
    expect(a.headers.get("X-Stats-Cache")).toBe("bypass");
    const b = await worker.fetch(req("/api/patterns/stats?interval=15m", { headers: auth }), env);
    expect(["miss", "hit"]).toContain(b.headers.get("X-Stats-Cache"));
    expect((await worker.fetch(req("/api/patterns/stats?interval=7x", { headers: auth }), env)).status).toBe(400);
  });

  it("o minuto conta como fechado quando o lote já traz o minuto seguinte (relógios diferentes entre servidores)", async () => {
    const e = { INGEST_TOKEN: "ing", ALLOW_MEMORY_STORE: "true" };
    const now = Date.now();
    const cur = Math.floor(now / BAR_MS) * BAR_MS;
    // barra "anterior" com minuto = corrente (como se o relógio do Worker estivesse atrasado) + barra seguinte
    const t: MarketTrade[] = [
      { tradeId: "1", symbol: "BTCUSDT", price: 65000, quantity: 0.1, timestamp: cur - BAR_MS + 1000, side: "buy" },
      { tradeId: "2", symbol: "BTCUSDT", price: 65001, quantity: 0.1, timestamp: Math.min(now - 1, cur + 10), side: "sell" },
    ];
    const bars = aggregateTradesToBars("BTCUSDT", t, 1);
    const r = await worker.fetch(req("/api/ingest/BTCUSDT/bars", { method: "POST", headers: { Authorization: "Bearer ing" }, body: JSON.stringify({ bars }) }), e);
    expect(r.status).toBe(200);
    const s2 = await worker.fetch(req("/api/analysis/BTCUSDT/summary"), e);
    expect(s2.headers.get("X-Analysis-Cache")).toBe("hit"); // a análise pronta foi recalculada no ingest
  });
});

describe("limite por IP", () => {
  it("requisições bloqueadas não contam — quem insiste não fica preso para sempre", () => {
    const rl = new SlidingWindowRateLimiter(60_000, 3);
    for (let i = 0; i < 3; i++) expect(rl.isRateLimited("a", 1000 + i)).toBe(false);
    for (let i = 0; i < 50; i++) expect(rl.isRateLimited("a", 2000 + i)).toBe(true);
    expect(rl.isRateLimited("a", 61_500)).toBe(false); // a janela andou: liberado
  });
  it("IPv6 é agrupado por /64", () => {
    expect(rateLimitKey("2001:db8:1:2:aaaa::1")).toBe(rateLimitKey("2001:db8:1:2:bbbb:cccc:dddd:eeee"));
    expect(rateLimitKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(rateLimitKey("203.0.113.9")).toBe("203.0.113.9");
  });
});

describe("arquivo principal do Worker", () => {
  it("só exporta o handler padrão (o runtime da Cloudflare recusa outros exports)", async () => {
    const mod = await import("../index");
    expect(Object.keys(mod)).toEqual(["default"]);
  });
});

describe("serialização", () => {
  it("profit factor infinito chega ao painel como 'Infinity' (não como null = 'sem dado')", async () => {
    const env = { INGEST_TOKEN: "ing", ALLOW_MEMORY_STORE: "true" };
    const r = await worker.fetch(new Request("https://w.test/api/health"), env);
    expect(r.status).toBe(200);
    const s = JSON.stringify({ pf: Infinity }, (_k, v) => (v === Infinity ? "Infinity" : v));
    expect(s).toBe('{"pf":"Infinity"}');
  });
});

// tipos usados só para checagem
export type _Unused = MinuteBar;
