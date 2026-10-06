/**
 * Modos de reset do Cumulative Delta, conforme exigido na Etapa 5.
 *
 *  - "never": nunca reseta dentro do array de candles fornecido. Isso é o
 *    que corresponde a "período selecionado" — quem decide o período é
 *    quem filtra os trades antes de chamar o Order Flow Engine (ex.: usando
 *    filterTradesByWindow da Etapa 4). O reset "por período" não é uma
 *    lógica adicional aqui, é simplesmente processar um array já recortado.
 *  - "daily": reseta quando a data (UTC, ou UTC+offset) muda entre duas
 *    janelas consecutivas.
 *  - "session": reseta ao cruzar qualquer um dos timestamps de fronteira
 *    de sessão fornecidos (ex.: aberturas de sessão de trading).
 */
export type CumulativeResetMode =
  | { kind: "never" }
  | { kind: "daily"; dayBoundaryOffsetMs?: number }
  | { kind: "session"; sessionBoundariesMs: number[] };

export function dayKey(timestampMs: number, offsetMs = 0): number {
  return Math.floor((timestampMs + offsetMs) / (24 * 60 * 60 * 1000));
}

/**
 * Acumula o Cumulative Delta janela a janela, aplicando o reset configurado
 * de forma determinística. Função pura no sentido de que, dada a mesma
 * sequência de (windowStart, delta) e o mesmo modo, sempre produz a mesma
 * sequência de cumulativeDelta.
 */
export class CumulativeDeltaAccumulator {
  private readonly mode: CumulativeResetMode;
  private total = 0;
  private lastWindowStart: number | null = null;
  private sessionPointer = 0;

  constructor(mode: CumulativeResetMode) {
    this.mode = mode;
  }

  /** Aplica o delta de uma nova janela e retorna o cumulativeDelta resultante. */
  add(windowStart: number, delta: number): number {
    if (this.lastWindowStart !== null && this.shouldReset(this.lastWindowStart, windowStart)) {
      this.total = 0;
    }
    this.total += delta;
    this.lastWindowStart = windowStart;
    return this.total;
  }

  private shouldReset(prevWindowStart: number, currWindowStart: number): boolean {
    switch (this.mode.kind) {
      case "never":
        return false;
      case "daily": {
        const offset = this.mode.dayBoundaryOffsetMs ?? 0;
        return dayKey(prevWindowStart, offset) !== dayKey(currWindowStart, offset);
      }
      case "session": {
        const boundaries = this.mode.sessionBoundariesMs;
        let crossed = false;
        while (
          this.sessionPointer < boundaries.length &&
          boundaries[this.sessionPointer] <= currWindowStart
        ) {
          if (boundaries[this.sessionPointer] > prevWindowStart) {
            crossed = true;
          }
          this.sessionPointer += 1;
        }
        return crossed;
      }
    }
  }
}
