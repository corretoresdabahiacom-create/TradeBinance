import type { D1Database } from "@cloudflare/workers-types";

/** Gasto da Claude por mês (UTC), em dólar. Quem calcula é o connector, pelos tokens que a API informa. */
export interface AiSpend {
  month: string;
  usd: number;
}

export interface AiSpendStore {
  get(): Promise<AiSpend | null>;
  put(s: AiSpend): Promise<void>;
}

export function validateSpend(raw: unknown): AiSpend | null {
  const o = raw as Record<string, unknown> | null;
  if (typeof o?.month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(o.month)) return null;
  if (typeof o.usd !== "number" || !(o.usd >= 0 && o.usd <= 10_000)) return null;
  return { month: o.month, usd: o.usd };
}

export class D1AiSpendStore implements AiSpendStore {
  private ready = false;
  constructor(private readonly db: D1Database) {}

  private async ensure(): Promise<void> {
    if (this.ready) return;
    await this.db.prepare("CREATE TABLE IF NOT EXISTS ai_spend (month TEXT PRIMARY KEY, usd REAL NOT NULL)").run();
    this.ready = true;
  }

  async get() {
    await this.ensure();
    return this.db.prepare("SELECT month, usd FROM ai_spend ORDER BY month DESC LIMIT 1").first<AiSpend>();
  }

  async put(s: AiSpend) {
    await this.ensure();
    await this.db.prepare("INSERT INTO ai_spend (month, usd) VALUES (?, ?) ON CONFLICT(month) DO UPDATE SET usd = excluded.usd").bind(s.month, s.usd).run();
  }
}

export class InMemoryAiSpendStore implements AiSpendStore {
  private value: AiSpend | null = null;
  async get() {
    return this.value;
  }
  async put(s: AiSpend) {
    this.value = s;
  }
}
