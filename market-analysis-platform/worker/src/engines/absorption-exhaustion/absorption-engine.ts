import type { OrderFlowCandle } from "../order-flow/order-flow-engine";

export interface AbsorptionConfig {
  /** Volume agressivo (buy ou sell) mínimo para considerar a agressão "elevada". */
  minAggressiveVolume: number;
  /** Deslocamento de preço (|close - open|) máximo para considerar "limitado". */
  maxPriceDisplacement: number;
  /** Quantas vezes a condição precisa se repetir na MESMA região de preço para gerar um evento. */
  minRepetition: number;
  /** Tamanho do bin usado para definir "mesma região de preço". */
  priceBinSize: number;
}

export type AbsorptionEventType = "POSSIBLE_BUY_ABSORPTION" | "POSSIBLE_SELL_ABSORPTION";

export interface AbsorptionEvent {
  type: AbsorptionEventType;
  timestamp: number;
  price: number;
  metrics: {
    buyVolume: number;
    sellVolume: number;
    delta: number;
    priceDisplacement: number;
    repetitionCount: number;
  };
  thresholds: AbsorptionConfig;
  /**
   * Explicação em linguagem de HIPÓTESE, nunca de certeza. Proibido usar
   * termos como "reversão garantida", "sinal certo" ou "100% confirmado" —
   * ver regra geral do projeto.
   */
  explanation: string;
}

function roundToBin(price: number, binSize: number): number {
  if (binSize <= 0) throw new Error(`priceBinSize deve ser positivo, recebido: ${binSize}`);
  return Number((Math.floor(price / binSize + 1e-9) * binSize).toFixed(10));
}

/**
 * Absorption Engine — módulo EXPERIMENTAL.
 *
 * Absorption é uma HIPÓTESE mensurável, nunca uma certeza: quando há
 * agressão elevada de um lado (buy ou sell) mas o preço não se desloca na
 * direção esperada, é possível (não certo) que o lado oposto esteja
 * "absorvendo" essa agressão em uma região de preço.
 *
 *   - POSSIBLE_SELL_ABSORPTION: agressão compradora elevada + deslocamento
 *     de preço limitado, repetido na mesma região -> hipótese de que
 *     vendedores estão absorvendo os compradores ali.
 *   - POSSIBLE_BUY_ABSORPTION: agressão vendedora elevada + deslocamento
 *     de preço limitado, repetido na mesma região -> hipótese de que
 *     compradores estão absorvendo os vendedores ali.
 *
 * Cada evento carrega: timestamp, preço, métricas usadas, thresholds
 * configurados e uma explicação textual — nunca apenas um rótulo sem
 * justificativa. Um evento só é emitido quando a repetição atinge
 * exatamente `minRepetition` (não é reemitido a cada repetição adicional).
 */
export function detectAbsorptionEvents(
  candles: OrderFlowCandle[],
  config: AbsorptionConfig
): AbsorptionEvent[] {
  const events: AbsorptionEvent[] = [];
  const sellAbsorptionStreaks = new Map<number, number>(); // bin -> streak (buy agressivo absorvido)
  const buyAbsorptionStreaks = new Map<number, number>(); // bin -> streak (sell agressivo absorvido)

  for (const candle of candles) {
    const bin = roundToBin(candle.close, config.priceBinSize);
    const displacement = Math.abs(candle.close - candle.open);
    const limitedDisplacement = displacement <= config.maxPriceDisplacement;

    const aggressiveBuy = candle.buyVolume >= config.minAggressiveVolume;
    const aggressiveSell = candle.sellVolume >= config.minAggressiveVolume;

    if (aggressiveBuy && limitedDisplacement) {
      const count = (sellAbsorptionStreaks.get(bin) ?? 0) + 1;
      sellAbsorptionStreaks.set(bin, count);
      if (count === config.minRepetition) {
        events.push(
          buildEvent("POSSIBLE_SELL_ABSORPTION", candle, bin, displacement, count, config)
        );
      }
    } else {
      sellAbsorptionStreaks.set(bin, 0);
    }

    if (aggressiveSell && limitedDisplacement) {
      const count = (buyAbsorptionStreaks.get(bin) ?? 0) + 1;
      buyAbsorptionStreaks.set(bin, count);
      if (count === config.minRepetition) {
        events.push(
          buildEvent("POSSIBLE_BUY_ABSORPTION", candle, bin, displacement, count, config)
        );
      }
    } else {
      buyAbsorptionStreaks.set(bin, 0);
    }
  }

  return events;
}

function buildEvent(
  type: AbsorptionEventType,
  candle: OrderFlowCandle,
  bin: number,
  displacement: number,
  repetitionCount: number,
  config: AbsorptionConfig
): AbsorptionEvent {
  const aggressorLabel = type === "POSSIBLE_SELL_ABSORPTION" ? "compradora" : "vendedora";
  const aggressorVolume = type === "POSSIBLE_SELL_ABSORPTION" ? candle.buyVolume : candle.sellVolume;
  const absorberLabel = type === "POSSIBLE_SELL_ABSORPTION" ? "vendedores" : "compradores";

  return {
    type,
    timestamp: candle.windowEnd,
    price: bin,
    metrics: {
      buyVolume: candle.buyVolume,
      sellVolume: candle.sellVolume,
      delta: candle.delta,
      priceDisplacement: displacement,
      repetitionCount,
    },
    thresholds: config,
    explanation: `Agressão ${aggressorLabel} elevada (${aggressorVolume} >= ${config.minAggressiveVolume}) com deslocamento de preço limitado (${displacement.toFixed(6)} <= ${config.maxPriceDisplacement}), repetido ${repetitionCount}x na região de preço ${bin}. Hipótese mensurável: possível absorção por ${absorberLabel} nessa região — não é confirmação de reversão nem garantia de resultado.`,
  };
}
