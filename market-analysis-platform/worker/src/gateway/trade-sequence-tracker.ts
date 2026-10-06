import type { DetectedGap } from "../types/market-data";

export interface SequenceResult {
  /** true se o trade deve ser processado (não é duplicado nem fora de ordem). */
  accepted: boolean;
  duplicate: boolean;
  gap: DetectedGap | null;
}

/**
 * Rastreador puro de sequência de tradeId. Extraído do MarketDataGateway
 * para poder ser testado isoladamente (Etapa 3), sem precisar simular
 * WebSocket, Durable Object ou rede.
 *
 * Regras (conforme documentado na Etapa 2):
 *  - tradeId <= último tradeId conhecido -> duplicado/fora de ordem, rejeitado.
 *  - tradeId > último + 1 -> gap detectado (trades ausentes no meio).
 *  - tradeId == último + 1 -> sequência normal, aceito sem gap.
 */
export class TradeSequenceTracker {
  private lastTradeId: number | null;
  private readonly now: () => number;

  constructor(initialLastTradeId: number | null = null, now: () => number = Date.now) {
    this.lastTradeId = initialLastTradeId;
    this.now = now;
  }

  getLastTradeId(): number | null {
    return this.lastTradeId;
  }

  /** Restaura o estado (usado ao recarregar de storage persistente). */
  restore(lastTradeId: number | null): void {
    this.lastTradeId = lastTradeId;
  }

  reset(): void {
    this.lastTradeId = null;
  }

  next(numericTradeId: number, tradeIdStr: string): SequenceResult {
    if (this.lastTradeId !== null && numericTradeId <= this.lastTradeId) {
      return { accepted: false, duplicate: true, gap: null };
    }

    let gap: DetectedGap | null = null;
    if (this.lastTradeId !== null && numericTradeId > this.lastTradeId + 1) {
      gap = {
        fromTradeId: String(this.lastTradeId),
        toTradeId: tradeIdStr,
        missingCount: numericTradeId - this.lastTradeId - 1,
        detectedAt: this.now(),
        backfilled: false,
      };
    }

    this.lastTradeId = numericTradeId;
    return { accepted: true, duplicate: false, gap };
  }
}
