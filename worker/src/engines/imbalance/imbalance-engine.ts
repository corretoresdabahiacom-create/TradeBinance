import type { PriceLevel } from "../volume-profile/volume-profile-engine";

export type ImbalanceClassification =
  | "BUY_IMBALANCE"
  | "SELL_IMBALANCE"
  | "NEUTRAL"
  | "INSUFFICIENT_DATA";

export interface ImbalanceConfig {
  /** Razão mínima entre o lado dominante e o lado fraco para considerar imbalance (ex.: 3 = 3x). */
  ratio: number;
  /** Volume total mínimo no nível para que ele seja avaliado. */
  minVolume: number;
  /** Quantidade mínima de trades no nível para que ele seja avaliado. */
  minTradeCount: number;
  /** Quantidade mínima de níveis consecutivos com a mesma classificação para formar uma "zona". */
  minConsecutiveLevels: number;
}

export interface LevelImbalance {
  price: number;
  classification: ImbalanceClassification;
  buyVolume: number;
  sellVolume: number;
  /**
   * Razão buyVolume/sellVolume. `null` quando não há base para calcular
   * (INSUFFICIENT_DATA). Pode ser `Infinity` quando sellVolume é zero e
   * buyVolume é positivo — isso é matematicamente válido em JS (não lança
   * erro) e é tratado explicitamente como BUY_IMBALANCE.
   */
  ratio: number | null;
}

export interface ImbalanceZone {
  classification: "BUY_IMBALANCE" | "SELL_IMBALANCE";
  fromPrice: number;
  toPrice: number;
  levelCount: number;
}

export interface ImbalanceResult {
  levels: LevelImbalance[];
  zones: ImbalanceZone[];
}

/**
 * Classifica o desequilíbrio comprador/vendedor de UM nível de preço.
 *
 * IMPORTANTE: este resultado é uma classificação descritiva, não um sinal
 * de compra/venda. A decisão de usar (ou não) isso como parte de um score
 * fica exclusivamente a cargo do Confluence Engine, em etapa futura.
 *
 * CASOS ESPECIAIS:
 *  - buyVolume = sellVolume = 0 -> INSUFFICIENT_DATA (0/0 é indefinido,
 *    nunca calculamos essa divisão).
 *  - totalVolume ou tradeCount abaixo do mínimo configurado ->
 *    INSUFFICIENT_DATA, mesmo que um lado pareça dominante — não há
 *    amostra suficiente para confiar na classificação.
 *  - sellVolume = 0 e buyVolume > 0 -> ratio = Infinity (divisão por zero
 *    é válida em JS para numerador positivo, não lança exceção) ->
 *    classificado como BUY_IMBALANCE. Caso simétrico para SELL_IMBALANCE.
 */
export function classifyLevelImbalance(
  level: PriceLevel,
  config: ImbalanceConfig
): LevelImbalance {
  const { buyVolume, sellVolume, totalVolume, tradeCount, price } = level;

  if (buyVolume === 0 && sellVolume === 0) {
    return { price, classification: "INSUFFICIENT_DATA", buyVolume, sellVolume, ratio: null };
  }

  if (totalVolume < config.minVolume || tradeCount < config.minTradeCount) {
    return { price, classification: "INSUFFICIENT_DATA", buyVolume, sellVolume, ratio: null };
  }

  const buyToSellRatio = buyVolume / sellVolume; // válido mesmo com sellVolume=0 (-> Infinity)

  if (buyToSellRatio >= config.ratio) {
    return { price, classification: "BUY_IMBALANCE", buyVolume, sellVolume, ratio: buyToSellRatio };
  }
  if (buyToSellRatio <= 1 / config.ratio) {
    return { price, classification: "SELL_IMBALANCE", buyVolume, sellVolume, ratio: buyToSellRatio };
  }
  return { price, classification: "NEUTRAL", buyVolume, sellVolume, ratio: buyToSellRatio };
}

/**
 * Agrupa uma sequência de LevelImbalance em "zonas": runs de níveis
 * consecutivos (adjacentes no array de entrada) com a mesma classificação
 * de imbalance (BUY_IMBALANCE ou SELL_IMBALANCE), com tamanho mínimo
 * configurável.
 *
 * LIMITAÇÃO DOCUMENTADA: "consecutivo" aqui significa adjacente no array
 * de níveis fornecido, não necessariamente adjacente em preço. Se o
 * Volume Profile Engine não gerou um nível para um determinado bin (por
 * não ter recebido nenhum trade nele), esse buraco não quebra a
 * contagem de "consecutivos" — os dois níveis vizinhos no array são
 * tratados como consecutivos mesmo que haja uma lacuna de preço entre eles.
 */
function detectZones(levels: LevelImbalance[], minConsecutiveLevels: number): ImbalanceZone[] {
  const zones: ImbalanceZone[] = [];
  let runStart = -1;
  let runClassification: "BUY_IMBALANCE" | "SELL_IMBALANCE" | null = null;

  const flushRun = (endIndexExclusive: number) => {
    if (runClassification === null || runStart === -1) return;
    const levelCount = endIndexExclusive - runStart;
    if (levelCount >= minConsecutiveLevels) {
      zones.push({
        classification: runClassification,
        fromPrice: levels[runStart].price,
        toPrice: levels[endIndexExclusive - 1].price,
        levelCount,
      });
    }
  };

  for (let i = 0; i < levels.length; i++) {
    const c = levels[i].classification;
    const isImbalance = c === "BUY_IMBALANCE" || c === "SELL_IMBALANCE";

    if (isImbalance && c === runClassification) {
      continue; // run continua
    }

    flushRun(i);

    if (isImbalance) {
      runStart = i;
      runClassification = c as "BUY_IMBALANCE" | "SELL_IMBALANCE";
    } else {
      runStart = -1;
      runClassification = null;
    }
  }
  flushRun(levels.length);

  return zones;
}

/**
 * Detecta imbalance em todos os níveis de um Volume Profile e agrupa em
 * zonas de níveis consecutivos. Não gera nenhum sinal de compra/venda —
 * apenas classificação e agrupamento, prontos para serem consumidos pelo
 * Confluence Engine em etapa futura.
 */
export function detectImbalance(levels: PriceLevel[], config: ImbalanceConfig): ImbalanceResult {
  const classified = levels.map((level) => classifyLevelImbalance(level, config));
  const zones = detectZones(classified, config.minConsecutiveLevels);
  return { levels: classified, zones };
}
