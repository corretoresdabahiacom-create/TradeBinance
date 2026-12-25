export type BotMode = "paper" | "testnet" | "live";
export type BotSeverity = "info" | "warning" | "critical";

export interface BotEventRecord {
  ts: number;
  mode: BotMode;
  symbol: string;
  type: string;
  severity: BotSeverity;
  message: string;
  data?: Record<string, unknown> | null;
}

export interface BotEventQuery {
  limit: number;
  types?: string[];
  sinceMs?: number;
  untilMs?: number;
}

export interface BotEventStore {
  insertBatch(events: BotEventRecord[]): Promise<void>;
  recent(q: BotEventQuery): Promise<BotEventRecord[]>;
  deleteOlderThan(cutoffMs: number): Promise<void>;
}

const ALLOWED_TYPES = new Set([
  "bot_started",
  "bot_config_error",
  "eligibility_report",
  "signal",
  "pre_signal",
  "auto_entry",
  "early_report",
  "ai_scan",
  "ai_read",
  "ai_candle",
  "entry_rejected",
  "position_opened",
  "protection_failed",
  "position_closed",
  "risk_halt",
  "reconciliation",
  "pattern_seen",
  "pattern_signal",
  "pattern_report",
  "settings_applied",
  "control_applied",
  "error",
]);

/** Tamanho máximo do JSON de dados por evento — o relatório de elegibilidade é o maior. */
const MAX_DATA_BYTES = 64_000;

/**
 * Valida um evento recebido do connector. Rejeita (retorna null) qualquer
 * coisa fora do formato, em vez de gravar dado malformado no banco.
 */
export function parseBotEvent(raw: unknown): BotEventRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.ts !== "number" || !Number.isFinite(o.ts)) return null;
  if (o.mode !== "paper" && o.mode !== "testnet" && o.mode !== "live") return null;
  if (typeof o.symbol !== "string" || !/^[A-Z0-9]{5,20}$/.test(o.symbol)) return null;
  if (typeof o.type !== "string" || !ALLOWED_TYPES.has(o.type)) return null;
  if (o.severity !== "info" && o.severity !== "warning" && o.severity !== "critical") return null;
  if (typeof o.message !== "string" || o.message.length === 0 || o.message.length > 2000) return null;
  let data: Record<string, unknown> | null = null;
  if (o.data !== undefined && o.data !== null) {
    if (typeof o.data !== "object") return null;
    if (JSON.stringify(o.data).length > MAX_DATA_BYTES) return null;
    data = o.data as Record<string, unknown>;
  }
  return { ts: o.ts, mode: o.mode, symbol: o.symbol, type: o.type, severity: o.severity, message: o.message, data };
}

interface Row {
  ts: number;
  mode: BotMode;
  symbol: string;
  type: string;
  severity: BotSeverity;
  message: string;
  dataJson: string | null;
}

export class D1BotEventStore implements BotEventStore {
  constructor(private readonly db: D1Database) {}

  async insertBatch(events: BotEventRecord[]): Promise<void> {
    if (events.length === 0) return;
    await this.db.batch(
      events.map((e) =>
        this.db
          .prepare("INSERT INTO bot_events (ts, mode, symbol, type, severity, message, data_json) VALUES (?,?,?,?,?,?,?)")
          .bind(e.ts, e.mode, e.symbol, e.type, e.severity, e.message, e.data ? JSON.stringify(e.data) : null)
      )
    );
  }

  async recent(q: BotEventQuery): Promise<BotEventRecord[]> {
    const where: string[] = [];
    const binds: unknown[] = [];
    if (q.sinceMs !== undefined) {
      where.push("ts >= ?");
      binds.push(q.sinceMs);
    }
    if (q.untilMs !== undefined) {
      where.push("ts <= ?");
      binds.push(q.untilMs);
    }
    if (q.types && q.types.length > 0) {
      where.push(`type IN (${q.types.map(() => "?").join(",")})`);
      binds.push(...q.types);
    }
    const sql = `SELECT ts, mode, symbol, type, severity, message, data_json as dataJson FROM bot_events ${
      where.length ? `WHERE ${where.join(" AND ")}` : ""
    } ORDER BY ts DESC, id DESC LIMIT ?`;
    const { results } = await this.db.prepare(sql).bind(...binds, q.limit).all<Row>();
    return results.map(({ dataJson, ...r }) => {
      let data: Record<string, unknown> | null = null;
      if (dataJson) {
        try {
          data = JSON.parse(dataJson) as Record<string, unknown>;
        } catch {
          data = null; // linha corrompida não derruba a lista inteira
        }
      }
      return { ...r, data };
    });
  }

  async deleteOlderThan(cutoffMs: number): Promise<void> {
    await this.db.prepare("DELETE FROM bot_events WHERE ts < ?").bind(cutoffMs).run();
  }
}

/** Fallback em memória — mesma limitação dos outros stores (não sobrevive a reinício). */
export class InMemoryBotEventStore implements BotEventStore {
  private readonly events: BotEventRecord[] = [];
  private static readonly MAX = 2000;

  async insertBatch(events: BotEventRecord[]): Promise<void> {
    this.events.push(...events);
    if (this.events.length > InMemoryBotEventStore.MAX) this.events.splice(0, this.events.length - InMemoryBotEventStore.MAX);
  }

  async recent(q: BotEventQuery): Promise<BotEventRecord[]> {
    return this.events
      .filter((e) => (q.sinceMs === undefined || e.ts >= q.sinceMs) && (q.untilMs === undefined || e.ts <= q.untilMs) && (!q.types?.length || q.types.includes(e.type)))
      .sort((a, b) => b.ts - a.ts)
      .slice(0, q.limit);
  }

  async deleteOlderThan(cutoffMs: number): Promise<void> {
    for (let i = this.events.length - 1; i >= 0; i--) if (this.events[i].ts < cutoffMs) this.events.splice(i, 1);
  }
}
