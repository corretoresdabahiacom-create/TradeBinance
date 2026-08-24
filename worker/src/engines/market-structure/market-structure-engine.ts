import type { OrderFlowCandle } from "../order-flow/order-flow-engine";

export type PivotType = "high" | "low";
export type StructuralLabel = "HH" | "HL" | "LH" | "LL";
export type StructuralEventType = StructuralLabel | "BOS" | "CHOCH";
export type MarketStructureDirection = "bullish" | "bearish" | "neutral";

export interface Pivot {
  type: PivotType;
  index: number;
  timestamp: number;
  price: number;
}

export interface StructuralEvent {
  /**
   * Tipo do evento. Normalmente igual a `label`, exceto quando o pivô
   * também confirma ou rompe a direção da estrutura — nesse caso vira
   * "BOS" (continuação) ou "CHOCH" (mudança de caráter), mas `label`
   * continua guardando a classificação HH/HL/LH/LL original do pivô.
   */
  type: StructuralEventType;
  label: StructuralLabel;
  timestamp: number;
  price: number;
  relatedPivot: Pivot;
  previousDirection: MarketStructureDirection;
  newDirection: MarketStructureDirection;
}

export interface MarketStructureConfig {
  /**
   * Quantidade de candles exigida de cada lado para confirmar um pivô.
   * Também funciona como o mecanismo de CONFIRMAÇÃO deste engine: um
   * pivô só existe depois que `pivotLength` candles se formaram à sua
   * frente — não há um parâmetro de confirmação adicional separado, para
   * manter o algoritmo simples e 100% determinístico.
   */
  pivotLength: number;
}

export interface MarketStructureResult {
  events: StructuralEvent[];
  finalDirection: MarketStructureDirection;
}

/**
 * Localiza pivôs de máxima e mínima local nos candles fornecidos.
 *
 * Um candle é pivô de máxima se seu `high` for ESTRITAMENTE maior que o
 * de todos os `pivotLength` candles à esquerda e à direita. Regra
 * simétrica para mínima local usando `low`.
 *
 * CASO ESPECIAL — empate dentro da janela: se algum vizinho tiver `high`
 * igual (não apenas maior), o candle central NÃO é considerado pivô de
 * máxima (evita ambiguidade sobre qual dos dois candles empatados
 * "é" o pivô). Mesma regra para mínima com `low`.
 *
 * NOTA SOBRE TIMEFRAME: os pivôs são detectados sobre os candles
 * fornecidos, no timeframe em que eles foram construídos (windowMs do
 * Order Flow Engine, Etapa 5). Mudar de timeframe exige gerar novos
 * candles e chamar esta função de novo — não há reamostragem aqui.
 */
export function findPivots(candles: OrderFlowCandle[], pivotLength: number): Pivot[] {
  if (pivotLength <= 0) {
    throw new Error(`pivotLength deve ser positivo, recebido: ${pivotLength}`);
  }

  const pivots: Pivot[] = [];

  for (let i = pivotLength; i < candles.length - pivotLength; i++) {
    const candle = candles[i];
    let isHighPivot = true;
    let isLowPivot = true;

    for (let j = i - pivotLength; j <= i + pivotLength; j++) {
      if (j === i) continue;
      if (candles[j].high >= candle.high) isHighPivot = false;
      if (candles[j].low <= candle.low) isLowPivot = false;
    }

    if (isHighPivot) {
      pivots.push({ type: "high", index: i, timestamp: candle.windowEnd, price: candle.high });
    }
    if (isLowPivot) {
      pivots.push({ type: "low", index: i, timestamp: candle.windowEnd, price: candle.low });
    }
  }

  return pivots;
}

/**
 * Classifica uma sequência CRONOLÓGICA de pivôs em HH/HL/LH/LL e deriva
 * BOS/CHOCH. Recebe os pivôs já detectados (ver `findPivots`) para poder
 * ser testada isoladamente, sem depender de candles.
 *
 * REGRAS DETERMINÍSTICAS (documentadas por serem simplificações
 * conscientes de um tema que tem múltiplas convenções na literatura):
 *
 *  1. O primeiro pivô de cada tipo (high/low) não gera evento — não há
 *     pivô anterior do mesmo tipo para comparação.
 *  2. HH (nova máxima) e LL (nova mínima) são os únicos pivôs que podem
 *     mudar a direção da estrutura. LH e HL são apenas informativos —
 *     nunca alteram `direction`.
 *  3. Empate de preço entre pivôs do mesmo tipo é tratado como "não é uma
 *     nova extremidade": empate de máximas -> LH; empate de mínimas -> HL.
 *  4. A partir de `neutral` (ainda sem direção definida), a primeira
 *     confirmação (HH ou LL) é classificada como BOS, não CHOCH — não há
 *     um "caráter" anterior para mudar.
 *  5. HH enquanto a direção já é bullish -> BOS (continuação). HH
 *     enquanto a direção é bearish -> CHOCH (mudança de caráter para
 *     bullish). Regra simétrica para LL/bearish.
 *
 * Nenhum sinal de trade é gerado aqui — apenas a classificação estrutural.
 */
export function classifyStructure(pivots: Pivot[]): MarketStructureResult {
  let lastPivotHigh: Pivot | null = null;
  let lastPivotLow: Pivot | null = null;
  let direction: MarketStructureDirection = "neutral";
  const events: StructuralEvent[] = [];

  for (const pivot of pivots) {
    if (pivot.type === "high") {
      if (lastPivotHigh === null) {
        lastPivotHigh = pivot;
        continue;
      }
      const label: StructuralLabel = pivot.price > lastPivotHigh.price ? "HH" : "LH";
      const previousDirection = direction;

      if (label === "HH") {
        const type: StructuralEventType = direction === "bearish" ? "CHOCH" : "BOS";
        direction = "bullish";
        events.push({ type, label, timestamp: pivot.timestamp, price: pivot.price, relatedPivot: pivot, previousDirection, newDirection: direction });
      } else {
        events.push({ type: "LH", label, timestamp: pivot.timestamp, price: pivot.price, relatedPivot: pivot, previousDirection, newDirection: previousDirection });
      }
      lastPivotHigh = pivot;
    } else {
      if (lastPivotLow === null) {
        lastPivotLow = pivot;
        continue;
      }
      const label: StructuralLabel = pivot.price < lastPivotLow.price ? "LL" : "HL";
      const previousDirection = direction;

      if (label === "LL") {
        const type: StructuralEventType = direction === "bullish" ? "CHOCH" : "BOS";
        direction = "bearish";
        events.push({ type, label, timestamp: pivot.timestamp, price: pivot.price, relatedPivot: pivot, previousDirection, newDirection: direction });
      } else {
        events.push({ type: "HL", label, timestamp: pivot.timestamp, price: pivot.price, relatedPivot: pivot, previousDirection, newDirection: previousDirection });
      }
      lastPivotLow = pivot;
    }
  }

  return { events, finalDirection: direction };
}

/** Conveniência: encontra os pivôs e já classifica a estrutura em uma chamada. */
export function analyzeMarketStructure(
  candles: OrderFlowCandle[],
  config: MarketStructureConfig
): MarketStructureResult {
  const pivots = findPivots(candles, config.pivotLength);
  return classifyStructure(pivots);
}
