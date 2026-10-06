import type { ImbalanceZone } from "../imbalance/imbalance-engine";
import type { AbsorptionEvent } from "../absorption-exhaustion/absorption-engine";
import type { ExhaustionEvent } from "../absorption-exhaustion/exhaustion-engine";
import type {
  MarketStructureDirection,
  StructuralEventType,
} from "../market-structure/market-structure-engine";

export type ConfluenceDirection = "bullish" | "bearish" | "neutral";
export type ConfidenceLevel = "low" | "medium" | "high";

export interface AnalysisResult {
  score: number;
  direction: ConfluenceDirection;
  confidenceLevel: ConfidenceLevel;
  reasons: string[];
  warnings: string[];
  insufficientData: boolean;
}

/**
 * Entradas do Confluence Engine. Cada campo corresponde à saída (já
 * calculada) de um engine anterior — este módulo NÃO recalcula nada a
 * partir de trades brutos, apenas combina resultados já prontos.
 *
 * `imbalanceZones`, `absorptionEvents` e `exhaustionEvents` devem já vir
 * filtrados pelo chamador para o que for considerado "relevante/recente"
 * (ex.: eventos do período/candle analisado) — este engine não faz
 * nenhum filtro temporal por conta própria.
 */
export interface ConfluenceInput {
  currentPrice: number;
  poc: number | null;
  vah: number | null;
  val: number | null;
  volumeProfileInsufficientData: boolean;
  delta: number;
  cumulativeDelta: number;
  /** Volume do candle atual dividido pela média de referência. `null` se não calculável. */
  relativeVolume: number | null;
  imbalanceZones: ImbalanceZone[];
  absorptionEvents: AbsorptionEvent[];
  exhaustionEvents: ExhaustionEvent[];
  marketStructureDirection: MarketStructureDirection;
  lastStructuralEventType: StructuralEventType | null;
  /**
   * Largura da faixa de preço do Volume Profile. POC/VAH/VAL são a borda
   * INFERIOR de suas faixas: um preço dentro da faixa do VAH ainda está na
   * Value Area. Padrão 0 (comportamento antigo).
   */
  binSize?: number;
}

export interface ConfluenceConfig {
  /** Distância máxima em preço para considerar um nível/zona/evento "próximo" do preço atual. */
  proximityToLevel: number;
  minReasonsForHighConfidence: number;
  minReasonsForMediumConfidence: number;
  minAbsScoreForHighConfidence: number;
}

const WEIGHTS = {
  marketStructure: 3,
  valueAreaBreak: 2,
  pocSide: 1,
  delta: 1,
  cumulativeDelta: 1,
  imbalanceZone: 2,
  absorption: 1.5,
  exhaustionCounter: 1,
  relativeVolumeBoost: 0.5,
} as const;

/** Teto da contribuição de cada grupo de eventos (várias zonas/eventos próximos não se empilham sem limite). */
const FACTOR_CAPS = { imbalance: 2, absorption: 1.5, exhaustion: 1 } as const;

const SCORE_CLAMP = 10;
const NEUTRAL_DEADZONE = 0.5;

/** Número em português (65.123,4) — os motivos aparecem direto no painel. */
function br(v: number, digits = 2): string {
  return v.toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Confluence Engine.
 *
 * NÃO tenta prever o mercado com uma pontuação arbitrária. Combina
 * eventos mensuráveis (Market Structure, Volume Profile, Delta,
 * Imbalance, Absorption, Exhaustion, volume relativo) em um score
 * explicável, com `reasons` e `warnings` descrevendo exatamente o que
 * contribuiu para o resultado.
 *
 * REGRA ABSOLUTA (herdada da regra geral do projeto): `score` e
 * `confidenceLevel` NUNCA devem ser chamados de "probabilidade de
 * acerto" ou "assertividade histórica" em nenhum texto gerado por este
 * engine. Essas métricas só existem depois de backtesting com amostra
 * documentada (Etapa 10) — este engine não faz backtesting e não tem
 * acesso a taxa histórica alguma.
 */
export function computeConfluence(
  input: ConfluenceInput,
  config: ConfluenceConfig
): AnalysisResult {
  const reasons: string[] = [];
  const warnings: string[] = [];
  let score = 0;

  // --- Market Structure ---
  if (input.marketStructureDirection === "bullish") {
    score += WEIGHTS.marketStructure;
    reasons.push("Estrutura de mercado bullish (sequência de HH/HL predominante)");
  } else if (input.marketStructureDirection === "bearish") {
    score -= WEIGHTS.marketStructure;
    reasons.push("Estrutura de mercado bearish (sequência de LH/LL predominante)");
  }

  if (input.lastStructuralEventType === "CHOCH") {
    warnings.push(
      "Mudança de caráter (CHOCH) recente na estrutura — a direção pode estar em transição, ainda não confirmada por múltiplos pivôs."
    );
  } else if (input.lastStructuralEventType === "BOS") {
    reasons.push("Confirmação de continuação (BOS) na estrutura de mercado");
  }

  const bin = input.binSize ?? 0;
  // --- Volume Profile: posição relativa ao POC (dentro da faixa do POC = no POC) ---
  if (input.poc !== null) {
    if (input.currentPrice >= input.poc + (bin > 0 ? bin : Number.MIN_VALUE)) {
      score += WEIGHTS.pocSide;
      reasons.push(`Preço acima do POC (${br(input.poc)})`);
    } else if (input.currentPrice < input.poc) {
      score -= WEIGHTS.pocSide;
      reasons.push(`Preço abaixo do POC (${br(input.poc)})`);
    }
  }

  // --- Volume Profile: rompimento ou proximidade de VAH/VAL ---
  if (input.vah !== null) {
    if (input.currentPrice >= input.vah + (bin > 0 ? bin : Number.MIN_VALUE)) {
      score += WEIGHTS.valueAreaBreak;
      reasons.push(`Preço rompeu acima da Value Area (VAH=${br(input.vah)})`);
    } else if (input.vah + bin - input.currentPrice <= config.proximityToLevel) {
      warnings.push(`Aproximando-se da resistência da VAH (${br(input.vah)})`);
    }
  }
  if (input.val !== null) {
    if (input.currentPrice < input.val) {
      score -= WEIGHTS.valueAreaBreak;
      reasons.push(`Preço rompeu abaixo da Value Area (VAL=${br(input.val)})`);
    } else if (input.currentPrice - input.val <= config.proximityToLevel) {
      warnings.push(`Aproximando-se do suporte da VAL (${br(input.val)})`);
    }
  }

  // --- Order Flow: Delta e Cumulative Delta ---
  if (input.delta > 0) {
    score += WEIGHTS.delta;
    reasons.push(`Delta positivo no último minuto (${br(input.delta, 3)})`);
  } else if (input.delta < 0) {
    score -= WEIGHTS.delta;
    reasons.push(`Delta negativo no último minuto (${br(input.delta, 3)})`);
  }

  if (input.cumulativeDelta > 0) {
    score += WEIGHTS.cumulativeDelta;
    reasons.push(`Cumulative Delta positivo (${br(input.cumulativeDelta, 3)}) — pressão compradora acumulada`);
  } else if (input.cumulativeDelta < 0) {
    score -= WEIGHTS.cumulativeDelta;
    reasons.push(`Cumulative Delta negativo (${br(input.cumulativeDelta, 3)}) — pressão vendedora acumulada`);
  }

  // --- Imbalance: zonas próximas ao preço atual ---
  let imbalancePart = 0;
  for (const zone of input.imbalanceZones) {
    const isNear =
      input.currentPrice >= zone.fromPrice - config.proximityToLevel &&
      input.currentPrice <= zone.toPrice + config.proximityToLevel;
    if (!isNear) continue;

    if (zone.classification === "BUY_IMBALANCE") {
      imbalancePart += WEIGHTS.imbalanceZone;
      reasons.push(`Zona de buy imbalance próxima ao preço atual (${br(zone.fromPrice)}–${br(zone.toPrice)})`);
    } else {
      imbalancePart -= WEIGHTS.imbalanceZone;
      reasons.push(`Zona de sell imbalance próxima ao preço atual (${br(zone.fromPrice)}–${br(zone.toPrice)})`);
    }
  }

  score += clamp(imbalancePart, -FACTOR_CAPS.imbalance, FACTOR_CAPS.imbalance);

  // --- Absorption: hipóteses, ponderadas com peso menor que confirmações diretas ---
  let absorptionPart = 0;
  for (const event of input.absorptionEvents) {
    if (Math.abs(event.price - input.currentPrice) > config.proximityToLevel) continue;

    if (event.type === "POSSIBLE_BUY_ABSORPTION") {
      absorptionPart += WEIGHTS.absorption;
      reasons.push(
        `Possível absorção compradora identificada perto do preço atual (hipótese, não confirmação)`
      );
    } else {
      absorptionPart -= WEIGHTS.absorption;
      reasons.push(
        `Possível absorção vendedora identificada perto do preço atual (hipótese, não confirmação)`
      );
    }
  }

  score += clamp(absorptionPart, -FACTOR_CAPS.absorption, FACTOR_CAPS.absorption);

  // --- Exhaustion: contrapõe o score na direção do movimento que pode estar se exaurindo ---
  let exhaustionPart = 0;
  for (const event of input.exhaustionEvents) {
    if (Math.abs(event.price - input.currentPrice) > config.proximityToLevel) continue;

    if (event.type === "POSSIBLE_BULLISH_EXHAUSTION") {
      exhaustionPart -= WEIGHTS.exhaustionCounter;
      warnings.push(
        "Possível exaustão do movimento de alta — momentum pode estar enfraquecendo (hipótese, não confirmação)."
      );
    } else {
      exhaustionPart += WEIGHTS.exhaustionCounter;
      warnings.push(
        "Possível exaustão do movimento de baixa — momentum pode estar enfraquecendo (hipótese, não confirmação)."
      );
    }
  }

  score += clamp(exhaustionPart, -FACTOR_CAPS.exhaustion, FACTOR_CAPS.exhaustion);

  // --- Volume relativo (aproximação simples; ver pendência sobre engine dedicado) ---
  if (input.relativeVolume !== null) {
    if (input.relativeVolume >= 1.5 && input.delta !== 0) {
      const boost = input.delta > 0 ? WEIGHTS.relativeVolumeBoost : -WEIGHTS.relativeVolumeBoost;
      score += boost;
      reasons.push(`Volume acima da média (${br(input.relativeVolume, 2)}x) reforçando a direção do delta`);
    } else if (input.relativeVolume < 0.5) {
      warnings.push(
        `Volume abaixo da média (${br(input.relativeVolume, 2)}x) — o movimento pode não ter participação suficiente para se confirmar.`
      );
    }
  }

  if (input.volumeProfileInsufficientData) {
    warnings.push(
      "Volume Profile com dados insuficientes para este período — o score pode não refletir bem o contexto atual."
    );
  }

  const clampedScore = clamp(score, -SCORE_CLAMP, SCORE_CLAMP);

  let direction: ConfluenceDirection = "neutral";
  if (clampedScore > NEUTRAL_DEADZONE) direction = "bullish";
  else if (clampedScore < -NEUTRAL_DEADZONE) direction = "bearish";

  const insufficientData = input.volumeProfileInsufficientData || reasons.length === 0;

  let confidenceLevel: ConfidenceLevel;
  if (insufficientData) {
    confidenceLevel = "low";
  } else if (
    reasons.length >= config.minReasonsForHighConfidence &&
    Math.abs(clampedScore) >= config.minAbsScoreForHighConfidence
  ) {
    confidenceLevel = "high";
  } else if (reasons.length >= config.minReasonsForMediumConfidence) {
    confidenceLevel = "medium";
  } else {
    confidenceLevel = "low";
  }

  return {
    score: clampedScore,
    direction,
    confidenceLevel,
    reasons,
    warnings,
    insufficientData,
  };
}
