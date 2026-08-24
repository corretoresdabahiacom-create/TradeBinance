import type { OrderFlowCandle } from "../order-flow/order-flow-engine";

export interface ExhaustionConfig {
  /** |delta| mínimo para considerar o candle "extremo" em pressão direcional. */
  minAbsDelta: number;
  /** Volume total mínimo alternativo para considerar o candle "extremo". */
  minVolume: number;
  /** Deslocamento atual deve ser <= deslocamento anterior * este ratio para contar como "encolhendo". */
  displacementShrinkRatio: number;
  /** Quantos candles consecutivos de encolhimento (na mesma direção) são exigidos para emitir o evento. */
  minConsecutiveShrinks: number;
}

export type ExhaustionEventType = "POSSIBLE_BULLISH_EXHAUSTION" | "POSSIBLE_BEARISH_EXHAUSTION";

export interface ExhaustionEvent {
  type: ExhaustionEventType;
  timestamp: number;
  price: number;
  metrics: {
    volume: number;
    delta: number;
    displacement: number;
    consecutiveShrinks: number;
  };
  thresholds: ExhaustionConfig;
  /** Explicação em linguagem de hipótese, nunca de certeza (ver regra geral do projeto). */
  explanation: string;
}

type Direction = "bullish" | "bearish" | "flat";

function directionOf(candle: OrderFlowCandle): Direction {
  if (candle.delta > 0) return "bullish";
  if (candle.delta < 0) return "bearish";
  return "flat";
}

function isExtreme(candle: OrderFlowCandle, config: ExhaustionConfig): boolean {
  return candle.totalVolume >= config.minVolume || Math.abs(candle.delta) >= config.minAbsDelta;
}

/**
 * Exhaustion Engine — módulo EXPERIMENTAL.
 *
 * Exhaustion é uma HIPÓTESE mensurável de perda de momentum: um movimento
 * direcional (alta ou baixa) que continua apresentando volume/delta
 * extremo, mas cujo deslocamento de preço por candle está encolhendo
 * (follow-through cada vez mais fraco), pode estar perdendo força.
 *
 * NÃO afirmamos reversão — apenas sinalizamos a condição mensurável.
 * A direção do evento (`POSSIBLE_BULLISH_EXHAUSTION` /
 * `POSSIBLE_BEARISH_EXHAUSTION`) se refere ao movimento que está
 * possivelmente se exaurindo, não a uma previsão do que vem a seguir.
 */
export function detectExhaustionEvents(
  candles: OrderFlowCandle[],
  config: ExhaustionConfig
): ExhaustionEvent[] {
  const events: ExhaustionEvent[] = [];
  let streak = 0;
  let streakDirection: Direction | null = null;
  let prevDisplacement: number | null = null;

  for (const candle of candles) {
    const displacement = Math.abs(candle.close - candle.open);
    const direction = directionOf(candle);
    const extreme = isExtreme(candle, config);

    const isShrinking =
      prevDisplacement !== null &&
      prevDisplacement > 0 &&
      displacement <= prevDisplacement * config.displacementShrinkRatio;

    const qualifies = extreme && isShrinking && direction !== "flat";

    if (qualifies && direction === streakDirection) {
      streak += 1;
    } else if (qualifies) {
      streak = 1;
      streakDirection = direction;
    } else {
      streak = 0;
      streakDirection = null;
    }

    if (qualifies && streak === config.minConsecutiveShrinks && streakDirection !== null) {
      events.push(buildEvent(streakDirection, candle, displacement, streak, config));
    }

    prevDisplacement = displacement;
  }

  return events;
}

function buildEvent(
  direction: "bullish" | "bearish",
  candle: OrderFlowCandle,
  displacement: number,
  consecutiveShrinks: number,
  config: ExhaustionConfig
): ExhaustionEvent {
  const type: ExhaustionEventType =
    direction === "bullish" ? "POSSIBLE_BULLISH_EXHAUSTION" : "POSSIBLE_BEARISH_EXHAUSTION";
  const directionLabel = direction === "bullish" ? "de alta" : "de baixa";

  return {
    type,
    timestamp: candle.windowEnd,
    price: candle.close,
    metrics: {
      volume: candle.totalVolume,
      delta: candle.delta,
      displacement,
      consecutiveShrinks,
    },
    thresholds: config,
    explanation: `Movimento ${directionLabel} com volume/delta extremo (delta=${candle.delta}, volume=${candle.totalVolume}) mas deslocamento de preço decrescente por ${consecutiveShrinks} candles consecutivos — follow-through reduzido. Hipótese mensurável: possível perda de momentum — não é confirmação de reversão nem garantia de resultado.`,
  };
}
