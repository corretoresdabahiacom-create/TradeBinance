/**
 * Backoff exponencial com teto, usado nas tentativas de reconexão ao
 * WebSocket da Binance. Determinístico — sem jitter aleatório, para manter
 * o comportamento de reconexão previsível e testável.
 */
export function computeBackoffMs(
  attempt: number,
  baseMs = 1000,
  maxMs = 30000
): number {
  if (attempt <= 0) return baseMs;
  const exp = baseMs * Math.pow(2, attempt);
  return Math.min(exp, maxMs);
}
