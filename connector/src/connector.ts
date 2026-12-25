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
import { loadBotConfig, type TradingMode } from "./bot/config";
import { ControlSource, type ControlState } from "./bot/control";
import { EventReporter } from "./bot/events";
import { TradingBot } from "./bot/bot";
import { latency } from "./bot/latency";
import { Notifier } from "./notify/notifier";
import { loadNotifyConfig } from "./notify/config";
import { AiDesk } from "./ai/desk";
import { ClaudeBudget, workerSpendStore } from "./ai/budget";
import { loadClaude, loadProviders } from "./ai/providers";
import { AiWatcher } from "./ai/watcher";
import { FuturesClient, FUTURES_PROD_URL } from "./exchange/futures-client";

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

if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)([:/]|$)/i.test(WORKER_URL)) {
  logger.error("WORKER_URL precisa começar com https:// — em http o INGEST_TOKEN viajaria sem criptografia. Encerrando.");
  process.exit(1);
}

let ws: WebSocket | null = null;
/** false = PARAR TUDO: nenhuma conexão com a Binance e nenhum envio de dados ao Worker. */
let collectorActive = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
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
  if (flushing || !collectorActive) return;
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

  // Atraso real do stream: hora do evento na Binance → chegada aqui (descontada a diferença de relógio, quando conhecida).
  const eventTime = (parsed as unknown as { E?: number }).E;
  if (typeof eventTime === "number") {
    const d = Date.now() + (latency.clockOffsetMs ?? 0) - eventTime;
    if (d > -5_000 && d < 60_000) latency.add("stream", Math.max(0, d));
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
  if (!collectorActive) return;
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
  if (!collectorActive) return;
  reconnectAttempt += 1;
  const delay = computeBackoffMs(reconnectAttempt);
  logger.info("Agendando reconexão com backoff", { symbol: SYMBOL, attempt: reconnectAttempt, delayMs: delay });
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
}

/**
 * PARAR TUDO / religar. Parado: fecha o stream da Binance, cancela a reconexão e
 * não envia mais nada ao Worker. Ao religar, a coleta recomeça do zero — o buraco
 * do período parado fica sem dados (nunca é preenchido com dado inventado).
 */
function setCollectorActive(on: boolean): void {
  if (on === collectorActive) return;
  collectorActive = on;
  if (!on) {
    logger.warn("PARAR TUDO: coleta de mercado parada (stream fechado, nenhum envio ao Worker).", { symbol: SYMBOL });
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    const stale = ws;
    ws = null; // antes de fechar: o "close" do socket antigo é ignorado e não agenda reconexão
    stale?.terminate();
    return;
  }
  logger.info("Coleta de mercado religada.", { symbol: SYMBOL });
  tracker.reset();
  reconnectAttempt = 0;
  connect();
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
  if (!collectorActive) return;
  flush().catch((err) => logger.error("Erro inesperado no flush periódico", { error: String(err) }));
}, FLUSH_INTERVAL_MS);

const BOT_ON = ["1", "true", "sim", "yes", "on"].includes((process.env.BOT_ENABLED ?? "").trim().toLowerCase());
const STATUS_EVERY_MS = 30_000;
const RECONCILE_EVERY_MS = 5_000;
const STANDALONE_POLL_MS = 10_000;
/** Depois de PARAR TUDO: por quanto tempo ainda pergunta ao painel (padrão 60 s) e, opcionalmente, de quanto em quanto espia depois (0 = nunca). */
const STOP_POLL_WINDOW_MS = Math.max(0, Number(process.env.STOP_POLL_WINDOW_SECONDS ?? "60")) * 1000 || 60_000;
const STOP_WAKE_MS = Math.max(0, Number(process.env.STOP_WAKE_MINUTES ?? "0") || 0) * 60_000;

let bot: TradingBot | null = null;
/** Quem tem chave no Railway decide as entradas junto com as regras. */
const claude = loadClaude();
const aiDesk = new AiDesk(
  loadProviders(),
  Math.max(1, Number(process.env.AI_MAX_PER_DAY) || 40),
  claude && { arbiter: claude, budget: new ClaudeBudget(workerSpendStore(WORKER_URL, INGEST_TOKEN)) }
);
let botEvents: EventReporter | null = null;
let notifier: Notifier | null = null;
let botMode: TradingMode | null = null;
/** Leitura do controle quando NÃO há robô rodando (BOT_ENABLED=false ou durante a troca de modo). */
const standalone = new ControlSource(WORKER_URL, fetch, INGEST_TOKEN);
let standaloneAt = 0;
let lastModeProblem = "";
/** Quando o PARAR TUDO foi visto pela primeira vez sem robô rodando (para a janela de 1 min do coletor). */
let standaloneStopSince: number | null = null;
let standaloneWakeAt = 0;
let lastStatusState = "";

/** Mesma frase na partida e na troca: o aviso aparece uma vez só no painel. */
function modeProblemText(want: TradingMode, err: Error, running: TradingMode | null): string {
  return `Modo ${want.toUpperCase()} NÃO foi ligado: ${err.message} O robô continua em ${String(running ?? "nenhum").toUpperCase()}.`;
}

function currentControl(): ControlState {
  return bot ? bot.controlState : standalone.get();
}

/** Modo escolhido no aplicativo. Sem escolha = PAPER (conta demo): o TRADING_MODE do Railway não liga dinheiro sozinho. */
function wantedMode(c: ControlState): TradingMode {
  return c.mode ?? "paper";
}

function startBot(mode: TradingMode): void {
  const cfg = loadBotConfig(process.env, mode); // lança se faltar chave/confirmação: nada é ligado pela metade
  botEvents = new EventReporter(cfg.mode, WORKER_URL, INGEST_TOKEN);
  botEvents.start();
  try {
    notifier = new Notifier(loadNotifyConfig(), cfg.mode, { workerUrl: WORKER_URL, token: INGEST_TOKEN });
    if (notifier.channels.length > 0) {
      botEvents.onEvent = (e) => notifier?.handle(e);
      notifier.start();
      logger.info(`Avisos ligados: ${notifier.channels.join(", ")}`);
    } else {
      logger.info("Avisos desligados (nenhum canal configurado).");
    }
  } catch (err) {
    botEvents.emit(cfg.symbols[0], "error", "warning", `Avisos NÃO ligados: ${(err as Error).message}`);
  }
  const b = new TradingBot(cfg, botEvents, { workerUrl: WORKER_URL, token: INGEST_TOKEN, stopPollWindowMs: STOP_POLL_WINDOW_MS, stopWakeMs: STOP_WAKE_MS }, aiDesk);
  bot = b;
  botMode = cfg.mode;
  b.start().catch((err) => {
    // Robô que não subiu NÃO pode continuar aparecendo como "operando": sai de cena e tenta de novo daqui a pouco.
    lastStartFailAt = Date.now();
    startFailures++;
    const wait = Math.round(startRetryMs() / 1000);
    botEvents?.emit(cfg.symbols[0], "bot_config_error", "critical", `Bot não iniciou: ${(err as Error).message}. Nova tentativa em ${wait} s.`);
    if (bot === b) {
      void stopBot();
    } else void b.stop();
  });
}

/** Tentativas de religar depois de falha na partida: 30 s, 60 s, 120 s… até 10 min. */
let lastStartFailAt = 0;
let startFailures = 0;
const startRetryMs = () => Math.min(600_000, 30_000 * 2 ** Math.max(0, startFailures - 1));

/** Para o robô atual. Não cancela stops/alvos já colocados na Binance. */
async function stopBot(): Promise<void> {
  const b = bot;
  const ev = botEvents;
  notifier?.stop();
  notifier = null;
  bot = null;
  botMode = null;
  await b?.stop();
  await ev?.flush();
  ev?.stop();
  botEvents = null;
}

const statusKey = (state: string, positions: Array<{ symbol: string; openedAt: number }> = []) => [state, ...positions.map((p) => `${p.symbol}@${p.openedAt}`)].join("|");

async function postStatus(): Promise<void> {
  if (bot && bot.snapshot().state !== "stopped") void bot.persistDemo().catch(() => undefined);
  const snap = bot
    ? bot.snapshot()
    : {
        mode: null,
        state: (currentControl().stopAll ? "stopped" : "collecting") as "stopped" | "collecting",
        symbols: [SYMBOL],
        intervals: [] as string[],
        strategies: [] as string[],
        openPositions: 0,
        ai: null,
        positions: [],
        startedAt: null,
        latency: latency.snapshot(),
      };
  // Parado: um único aviso "parei" (para o painel confirmar) e depois silêncio.
  if (snap.state === "stopped") {
    if (lastStatusState === statusKey("stopped")) return;
  }
  lastStatusState = statusKey(snap.state, snap.positions);
  try {
    const resp = await fetch(`${WORKER_URL}/api/ingest/bot-status`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${INGEST_TOKEN}` },
      body: JSON.stringify({ status: { botId: SYMBOL, ...snap } }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  } catch (err) {
    lastStatusState = ""; // tenta de novo no próximo envio periódico (30 s)
    logger.warn("Não consegui enviar o status do robô ao Worker", { error: (err as Error).message });
  }
}

const aiWatcher = new AiWatcher(new FuturesClient({ baseUrl: FUTURES_PROD_URL }), aiDesk);

let reconciling = false;
/**
 * A cada 5 s: aplica o PARAR TUDO à coleta de mercado e, SÓ com tudo parado, troca o robô de
 * modo (Paper/Testnet/Real) conforme a escolha do aplicativo. No Real só se o connector tiver
 * chave e confirmação. Religar tudo e Liberar são sempre ações manuais.
 */
async function reconcileRuntime(): Promise<void> {
  if (reconciling || shuttingDown) return;
  reconciling = true;
  try {
    if (!bot && Date.now() - standaloneAt >= STANDALONE_POLL_MS) {
      const stoppedNow = standalone.get().stopAll;
      if (!stoppedNow) standaloneStopSince = null;
      else if (standaloneStopSince === null) standaloneStopSince = Date.now();
      // Parado há mais que a janela: para de perguntar ao painel (só reiniciando o serviço, ou STOP_WAKE_MINUTES).
      const dormant = stoppedNow && standaloneStopSince !== null && Date.now() - standaloneStopSince > STOP_POLL_WINDOW_MS;
      const wake = dormant && STOP_WAKE_MS > 0 && Date.now() - standaloneWakeAt >= STOP_WAKE_MS;
      if (!dormant || wake) {
        standaloneAt = Date.now();
        if (wake) standaloneWakeAt = Date.now();
        await standalone.refresh();
      }
    }
    const c = currentControl();
    setCollectorActive(!c.stopAll);
    const ev = botEvents;
    if (bot && ev) void aiWatcher.tick(c.stopAll ? null : bot.aiWatch, (...a) => ev.emit(...a));
    // Parado, os avisos periódicos (presença/ausência) também calam; os avisos de eventos continuam.
    if (notifier) {
      if (c.stopAll) notifier.stop();
      else notifier.start();
    }
    // Mudou o estado (liberado, pausado, parado...)? Avisa o painel na hora, sem esperar os 30 s.
    // Abriu ou fechou operação: idem, para o acompanhamento ao vivo não atrasar.
    const snap = bot?.snapshot();
    const nowState = statusKey(snap?.state ?? (c.stopAll ? "stopped" : "collecting"), snap?.positions);
    if (lastStatusState !== "" && nowState !== lastStatusState) void postStatus();
    if (!BOT_ON) return;

    const want = wantedMode(c);
    if (bot && want === botMode) {
      lastModeProblem = "";
      if (startFailures > 0 && bot.snapshot().startedAt !== null) startFailures = 0; // subiu: zera a espera
      return;
    }
    if (!bot && startFailures > 0 && Date.now() - lastStartFailAt < startRetryMs()) return; // esperando para tentar de novo
    // O robô NUNCA troca de modo sozinho com o mercado rodando: só com PARAR TUDO ativo
    // (posições do robô já fechadas, conta largada). Depois, Religar tudo e Liberar são manuais.
    if (bot && !c.stopAll) return;
    try {
      loadBotConfig(process.env, want); // valida antes de largar o robô atual
    } catch (err) {
      const msg = modeProblemText(want, err as Error, botMode);
      if (msg !== lastModeProblem) {
        lastModeProblem = msg;
        if (botEvents) botEvents.emit(SYMBOL, "error", "warning", msg);
        else logger.error(msg);
      }
      if (!bot) {
        // Sem robô nenhum: sobe em PAPEL (seguro) para o painel poder mostrar o problema.
        startBot("paper");
      }
      return;
    }
    lastModeProblem = "";
    const from = botMode;
    await stopBot();
    startBot(want);
    logger.info(`Robô trocado de ${from ?? "nenhum"} para ${want}.`);
  } catch (err) {
    logger.error("Falha ao reconciliar o estado do aplicativo", { error: (err as Error).message });
  } finally {
    reconciling = false;
  }
}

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

/**
 * Partida: lê o controle do aplicativo ANTES de abrir qualquer conexão (o painel pode
 * ter mandado parar enquanto o connector estava fora). O padrão é PAPER.
 */
async function boot(): Promise<void> {
  logger.info("Connector iniciado", { symbol: SYMBOL, workerUrl: WORKER_URL });
  let attempts = 0;
  for (;;) {
    const r = await standalone.refresh();
    standaloneAt = Date.now();
    if (!r.errors?.length) break;
    attempts++;
    if (attempts >= 3) {
      // Sem ler o controle, o padrão é PAPER (conta demo): nunca sobe com dinheiro às cegas.
      logger.warn("Worker fora do ar na partida — seguindo em PAPER (conta demo) até conseguir ler o controle.", { errors: r.errors });
      break;
    }
    await new Promise((res) => setTimeout(res, 5_000));
  }
  const c = standalone.get();
  setCollectorActive(!c.stopAll);
  if (c.stopAll) logger.warn("PARAR TUDO está ativo no aplicativo: o connector sobe parado (nenhuma leitura de mercado).");

  if (BOT_ON) {
    // Qualquer erro de configuração impede só o bot de iniciar; a coleta de trades continua normal.
    try {
      startBot(wantedMode(c));
    } catch (err) {
      logger.error("Configuração do bot inválida — subindo em PAPEL (coleta de trades segue normal)", { error: (err as Error).message });
      try {
        startBot("paper");
        lastModeProblem = modeProblemText(wantedMode(c), err as Error, "paper");
        botEvents?.emit(SYMBOL, "error", "warning", lastModeProblem);
      } catch (err2) {
        logger.error("Nem o modo PAPEL pôde subir — bot NÃO iniciado", { error: (err2 as Error).message });
      }
    }
  } else {
    logger.info("Bot desligado (BOT_ENABLED não é true) — apenas coleta de trades.");
  }
  setInterval(() => void reconcileRuntime(), RECONCILE_EVERY_MS);
  setInterval(() => void postStatus(), STATUS_EVERY_MS);
  void postStatus();
}

void boot();
