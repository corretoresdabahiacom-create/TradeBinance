import { buildAggTradeStreamUrl, buildAggTradesRestUrl, isAggTradeMessage, normalizeAggTrade } from "./binance-mapper";
import { computeBackoffMs } from "./backoff";
import { TradeSequenceTracker } from "./trade-sequence-tracker";
import { D1TradeStore, InMemoryTradeStore, type TradeStore } from "../lib/trade-repository";
import { logger } from "../lib/logger";
import type {
  ConnectionStatus,
  DetectedGap,
  GatewayDiagnostics,
  MarketTrade,
} from "../types/market-data";

const MODULE = "MarketDataGateway";

/** Se nenhuma mensagem chegar da Binance dentro deste intervalo, consideramos
 * a conexão morta e forçamos reconexão (heartbeat por ausência de dados). */
const STALE_CONNECTION_MS = 20_000;

/** Intervalo do alarme que verifica saúde da conexão. */
const HEALTH_CHECK_INTERVAL_MS = 5_000;

/** Janela usada para calcular trades/segundo. */
const TPS_WINDOW_MS = 10_000;

/** Máximo de tentativas de backfill de um gap antes de desistir e apenas registrá-lo. */
const MAX_BACKFILL_ATTEMPTS = 3;

export interface Env {
  MARKET_DATA_GATEWAY: DurableObjectNamespace;
  /**
   * Opcional propositalmente: se não configurado (D1 ainda não criado
   * pelo usuário), o gateway cai para InMemoryTradeStore automaticamente
   * — permite testar o pipeline inteiro via `wrangler dev` antes mesmo
   * de rodar `wrangler d1 create`. Ver worker/schema.sql para o setup real.
   */
  DB?: D1Database;
}

/**
 * Durable Object responsável por UMA conexão persistente com a Binance
 * Futures (1 instância por símbolo, ex: "BTCUSDT"). É o único componente
 * do sistema que fala diretamente com a Binance.
 *
 * Responsabilidades:
 *  - Abrir e manter o WebSocket real (wss://fstream.binance.com).
 *  - Normalizar cada aggTrade recebido.
 *  - Deduplicar por tradeId.
 *  - Detectar gaps de sequência e tentar backfill via REST.
 *  - Reconectar com backoff exponencial em caso de queda.
 *  - Expor diagnóstico real (nunca inventado) e um canal de fanout para
 *    clientes (frontend) que queiram receber trades ao vivo.
 */
export class MarketDataGateway {
  private state: DurableObjectState;
  private env: Env;

  private symbol: string | null = null;
  private ws: WebSocket | null = null;
  private status: ConnectionStatus = "DISCONNECTED";

  private sequenceTracker = new TradeSequenceTracker();
  private lastPersistedTradeId: number | null = null;
  private lastPrice: number | null = null;
  private lastTradeTimestamp: number | null = null;
  private lastMessageReceivedAt: number | null = null;
  private connectedSince: number | null = null;

  private tradesReceived = 0;
  private recentTradeTimestamps: number[] = []; // para trades/segundo
  private reconnectAttempt = 0;
  private reconnectCount = 0;
  private lastError: string | null = null;
  private lastGap: DetectedGap | null = null;

  /** Clientes (frontend) conectados esperando trades/diagnóstico ao vivo. */
  private clientSockets: Set<WebSocket> = new Set();

  private readonly tradeStore: TradeStore;
  /** Trades aceitos desde o último flush para o storage — batelada, não um insert por trade. */
  private pendingPersist: MarketTrade[] = [];
  private tradesPersisted = 0;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
    this.tradeStore = env.DB ? new D1TradeStore(env.DB) : new InMemoryTradeStore();
    if (!env.DB) {
      logger.warn(
        MODULE,
        "D1 (env.DB) não configurado — usando armazenamento em memória (não sobrevive a reinício). Ver worker/schema.sql."
      );
    }

    // Restaura o último tradeId conhecido antes de qualquer requisição ser
    // processada, para que a deduplicação sobreviva a uma reciclagem desta
    // instância pelo runtime do Workers.
    this.state.blockConcurrencyWhile(async () => {
      const stored = await this.state.storage.get<number>("lastTradeId");
      if (typeof stored === "number") {
        this.sequenceTracker.restore(stored);
        this.lastPersistedTradeId = stored;
        logger.info(MODULE, "Estado de sequência restaurado do storage", {
          lastTradeId: stored,
        });
      }
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const symbol = url.searchParams.get("symbol");

    if (symbol && !this.symbol) {
      this.symbol = symbol.toUpperCase();
    }

    if (url.pathname.endsWith("/diagnostics")) {
      return this.handleDiagnostics();
    }

    if (url.pathname.endsWith("/connect")) {
      await this.ensureConnected();
      return Response.json({ ok: true, status: this.status });
    }

    if (url.pathname.endsWith("/ws")) {
      return this.handleClientWebSocket(request);
    }

    if (url.pathname.endsWith("/trades")) {
      return this.handleTradesQuery(url);
    }

    return new Response("Not found", { status: 404 });
  }

  private async handleTradesQuery(url: URL): Promise<Response> {
    const fromParam = url.searchParams.get("from");
    const toParam = url.searchParams.get("to");
    if (!fromParam || !toParam || !this.symbol) {
      return Response.json(
        { error: "Parâmetros 'from' e 'to' (epoch ms) são obrigatórios." },
        { status: 400 }
      );
    }
    const fromMs = Number(fromParam);
    const toMs = Number(toParam);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) {
      return Response.json({ error: "Intervalo de tempo inválido." }, { status: 400 });
    }

    try {
      const trades = await this.tradeStore.queryRange(this.symbol, fromMs, toMs);
      return Response.json({ symbol: this.symbol, fromMs, toMs, trades });
    } catch (err) {
      logger.error(MODULE, "Falha ao consultar trades armazenados", {
        symbol: this.symbol,
        error: err instanceof Error ? err.message : String(err),
      });
      return Response.json({ error: "Falha ao consultar trades armazenados." }, { status: 500 });
    }
  }

  // ---------------------------------------------------------------------
  // Diagnóstico
  // ---------------------------------------------------------------------

  private handleDiagnostics(): Response {
    const diag: GatewayDiagnostics = this.buildDiagnostics();
    return Response.json(diag);
  }

  private buildDiagnostics(): GatewayDiagnostics {
    const now = Date.now();
    this.pruneOldTimestamps(now);

    return {
      symbol: this.symbol ?? "UNKNOWN",
      status: this.status,
      source: "binance-futures-aggtrade-ws",
      lastPrice: this.lastPrice,
      lastTradeId:
        this.sequenceTracker.getLastTradeId() !== null
          ? String(this.sequenceTracker.getLastTradeId())
          : null,
      lastTradeTimestamp: this.lastTradeTimestamp,
      tradesReceived: this.tradesReceived,
      tradesPerSecond: this.recentTradeTimestamps.length / (TPS_WINDOW_MS / 1000),
      approxLatencyMs:
        this.lastTradeTimestamp !== null ? now - this.lastTradeTimestamp : null,
      reconnectCount: this.reconnectCount,
      lastGap: this.lastGap,
      lastError: this.lastError,
      connectedSince: this.connectedSince,
      tradesPersisted: this.tradesPersisted,
    };
  }

  private pruneOldTimestamps(now: number) {
    const cutoff = now - TPS_WINDOW_MS;
    while (
      this.recentTradeTimestamps.length > 0 &&
      this.recentTradeTimestamps[0] < cutoff
    ) {
      this.recentTradeTimestamps.shift();
    }
  }

  // ---------------------------------------------------------------------
  // Clientes do frontend (fanout de diagnóstico/trades em tempo real)
  // ---------------------------------------------------------------------

  private handleClientWebSocket(request: Request): Response {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    server.accept();
    this.clientSockets.add(server);

    server.addEventListener("close", () => this.clientSockets.delete(server));
    server.addEventListener("error", () => this.clientSockets.delete(server));

    // Envia o estado atual imediatamente ao conectar.
    server.send(JSON.stringify({ type: "diagnostics", data: this.buildDiagnostics() }));

    this.ensureConnected().catch((err) =>
      logger.error(MODULE, "Falha ao garantir conexão a partir de client ws", {
        symbol: this.symbol,
        error: String(err),
      })
    );

    return new Response(null, { status: 101, webSocket: client });
  }

  private broadcast(payload: unknown) {
    const message = JSON.stringify(payload);
    for (const socket of this.clientSockets) {
      try {
        socket.send(message);
      } catch (err) {
        this.clientSockets.delete(socket);
      }
    }
  }

  // ---------------------------------------------------------------------
  // Conexão com a Binance
  // ---------------------------------------------------------------------

  private async ensureConnected(): Promise<void> {
    if (!this.symbol) {
      throw new Error("Símbolo não definido para este gateway.");
    }
    if (this.status === "CONNECTED" || this.status === "CONNECTING") {
      return;
    }
    await this.connect();
    await this.scheduleHealthCheck();
  }

  private async connect(): Promise<void> {
    if (!this.symbol) return;

    this.setStatus("CONNECTING");
    const url = buildAggTradeStreamUrl(this.symbol);

    try {
      const resp = await fetch(url, {
        headers: { Upgrade: "websocket" },
      });

      const ws = (resp as unknown as { webSocket?: WebSocket }).webSocket;
      if (!ws) {
        throw new Error("A Binance não retornou upgrade de WebSocket (resposta sem webSocket).");
      }

      ws.accept();
      this.ws = ws;
      this.connectedSince = Date.now();
      this.lastMessageReceivedAt = Date.now();
      this.setStatus("CONNECTED");
      this.reconnectAttempt = 0;
      this.lastError = null;

      logger.info(MODULE, "Conectado ao stream real da Binance", {
        symbol: this.symbol,
        url,
      });

      // IMPORTANTE: cada handler verifica `this.ws === ws` antes de agir.
      // Isso evita uma race condition real: se um socket antigo for
      // fechado manualmente (ex.: pelo heartbeat em alarm()) e SUBSTITUÍDO
      // por uma nova conexão antes que o evento "close" assíncrono do
      // socket antigo chegue a disparar, esse evento tardio NÃO deve mais
      // sobrescrever `this.ws` nem agendar uma reconexão espúria por cima
      // da conexão nova já estabelecida.
      ws.addEventListener("message", (event: MessageEvent) => {
        if (this.ws !== ws) return;
        this.onMessage(event);
      });
      ws.addEventListener("close", (event: CloseEvent) => {
        if (this.ws !== ws) return;
        this.onClose(event);
      });
      ws.addEventListener("error", (event: Event) => {
        if (this.ws !== ws) return;
        this.onError(event);
      });
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.setStatus("DISCONNECTED");
      logger.error(MODULE, "Falha ao conectar à Binance", {
        symbol: this.symbol,
        error: this.lastError,
      });
      this.scheduleReconnect();
    }
  }

  private onMessage(event: MessageEvent) {
    this.lastMessageReceivedAt = Date.now();

    let raw: unknown;
    try {
      raw = JSON.parse(typeof event.data === "string" ? event.data : "");
    } catch {
      logger.warn(MODULE, "Mensagem não-JSON recebida, descartada", { symbol: this.symbol });
      return;
    }

    if (!isAggTradeMessage(raw)) {
      // Outras mensagens (ex.: confirmações de subscribe) são ignoradas
      // sem gerar erro — não são trades.
      return;
    }

    let trade: MarketTrade;
    try {
      trade = normalizeAggTrade(raw);
    } catch (err) {
      logger.error(MODULE, "Trade real recebido mas falhou normalização", {
        symbol: this.symbol,
        error: err instanceof Error ? err.message : String(err),
        raw,
      });
      return;
    }

    this.processTrade(trade, raw.a);
  }

  private processTrade(trade: MarketTrade, numericTradeId: number) {
    const result = this.sequenceTracker.next(numericTradeId, trade.tradeId);

    if (!result.accepted) {
      logger.debug(MODULE, "Trade duplicado ou fora de ordem descartado", {
        symbol: this.symbol,
        tradeId: trade.tradeId,
        lastTradeId: this.sequenceTracker.getLastTradeId(),
      });
      return;
    }

    if (result.gap) {
      // Nunca preenchemos o gap com dado inventado — registramos e
      // tentamos backfill real via REST.
      //
      // LIMITAÇÃO CONHECIDA (documentada na auditoria da Etapa 12): os
      // trades recuperados pelo backfill NÃO são registrados no
      // sequenceTracker (que já avançou para numericTradeId, o trade
      // seguinte ao gap). Isso significa que, no caso extremamente raro de
      // a Binance reenviar um desses IDs intermediários depois, ele não
      // seria deduplicado. Risco baixo (a Binance não costuma reenviar
      // aggTrades já emitidos), mas fica registrado aqui para não ser uma
      // suposição silenciosa.
      this.lastGap = result.gap;
      logger.warn(MODULE, "Gap de sequência detectado", {
        symbol: this.symbol,
        gap: result.gap,
      });
      const fromId = Number.parseInt(result.gap.fromTradeId, 10) + 1;
      this.attemptBackfill(fromId, numericTradeId).catch((err) =>
        logger.error(MODULE, "Backfill falhou", {
          symbol: this.symbol,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }

    this.lastPrice = trade.price;
    this.lastTradeTimestamp = trade.timestamp;
    this.tradesReceived += 1;
    this.recentTradeTimestamps.push(Date.now());
    this.pendingPersist.push(trade);

    this.broadcast({ type: "trade", data: trade });
  }

  /**
   * Persiste o último tradeId processado no storage do Durable Object, para
   * que a deduplicação/detecção de gap sobreviva a uma reciclagem da
   * instância pelo runtime (evicção por inatividade, deploy, etc.).
   * Chamado periodicamente pelo alarme de health check, não a cada trade,
   * para não gerar uma escrita de storage por trade em alta frequência.
   */
  private async persistSequenceStateIfChanged(): Promise<void> {
    const current = this.sequenceTracker.getLastTradeId();
    if (current !== null && current !== this.lastPersistedTradeId) {
      await this.state.storage.put("lastTradeId", current);
      this.lastPersistedTradeId = current;
    }
  }

  /**
   * Escreve em lote (batch) os trades acumulados desde o último flush no
   * TradeStore real. Rodar em batelada a cada ciclo do health check (5s),
   * em vez de um insert por trade, é essencial para não sobrecarregar o
   * D1 na frequência de trades da Binance Futures.
   */
  private async flushPendingPersist(): Promise<void> {
    if (this.pendingPersist.length === 0 || !this.symbol) return;
    const batch = this.pendingPersist;
    this.pendingPersist = [];
    try {
      await this.tradeStore.insertBatch(this.symbol, batch);
      this.tradesPersisted += batch.length;
    } catch (err) {
      logger.error(MODULE, "Falha ao persistir lote de trades — dados permanecem só em memória", {
        symbol: this.symbol,
        batchSize: batch.length,
        error: err instanceof Error ? err.message : String(err),
      });
      // Devolve os trades ao buffer para tentar novamente no próximo ciclo,
      // em vez de perdê-los silenciosamente por causa de uma falha transitória.
      this.pendingPersist = [...batch, ...this.pendingPersist];
    }
  }

  /**
   * Tenta recuperar trades perdidos durante um gap via REST
   * (GET /fapi/v1/aggTrades). Se a Binance não tiver mais os dados
   * disponíveis nessa janela, o gap permanece registrado como ausente —
   * não há preenchimento artificial em hipótese alguma.
   */
  private async attemptBackfill(fromId: number, toId: number): Promise<void> {
    if (!this.symbol) return;

    for (let attempt = 1; attempt <= MAX_BACKFILL_ATTEMPTS; attempt++) {
      try {
        const url = buildAggTradesRestUrl(this.symbol, fromId, toId - fromId);
        const resp = await fetch(url);
        if (!resp.ok) {
          throw new Error(`REST backfill respondeu ${resp.status}`);
        }
        const rows = (await resp.json()) as unknown[];
        if (!Array.isArray(rows) || rows.length === 0) {
          logger.warn(MODULE, "Backfill não retornou trades (janela indisponível na Binance)", {
            symbol: this.symbol,
            fromId,
            toId,
          });
          return;
        }

        let recoveredCount = 0;
        for (const row of rows) {
          if (isAggTradeMessage(row) && row.a >= fromId && row.a < toId) {
            const trade = normalizeAggTrade(row);
            // NOTA: propositalmente NÃO atualizamos this.lastPrice/
            // this.lastTradeTimestamp aqui. Trades de backfill são sempre
            // mais antigos que o trade "ao vivo" que revelou o gap (que já
            // atualizou esses campos em processTrade). Atualizar com dado
            // histórico moveria o "último preço" para trás no tempo, o
            // que seria incorreto para a página de diagnóstico.
            this.broadcast({ type: "trade", data: trade, backfilled: true });
            this.tradesReceived += 1;
            recoveredCount += 1;
            this.pendingPersist.push(trade);
          }
        }

        if (this.lastGap && this.lastGap.toTradeId === String(toId)) {
          this.lastGap = { ...this.lastGap, backfilled: true };
        }
        logger.info(MODULE, "Backfill concluído com dados reais da API REST", {
          symbol: this.symbol,
          fromId,
          toId,
          recovered: recoveredCount,
        });
        return;
      } catch (err) {
        logger.warn(MODULE, `Tentativa de backfill ${attempt} falhou`, {
          symbol: this.symbol,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    logger.error(MODULE, "Backfill esgotou tentativas — gap permanece registrado como dado ausente", {
      symbol: this.symbol,
      fromId,
      toId,
    });
  }

  private onClose(event: CloseEvent) {
    logger.warn(MODULE, "Conexão com a Binance fechada", {
      symbol: this.symbol,
      code: event.code,
      reason: event.reason,
    });
    this.ws = null;
    this.connectedSince = null;
    this.setStatus("RECONNECTING");
    this.scheduleReconnect();
  }

  private onError(event: Event) {
    this.lastError = "Erro de WebSocket ao conversar com a Binance";
    logger.error(MODULE, this.lastError, { symbol: this.symbol });
  }

  private scheduleReconnect() {
    this.setStatus("RECONNECTING");
    this.reconnectAttempt += 1;
    this.reconnectCount += 1;
    const delay = computeBackoffMs(this.reconnectAttempt);
    logger.info(MODULE, "Agendando reconexão com backoff", {
      symbol: this.symbol,
      attempt: this.reconnectAttempt,
      delayMs: delay,
    });
    // Usamos o alarme do Durable Object para o próximo check de saúde,
    // que também tentará reconectar caso ainda esteja desconectado.
    this.state.storage.setAlarm(Date.now() + delay).catch(() => {});
  }

  private async scheduleHealthCheck() {
    const current = await this.state.storage.getAlarm();
    if (current === null) {
      await this.state.storage.setAlarm(Date.now() + HEALTH_CHECK_INTERVAL_MS);
    }
  }

  /**
   * Chamado pelo runtime do Durable Object no horário agendado.
   * Funciona como heartbeat: se não chegou nenhuma mensagem real da
   * Binance dentro de STALE_CONNECTION_MS, força reconexão.
   */
  async alarm(): Promise<void> {
    const now = Date.now();
    const isStale =
      this.status === "CONNECTED" &&
      this.lastMessageReceivedAt !== null &&
      now - this.lastMessageReceivedAt > STALE_CONNECTION_MS;

    if (isStale) {
      logger.warn(MODULE, "Conexão parece morta (sem mensagens recentes) — forçando reconexão", {
        symbol: this.symbol,
        msSinceLastMessage: now - (this.lastMessageReceivedAt ?? now),
      });
      try {
        this.ws?.close();
      } catch {
        /* ignore */
      }
      this.ws = null;
      await this.connect();
    } else if (this.status === "RECONNECTING" || this.status === "DISCONNECTED") {
      await this.connect();
    }

    await this.persistSequenceStateIfChanged();
    await this.flushPendingPersist();
    this.broadcast({ type: "diagnostics", data: this.buildDiagnostics() });
    await this.state.storage.setAlarm(Date.now() + HEALTH_CHECK_INTERVAL_MS);
  }

  private setStatus(status: ConnectionStatus) {
    if (this.status !== status) {
      logger.info(MODULE, "Mudança de status de conexão", {
        symbol: this.symbol,
        from: this.status,
        to: status,
      });
    }
    this.status = status;
  }
}
