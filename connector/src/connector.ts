import WebSocket from "ws";
import {
  buildAggTradeStreamUrl,
  buildAggTradesRestUrl,
  isAggTradeMessage,
  isRestAggTrade,
  normalizeAggTrade,
  normalizeRestAggTrade,
} from "./binance-mapper";
import { BarAggregator } from "./bars/aggregator";
import { TradeSequenceTracker } from "./trade-sequence-tracker";
import { computeBackoffMs } from "./backoff";
import { logger } from "./logger";
import type { MarketTrade } from "./types";
import { loadBotConfig } from "./bot/config";
import { EventReporter } from "./bot/events";
import { TradingBot } from "./bot/bot";
import { Notifier } from "./notify/notifier";
import { loadNotifyConfig } from "./notify/config";

const SYMBOL = (process.env.SYMBOL ?? "BTCUSDT").toUpperCase();
const WORKER_URL = process.env.WORKER_URL ?? "http://localhost:8787";
const INGEST_TOKEN = process.env.INGEST_TOKEN ?? "";
/** Envio das barras de 1 minuto ao Worker (a barra do minuto corrente é regravada a cada envio). */
const FLUSH_INTERVAL_MS = 15_000;
const BARS_PER_POST = 30;
const POST_TIMEOUT_MS = 20_000;
/** Backfill: no máximo 20 páginas de 1000 negócios por buraco (peso 20 cada na Binance). */
const MAX_BACKFILL_PAGES = 20;
const STALE_CONNECTION_MS = 20_000;
const HEALTH_CHECK_INTERVAL_MS = 5_000;
const MAX_BACKFILL_ATTEMPTS = 3;
/** Sobrescreve a base dos streams de mercado (padrão: rota /market oficial). */
const WS_BASE = process.env.BINANCE_WS_BASE?.trim() || undefined;
/** Largura das faixas de preço das barras (padrão: automática, ~0,002% do preço — BTC = 1 USDT). */
const BAR_PRICE_BIN = Number(process.env.BAR_PRICE_BIN ?? "") > 0 ? Number(process.env.BAR_PRICE_BIN) : null;

if (!INGEST_TOKEN) {
  logger.error("INGEST_TOKEN não configurado (.env). Encerrando — nunca envie dados sem autenticação.");
  process.exit(1);
}

let ws: WebSocket | null = null;
let reconnectAttempt = 0;
let lastMessageReceivedAt = Date.now();
/** Conexões seguidas que abriram mas não entregaram NENHUM trade. */
let silentConnections = 0;
let tradesOnThisConnection = 0;
const tracker = new TradeSequenceTracker();
/** Negócios viram barras de 1 minuto aqui; o Worker grava ~1 linha por minuto (cabe no D1 grátis). */
const aggregator = new BarAggregator(SYMBOL, BAR_PRICE_BIN);
let flushing = false;
let flushFailures = 0;
let barsPerPost = BARS_PER_POST;

async function postBars(bars: unknown[]): Promise<void> {
  const resp = await fetch(`${WORKER_URL}/api/ingest/${SYMBOL}/bars`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${INGEST_TOKEN}`,
    },
    body: JSON.stringify({ bars }),
    signal: AbortSignal.timeout(POST_TIMEOUT_MS),
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new Error(`HTTP ${resp.status}: ${text.slice(0, 300)}`);
  }
}

/** Um envio por vez; em partes de 30 barras; falha = as barras voltam a ficar pendentes. */
async function flush(): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    aggregator.prune();
    for (let round = 0; round < 50; round++) {
      const bars = aggregator.takeDirty(barsPerPost);
      if (bars.length === 0) break;
      try {
        await postBars(bars);
        if (flushFailures > 0) logger.info("Envio ao Worker normalizado", { symbol: SYMBOL, afterFailures: flushFailures });
        flushFailures = 0;
        if (barsPerPost < BARS_PER_POST) barsPerPost = Math.min(BARS_PER_POST, barsPerPost * 2);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.startsWith("HTTP 413")) {
          // Lote grande demais: divide. Uma barra sozinha grande demais é descartada
          // (com aviso) — senão ela travaria o envio de todas as mais novas.
          if (bars.length === 1) {
            logger.error("Barra recusada pelo Worker por tamanho — descartada para não travar o envio", { symbol: SYMBOL, minute: bars[0].minute });
            continue;
          }
          barsPerPost = Math.max(1, Math.floor(bars.length / 2));
          aggregator.markDirty(bars.map((b) => b.minute));
          continue;
        }
        aggregator.markDirty(bars.map((b) => b.minute));
        flushFailures++;
        logger.error("Falha ao enviar barras ao Worker — ficam pendentes para nova tentativa", {
          symbol: SYMBOL,
          bars: bars.length,
          pending: aggregator.pendingCount(),
          error: err instanceof Error ? err.message : String(err),
        });
        break;
      }
    }
  } finally {
    flushing = false;
  }
}

/**
 * Backfill real via REST quando um gap é detectado. Nunca preenche com
 * dado inventado — se a Binance não tiver mais o intervalo disponível,
 * o gap fica sem recuperação (registrado apenas no log local).
 */
async function attemptBackfill(fromId: number, toId: number): Promise<void> {
  let next = fromId;
  let recovered = 0;
  for (let page = 0; page < MAX_BACKFILL_PAGES && next < toId; page++) {
    let rows: unknown[] | null = null;
    for (let attempt = 1; attempt <= MAX_BACKFILL_ATTEMPTS && rows === null; attempt++) {
      try {
        const resp = await fetch(buildAggTradesRestUrl(SYMBOL, next, 1000), { signal: AbortSignal.timeout(10_000) });
        if (!resp.ok) throw new Error(`REST backfill respondeu ${resp.status}`);
        const body = (await resp.json()) as unknown;
        rows = Array.isArray(body) ? body : [];
      } catch (err) {
        logger.warn(`Tentativa de backfill ${attempt} falhou`, { symbol: SYMBOL, error: err instanceof Error ? err.message : String(err) });
      }
    }
    if (rows === null) break;
    if (rows.length === 0) break; // janela indisponível na Binance
    let maxId = next;
    for (const row of rows) {
      if (!isRestAggTrade(row) || row.a < fromId || row.a >= toId) continue;
      try {
        aggregator.add(normalizeRestAggTrade(row, SYMBOL));
        recovered++;
      } catch {
        /* linha inválida: ignorada, nunca inventada */
      }
      if (row.a > maxId) maxId = row.a;
    }
    if (maxId <= next) break;
    next = maxId + 1;
  }
  const missing = toId - fromId;
  if (recovered >= missing) {
    logger.info("Backfill concluído com dados reais da API REST", { symbol: SYMBOL, fromId, toId, recovered });
  } else {
    logger.error("Backfill parcial — parte do buraco ficou sem recuperação (nada é inventado)", {
      symbol: SYMBOL,
      fromId,
      toId,
      recovered,
      missing,
    });
  }
}

function handleMessage(raw: WebSocket.RawData): void {
  lastMessageReceivedAt = Date.now();

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString());
  } catch {
    logger.warn("Mensagem não-JSON recebida, descartada", { symbol: SYMBOL });
    return;
  }

  if (!isAggTradeMessage(parsed)) return; // outras mensagens (ex.: confirmação de subscribe), ignoradas

  let trade: MarketTrade;
  try {
    trade = normalizeAggTrade(parsed);
  } catch (err) {
    logger.error("Trade real recebido mas falhou normalização", {
      symbol: SYMBOL,
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  const result = tracker.next(parsed.a, trade.tradeId);
  if (!result.accepted) {
    logger.debug("Trade duplicado ou fora de ordem descartado", { symbol: SYMBOL, tradeId: trade.tradeId });
    return;
  }

  if (result.gap) {
    logger.warn("Gap de sequência detectado", { symbol: SYMBOL, gap: result.gap });
    const fromId = Number.parseInt(result.gap.fromTradeId, 10) + 1;
    attemptBackfill(fromId, parsed.a).catch((err) =>
      logger.error("Backfill falhou de forma inesperada", { symbol: SYMBOL, error: String(err) })
    );
  }

  if (tradesOnThisConnection++ === 0) {
    // Só agora a conexão provou que funciona: zera backoff e o contador de silêncio.
    reconnectAttempt = 0;
    silentConnections = 0;
    logger.info("Primeiro trade real recebido nesta conexão", { symbol: SYMBOL, tradeId: trade.tradeId });
  }
  aggregator.add(trade);
}

function connect(): void {
  logger.info("Conectando à Binance...", { symbol: SYMBOL });
  const url = buildAggTradeStreamUrl(SYMBOL, WS_BASE);
  tradesOnThisConnection = 0;
  // A conexão nova ganha o prazo inteiro antes do teste de "conexão morta".
  lastMessageReceivedAt = Date.now();
  const socket = new WebSocket(url);
  ws = socket;

  socket.on("open", () => {
    if (ws !== socket) return;
    logger.info("Conectado ao stream real da Binance", { symbol: SYMBOL, url });
    lastMessageReceivedAt = Date.now();
  });

  socket.on("message", (data) => {
    if (ws !== socket) return; // ignora eventos de um socket que não é mais o ativo
    handleMessage(data);
  });

  socket.on("close", (code, reason) => {
    if (ws !== socket) return;
    noteSilentConnection();
    logger.warn("Conexão com a Binance fechada", { symbol: SYMBOL, code, reason: reason.toString() });
    ws = null;
    scheduleReconnect();
  });

  socket.on("error", (err) => {
    if (ws !== socket) return;
    logger.error("Erro de WebSocket", { symbol: SYMBOL, error: err.message });
  });
}

function scheduleReconnect(): void {
  reconnectAttempt += 1;
  const delay = computeBackoffMs(reconnectAttempt);
  logger.info("Agendando reconexão com backoff", { symbol: SYMBOL, attempt: reconnectAttempt, delayMs: delay });
  setTimeout(connect, delay);
}

function noteSilentConnection(): void {
  if (tradesOnThisConnection > 0) return;
  silentConnections += 1;
  if (silentConnections >= 3) {
    logger.error(
      "A conexão abre mas NENHUM trade chega (3 conexões seguidas). Causas prováveis: URL de stream errada " +
        "(a Binance exige a rota /market desde 2026-04-23), região bloqueada ou símbolo inválido. Nenhum dado será inventado.",
      { symbol: SYMBOL, url: buildAggTradeStreamUrl(SYMBOL, WS_BASE), silentConnections }
    );
  }
}

/** Heartbeat: se nenhuma mensagem chegou recentemente, força reconexão (com backoff). */
setInterval(() => {
  if (ws && Date.now() - lastMessageReceivedAt > STALE_CONNECTION_MS) {
    logger.warn("Conexão parece morta (sem mensagens recentes) — forçando reconexão", { symbol: SYMBOL });
    const stale = ws;
    ws = null;
    noteSilentConnection();
    stale.terminate(); // close() espera o aperto de mão de fechamento — numa conexão morta, isso pode não vir nunca
    scheduleReconnect();
  }
}, HEALTH_CHECK_INTERVAL_MS);

setInterval(() => {
  flush().catch((err) => logger.error("Erro inesperado no flush periódico", { error: String(err) }));
}, FLUSH_INTERVAL_MS);

let bot: TradingBot | null = null;
let botEvents: EventReporter | null = null;

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Recebido ${signal} — finalizando envio pendente antes de encerrar...`, { symbol: SYMBOL });
  ws?.close();
  // Espera o ciclo do robô terminar: nunca corta uma entrada entre a ordem e o stop.
  // Parar o bot NÃO cancela stops/alvos já colocados na Binance.
  const hardExit = setTimeout(() => process.exit(1), 25_000);
  await bot?.stop();
  await flush();
  await botEvents?.flush();
  clearTimeout(hardExit);
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

logger.info("Connector iniciado", { symbol: SYMBOL, workerUrl: WORKER_URL });
connect();

/**
 * Bot de sinais/execução — desligado por padrão. Liga com BOT_ENABLED=true.
 * Qualquer erro de configuração impede só o bot de iniciar; a coleta de
 * trades acima continua funcionando normalmente.
 */
if (["1", "true", "sim", "yes", "on"].includes((process.env.BOT_ENABLED ?? "").trim().toLowerCase())) {
  try {
    const cfg = loadBotConfig();
    botEvents = new EventReporter(cfg.mode, WORKER_URL, INGEST_TOKEN);
    botEvents.start();
    try {
      const notifier = new Notifier(loadNotifyConfig(), cfg.mode, { workerUrl: WORKER_URL, token: INGEST_TOKEN });
      if (notifier.channels.length > 0) {
        botEvents.onEvent = (e) => notifier.handle(e);
        notifier.start();
        logger.info(`Avisos ligados: ${notifier.channels.join(", ")}`);
      } else {
        logger.info("Avisos desligados (nenhum canal configurado).");
      }
    } catch (err) {
      botEvents.emit(cfg.symbols[0], "error", "warning", `Avisos NÃO ligados: ${(err as Error).message}`);
    }
    bot = new TradingBot(cfg, botEvents, { workerUrl: WORKER_URL, token: INGEST_TOKEN });
    bot.start().catch((err) => {
      botEvents?.emit(cfg.symbols[0], "bot_config_error", "critical", `Bot não iniciou: ${(err as Error).message}`);
      void bot?.stop();
    });
  } catch (err) {
    logger.error("Configuração do bot inválida — bot NÃO iniciado (coleta de trades segue normal)", {
      error: (err as Error).message,
    });
  }
} else {
  logger.info("Bot desligado (BOT_ENABLED não é true) — apenas coleta de trades.");
}
