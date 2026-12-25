import { logger } from "../logger";
import type { TradingMode } from "./config";

export type BotEventType =
  | "bot_started"
  | "bot_config_error"
  | "eligibility_report"
  | "signal"
  | "pre_signal"
  | "auto_entry"
  | "early_report"
  | "ai_scan"
  | "ai_read"
  | "ai_candle"
  | "entry_rejected"
  | "position_opened"
  | "protection_failed"
  | "position_closed"
  | "risk_halt"
  | "reconciliation"
  | "pattern_seen"
  | "pattern_signal"
  | "pattern_report"
  | "settings_applied"
  | "control_applied"
  | "error";

export type Severity = "info" | "warning" | "critical";

export interface BotEvent {
  ts: number;
  mode: TradingMode;
  symbol: string;
  type: BotEventType;
  severity: Severity;
  message: string;
  data?: Record<string, unknown>;
}

/**
 * Registra eventos do bot no log local SEMPRE e os envia em lote ao
 * Worker (painel). Falha de envio nunca bloqueia nem derruba o bot — o
 * lote volta para a fila (com teto, para não crescer sem limite).
 */
export class EventReporter {
  private queue: BotEvent[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushing = false;
  private rejectedInARow = 0;
  private retryAt = 0;
  private static readonly MAX_QUEUE = 500;
  /** Gancho opcional (avisos no Telegram/WhatsApp/celular). Falha dele nunca afeta o robô. */
  onEvent: ((e: BotEvent) => void) | null = null;

  constructor(
    private readonly mode: TradingMode,
    private readonly workerUrl: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  emit(symbol: string, type: BotEventType, severity: Severity, message: string, data?: Record<string, unknown>): BotEvent {
    const event: BotEvent = { ts: Date.now(), mode: this.mode, symbol, type, severity, message, data };
    const log = severity === "critical" ? logger.error : severity === "warning" ? logger.warn : logger.info;
    log(`[bot:${type}] ${message}`, { symbol, mode: this.mode, ...(data ?? {}) });
    this.queue.push(event);
    this.trim();
    try {
      this.onEvent?.(event);
    } catch {
      /* aviso nunca derruba o robô */
    }
    // Quem vai entrar à mão precisa do sinal já: não espera o lote de 5 s.
    if (this.timer && (type === "signal" || type === "ai_read") && Date.now() >= this.retryAt) void this.flush();
    return event;
  }

  /** Fila cheia: descarta primeiro os eventos informativos mais antigos — alertas críticos ficam. */
  private trim(): void {
    let excess = this.queue.length - EventReporter.MAX_QUEUE;
    if (excess <= 0) return;
    this.queue = this.queue.filter((e) => {
      if (excess > 0 && e.severity !== "critical") {
        excess--;
        return false;
      }
      return true;
    });
    if (this.queue.length > EventReporter.MAX_QUEUE) this.queue.splice(0, this.queue.length - EventReporter.MAX_QUEUE);
  }

  pending(): number {
    return this.queue.length;
  }

  async flush(): Promise<void> {
    if (this.queue.length === 0 || this.flushing) return;
    this.flushing = true;
    const batch = this.queue.splice(0, 100);
    try {
      const resp = await this.fetchImpl(`${this.workerUrl}/api/ingest/bot-events`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` },
        body: JSON.stringify({ events: batch }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!resp.ok) {
        // Recusa do CONTEÚDO (400/413/422): repetir não adianta. Já 401/403 (token
        // errado ou trocado) se resolve corrigindo a variável — os eventos esperam.
        const permanent = [400, 413, 422].includes(resp.status);
        if (permanent && ++this.rejectedInARow >= 3) {
          this.rejectedInARow = 0;
          logger.error("Worker recusou o mesmo lote de eventos 3 vezes — lote descartado (continua no log local)", { status: resp.status });
          return;
        }
        throw new Error(`HTTP ${resp.status}`);
      }
      this.rejectedInARow = 0;
    } catch (err) {
      this.queue = [...batch, ...this.queue];
      this.trim();
      this.retryAt = Date.now() + 30_000; // Worker fora ou sem cota: insistir a cada 5 s só gasta a cota de pedidos
      logger.warn("Falha ao enviar eventos do bot ao Worker — ficam na fila", {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.flushing = false;
    }
  }

  start(intervalMs = 5000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (Date.now() >= this.retryAt) void this.flush();
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
