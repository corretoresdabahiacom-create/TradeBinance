import { describe, expect, it } from "vitest";
import { SlidingWindowRateLimiter } from "../lib/rate-limiter";

describe("SlidingWindowRateLimiter", () => {
  it("permite requisições até o limite configurado", () => {
    const limiter = new SlidingWindowRateLimiter(60_000, 3);
    expect(limiter.isRateLimited("ip-1", 0)).toBe(false);
    expect(limiter.isRateLimited("ip-1", 1)).toBe(false);
    expect(limiter.isRateLimited("ip-1", 2)).toBe(false);
  });

  it("bloqueia a requisição que excede o limite dentro da janela", () => {
    const limiter = new SlidingWindowRateLimiter(60_000, 2);
    expect(limiter.isRateLimited("ip-1", 0)).toBe(false);
    expect(limiter.isRateLimited("ip-1", 1)).toBe(false);
    expect(limiter.isRateLimited("ip-1", 2)).toBe(true); // 3ª requisição, limite=2
  });

  it("libera novamente depois que a janela desliza para frente", () => {
    const limiter = new SlidingWindowRateLimiter(1000, 1);
    expect(limiter.isRateLimited("ip-1", 0)).toBe(false);
    expect(limiter.isRateLimited("ip-1", 500)).toBe(true); // ainda dentro da janela de 1000ms
    expect(limiter.isRateLimited("ip-1", 1500)).toBe(false); // janela deslizou, hit em t=0 expirou
  });

  it("mantém contadores independentes por chave (IP)", () => {
    const limiter = new SlidingWindowRateLimiter(60_000, 1);
    expect(limiter.isRateLimited("ip-1", 0)).toBe(false);
    expect(limiter.isRateLimited("ip-2", 0)).toBe(false); // IP diferente, não compartilha o limite
    expect(limiter.isRateLimited("ip-1", 1)).toBe(true);
  });

  it("prune remove chaves totalmente expiradas sem afetar chaves ativas", () => {
    const limiter = new SlidingWindowRateLimiter(1000, 5);
    limiter.isRateLimited("ip-old", 0);
    limiter.isRateLimited("ip-recent", 5000);
    limiter.prune(5000);
    // ip-old não deve mais contar (expirou); ip-recent continua livre para novas requisições
    expect(limiter.isRateLimited("ip-old", 5001)).toBe(false);
  });
});
