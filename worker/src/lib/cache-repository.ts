/**
 * Cache simples no D1 para respostas caras (análise pronta, estatística
 * de padrões). A Cache API da Cloudflare não funciona em *.workers.dev,
 * então guardamos o JSON pronto numa tabela: uma leitura de 1 linha em
 * vez de recalcular (CPU) ou varrer milhares de linhas (cota de leitura).
 */
export interface CacheStore {
  get(key: string): Promise<{ json: string; createdAt: number } | null>;
  put(key: string, json: string, nowMs: number): Promise<void>;
  deleteOlderThan(cutoffMs: number): Promise<void>;
}

export class D1CacheStore implements CacheStore {
  constructor(private readonly db: D1Database) {}

  async get(key: string) {
    const row = await this.db
      .prepare("SELECT json, created_at FROM response_cache WHERE key = ?")
      .bind(key)
      .first<{ json: string; created_at: number }>();
    return row ? { json: row.json, createdAt: row.created_at } : null;
  }

  async put(key: string, json: string, nowMs: number) {
    await this.db
      .prepare("INSERT INTO response_cache (key, json, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET json = excluded.json, created_at = excluded.created_at")
      .bind(key, json, nowMs)
      .run();
  }

  async deleteOlderThan(cutoffMs: number) {
    await this.db.prepare("DELETE FROM response_cache WHERE created_at < ?").bind(cutoffMs).run();
  }
}

export class InMemoryCacheStore implements CacheStore {
  private readonly map = new Map<string, { json: string; createdAt: number }>();

  async get(key: string) {
    return this.map.get(key) ?? null;
  }

  async put(key: string, json: string, nowMs: number) {
    this.map.set(key, { json, createdAt: nowMs });
    if (this.map.size > 500) this.map.delete(this.map.keys().next().value as string);
  }

  async deleteOlderThan(cutoffMs: number) {
    for (const [k, v] of this.map) if (v.createdAt < cutoffMs) this.map.delete(k);
  }
}
