import { MarketDataGateway } from "./gateway/market-data-gateway";
import { logger } from "./lib/logger";
import { SlidingWindowRateLimiter } from "./lib/rate-limiter";
import { D1SignalLogStore, InMemorySignalLogStore, type SignalLogStore } from "./lib/signal-log-repository";
import { runFullAnalysisPipeline, DEFAULT_ANALYSIS_CONFIG } from "./analysis/market-analysis-pipeline";
import { buildOrderFlowCandles } from "./engines/order-flow/order-flow-engine";
import { runBacktest } from "./engines/backtesting/backtest-engine";
import type { BacktestSetup } from "./engines/backtesting/backtest-engine";
import type { OrderFlowCandle } from "./engines/order-flow/order-flow-engine";
import type { MarketTrade } from "./types/market-data";
import type { FullAnalysisConfig } from "./analysis/market-analysis-pipeline";

export { MarketDataGateway };

export interface Env {
  MARKET_DATA_GATEWAY: DurableObjectNamespace;
  DB?: D1Database;
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const ALLOWED_SYMBOLS = new Set(["BTCUSDT"]); // ETHUSDT entra em etapa posterior

// Ver limitação documentada em lib/rate-limiter.ts — defesa em
// profundidade, não substitui Rate Limiting Rules nativas da Cloudflare.
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 60; // 1 req/s em média por IP
const rateLimiter = new SlidingWindowRateLimiter(RATE_LIMIT_WINDOW_MS, RATE_LIMIT_MAX_REQUESTS);

// Fallback em memória do signal log — mesma limitação documentada em
// trade-repository.ts (não sobrevive a reciclagem do isolate).
const inMemorySignalLogFallback = new InMemorySignalLogStore();
function getSignalLogStore(env: Env): SignalLogStore {
  return env.DB ? new D1SignalLogStore(env.DB) : inMemorySignalLogFallback;
}

// Não gravamos um sinal a cada poll do frontend (a cada 15s) — só um por
// símbolo a cada SIGNAL_DEBOUNCE_MS, para não encher a tabela com
// duplicatas quase idênticas do mesmo contexto de mercado.
const SIGNAL_DEBOUNCE_MS = 60_000;

const MAX_ANALYSIS_HOURS = 24;
const MIN_ANALYSIS_HOURS = 0.05; // ~3 minutos
const MAX_BACKTEST_HOURS = 24 * 14; // até 2 semanas de sinais acumulados

function withCors(resp: Response): Response {
  const headers = new Headers(resp.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(resp.body, { status: resp.status, headers });
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function numberParam(url: URL, name: string, fallback: number, min: number, max: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return clamp(parsed, min, max);
}

function buildAnalysisConfig(url: URL): FullAnalysisConfig {
  return {
    ...DEFAULT_ANALYSIS_CONFIG,
    binSize: numberParam(url, "binSize", DEFAULT_ANALYSIS_CONFIG.binSize, 0.01, 1000),
    windowMs: numberParam(url, "windowMs", DEFAULT_ANALYSIS_CONFIG.windowMs, 1_000, 3_600_000),
    pivotLength: Math.round(numberParam(url, "pivotLength", DEFAULT_ANALYSIS_CONFIG.pivotLength, 1, 50)),
    useAdaptiveThresholds: url.searchParams.get("fixedThresholds") !== "1",
  };
}

async function fetchTradesFromGateway(
  env: Env,
  symbol: string,
  fromMs: number,
  toMs: number
): Promise<MarketTrade[]> {
  const id = env.MARKET_DATA_GATEWAY.idFromName(symbol);
  const stub = env.MARKET_DATA_GATEWAY.get(id);
  const resp = await stub.fetch(`https://gateway.internal/trades?symbol=${symbol}&from=${fromMs}&to=${toMs}`);
  if (!resp.ok) {
    throw new Error(`Falha ao consultar trades armazenados (HTTP ${resp.status}).`);
  }
  const body = (await resp.json()) as { trades: MarketTrade[] };
  return body.trades;
}

async function handleAnalysisSummary(url: URL, symbol: string, env: Env): Promise<Response> {
  const hours = numberParam(url, "hours", 1, MIN_ANALYSIS_HOURS, MAX_ANALYSIS_HOURS);
  const now = Date.now();
  const fromMs = now - hours * 60 * 60 * 1000;
  const toMs = now;

  const id = env.MARKET_DATA_GATEWAY.idFromName(symbol);
  const stub = env.MARKET_DATA_GATEWAY.get(id);

  const [tradesResp, diagnosticsResp] = await Promise.all([
    stub.fetch(`https://gateway.internal/trades?symbol=${symbol}&from=${fromMs}&to=${toMs}`),
    stub.fetch(`https://gateway.internal/diagnostics?symbol=${symbol}`),
  ]);

  if (!tradesResp.ok) {
    return Response.json(
      { error: "Falha ao consultar trades armazenados para este período." },
      { status: 502 }
    );
  }

  const tradesBody = (await tradesResp.json()) as { trades: MarketTrade[] };
  const diagnosticsBody = diagnosticsResp.ok
    ? ((await diagnosticsResp.json()) as { lastPrice: number | null })
    : { lastPrice: null };

  const config = buildAnalysisConfig(url);
  const summary = runFullAnalysisPipeline(
    symbol,
    tradesBody.trades,
    diagnosticsBody.lastPrice,
    fromMs,
    toMs,
    config
  );

  // Grava o sinal no histórico (ver docs/ARCHITECTURE.md, seção sobre
  // assertividade) — só quando há direção definida e dados suficientes,
  // e respeitando o debounce para não encher a tabela de duplicatas.
  // Uma falha aqui NUNCA deve derrubar a resposta da análise em si.
  try {
    if (summary.confluence && summary.confluence.direction !== "neutral" && !summary.confluence.insufficientData) {
      const store = getSignalLogStore(env);
      const latest = await store.latestTimestamp(symbol);
      if (latest === null || now - latest >= SIGNAL_DEBOUNCE_MS) {
        await store.insert({
          symbol,
          timestamp: summary.generatedAt,
          windowMs: config.windowMs,
          candleWindowStart: summary.latestCandle?.windowStart ?? 0,
          entryPrice: summary.currentPrice ?? 0,
          direction: summary.confluence.direction as "bullish" | "bearish",
          score: summary.confluence.score,
          confidenceLevel: summary.confluence.confidenceLevel,
          reasons: summary.confluence.reasons,
          poc: summary.volumeProfile?.poc ?? null,
          vah: summary.volumeProfile?.vah ?? null,
          val: summary.volumeProfile?.val ?? null,
          delta: summary.latestCandle?.delta ?? 0,
          imbalanceSummary: summary.imbalance?.zones[0]?.classification ?? null,
          marketStructureDirection: summary.marketStructure?.finalDirection ?? "neutral",
        });
      }
    }
  } catch (err) {
    logger.error("Worker", "Falha ao gravar sinal no histórico (análise em si não foi afetada)", {
      symbol,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return Response.json(summary);
}

function findCandleIndexAtOrBefore(candles: OrderFlowCandle[], timestamp: number): number | null {
  let idx: number | null = null;
  for (let i = 0; i < candles.length; i++) {
    if (candles[i].windowStart <= timestamp) idx = i;
    else break;
  }
  return idx;
}

async function handleBacktestResults(url: URL, symbol: string, env: Env): Promise<Response> {
  const hours = numberParam(url, "hours", 24, 1, MAX_BACKTEST_HOURS);
  const horizonsRaw = url.searchParams.get("horizons") ?? "1,3,5,10";
  const horizons = horizonsRaw
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  const windowMs = numberParam(url, "windowMs", DEFAULT_ANALYSIS_CONFIG.windowMs, 1_000, 3_600_000);

  const now = Date.now();
  const fromMs = now - hours * 60 * 60 * 1000;

  const store = getSignalLogStore(env);
  const signals = await store.queryRange(symbol, fromMs, now);

  if (signals.length === 0) {
    return Response.json({
      symbol,
      signalsFound: 0,
      setupsEvaluable: 0,
      horizonResults: [],
      warnings: [
        "Nenhum sinal histórico gravado ainda para este período. O histórico começa a se acumular a partir de agora — volte depois de deixar o sistema rodando por mais tempo.",
      ],
    });
  }

  const trades = await fetchTradesFromGateway(env, symbol, fromMs, now);
  const candles = buildOrderFlowCandles(trades, { windowMs, resetMode: { kind: "never" } });

  const setups: BacktestSetup[] = [];
  for (const signal of signals) {
    const candleIndex = findCandleIndexAtOrBefore(candles, signal.timestamp);
    if (candleIndex === null) continue; // sem candle reconstruído correspondente -> não inventamos, pulamos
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

  const backtestResult = runBacktest(setups, candles, {
    horizons,
    exitRule: { kind: "excursionOnly" },
  });

  const warnings: string[] = [];
  if (setups.length < 30) {
    warnings.push(
      `Amostra pequena (${setups.length} setup(s) avaliável(is)) — não trate isto como uma taxa de acerto confiável. Junte mais histórico real antes de tirar qualquer conclusão.`
    );
  }
  if (signals.length > setups.length) {
    warnings.push(
      `${signals.length - setups.length} sinal(is) não puderam ser avaliados por falta de candle reconstruído correspondente.`
    );
  }

  return Response.json({
    symbol,
    signalsFound: signals.length,
    setupsEvaluable: setups.length,
    ...backtestResult,
    warnings,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }));
    }

    const clientIp = request.headers.get("CF-Connecting-IP") ?? "unknown";
    if (rateLimiter.isRateLimited(clientIp)) {
      logger.warn("Worker", "Requisição bloqueada por rate limit", { clientIp });
      return withCors(
        Response.json(
          { error: "Limite de requisições excedido. Tente novamente em instantes." },
          { status: 429 }
        )
      );
    }

    const url = new URL(request.url);

    // Rota de análise consolidada: roda os engines sobre trades reais
    // armazenados, devolve um resumo único, e grava um sinal no
    // histórico quando há direção definida (ver handleAnalysisSummary).
    //   GET /api/analysis/:symbol/summary?hours=1&binSize=1&windowMs=60000&pivotLength=3
    const analysisMatch = url.pathname.match(/^\/api\/analysis\/([A-Za-z0-9]+)\/summary$/);
    if (analysisMatch) {
      const symbol = analysisMatch[1].toUpperCase();
      if (!ALLOWED_SYMBOLS.has(symbol)) {
        return withCors(
          Response.json(
            { error: `Símbolo não suportado: ${symbol}. Suportados: ${[...ALLOWED_SYMBOLS].join(", ")}` },
            { status: 400 }
          )
        );
      }
      try {
        const response = await handleAnalysisSummary(url, symbol, env);
        return withCors(response);
      } catch (err) {
        logger.error("Worker", "Falha ao gerar resumo de análise", {
          symbol,
          error: err instanceof Error ? err.message : String(err),
        });
        return withCors(
          Response.json({ error: "Falha interna ao gerar a análise." }, { status: 500 })
        );
      }
    }

    // Rota de backtesting: avalia o histórico de sinais já gravados
    // contra o que realmente aconteceu depois, com sampleSize sempre
    // explícito — nunca uma taxa sem o tamanho da amostra ao lado.
    //   GET /api/backtest/:symbol/results?hours=24&horizons=1,3,5,10
    const backtestMatch = url.pathname.match(/^\/api\/backtest\/([A-Za-z0-9]+)\/results$/);
    if (backtestMatch) {
      const symbol = backtestMatch[1].toUpperCase();
      if (!ALLOWED_SYMBOLS.has(symbol)) {
        return withCors(
          Response.json(
            { error: `Símbolo não suportado: ${symbol}. Suportados: ${[...ALLOWED_SYMBOLS].join(", ")}` },
            { status: 400 }
          )
        );
      }
      try {
        const response = await handleBacktestResults(url, symbol, env);
        return withCors(response);
      } catch (err) {
        logger.error("Worker", "Falha ao gerar resultados de backtest", {
          symbol,
          error: err instanceof Error ? err.message : String(err),
        });
        return withCors(
          Response.json({ error: "Falha interna ao gerar o backtest." }, { status: 500 })
        );
      }
    }

    // Rotas do gateway (Etapa 2): repassadas diretamente ao Durable Object.
    //   GET /api/gateway/:symbol/diagnostics
    //   GET /api/gateway/:symbol/connect
    //   GET /api/gateway/:symbol/ws   (upgrade websocket para o frontend)
    //   GET /api/gateway/:symbol/trades?from=...&to=...
    const gatewayMatch = url.pathname.match(
      /^\/api\/gateway\/([A-Za-z0-9]+)\/(diagnostics|connect|ws|trades)$/
    );

    if (!gatewayMatch) {
      return withCors(
        Response.json(
          {
            error:
              "Rota não encontrada. Use /api/gateway/:symbol/diagnostics|connect|ws|trades, /api/analysis/:symbol/summary ou /api/backtest/:symbol/results",
          },
          { status: 404 }
        )
      );
    }

    const [, rawSymbol, action] = gatewayMatch;
    const symbol = rawSymbol.toUpperCase();

    if (!ALLOWED_SYMBOLS.has(symbol)) {
      return withCors(
        Response.json(
          { error: `Símbolo não suportado nesta etapa: ${symbol}. Suportados: ${[...ALLOWED_SYMBOLS].join(", ")}` },
          { status: 400 }
        )
      );
    }

    const id = env.MARKET_DATA_GATEWAY.idFromName(symbol);
    const stub = env.MARKET_DATA_GATEWAY.get(id);

    const forwardUrl = new URL(request.url);
    forwardUrl.pathname = `/${action}`;
    forwardUrl.searchParams.set("symbol", symbol);

    logger.info("Worker", "Roteando requisição para MarketDataGateway", {
      symbol,
      action,
    });

    const doResponse = await stub.fetch(new Request(forwardUrl.toString(), request));

    // Upgrades de WebSocket não podem ter headers CORS reescritos da mesma
    // forma (status 101) — repassamos diretamente.
    if (doResponse.status === 101) {
      return doResponse;
    }

    return withCors(doResponse);
  },
};
