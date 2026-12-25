import { logger } from "./lib/logger";
import { rateLimitKey, SlidingWindowRateLimiter } from "./lib/rate-limiter";
import { D1BarStore, InMemoryBarStore, type BarStore } from "./lib/bar-repository";
import { D1CacheStore, InMemoryCacheStore, type CacheStore } from "./lib/cache-repository";
import { D1SignalLogStore, InMemorySignalLogStore, type SignalLogStore } from "./lib/signal-log-repository";
import { D1BotEventStore, InMemoryBotEventStore, parseBotEvent, type BotEventStore } from "./lib/bot-event-repository";
import {
  ALL_INDICATORS,
  D1SettingsStore,
  InMemorySettingsStore,
  PROFILE_IDS,
  SETTINGS_LIMITS,
  validateSettings,
  type IndicatorId,
  type ProfileId,
  type SettingsStore,
} from "./lib/bot-settings";
import { D1PushStore, InMemoryPushStore, validateSubscription, type PushStore } from "./lib/push-store";
import { D1ControlStore, InMemoryControlStore, validateControl, type ControlStore } from "./lib/bot-control";
import { D1ManualOrderStore, InMemoryManualOrderStore, MAX_SCHEDULED, validateNewOrder, validateResult, type ManualOrder, type ManualOrderStore } from "./lib/manual-orders";
import { D1AiWatchStore, InMemoryAiWatchStore, validateAiWatch, type AiWatchStore } from "./lib/ai-watch";
import { D1AutoEntryStore, InMemoryAutoEntryStore, validateAutoEntry, type AutoEntryStore } from "./lib/auto-entry";
import { D1AiSpendStore, InMemoryAiSpendStore, validateSpend, type AiSpendStore } from "./lib/ai-spend";
import { D1PaperAccountStore, InMemoryPaperAccountStore, freshPaperAccount, validatePaperAccount, type PaperAccountStore } from "./lib/paper-account";
import { D1BotStatusStore, InMemoryBotStatusStore, validateStatus, type BotStatusStore } from "./lib/bot-status";
import { D1PatternStore, evaluateGroup, InMemoryPatternStore, parseOccurrence, pooledRates, type PatternStore } from "./lib/pattern-repository";
import {
  anonymousKey,
  corsHeaders,
  originAllowed,
  D1AuditStore,
  D1AuthGuard,
  InMemoryAuditStore,
  InMemoryAuthGuard,
  withSecurityHeaders,
  type AuditOutcome,
  type AuditStore,
  type AuthGuardStore,
} from "./lib/security";
import { runAnalysisFromBars, DEFAULT_ANALYSIS_CONFIG, type FullAnalysisConfig, type MarketAnalysisSummary } from "./analysis/market-analysis-pipeline";
import { BAR_MS, candlesFromBars, parseMinuteBar, type MinuteBar } from "./engines/bars/minute-bars";
import { runBacktest, type BacktestSetup } from "./engines/backtesting/backtest-engine";
import type { OrderFlowCandle } from "./engines/order-flow/order-flow-engine";
import type { GatewayDiagnostics } from "./types/market-data";

/**
 * Worker do Robô Trader IA — 100% sem estado (sem Durable Objects, plano
 * grátis). Nunca fala com a Binance: o connector (processo Node.js no
 * Railway) agrega os negócios reais em barras de 1 minuto e as envia
 * para cá. Todo o resto (diagnóstico, análise, backtest, robô, padrões,
 * configurações) lê do D1.
 *
 * Orçamento do plano grátis (auditoria de out/2026):
 *  - CPU 10 ms por requisição: a análise é calculada UMA vez por minuto
 *    (quando a barra fecha) e guardada pronta; o painel só lê.
 *  - D1 100 mil linhas gravadas/dia: ~1 linha por minuto por símbolo.
 *  - 100 mil requisições/dia: o painel faz ~9 por minuto por aba.
 */
export interface Env {
  DB?: D1Database;
  /** Segredo compartilhado com o connector — obrigatório para gravar. */
  INGEST_TOKEN?: string;
  /** Senha para EDITAR as configurações do robô pelo aplicativo (diferente do INGEST_TOKEN). */
  ADMIN_TOKEN?: string;
  /**
   * Opcional: senha de LEITURA. Se definida, o painel só mostra posições,
   * resultados e sinais para quem a informar (o link do Worker deixa de ser
   * público). Recomendado em testnet/real.
   */
  READ_TOKEN?: string;
  /** Lista de símbolos aceitos (padrão: BTCUSDT). */
  ALLOWED_SYMBOLS?: string;
  /**
   * Sites (origens) que podem chamar a API pelo navegador, separados por vírgula. Já valem sempre:
   * https://tradebinance.pages.dev, as prévias *.tradebinance.pages.dev e o computador local. Só preencha se o
   * painel for publicado em outro endereço. "*" libera qualquer site (não recomendado).
   */
  ALLOWED_ORIGINS?: string;
  /** "true" permite rodar SEM D1 (memória) fora do localhost — só para testes. */
  ALLOW_MEMORY_STORE?: string;
  /** Chave PÚBLICA VAPID das notificações no celular/computador (a privada fica só no connector). */
  VAPID_PUBLIC_KEY?: string;
}

// IMPORTANTE: o arquivo principal do Worker só pode exportar o handler
// (export default). Qualquer outro export (constante, função) faz o
// runtime da Cloudflare recusar o Worker ao iniciar.
const WORKER_VERSION = "2026.12.25g";

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 120;
const rateLimiter = new SlidingWindowRateLimiter(RATE_LIMIT_WINDOW_MS, RATE_LIMIT_MAX_REQUESTS);

/** Janela da análise pronta (últimos 60 minutos fechados + o minuto corrente). */
const ANALYSIS_WINDOW_MINUTES = 60;
const ANALYSIS_CACHE_MAX_AGE_MS = 3 * 60_000;
const MAX_CUSTOM_ANALYSIS_HOURS = 6;
const MAX_BACKTEST_HOURS = 24 * 7;
const MAX_BARS_PER_INGEST = 60;
const MAX_BODY_BYTES = 2_000_000;
/** Barra mais nova que isto = connector vivo. */
const CONNECTED_MS = 45_000;
const STALE_MS = 5 * 60_000;
const PATTERN_STATS_CACHE_MS = 5 * 60_000;
/** Custo de ida e volta (taxa taker 0,05% × 2 + slippage 0,02% × 2) descontado no backtest dos sinais. */
const SIGNAL_BACKTEST_COST_PCT = 0.14;

const RETENTION = {
  barsMs: 8 * 86_400_000,
  signalsMs: 120 * 86_400_000,
  botEventsMs: 45 * 86_400_000,
  patternsMs: 400 * 86_400_000,
  cacheMs: 86_400_000,
  /** Trilha de auditoria: 13 meses no banco (exporte antes se precisar guardar mais). */
  auditMs: 400 * 86_400_000,
  /** Contadores de senha errada: só importam por algumas horas. */
  authFailuresMs: 24 * 3_600_000,
};

// ── Armazenamento ─────────────────────────────────────────────────────────

interface Stores {
  bars: BarStore;
  cache: CacheStore;
  signals: SignalLogStore;
  events: BotEventStore;
  patterns: PatternStore;
  settings: SettingsStore;
  control: ControlStore;
  push: PushStore;
  status: BotStatusStore;
  paper: PaperAccountStore;
  orders: ManualOrderStore;
  auto: AutoEntryStore;
  ai: AiWatchStore;
  spend: AiSpendStore;
  guard: AuthGuardStore;
  audit: AuditStore;
  persistent: boolean;
}

const memory: Stores = {
  bars: new InMemoryBarStore(),
  cache: new InMemoryCacheStore(),
  signals: new InMemorySignalLogStore(),
  events: new InMemoryBotEventStore(),
  patterns: new InMemoryPatternStore(),
  settings: new InMemorySettingsStore(),
  control: new InMemoryControlStore(),
  push: new InMemoryPushStore(),
  status: new InMemoryBotStatusStore(),
  paper: new InMemoryPaperAccountStore(),
  orders: new InMemoryManualOrderStore(),
  auto: new InMemoryAutoEntryStore(),
  ai: new InMemoryAiWatchStore(),
  spend: new InMemoryAiSpendStore(),
  guard: new InMemoryAuthGuard(),
  audit: new InMemoryAuditStore(),
  persistent: false,
};

function isLocal(url: URL): boolean {
  return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
}

/**
 * Sem D1 em produção o Worker RECUSA funcionar: cada instância teria a sua
 * própria memória (o connector gravaria numa, o painel leria outra) e o
 * robô poderia voltar às configurações padrão sem aviso.
 */
function getStores(env: Env, url: URL): Stores | null {
  if (env.DB) {
    const db = env.DB;
    return {
      bars: new D1BarStore(db),
      cache: new D1CacheStore(db),
      signals: new D1SignalLogStore(db),
      events: new D1BotEventStore(db),
      patterns: new D1PatternStore(db),
      settings: new D1SettingsStore(db),
      control: new D1ControlStore(db),
      push: new D1PushStore(db),
      status: new D1BotStatusStore(db),
      paper: new D1PaperAccountStore(db),
      orders: new D1ManualOrderStore(db),
      auto: new D1AutoEntryStore(db),
      ai: new D1AiWatchStore(db),
      spend: new D1AiSpendStore(db),
      guard: new D1AuthGuard(db),
      audit: new D1AuditStore(db),
      persistent: true,
    };
  }
  if (isLocal(url) || env.ALLOW_MEMORY_STORE === "true") return memory;
  return null;
}

// ── Autenticação ──────────────────────────────────────────────────────────

/** Comparação em tempo constante (não revela, pelo tempo de resposta, quantos caracteres batem). */
function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const bearer = (request: Request, token: string | undefined) =>
  Boolean(token) && timingSafeEqual(request.headers.get("Authorization") ?? "", `Bearer ${token}`);

function isIngest(request: Request, env: Env): boolean {
  return bearer(request, env.INGEST_TOKEN);
}

function adminEnabled(env: Env): boolean {
  return Boolean(env.ADMIN_TOKEN) && env.ADMIN_TOKEN !== env.INGEST_TOKEN;
}

function isAdmin(request: Request, env: Env): boolean {
  return adminEnabled(env) && bearer(request, env.ADMIN_TOKEN);
}

/** Leitura: livre, a menos que READ_TOKEN esteja definido (aí exige ele ou o ADMIN_TOKEN). */
function canRead(request: Request, env: Env): boolean {
  if (!env.READ_TOKEN) return true;
  return bearer(request, env.READ_TOKEN) || isAdmin(request, env) || isIngest(request, env);
}

// ── Utilidades HTTP ───────────────────────────────────────────────────────

/** JSON com Infinity preservado como texto (JSON.stringify trocaria por null = "sem dado"). */
function json(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  const text = JSON.stringify(body, (_k, v) => (v === Infinity ? "Infinity" : v === -Infinity ? "-Infinity" : v));
  return new Response(text, { status, headers: { "Content-Type": "application/json; charset=utf-8", ...extraHeaders } });
}

function rawJson(text: string, extraHeaders: Record<string, string> = {}): Response {
  return new Response(text, { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", ...extraHeaders } });
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function numberParam(url: URL, name: string, fallback: number, min: number, max: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return clamp(parsed, min, max);
}

async function readJson(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; resp: Response }> {
  const tooBig = { ok: false as const, resp: json({ error: "Corpo grande demais." }, 413) };
  if (Number(request.headers.get("Content-Length") ?? "0") > MAX_BODY_BYTES) return tooBig;
  try {
    // Lê aos pedaços e para no limite: sem Content-Length (chunked) um corpo de 100 MB não pode ir inteiro para a memória.
    const reader = request.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return tooBig;
      }
      chunks.push(value);
    }
    const all = new Uint8Array(size);
    let off = 0;
    for (const c of chunks) { all.set(c, off); off += c.byteLength; }
    return { ok: true, body: JSON.parse(new TextDecoder().decode(all)) };
  } catch {
    return { ok: false, resp: json({ error: "JSON inválido." }, 400) };
  }
}

const minuteOf = (ms: number) => Math.floor(ms / BAR_MS) * BAR_MS;

// ── Análise ───────────────────────────────────────────────────────────────

/** Remove do resumo o que o painel não usa (economiza banda: de ~125 KB para ~20 KB). */
function trimForClient(s: MarketAnalysisSummary): MarketAnalysisSummary {
  const price = s.currentPrice ?? 0;
  const nearest = (arr: number[]) => [...arr].sort((a, b) => Math.abs(a - price) - Math.abs(b - price)).slice(0, 10).sort((a, b) => a - b);
  const out: MarketAnalysisSummary = {
    ...s,
    orderFlowCandles: s.orderFlowCandles.slice(-30),
    // Cada nível classificado não é exibido — só as zonas (faixas contínuas de desequilíbrio).
    imbalance: s.imbalance ? { ...s.imbalance, levels: [] } : null,
  };
  if (s.volumeProfile) {
    const topLevels = [...s.volumeProfile.levels].sort((a, b) => b.totalVolume - a.totalVolume).slice(0, 40);
    out.volumeProfile = {
      ...s.volumeProfile,
      levels: topLevels.sort((a, b) => a.price - b.price),
      hvnPrices: nearest(s.volumeProfile.hvnPrices),
      lvnPrices: nearest(s.volumeProfile.lvnPrices),
    };
  }
  return out;
}

function analysisConfigFor(bars: MinuteBar[], base: FullAnalysisConfig = DEFAULT_ANALYSIS_CONFIG): FullAnalysisConfig {
  const barBin = bars.reduce((m, b) => Math.max(m, b.binSize), 0);
  return { ...base, binSize: Math.max(base.binSize, barBin) };
}

/**
 * Calcula a análise padrão (última hora) a partir das barras, guarda o
 * resultado pronto e, se o minuto fechou com direção definida e dados
 * frescos, grava o sinal no histórico — sempre com a MESMA configuração.
 */
async function refreshAnalysis(stores: Stores, symbol: string, nowMs: number, recordSignal: boolean): Promise<MarketAnalysisSummary> {
  const to = minuteOf(nowMs);
  const from = to - ANALYSIS_WINDOW_MINUTES * BAR_MS;
  const bars = await stores.bars.range(symbol, from, to);
  const last = bars[bars.length - 1];
  const config = analysisConfigFor(bars);
  const summary = runAnalysisFromBars(symbol, bars, last?.close ?? null, from, nowMs, config, nowMs);
  const fresh = last !== undefined && nowMs - last.lastTradeTs <= STALE_MS;
  if (!fresh && last) summary.warnings.push("Dados desatualizados: o connector não envia negócios há mais de 5 minutos.");
  await stores.cache.put(`analysis:${symbol}`, JSON.stringify(trimForClient(summary)), nowMs);

  if (recordSignal && fresh && summary.confluence && summary.latestCandle && summary.confluence.direction !== "neutral" && !summary.confluence.insufficientData) {
    const lastSignal = await stores.signals.latestTimestamp(symbol);
    const candle = summary.latestCandle;
    if (lastSignal === null || lastSignal < candle.windowEnd) {
      await stores.signals.insert({
        symbol,
        timestamp: candle.windowEnd,
        windowMs: config.windowMs,
        candleWindowStart: candle.windowStart,
        entryPrice: candle.close,
        direction: summary.confluence.direction as "bullish" | "bearish",
        score: summary.confluence.score,
        confidenceLevel: summary.confluence.confidenceLevel,
        reasons: summary.confluence.reasons,
        poc: summary.volumeProfile?.poc ?? null,
        vah: summary.volumeProfile?.vah ?? null,
        val: summary.volumeProfile?.val ?? null,
        delta: candle.delta,
        imbalanceSummary: summary.imbalance?.zones[0]?.classification ?? null,
        marketStructureDirection: summary.marketStructure?.finalDirection ?? "neutral",
      });
    }
  }
  return summary;
}

async function runRetention(stores: Stores, nowMs: number): Promise<void> {
  await Promise.all([
    stores.bars.deleteOlderThan(nowMs - RETENTION.barsMs),
    stores.signals.deleteOlderThan(nowMs - RETENTION.signalsMs),
    stores.events.deleteOlderThan(nowMs - RETENTION.botEventsMs),
    stores.patterns.deleteOlderThan(nowMs - RETENTION.patternsMs),
    stores.cache.deleteOlderThan(nowMs - RETENTION.cacheMs),
    stores.audit.deleteOlderThan(nowMs - RETENTION.auditMs),
    stores.guard.deleteOlderThan(nowMs - RETENTION.authFailuresMs),
  ]);
}

// ── Handlers ──────────────────────────────────────────────────────────────

interface Ctx {
  request: Request;
  url: URL;
  env: Env;
  stores: Stores;
  symbols: Set<string>;
  waitUntil: (p: Promise<unknown>) => void;
  /** Chave anônima do cliente (HMAC do IP); null fora da Cloudflare (testes locais sem CF-Connecting-IP). */
  clientKey: string | null;
  /** Resumo curto, sem dados sensíveis, que o handler deixa para a trilha de auditoria. */
  auditNote?: string;
}

async function handleBarsIngest(ctx: Ctx, symbol: string): Promise<Response> {
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const raw = (parsed.body as { bars?: unknown } | null)?.bars;
  if (!Array.isArray(raw) || raw.length === 0) return json({ error: "Corpo deve ser { bars: MinuteBar[] }." }, 400);
  if (raw.length > MAX_BARS_PER_INGEST) {
    return json({ error: `No máximo ${MAX_BARS_PER_INGEST} barras por envio — envie em partes.` }, 413);
  }
  const now = Date.now();
  const valid = raw.map((b) => parseMinuteBar(b, symbol, now)).filter((b): b is MinuteBar => b !== null);
  if (valid.length === 0) return json({ error: "Nenhuma barra válida no lote.", rejected: raw.length }, 400);
  const written = await ctx.stores.bars.upsert(valid);

  // Um minuto fechou? Recalcula a análise pronta e grava o sinal (1× por minuto).
  // Fechou = o relógio do Worker já passou do minuto OU o próprio lote traz um
  // minuto mais novo (não depende só do relógio: com 1–2 s de diferença entre
  // Railway e Cloudflare, o primeiro critério sozinho perdia minutos).
  const newest = valid.reduce((m, b) => Math.max(m, b.minute), -Infinity);
  const closedNow = valid.some((b) => b.minute >= minuteOf(now) - 3 * BAR_MS && (b.minute + BAR_MS <= now || b.minute < newest));
  if (closedNow) {
    try {
      await refreshAnalysis(ctx.stores, symbol, now, true);
    } catch (err) {
      logger.error("Worker", "Falha ao recalcular a análise (as barras foram gravadas)", { symbol, error: String(err) });
    }
    // Limpeza de dados antigos uma vez por hora (no fechamento do minuto 0).
    if (valid.some((b) => b.minute % 3_600_000 === 0 && b.minute + BAR_MS <= now)) {
      ctx.waitUntil(runRetention(ctx.stores, now).catch((err) => logger.error("Worker", "Retenção falhou", { error: String(err) })));
    }
  }
  return json({ received: raw.length, accepted: valid.length, written, rejected: raw.length - valid.length });
}

async function handleDiagnostics(ctx: Ctx, symbol: string): Promise<Response> {
  const now = Date.now();
  const [last] = await ctx.stores.bars.latest(symbol, 1);
  const lastTs = last?.lastTradeTs ?? null;
  const age = lastTs !== null ? Math.max(0, now - lastTs) : null;
  const status: GatewayDiagnostics["status"] = age === null ? "DISCONNECTED" : age <= CONNECTED_MS ? "CONNECTED" : age <= STALE_MS ? "STALE" : "DISCONNECTED";
  const elapsedSec = last ? Math.max(1, (last.lastTradeTs - last.minute) / 1000) : 1;
  const diagnostics: GatewayDiagnostics = {
    symbol,
    status,
    source: "external-connector-binance-aggtrade",
    lastPrice: last?.close ?? null,
    lastTradeId: last?.lastTradeId ?? null,
    lastTradeTimestamp: lastTs,
    tradesLastMinute: last?.tradeCount ?? 0,
    tradesPerSecond: last ? last.tradeCount / elapsedSec : 0,
    approxLatencyMs: age,
    serverTime: now,
    statusInferredFromDataFreshness: true,
  };
  return json(diagnostics);
}

const CUSTOM_ANALYSIS_PARAMS = ["hours", "binSize", "windowMs", "pivotLength", "fixedThresholds"];

async function handleAnalysisSummary(ctx: Ctx, symbol: string): Promise<Response> {
  const { url, stores } = ctx;
  const now = Date.now();
  const custom = CUSTOM_ANALYSIS_PARAMS.some((p) => url.searchParams.has(p) && !(p === "hours" && url.searchParams.get(p) === "1"));

  if (!custom) {
    const cached = await stores.cache.get(`analysis:${symbol}`);
    if (cached && now - cached.createdAt <= ANALYSIS_CACHE_MAX_AGE_MS) return rawJson(cached.json, { "X-Analysis-Cache": "hit" });
    // Sem análise recente (connector parado ou recém-ligado): calcula agora, sem gravar sinal.
    return json(trimForClient(await refreshAnalysis(stores, symbol, now, false)), 200, { "X-Analysis-Cache": "miss" });
  }

  // Parâmetros personalizados: calculado na hora, com limites para caber no plano grátis. Nunca grava sinal.
  const hours = numberParam(url, "hours", 1, 0.25, MAX_CUSTOM_ANALYSIS_HOURS);
  const windowMinutes = Math.round(numberParam(url, "windowMs", DEFAULT_ANALYSIS_CONFIG.windowMs, BAR_MS, 3_600_000) / BAR_MS);
  const to = minuteOf(now);
  const from = to - Math.round(hours * 60) * BAR_MS;
  const bars = await stores.bars.range(symbol, from, to);
  const base = analysisConfigFor(bars);
  const config: FullAnalysisConfig = {
    ...base,
    binSize: Math.max(base.binSize, numberParam(url, "binSize", base.binSize, 0.01, 1000)),
    windowMs: windowMinutes * BAR_MS,
    pivotLength: Math.round(numberParam(url, "pivotLength", DEFAULT_ANALYSIS_CONFIG.pivotLength, 1, 50)),
    useAdaptiveThresholds: url.searchParams.get("fixedThresholds") !== "1",
  };
  const last = bars[bars.length - 1];
  return json(trimForClient(runAnalysisFromBars(symbol, bars, last?.close ?? null, from, now, config, now)));
}

function findCandleIndexAtOrBefore(candles: OrderFlowCandle[], timestamp: number): number | null {
  let idx: number | null = null;
  for (let i = 0; i < candles.length; i++) {
    if (candles[i].windowStart <= timestamp) idx = i;
    else break;
  }
  return idx;
}

async function handleBacktestResults(ctx: Ctx, symbol: string): Promise<Response> {
  const { url, stores } = ctx;
  const hours = numberParam(url, "hours", 24, 1, MAX_BACKTEST_HOURS);
  const horizons = [
    ...new Set(
      (url.searchParams.get("horizons") ?? "1,3,5,10")
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 120)
    ),
  ]
    .sort((a, b) => a - b)
    .slice(0, 6);
  if (horizons.length === 0) return json({ error: "horizons deve ter de 1 a 6 inteiros entre 1 e 120." }, 400);

  const now = Date.now();
  const fromMs = now - hours * 3_600_000;
  const signals = await stores.signals.queryRange(symbol, fromMs, now);
  if (signals.length === 0) {
    return json({
      symbol,
      signalsFound: 0,
      setupsEvaluable: 0,
      horizonResults: [],
      warnings: [
        "Nenhum sinal gravado ainda neste período. O Worker grava um sinal por minuto (quando há direção definida) enquanto o connector estiver enviando dados — volte depois.",
      ],
    });
  }

  const rows = await stores.bars.ohlc(symbol, minuteOf(fromMs), minuteOf(now));
  const bars: MinuteBar[] = rows.map((r) => ({
    ...r,
    symbol,
    firstTradeId: "",
    lastTradeId: "",
    lastTradeTs: r.minute,
    binSize: 1,
    levels: [],
  }));
  const candles = candlesFromBars(bars, BAR_MS);

  // Amostras independentes: um sinal só entra se o anterior aceito já saiu do maior horizonte.
  const maxHorizonMs = horizons[horizons.length - 1] * BAR_MS;
  const setups: BacktestSetup[] = [];
  let lastAccepted = -Infinity;
  let skippedOverlap = 0;
  for (const signal of signals) {
    const anchor = signal.candleWindowStart > 0 ? signal.candleWindowStart : signal.timestamp;
    if (anchor - lastAccepted < maxHorizonMs) {
      skippedOverlap++;
      continue;
    }
    const candleIndex = findCandleIndexAtOrBefore(candles, anchor);
    if (candleIndex === null || candles[candleIndex].windowStart !== anchor) continue;
    lastAccepted = anchor;
    setups.push({
      symbol: signal.symbol,
      timestamp: signal.timestamp,
      entryPrice: signal.entryPrice,
      direction: signal.direction,
      score: signal.score,
      confluenceFactors: signal.reasons,
      poc: signal.poc,
      vah: signal.vah,
      val: signal.val,
      delta: signal.delta,
      imbalanceSummary: signal.imbalanceSummary,
      marketStructureDirection: signal.marketStructureDirection,
      candleIndex,
    });
  }

  const result = runBacktest(setups, candles, { horizons, exitRule: { kind: "excursionOnly", costPct: SIGNAL_BACKTEST_COST_PCT } });
  const warnings: string[] = [`Retornos já descontam ${SIGNAL_BACKTEST_COST_PCT}% de custos por operação (taxas + slippage).`];
  if (skippedOverlap > 0) {
    warnings.push(`${skippedOverlap} sinal(is) ignorado(s) por se sobreporem a um sinal anterior ainda em avaliação (evita contar o mesmo movimento várias vezes).`);
  }
  if (setups.length < 30) {
    warnings.push(`Amostra pequena (${setups.length} sinal(is) independente(s)) — não trate isto como taxa de acerto confiável.`);
  }
  return json({ symbol, signalsFound: signals.length, setupsEvaluable: setups.length, ...result, warnings });
}

async function handleBotEventsIngest(ctx: Ctx): Promise<Response> {
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const raw = (parsed.body as { events?: unknown } | null)?.events;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100) {
    return json({ error: "Corpo deve ser { events: BotEvent[] } com 1 a 100 itens." }, 400);
  }
  const valid = raw.map(parseBotEvent).filter((e): e is NonNullable<typeof e> => e !== null);
  if (valid.length > 0) await ctx.stores.events.insertBatch(valid);
  return json({ inserted: valid.length, rejected: raw.length - valid.length });
}

async function handleBotEventsQuery(ctx: Ctx): Promise<Response> {
  const { url } = ctx;
  const limit = Math.round(numberParam(url, "limit", 50, 1, 500));
  const hours = numberParam(url, "hours", 72, 1, 24 * 45);
  // Período explícito (catálogo de sinais): from/to em ms. Sem eles, as últimas `hours` horas.
  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");
  const fromMs = fromParam !== null && Number.isFinite(Number(fromParam)) ? Number(fromParam) : undefined;
  const toMs = toParam !== null && Number.isFinite(Number(toParam)) ? Number(toParam) : undefined;
  const types = [
    ...new Set(
      (url.searchParams.get("types") ?? "")
        .split(",")
        .map((t) => t.trim())
        .filter((t) => /^[a-z_]{3,40}$/.test(t))
    ),
  ].slice(0, 20);
  const events = await ctx.stores.events.recent({ limit, types, sinceMs: fromMs ?? Date.now() - hours * 3_600_000, untilMs: toMs });
  return json({ events });
}

async function handlePatternIngest(ctx: Ctx): Promise<Response> {
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const raw = (parsed.body as { occurrences?: unknown[] } | null)?.occurrences;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100) {
    return json({ error: "Corpo deve ser { occurrences: [...] } com 1 a 100 itens." }, 400);
  }
  const valid = raw.map(parseOccurrence).filter((o) => o !== null);
  const inserted = await ctx.stores.patterns.insertBatch(valid);
  return json({ received: valid.length, inserted, rejected: raw.length - valid.length });
}

/**
 * GET /api/patterns/stats?symbol=BTCUSDT&interval=15m&profile=equilibrado
 *   [&targetR=1&minWinRatePct=70&minSamples=30&indicators=trend,rsi&days=180&strategies=1]
 * Resposta guardada por 5 minutos por combinação de parâmetros (a consulta
 * varre todas as ocorrências do período — cara na cota de leitura).
 */
async function handlePatternStats(ctx: Ctx): Promise<Response> {
  const { url, stores } = ctx;
  const symbol = (url.searchParams.get("symbol") ?? "BTCUSDT").toUpperCase();
  const interval = url.searchParams.get("interval") ?? "15m";
  if (!/^[A-Z0-9]{5,20}$/.test(symbol) || !["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "8h", "12h", "1d"].includes(interval)) {
    return json({ error: "symbol/interval inválidos." }, 400);
  }
  const { settings } = await stores.settings.get();
  const profileId = (url.searchParams.get("profile") ?? settings.patternMemory.activeProfile) as ProfileId;
  if (!PROFILE_IDS.includes(profileId)) return json({ error: "Perfil inválido." }, 400);
  const saved = settings.profiles[profileId];
  const L = SETTINGS_LIMITS;
  const profile = {
    targetR: numberParam(url, "targetR", saved.targetR, L.targetR.min, L.targetR.max),
    minWinRatePct: numberParam(url, "minWinRatePct", saved.minWinRatePct, L.minWinRatePct.min, L.minWinRatePct.max),
    minSamples: Math.round(numberParam(url, "minSamples", saved.minSamples, L.minSamples.min, L.minSamples.max)),
  };
  const indParam = url.searchParams.get("indicators");
  const indicators = ALL_INDICATORS.filter((i) => (indParam === null ? settings.patternMemory.indicators : indParam.split(",")).includes(i as IndicatorId));
  const days = Math.round(numberParam(url, "days", 180, 7, 365));
  const includeStrategies =
    url.searchParams.get("strategies") === null ? settings.patternMemory.learnFromStrategies : url.searchParams.get("strategies") === "1";

  // Só a consulta com os parâmetros SALVOS vai para o cache: guardar cada
  // combinação de pré-visualização deixaria qualquer um gastar a cota de
  // gravação do D1 variando os números.
  const usesSaved =
    profile.targetR === saved.targetR &&
    profile.minWinRatePct === saved.minWinRatePct &&
    profile.minSamples === saved.minSamples &&
    indicators.join(",") === ALL_INDICATORS.filter((i) => settings.patternMemory.indicators.includes(i)).join(",") &&
    days === 180 &&
    includeStrategies === settings.patternMemory.learnFromStrategies;
  const key = `pstats:${symbol}:${interval}:${profileId}:${profile.targetR}:${profile.minWinRatePct}:${profile.minSamples}:${indicators.join(",")}:${days}:${includeStrategies ? 1 : 0}`;
  const now = Date.now();
  const cached = usesSaved ? await stores.cache.get(key) : null;
  if (cached && now - cached.createdAt <= PATTERN_STATS_CACHE_MS) return rawJson(cached.json, { "X-Stats-Cache": "hit" });

  const groups = await stores.patterns.groupStats({ symbol, interval, targetR: profile.targetR, indicators, sinceMs: now - days * 86_400_000, includeStrategies });
  const pooled = pooledRates(groups);
  const rows = groups
    .map((g) => evaluateGroup(g, profile, pooled.get(`${g.pattern}|${g.direction}`) ?? null))
    .sort((a, b) => Number(b.pass) - Number(a.pass) || b.n - a.n);
  // Empate típico com ESTE alvo e os stops reais registrados (o painel mostra este número).
  const total = groups.reduce((a, g) => ({ n: a.n + g.n, wins: a.wins + g.wins, w: a.w + g.sumWinR, nw: a.nw + g.sumNonWinR }), { n: 0, wins: 0, w: 0, nw: 0 });
  const avgWin = total.wins ? total.w / total.wins : null;
  const avgNonWin = total.n - total.wins ? total.nw / (total.n - total.wins) : null;
  const typicalBreakevenPct =
    avgWin !== null && avgNonWin !== null && avgWin > 0 && avgNonWin < 0 ? (-avgNonWin / (avgWin - avgNonWin)) * 100 : null;
  const body = {
    symbol,
    interval,
    profile: profileId,
    params: { ...profile, indicators, days, includeStrategies },
    totalOccurrences: total.n,
    typicalBreakevenPct,
    signatures: rows.slice(0, 100),
    passing: rows.filter((r) => r.pass).length,
    generatedAt: now,
    note: "Taxa de acerto sempre com a amostra (n), a taxa ajustada e o mínimo provável (Wilson 95%). Histórico não garante resultado futuro.",
  };
  const text = JSON.stringify(body);
  if (usesSaved) await stores.cache.put(key, text, now);
  return rawJson(text, { "X-Stats-Cache": usesSaved ? "miss" : "bypass" });
}

async function handleSettingsGet(ctx: Ctx): Promise<Response> {
  const { settings, updatedAt } = await ctx.stores.settings.get();
  return json({ settings, updatedAt, editable: adminEnabled(ctx.env), readProtected: Boolean(ctx.env.READ_TOKEN) });
}

async function handleSettingsPut(ctx: Ctx): Promise<Response> {
  if (!adminEnabled(ctx.env)) {
    return json({ error: "Edição desligada: configure um ADMIN_TOKEN (diferente do INGEST_TOKEN) no Worker." }, 503);
  }
  if (!isAdmin(ctx.request, ctx.env)) return json({ error: "Senha de administrador incorreta." }, 401);
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const v = validateSettings((parsed.body as { settings?: unknown } | null)?.settings);
  if (!v.ok) return json({ error: "Configuração inválida.", errors: v.errors }, 400);
  const now = Date.now();
  await ctx.stores.settings.put(v.settings, now);
  return json({ settings: v.settings, updatedAt: now });
}

async function handleControlGet(ctx: Ctx): Promise<Response> {
  const { control, updatedAt } = await ctx.stores.control.get();
  // appSeenAt: última vez que o painel esteve aberto — o robô usa para saber se há alguém olhando.
  const appSeenAt = await ctx.stores.push.presence();
  // bots: quem está trabalhando agora (cada connector avisa a cada ~30 s). A leitura nunca derruba o controle.
  const bots = await ctx.stores.status.list(Date.now()).catch(() => []);
  // orders: entradas manuais da conta demo esperando o robô (só quando o Paper pode recebê-las).
  const paperOn = !(control.stopAll || control.disconnect || (control.mode ?? "paper") !== "paper");
  const now = Date.now();
  // Abortar chega ao robô em qualquer modo; entrar, só no Paper.
  const waiting = control.stopAll || control.disconnect ? [] : await ctx.stores.orders.pending(now).catch(() => []);
  const orders = paperOn ? waiting : waiting.filter((o) => o.action === "close");
  // Próxima ordem agendada: o robô acorda na hora certa para buscá-la (mesmo com o painel fechado).
  const nextOrderAt = paperOn
    ? ((await ctx.stores.orders.scheduled(now).catch(() => [])).map((o) => o.executeAt ?? 0).find((t) => t > now + 30_000) ?? null)
    : null;
  // autoEntry: programador de entrada pela seta (só chega ao robô quando o Paper pode operar).
  const auto = await ctx.stores.auto.get().catch(() => null);
  const autoEntry = paperOn && auto?.config.enabled ? auto.config : null;
  const ai = control.stopAll ? null : await ctx.stores.ai.get().catch(() => null);
  return json({ control, updatedAt, editable: adminEnabled(ctx.env), appSeenAt, bots, orders, nextOrderAt, autoEntry, aiWatch: ai?.enabled ? ai : null });
}

async function orderGate(ctx: Ctx): Promise<Response | null> {
  if (!adminEnabled(ctx.env)) return json({ error: "Configure um ADMIN_TOKEN (diferente do INGEST_TOKEN) no Worker." }, 503);
  if (!isAdmin(ctx.request, ctx.env)) return json({ error: "Senha de administrador incorreta." }, 401);
  return null;
}

async function orderModeProblem(ctx: Ctx, scheduled: boolean, close = false): Promise<string | null> {
  const { control } = await ctx.stores.control.get();
  if (close) return control.stopAll || control.disconnect ? "O robô já está fora da conta: as operações dele foram fechadas ao desligar. Confira na Binance." : null;
  if ((control.mode ?? "paper") !== "paper") return "Operação manual só existe no modo Paper (conta demo).";
  if (control.stopAll && !scheduled) return "Tudo está parado (PARAR TUDO). Use Religar tudo primeiro.";
  if ((control.disconnect || control.halt === "emergency") && !scheduled) return "Emergência/conta desconectada: nenhuma entrada, nem manual.";
  return null;
}

/** O painel pede uma entrada (ou saída) manual na conta demo — agora ou agendada. Só no modo Paper. */
async function handleOrderPost(ctx: Ctx): Promise<Response> {
  const denied = await orderGate(ctx);
  if (denied) return denied;
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const now = Date.now();
  const v = validateNewOrder((parsed.body as { order?: unknown } | null)?.order, now);
  if (!v.ok) return json({ error: v.error }, 400);
  const problem = await orderModeProblem(ctx, v.order.executeAt !== null, v.order.action === "close");
  if (problem) return json({ error: problem }, 409);
  const order = await ctx.stores.orders.add(v.order, now);
  if (!order) {
    return json({ error: v.order.executeAt === null ? "Já há ordens esperando o robô. Aguarde o resultado." : `No máximo ${MAX_SCHEDULED} operações pendentes. Cancele algumas antes.` }, 429);
  }
  return json({ order });
}

/** Agenda uma LISTA de operações (copiada do catalogador / colada pelo usuário). Tudo ou nada. */
async function handleOrderBatch(ctx: Ctx): Promise<Response> {
  const denied = await orderGate(ctx);
  if (denied) return denied;
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const raw = (parsed.body as { orders?: unknown } | null)?.orders;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_SCHEDULED) return json({ error: `Envie de 1 a ${MAX_SCHEDULED} operações.` }, 400);
  const now = Date.now();
  const valid = [];
  for (let i = 0; i < raw.length; i++) {
    const v = validateNewOrder(raw[i], now);
    if (!v.ok) return json({ error: `Linha ${i + 1}: ${v.error}` }, 400);
    if (v.order.action !== "open" || v.order.executeAt === null) return json({ error: `Linha ${i + 1}: toda operação da lista precisa de horário de entrada.` }, 400);
    valid.push(v.order);
  }
  const problem = await orderModeProblem(ctx, true);
  if (problem) return json({ error: problem }, 409);
  const full = () => json({ error: `No máximo ${MAX_SCHEDULED} operações pendentes. Cancele algumas antes.` }, 429);
  if ((await ctx.stores.orders.countPending()) + valid.length > MAX_SCHEDULED) return full();
  const created: ManualOrder[] = [];
  for (const o of valid) {
    const added = await ctx.stores.orders.add(o, now);
    if (!added) {
      // Outro pedido encheu a fila no meio deste: desfaz, porque a lista é tudo ou nada.
      for (const c of created) await ctx.stores.orders.resolve(c.id, "rejected", "Lista não coube na fila de operações.", now);
      return full();
    }
    created.push(added);
  }
  return json({ created: created.length, orders: created });
}

/** Cancela operações ainda não executadas. */
async function handleOrderCancel(ctx: Ctx): Promise<Response> {
  const denied = await orderGate(ctx);
  if (denied) return denied;
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const ids = (parsed.body as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_SCHEDULED || !ids.every((x) => typeof x === "string" && /^[a-z0-9-]{8,40}$/.test(x))) {
    return json({ error: "Informe os ids a cancelar." }, 400);
  }
  let cancelled = 0;
  for (const id of ids as string[]) if (await ctx.stores.orders.resolve(id, "rejected", "Cancelada por você.", Date.now())) cancelled++;
  return json({ cancelled });
}

async function handleAutoEntryGet(ctx: Ctx): Promise<Response> {
  const { config, updatedAt } = await ctx.stores.auto.get();
  return json({ config, updatedAt, intervals: ["5m", "15m", "1h"] });
}

/** Ativa/desativa o programador de entrada pela seta. Ativar só no Paper e com o robô religado. Desativar sempre pode. */
async function handleAutoEntryPut(ctx: Ctx): Promise<Response> {
  const denied = await orderGate(ctx);
  if (denied) return denied;
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const v = validateAutoEntry((parsed.body as { config?: unknown } | null)?.config);
  if (!v.ok) return json({ error: v.error }, 400);
  if (v.config.enabled) {
    const problem = await orderModeProblem(ctx, false);
    if (problem) return json({ error: problem }, 409);
  }
  const now = Date.now();
  await ctx.stores.auto.put(v.config, now);
  return json({ config: v.config, updatedAt: now });
}

/** Liga/desliga o leitor de mercado com IA; cada clique em "Ler agora" passa por aqui. Só sinaliza, nunca opera. */
async function handleAiWatchPut(ctx: Ctx): Promise<Response> {
  const denied = await orderGate(ctx);
  if (denied) return denied;
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const config = validateAiWatch((parsed.body as { config?: unknown } | null)?.config, Date.now());
  if (!config) return json({ error: "Pedido inválido: informe ligado/desligado e o tempo (15m ou 1h)." }, 400);
  if (config.enabled && (await ctx.stores.control.get()).control.stopAll) return json({ error: "Tudo está parado (PARAR TUDO). Use Religar tudo primeiro." }, 409);
  await ctx.stores.ai.put(config);
  return json({ config });
}

async function handleOrdersList(ctx: Ctx): Promise<Response> {
  const now = Date.now();
  const [recent, scheduled] = [await ctx.stores.orders.recent(15), await ctx.stores.orders.scheduled(now)];
  return json({ orders: recent, scheduled });
}

/** O robô devolve o resultado de uma entrada manual. */
async function handleOrderResult(ctx: Ctx): Promise<Response> {
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const v = validateResult(parsed.body);
  if (!v.ok) return json({ error: v.error }, 400);
  const ok = await ctx.stores.orders.resolve(v.id, v.status, v.message, Date.now());
  return json({ ok });
}

const BINANCE_KLINE_INTERVALS = new Set(["1m", "5m", "15m", "1h", "4h"]);

/**
 * Ponte para as velas OFICIAIS da Binance (REST público /fapi/v1/klines), usada pelo gráfico quando o navegador não
 * consegue falar direto com a Binance. Devolve exatamente o que a Binance devolveu — nada é calculado aqui.
 */
async function handleBinanceKlines(ctx: Ctx, symbol: string): Promise<Response> {
  const interval = ctx.url.searchParams.get("interval") ?? "15m";
  if (!BINANCE_KLINE_INTERVALS.has(interval)) return json({ error: "interval inválido (1m, 5m, 15m, 1h, 4h)." }, 400);
  const limit = Math.round(numberParam(ctx.url, "limit", 96, 1, 1500));
  const startParam = ctx.url.searchParams.get("startTime");
  const startTime = startParam !== null && /^\d{10,14}$/.test(startParam) ? `&startTime=${startParam}` : "";
  const upstream = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}${startTime}`;
  let resp: Response;
  try {
    resp = await fetch(upstream, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8_000) });
  } catch (err) {
    return json({ error: `Binance não respondeu ao Worker: ${String((err as Error).message ?? err)}` }, 502);
  }
  if (!resp.ok) return json({ error: `Binance respondeu HTTP ${resp.status} ao Worker.` }, 502);
  const rows = (await resp.json()) as unknown;
  if (!Array.isArray(rows)) return json({ error: "Resposta inesperada da Binance." }, 502);
  return json(rows, 200, { "Cache-Control": "no-store", "X-Source": "binance-fapi" });
}

/**
 * Velas REAIS de 15m ou 1h montadas das barras de 1 minuto que o connector grava (nada é inventado:
 * minuto sem barra não vira vela).
 */
async function handleCandles(ctx: Ctx, symbol: string): Promise<Response> {
  const q = ctx.url.searchParams.get("interval");
  const interval = q === "1h" ? "1h" : q === "5m" ? "5m" : "15m";
  const windowMs = interval === "1h" ? 3_600_000 : interval === "5m" ? 300_000 : 900_000;
  const limit = Math.round(numberParam(ctx.url, "limit", 96, 10, interval === "1h" ? 100 : interval === "5m" ? 240 : 160));
  const now = Date.now();
  const to = minuteOf(now) + BAR_MS;
  const from = Math.floor(to / windowMs) * windowMs - (limit - 1) * windowMs;
  const bars = await ctx.stores.bars.range(symbol, from, to);
  const candles = candlesFromBars(bars, windowMs).map((c) => ({
    t: c.windowStart,
    o: c.open,
    h: c.high,
    l: c.low,
    c: c.close,
    v: c.totalVolume,
    closed: c.windowEnd <= now,
  }));
  return json({ symbol, interval, candles, generatedAt: now });
}

async function handleControlPut(ctx: Ctx): Promise<Response> {
  if (!adminEnabled(ctx.env)) {
    return json({ error: "Controle desligado: configure um ADMIN_TOKEN (diferente do INGEST_TOKEN) no Worker." }, 503);
  }
  if (!isAdmin(ctx.request, ctx.env)) return json({ error: "Senha de administrador incorreta." }, 401);
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const v = validateControl((parsed.body as { control?: unknown } | null)?.control);
  if (!v.ok) return json({ error: "Controle inválido.", errors: v.errors }, 400);
  const prev = (await ctx.stores.control.get()).control;
  // Nada liga sozinho: depois de PARAR TUDO o robô volta PAUSADO e só opera quando o usuário usar "Liberar".
  if (prev.stopAll && !v.control.stopAll && v.control.halt === "none") {
    return json({ error: "Depois de PARAR TUDO o robô volta PAUSADO. Use Religar tudo e, quando quiser que ele opere, Liberar." }, 400);
  }
  // O modo (Paper/Testnet/Real) só muda com tudo parado: nenhum robô troca de modo sozinho com posições em andamento.
  // Padrão (sem escolha) = Paper.
  if ((v.control.mode ?? "paper") !== (prev.mode ?? "paper") && !v.control.stopAll && !prev.stopAll) {
    return json({ error: "Para trocar de modo use PARAR TUDO primeiro, escolha o modo e depois Religar tudo." }, 400);
  }
  // Real: nunca entra operando (troca de modo ou religar depois de PARAR TUDO).
  if (v.control.mode === "live" && v.control.halt === "none" && (prev.mode !== "live" || prev.stopAll)) {
    return json({ error: "No modo REAL o robô precisa entrar PAUSADO. Confira tudo e depois use Liberar." }, 400);
  }
  const now = Date.now();
  await ctx.stores.control.put(v.control, now);
  ctx.auditNote = `modo=${v.control.mode ?? "paper"} pausa=${v.control.halt} pararTudo=${v.control.stopAll ? "sim" : "nao"} desconectar=${v.control.disconnect ? "sim" : "nao"}`;
  // PARAR TUDO / emergência / desconectar desligam o programador de entrada: depois, só o usuário ativa de novo.
  if (v.control.stopAll) {
    const ai = await ctx.stores.ai.get().catch(() => null);
    if (ai?.enabled) await ctx.stores.ai.put({ ...ai, enabled: false });
  }
  if (v.control.stopAll || v.control.disconnect || v.control.halt === "emergency" || (v.control.mode ?? "paper") !== "paper") {
    const auto = await ctx.stores.auto.get();
    if (auto.config.enabled) await ctx.stores.auto.put({ ...auto.config, enabled: false }, now);
  }
  return json({ control: v.control, updatedAt: now });
}

async function handleStatusIngest(ctx: Ctx): Promise<Response> {
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const v = validateStatus((parsed.body as { status?: unknown } | null)?.status);
  if (!v.ok) return json({ error: v.error }, 400);
  await ctx.stores.status.put(v.status, Date.now());
  return json({ ok: true });
}

async function handleSpendPut(ctx: Ctx): Promise<Response> {
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const spend = validateSpend(parsed.body);
  if (!spend) return json({ error: "Envie month (AAAA-MM) e usd (0 a 10.000)." }, 400);
  await ctx.stores.spend.put(spend);
  return json({ ok: true });
}

async function handlePaperGet(ctx: Ctx): Promise<Response> {
  const row = await ctx.stores.paper.get();
  return json({ account: row?.account ?? null, updatedAt: row?.updatedAt ?? null });
}

/** O connector grava a conta demo. Escrita de um robô que não viu o último "zerar" é recusada (409). */
async function handlePaperPut(ctx: Ctx): Promise<Response> {
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const v = validatePaperAccount((parsed.body as { account?: unknown } | null)?.account);
  if (!v.ok) return json({ error: v.error }, 400);
  const cur = await ctx.stores.paper.get();
  if (cur && (cur.account.resetAt ?? null) !== (v.account.resetAt ?? null)) {
    return json({ error: "A conta demo foi zerada depois da sua última leitura. Releia antes de gravar.", account: cur.account }, 409);
  }
  await ctx.stores.paper.put(v.account, Date.now());
  return json({ ok: true });
}

/** Zerar a conta demo: só com o ADMIN_TOKEN e só com PARAR TUDO ativo (nada operando). */
async function handlePaperReset(ctx: Ctx): Promise<Response> {
  if (!adminEnabled(ctx.env)) return json({ error: "Configure um ADMIN_TOKEN (diferente do INGEST_TOKEN) no Worker." }, 503);
  if (!isAdmin(ctx.request, ctx.env)) return json({ error: "Senha de administrador incorreta." }, 401);
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const start = (parsed.body as { startBalance?: unknown } | null)?.startBalance;
  if (typeof start !== "number" || !Number.isFinite(start) || start < 1 || start > 1e9) return json({ error: "Informe o saldo inicial (de 1 a 1.000.000.000)." }, 400);
  const { control } = await ctx.stores.control.get();
  if (!control.stopAll) return json({ error: "Para zerar a conta demo use PARAR TUDO primeiro (nada pode estar operando)." }, 409);
  const now = Date.now();
  const account = freshPaperAccount(Math.round(start * 100) / 100, now, now);
  await ctx.stores.paper.put(account, now);
  return json({ account, updatedAt: now });
}

/** Confere a senha de administrador (para destravar o painel por 30 min). Não muda nada. */
async function handleAdminCheck(ctx: Ctx): Promise<Response> {
  if (!adminEnabled(ctx.env)) return json({ error: "Configure um ADMIN_TOKEN (diferente do INGEST_TOKEN) no Worker." }, 503);
  if (!isAdmin(ctx.request, ctx.env)) return json({ error: "Senha de administrador incorreta." }, 401);
  if (ctx.clientKey) await ctx.stores.guard.clear(ctx.clientKey).catch(() => undefined);
  return json({ ok: true });
}

/** Trilha de auditoria (só leitura, só administrador): quem mexeu em quê, tentativas negadas e bloqueios. */
async function handleAuditGet(ctx: Ctx): Promise<Response> {
  if (!adminEnabled(ctx.env)) return json({ error: "Configure um ADMIN_TOKEN (diferente do INGEST_TOKEN) no Worker." }, 503);
  if (!isAdmin(ctx.request, ctx.env)) return json({ error: "Senha de administrador incorreta." }, 401);
  const limit = Math.round(numberParam(ctx.url, "limit", 100, 1, 500));
  return json({ entries: await ctx.stores.audit.recent(limit), retentionDays: Math.round(RETENTION.auditMs / 86_400_000) });
}

async function handlePresence(ctx: Ctx): Promise<Response> {
  await ctx.stores.push.touchPresence(Date.now());
  return json({ ok: true });
}

async function handlePushConfig(ctx: Ctx): Promise<Response> {
  return json({ publicKey: ctx.env.VAPID_PUBLIC_KEY ?? null, editable: adminEnabled(ctx.env) });
}

async function handlePushSubscribe(ctx: Ctx, remove: boolean): Promise<Response> {
  if (!adminEnabled(ctx.env)) return json({ error: "Configure um ADMIN_TOKEN (diferente do INGEST_TOKEN) no Worker para ativar avisos." }, 503);
  if (!isAdmin(ctx.request, ctx.env)) return json({ error: "Senha de administrador incorreta." }, 401);
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const v = validateSubscription((parsed.body as { subscription?: unknown } | null)?.subscription);
  if (!v.ok) return json({ error: v.error }, 400);
  if (remove) await ctx.stores.push.removeSubscriptions([v.sub.endpoint]);
  else await ctx.stores.push.addSubscription(v.sub, Date.now());
  return json({ ok: true });
}

async function handlePushList(ctx: Ctx): Promise<Response> {
  return json({ subscriptions: await ctx.stores.push.listSubscriptions() });
}

async function handlePushGone(ctx: Ctx): Promise<Response> {
  const parsed = await readJson(ctx.request);
  if (!parsed.ok) return parsed.resp;
  const list = (parsed.body as { endpoints?: unknown } | null)?.endpoints;
  const endpoints = Array.isArray(list) ? list.filter((e): e is string => typeof e === "string" && e.length <= 1000) : [];
  await ctx.stores.push.removeSubscriptions(endpoints);
  return json({ removed: endpoints.length });
}

// ── Roteamento ────────────────────────────────────────────────────────────

type Access = "public" | "read" | "ingest";
interface Route {
  pattern: RegExp;
  methods: Record<string, { access: Access; handler: (ctx: Ctx, m: RegExpMatchArray) => Promise<Response> }>;
  symbolGroup?: number;
}

const ROUTES: Route[] = [
  { pattern: /^\/api\/ingest\/([A-Za-z0-9]+)\/bars$/, symbolGroup: 1, methods: { POST: { access: "ingest", handler: (c, m) => handleBarsIngest(c, m[1].toUpperCase()) } } },
  { pattern: /^\/api\/ingest\/bot-events$/, methods: { POST: { access: "ingest", handler: (c) => handleBotEventsIngest(c) } } },
  { pattern: /^\/api\/ingest\/pattern-occurrences$/, methods: { POST: { access: "ingest", handler: (c) => handlePatternIngest(c) } } },
  { pattern: /^\/api\/gateway\/([A-Za-z0-9]+)\/diagnostics$/, symbolGroup: 1, methods: { GET: { access: "read", handler: (c, m) => handleDiagnostics(c, m[1].toUpperCase()) } } },
  { pattern: /^\/api\/analysis\/([A-Za-z0-9]+)\/summary$/, symbolGroup: 1, methods: { GET: { access: "read", handler: (c, m) => handleAnalysisSummary(c, m[1].toUpperCase()) } } },
  { pattern: /^\/api\/backtest\/([A-Za-z0-9]+)\/results$/, symbolGroup: 1, methods: { GET: { access: "read", handler: (c, m) => handleBacktestResults(c, m[1].toUpperCase()) } } },
  { pattern: /^\/api\/bot\/events$/, methods: { GET: { access: "read", handler: (c) => handleBotEventsQuery(c) } } },
  { pattern: /^\/api\/patterns\/stats$/, methods: { GET: { access: "read", handler: (c) => handlePatternStats(c) } } },
  {
    pattern: /^\/api\/bot\/settings$/,
    methods: {
      GET: { access: "read", handler: (c) => handleSettingsGet(c) },
      PUT: { access: "public", handler: (c) => handleSettingsPut(c) }, // a própria rota exige ADMIN_TOKEN
    },
  },
  {
    pattern: /^\/api\/bot\/control$/,
    methods: {
      GET: { access: "read", handler: (c) => handleControlGet(c) },
      PUT: { access: "public", handler: (c) => handleControlPut(c) }, // a própria rota exige ADMIN_TOKEN
    },
  },
  { pattern: /^\/api\/ingest\/ai-spend$/, methods: { GET: { access: "ingest", handler: async (c) => json({ spend: await c.stores.spend.get() }) }, POST: { access: "ingest", handler: (c) => handleSpendPut(c) } } },
  { pattern: /^\/api\/ingest\/paper-account$/, methods: { GET: { access: "ingest", handler: (c) => handlePaperGet(c) }, POST: { access: "ingest", handler: (c) => handlePaperPut(c) } } },
  { pattern: /^\/api\/bot\/paper-account$/, methods: { GET: { access: "read", handler: (c) => handlePaperGet(c) } } },
  { pattern: /^\/api\/bot\/paper-account\/reset$/, methods: { POST: { access: "public", handler: (c) => handlePaperReset(c) } } },
  { pattern: /^\/api\/bot\/paper-order$/, methods: { POST: { access: "public", handler: (c) => handleOrderPost(c) } } },
  { pattern: /^\/api\/bot\/paper-orders\/batch$/, methods: { POST: { access: "public", handler: (c) => handleOrderBatch(c) } } },
  { pattern: /^\/api\/bot\/paper-orders\/cancel$/, methods: { POST: { access: "public", handler: (c) => handleOrderCancel(c) } } },
  {
    pattern: /^\/api\/bot\/auto-entry$/,
    methods: { GET: { access: "read", handler: (c) => handleAutoEntryGet(c) }, PUT: { access: "public", handler: (c) => handleAutoEntryPut(c) } },
  },
  {
    pattern: /^\/api\/bot\/ai-watch$/,
    methods: { GET: { access: "read", handler: async (c) => json({ config: await c.stores.ai.get() }) }, PUT: { access: "public", handler: (c) => handleAiWatchPut(c) } },
  },
  { pattern: /^\/api\/bot\/paper-orders$/, methods: { GET: { access: "read", handler: (c) => handleOrdersList(c) } } },
  { pattern: /^\/api\/ingest\/paper-orders\/result$/, methods: { POST: { access: "ingest", handler: (c) => handleOrderResult(c) } } },
  { pattern: /^\/api\/binance\/([A-Za-z0-9]+)\/klines$/, symbolGroup: 1, methods: { GET: { access: "read", handler: (c, m) => handleBinanceKlines(c, m[1].toUpperCase()) } } },
  { pattern: /^\/api\/market\/([A-Za-z0-9]+)\/candles$/, symbolGroup: 1, methods: { GET: { access: "read", handler: (c, m) => handleCandles(c, m[1].toUpperCase()) } } },
  { pattern: /^\/api\/ingest\/bot-status$/, methods: { POST: { access: "ingest", handler: (c) => handleStatusIngest(c) } } },
  { pattern: /^\/api\/admin\/audit$/, methods: { GET: { access: "public", handler: (c) => handleAuditGet(c) } } },
  { pattern: /^\/api\/admin\/check$/, methods: { POST: { access: "public", handler: (c) => handleAdminCheck(c) } } },
  { pattern: /^\/api\/bot\/presence$/, methods: { POST: { access: "read", handler: (c) => handlePresence(c) } } },
  { pattern: /^\/api\/push\/config$/, methods: { GET: { access: "read", handler: (c) => handlePushConfig(c) } } },
  { pattern: /^\/api\/push\/subscribe$/, methods: { POST: { access: "public", handler: (c) => handlePushSubscribe(c, false) } } },
  { pattern: /^\/api\/push\/unsubscribe$/, methods: { POST: { access: "public", handler: (c) => handlePushSubscribe(c, true) } } },
  { pattern: /^\/api\/ingest\/push-subscriptions$/, methods: { GET: { access: "ingest", handler: (c) => handlePushList(c) } } },
  { pattern: /^\/api\/ingest\/push-gone$/, methods: { POST: { access: "ingest", handler: (c) => handlePushGone(c) } } },
];

const AUDITED_OUTCOME = (status: number): AuditOutcome => (status < 300 ? "ok" : status === 401 ? "negado" : "recusado");

async function route(
  request: Request,
  env: Env,
  waitUntil: (p: Promise<unknown>) => void,
  stores: Stores | null,
  clientKey: string | null
): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === "/api/health") {
    // Anônimo: só "estou vivo". Quem tem uma senha válida vê também a configuração (para conferir o deploy).
    const known = isIngest(request, env) || isAdmin(request, env) || (Boolean(env.READ_TOKEN) && bearer(request, env.READ_TOKEN));
    return json(
      known
        ? { ok: true, app: "Robô Trader IA", version: WORKER_VERSION, database: env.DB ? "d1" : "memory", ingestConfigured: Boolean(env.INGEST_TOKEN), adminConfigured: adminEnabled(env), readProtected: Boolean(env.READ_TOKEN) }
        : { ok: true, app: "Robô Trader IA", version: WORKER_VERSION }
    );
  }
  if (/^\/api\/ingest\/[A-Za-z0-9]+\/trades$/.test(url.pathname)) {
    return json({ error: "Rota antiga. Atualize o connector: ele agora envia barras de 1 minuto para /api/ingest/:symbol/bars." }, 410);
  }

  for (const r of ROUTES) {
    const m = url.pathname.match(r.pattern);
    if (!m) continue;
    const entry = r.methods[request.method];
    if (!entry) return json({ error: `Método ${request.method} não aceito aqui.` }, 405, { Allow: Object.keys(r.methods).join(", ") });

    if (entry.access === "ingest") {
      if (!env.INGEST_TOKEN) return json({ error: "Servidor sem INGEST_TOKEN configurado — recusando gravação." }, 503);
      if (!isIngest(request, env)) return json({ error: "Não autorizado." }, 401);
    }
    if (entry.access === "read" && !canRead(request, env)) {
      return json({ error: "Este painel exige a senha de leitura (READ_TOKEN)." }, 401);
    }
    const symbols = new Set((env.ALLOWED_SYMBOLS ?? "BTCUSDT").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean));
    if (r.symbolGroup !== undefined && !symbols.has(m[r.symbolGroup].toUpperCase())) {
      return json({ error: `Símbolo não suportado: ${m[r.symbolGroup].toUpperCase()}.` }, 400);
    }
    if (!stores) {
      return json(
        { error: "Banco D1 não configurado neste Worker. Crie o banco, preencha o database_id no wrangler.toml e faça o deploy de novo (veja a Ajuda → Banco de dados)." },
        503
      );
    }
    const ctx: Ctx = { request, url, env, stores, symbols, waitUntil, clientKey };
    try {
      const resp = await entry.handler(ctx, m);
      // Trilha de auditoria: toda escrita feita com a senha de administrador (modo, parada, ordens, configurações…).
      // Pedido sem senha não grava: 1 linha por pedido anônimo deixaria qualquer um esgotar a cota diária do D1 e parar o robô.
      if (entry.access === "public" && request.method !== "GET" && resp.status !== 503 && request.headers.has("Authorization")) {
        waitUntil(
          stores.audit
            .add({ ts: Date.now(), actor: resp.status === 401 ? "anonimo" : "admin", action: `${request.method} ${url.pathname}`, outcome: AUDITED_OUTCOME(resp.status), ipHash: clientKey, detail: ctx.auditNote ?? `HTTP ${resp.status}` })
            .catch(() => undefined)
        );
      }
      return resp;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      logger.error("Worker", `Falha em ${request.method} ${url.pathname}`, { error });
      if (/daily row (read|write) limit/i.test(error)) {
        return json({ error: "Limite diário grátis do banco (Cloudflare D1) atingido: nada foi salvo. Volta às 21:00 de Brasília. Para parar o robô agora, desligue o serviço no Railway." }, 503);
      }
      return json({ error: "Falha interna. Tente de novo em instantes." }, 500);
    }
  }
  return json({ error: "Rota não encontrada." }, 404);
}

const recentGuesses = new Set<string>();
async function isNewGuess(clientKey: string, credential: string): Promise<boolean> {
  const id = await anonymousKey(clientKey, credential);
  if (recentGuesses.has(id)) return false;
  if (recentGuesses.size >= 10_000) recentGuesses.clear();
  recentGuesses.add(id);
  return true;
}

export default {
  async fetch(request: Request, env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    const cors = corsHeaders(request.headers.get("Origin"), env.ALLOWED_ORIGINS);
    const finish = (resp: Response) => withSecurityHeaders(resp, cors);
    if (request.method === "OPTIONS") return finish(new Response(null, { status: 204 }));

    const url = new URL(request.url);
    const pending: Promise<unknown>[] = [];
    const waitUntil = (p: Promise<unknown>) => (ctx?.waitUntil ? ctx.waitUntil(p) : pending.push(p));
    const stores = getStores(env, url);

    const ip = request.headers.get("CF-Connecting-IP");
    const hasCredential = request.headers.has("Authorization");
    // Fora da Cloudflare (testes/desenvolvimento) não há IP confiável: o bloqueio por tentativas só vale em produção.
    const clientKey = ip ? await anonymousKey(env.ADMIN_TOKEN ?? env.INGEST_TOKEN ?? "", rateLimitKey(ip)) : null;

    // Navegador em site de terceiros não grava nada aqui (CORS só esconde a resposta; o pedido chegaria). O robô não envia Origin.
    const origin = request.headers.get("Origin");
    if (origin && request.method !== "GET" && request.method !== "HEAD" && !originAllowed(origin, env.ALLOWED_ORIGINS)) {
      return finish(json({ error: "Origem não permitida." }, 403));
    }

    // Cliente bloqueado por senhas erradas: recusa TUDO que traga senha (inclusive a certa) até o prazo acabar.
    if (hasCredential && clientKey && stores) {
      // O contador em memória vale junto: com o D1 fora do ar ou sem cota, o bloqueio não pode sumir.
      const until = Math.max(await stores.guard.lockedUntil(clientKey, Date.now()).catch(() => 0), await memory.guard.lockedUntil(clientKey, Date.now()));
      if (until > 0) {
        const wait = Math.max(1, Math.ceil((until - Date.now()) / 1000));
        return finish(json({ error: "Muitas tentativas com senha errada. Aguarde e tente de novo." }, 429, { "Retry-After": String(wait) }));
      }
    }

    // Quem tem token (connector, administrador, leitura) não entra no limite por IP.
    const trusted = isIngest(request, env) || isAdmin(request, env) || (Boolean(env.READ_TOKEN) && bearer(request, env.READ_TOKEN));
    // Palpite errado também não: responder 429 a ele e 200 à senha certa revelaria a certa. Quem o segura é o bloqueio progressivo.
    if (!trusted && !hasCredential && rateLimiter.isRateLimited(rateLimitKey(ip ?? "unknown"))) {
      return finish(json({ error: "Limite de requisições excedido. Tente novamente em instantes." }, 429, { "Retry-After": "30" }));
    }

    // Senha que não é nenhuma das configuradas: 401 em QUALQUER rota. Se alguma respondesse diferente (health, leitura aberta),
    // serviria para testar palpites sem contar como tentativa.
    const resp =
      hasCredential && !trusted
        ? json({ error: request.method === "GET" && !url.pathname.startsWith("/api/admin/") ? "Senha de leitura incorreta." : "Senha de administrador incorreta." }, 401)
        : await route(request, env, waitUntil, stores, clientKey);

    // Senha apresentada e recusada: conta a falha, audita e, se passou do limite, bloqueia (progressivo, teto de 1 h).
    // A MESMA senha errada repetida (o painel consulta várias rotas juntas) conta uma vez: não é um palpite novo.
    if (hasCredential && resp.status === 401 && clientKey && stores && (await isNewGuess(clientKey, request.headers.get("Authorization") ?? ""))) {
      const now = Date.now();
      try {
        const f = await stores.guard.registerFailure(clientKey, now).catch(() => memory.guard.registerFailure(clientKey, now));
        waitUntil(stores.audit.add({ ts: now, actor: "anonimo", action: "auth.falha", outcome: "negado", ipHash: clientKey, detail: `${request.method} ${url.pathname} (tentativa ${f.fails})` }).catch(() => undefined));
        if (f.newlyLocked) {
          waitUntil(stores.audit.add({ ts: now, actor: "anonimo", action: "auth.bloqueio", outcome: "recusado", ipHash: clientKey, detail: `bloqueado por ${Math.round((f.lockedUntil - now) / 1000)} s` }).catch(() => undefined));
        }
      } catch (err) {
        logger.warn("Worker", "Não consegui registrar a tentativa de senha", { error: err instanceof Error ? err.message : String(err) });
      }
    }
    if (pending.length) await Promise.allSettled(pending);
    return finish(resp);
  },
};
