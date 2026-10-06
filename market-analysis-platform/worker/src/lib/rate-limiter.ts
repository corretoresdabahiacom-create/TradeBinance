/**
 * Rate limiter de janela deslizante, em memória.
 *
 * LIMITAÇÃO DOCUMENTADA (importante para produção): este limitador vive
 * na memória de UM isolate do Worker. A Cloudflare pode rodar múltiplos
 * isolates para o mesmo Worker em diferentes PoPs (ou até no mesmo PoP
 * sob carga), então ele NÃO garante um limite global e distribuído — é
 * uma camada de defesa em profundidade, não a proteção definitiva.
 *
 * Para um limite de produção realmente distribuído, a recomendação é
 * usar as Rate Limiting Rules nativas da Cloudflare (configuradas no
 * dashboard, sem código) ou um contador apoiado em KV/Durable Object
 * compartilhado. Esta classe cobre o caso de abuso básico vindo de uma
 * única conexão/isolate enquanto essa camada não existe.
 */
export class SlidingWindowRateLimiter {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly hits = new Map<string, number[]>();

  constructor(windowMs: number, maxRequests: number) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
  }

  /**
   * Registra uma requisição para `key` e retorna `true` se ELA DEVE SER
   * BLOQUEADA (limite excedido), `false` se pode prosseguir.
   */
  isRateLimited(key: string, now: number = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    const timestamps = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    timestamps.push(now);
    this.hits.set(key, timestamps);
    return timestamps.length > this.maxRequests;
  }

  /** Usado só em testes/manutenção — remove entradas antigas para não crescer indefinidamente. */
  prune(now: number = Date.now()): void {
    const cutoff = now - this.windowMs;
    for (const [key, timestamps] of this.hits) {
      const kept = timestamps.filter((t) => t > cutoff);
      if (kept.length === 0) this.hits.delete(key);
      else this.hits.set(key, kept);
    }
  }
}
