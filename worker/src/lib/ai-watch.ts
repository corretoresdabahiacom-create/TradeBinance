/**
 * LEITOR DE MERCADO com IA: ligado/desligado, tempo gráfico e o horário do último clique em "Ler o mercado agora".
 * Quem grava é só o painel com ADMIN_TOKEN (cada análise custa dinheiro nas contas das IAs); quem lê e trabalha é o
 * connector no Railway. As chaves das IAs nunca passam por aqui.
 */
export interface AiWatchConfig {
  enabled: boolean;
  interval: "15m" | "1h";
  scanAt: number;
}

export const DEFAULT_AI_WATCH: AiWatchConfig = { enabled: false, interval: "15m", scanAt: 0 };

/** O horário do clique é o do Worker: o do navegador pode estar errado. */
export function validateAiWatch(input: unknown, nowMs: number): AiWatchConfig | null {
  const o = input as { enabled?: unknown; interval?: unknown } | null;
  if (typeof o !== "object" || o === null || typeof o.enabled !== "boolean") return null;
  if (o.interval !== "15m" && o.interval !== "1h") return null;
  return { enabled: o.enabled, interval: o.interval, scanAt: nowMs };
}

export interface AiWatchStore {
  get(): Promise<AiWatchConfig>;
  put(config: AiWatchConfig): Promise<void>;
}

const CREATE_SQL = "CREATE TABLE IF NOT EXISTS ai_watch (id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL, tf TEXT NOT NULL, scan_at INTEGER NOT NULL)";

export class D1AiWatchStore implements AiWatchStore {
  constructor(private readonly db: D1Database) {}

  async get(): Promise<AiWatchConfig> {
    const row = await this.db.prepare("SELECT enabled, tf, scan_at FROM ai_watch WHERE id = 1").first<{ enabled: number; tf: string; scan_at: number }>();
    return row ? { enabled: row.enabled === 1, interval: row.tf === "1h" ? "1h" : "15m", scanAt: row.scan_at } : DEFAULT_AI_WATCH;
  }

  async put(c: AiWatchConfig): Promise<void> {
    await this.db.prepare(CREATE_SQL).run();
    await this.db
      .prepare("INSERT INTO ai_watch (id, enabled, tf, scan_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, tf = excluded.tf, scan_at = excluded.scan_at")
      .bind(c.enabled ? 1 : 0, c.interval, c.scanAt)
      .run();
  }
}

export class InMemoryAiWatchStore implements AiWatchStore {
  private value = DEFAULT_AI_WATCH;
  async get() {
    return this.value;
  }
  async put(c: AiWatchConfig) {
    this.value = c;
  }
}
