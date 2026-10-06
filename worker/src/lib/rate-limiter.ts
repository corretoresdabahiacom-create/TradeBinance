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
  private calls = 0;
  private static readonly MAX_KEYS = 20_000;

  constructor(windowMs: number, maxRequests: number) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
  }

  /**
   * Registra uma requisição para `key` e retorna `true` se ELA DEVE SER
   * BLOQUEADA (limite excedido), `false` se pode prosseguir.
   */
  isRateLimited(key: string, now: number = Date.now()): boolean {
    // Limpeza periódica: sem ela o mapa cresce com cada IP visto.
    if (++this.calls % 500 === 0 || this.hits.size > SlidingWindowRateLimiter.MAX_KEYS) this.prune(now);
    const cutoff = now - this.windowMs;
    const timestamps = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (timestamps.length >= this.maxRequests) {
      // Bloqueada — e NÃO conta: um cliente que insiste não fica preso para sempre.
      this.hits.set(key, timestamps);
      return true;
    }
    timestamps.push(now);
    this.hits.set(key, timestamps);
    return false;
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

/** Chave do limite por IP. IPv6 agrupado por /64 (cada cliente IPv6 costuma ter um /64 inteiro). */
export function rateLimitKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  const parts = ip.split(":");
  const full: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === "" && i > 0 && i < parts.length - 1) {
      const missing = 8 - (parts.length - 1);
      for (let k = 0; k < missing; k++) full.push("0");
    } else full.push(parts[i] || "0");
  }
  return `${full.slice(0, 4).join(":")}::/64`;
}

