import type { MarketTrade } from "../../types/market-data";

export interface PriceLevel {
  price: number;
  totalVolume: number;
  buyVolume: number;
  sellVolume: number;
  delta: number;
  tradeCount: number;
}

export interface VolumeProfileConfig {
  /** Tamanho do nível de preço (price bin) usado para agregar os trades. */
  binSize: number;
  /** Fração do volume total que define a Value Area (padrão 0.70 = 70%). */
  valueAreaPercent?: number;
  /** Volume total mínimo para considerar o perfil estatisticamente válido. */
  minTotalVolume?: number;
}

export interface VolumeProfileResult {
  binSize: number;
  /** Níveis ordenados por preço crescente. Vazio se não houver trades. */
  levels: PriceLevel[];
  /** Point of Control: preço do nível de maior volume. null se perfil vazio. */
  poc: number | null;
  /** Limite superior da Value Area. */
  vah: number | null;
  /** Limite inferior da Value Area. */
  val: number | null;
  /** Preços classificados como High Volume Node (picos locais de volume). */
  hvnPrices: number[];
  /** Preços classificados como Low Volume Node (vales locais de volume). */
  lvnPrices: number[];
  totalVolume: number;
  tradeCount: number;
  /** true se não há dados suficientes para um perfil confiável. */
  insufficientData: boolean;
  warnings: string[];
}

function countDecimals(value: number): number {
  const str = value.toString();
  const dot = str.indexOf(".");
  return dot === -1 ? 0 : str.length - dot - 1;
}

/**
 * Arredonda um preço para o nível (bin) correspondente, para baixo, com
 * correção de imprecisão de ponto flutuante (ex.: 0.1 + 0.2 em JS).
 */
export function roundToPriceBin(price: number, binSize: number): number {
  if (binSize <= 0) {
    throw new Error(`binSize deve ser positivo, recebido: ${binSize}`);
  }
  const binIndex = Math.floor(price / binSize + 1e-9);
  const value = binIndex * binSize;
  const decimals = countDecimals(binSize);
  return Number(value.toFixed(decimals));
}

/**
 * Agrega trades reais em níveis de preço. Função pura — não busca dados,
 * não inventa volume, não distribui volume de candles (usa exclusivamente
 * os trades individuais recebidos).
 *
 * CASOS ESPECIAIS DOCUMENTADOS:
 *
 * 1. Perfil vazio (nenhum trade): retorna `levels: []`, `poc/vah/val: null`,
 *    `insufficientData: true`, com aviso explícito. Nunca gera um nível
 *    fictício para "preencher" o gráfico.
 *
 * 2. Volume insuficiente (totalVolume < minTotalVolume configurado):
 *    o perfil ainda é calculado e retornado (para permitir inspeção), mas
 *    `insufficientData: true` e um aviso é adicionado. Cabe à interface
 *    decidir se exibe o resultado com um alerta ou oculta.
 *
 * 3. Empate entre níveis / POC múltiplo: quando dois ou mais níveis têm
 *    exatamente o mesmo volume máximo, o desempate é determinístico —
 *    escolhe-se o nível de MENOR preço entre os empatados. Isso é
 *    documentado aqui porque a escolha é arbitrária por natureza (não há
 *    "resposta certa" matematicamente); o importante é ser sempre
 *    reproduzível a partir da mesma entrada.
 *
 * 4. Mudança de tick size (price bin): cada chamada desta função é
 *    independente — o resultado de um binSize não pode ser reaproveitado
 *    ou mesclado com o resultado de outro binSize. Trocar o bin size exige
 *    recalcular o perfil inteiro a partir dos trades brutos novamente.
 */
export function buildVolumeProfile(
  trades: MarketTrade[],
  config: VolumeProfileConfig
): VolumeProfileResult {
  const binSize = config.binSize;
  if (trades.length === 0) return buildVolumeProfileFromLevels([], config);

  // --- Agregação por nível de preço ---
  const levelMap = new Map<number, PriceLevel>();
  for (const trade of trades) {
    const binPrice = roundToPriceBin(trade.price, binSize);
    let level = levelMap.get(binPrice);
    if (!level) {
      level = { price: binPrice, totalVolume: 0, buyVolume: 0, sellVolume: 0, delta: 0, tradeCount: 0 };
      levelMap.set(binPrice, level);
    }
    level.totalVolume += trade.quantity;
    level.tradeCount += 1;
    if (trade.side === "buy") level.buyVolume += trade.quantity;
    else level.sellVolume += trade.quantity;
    level.delta = level.buyVolume - level.sellVolume;
  }
  return buildVolumeProfileFromLevels([...levelMap.values()], config);
}

/**
 * Mesmo cálculo de buildVolumeProfile, a partir de níveis JÁ agregados
 * (ex.: barras de 1 minuto do D1). Níveis com o mesmo preço são somados;
 * níveis mais finos que `binSize` são reagrupados na faixa correspondente.
 */
export function buildVolumeProfileFromLevels(
  inputLevels: PriceLevel[],
  config: VolumeProfileConfig
): VolumeProfileResult {
  const binSize = config.binSize;
  const valueAreaPercent = config.valueAreaPercent ?? 0.7;
  const minTotalVolume = config.minTotalVolume ?? 0;
  const warnings: string[] = [];

  if (inputLevels.length === 0) {
    return {
      binSize,
      levels: [],
      poc: null,
      vah: null,
      val: null,
      hvnPrices: [],
      lvnPrices: [],
      totalVolume: 0,
      tradeCount: 0,
      insufficientData: true,
      warnings: ["Nenhum trade fornecido — perfil vazio."],
    };
  }

  // Chave = índice inteiro da faixa (rápido); o preço arredondado é
  // calculado UMA vez por faixa, não uma vez por nível de entrada.
  const levelMap = new Map<number, PriceLevel>();
  for (const l of inputLevels) {
    const idx = Math.floor(l.price / binSize + 1e-9);
    let level = levelMap.get(idx);
    if (!level) {
      level = { price: roundToPriceBin(l.price, binSize), totalVolume: 0, buyVolume: 0, sellVolume: 0, delta: 0, tradeCount: 0 };
      levelMap.set(idx, level);
    }
    level.totalVolume += l.totalVolume;
    level.buyVolume += l.buyVolume;
    level.sellVolume += l.sellVolume;
    level.tradeCount += l.tradeCount;
  }
  for (const level of levelMap.values()) level.delta = level.buyVolume - level.sellVolume;

  const levels = [...levelMap.values()].sort((a, b) => a.price - b.price);
  const totalVolume = levels.reduce((sum, l) => sum + l.totalVolume, 0);
  const tradeCount = levels.reduce((sum, l) => sum + l.tradeCount, 0);

  if (totalVolume < minTotalVolume) {
    warnings.push(
      `Volume total (${totalVolume}) abaixo do mínimo configurado (${minTotalVolume}) — perfil pode não ser estatisticamente confiável.`
    );
  }

  // --- POC: nível de maior volume. Empate -> menor preço (determinístico). ---
  let pocIndex = 0;
  for (let i = 1; i < levels.length; i++) {
    if (levels[i].totalVolume > levels[pocIndex].totalVolume) {
      pocIndex = i;
    }
    // Em caso de empate exato, mantemos o índice já escolhido (que tem
    // preço menor, pois iteramos em ordem crescente de preço).
  }
  const pocTiesCount = levels.filter((l) => l.totalVolume === levels[pocIndex].totalVolume).length;
  if (pocTiesCount > 1) {
    warnings.push(
      `${pocTiesCount} níveis empatados no volume máximo — POC escolhido é o de menor preço (US$ ${levels[pocIndex].price}), por convenção determinística.`
    );
  }
  const poc = levels[pocIndex].price;

  // --- Value Area: expande a partir do POC até atingir valueAreaPercent do volume total. ---
  const target = totalVolume * valueAreaPercent;
  let low = pocIndex;
  let high = pocIndex;
  let accumulated = levels[pocIndex].totalVolume;

  while (accumulated < target && (low > 0 || high < levels.length - 1)) {
    const leftVolume = low > 0 ? levels[low - 1].totalVolume : -1;
    const rightVolume = high < levels.length - 1 ? levels[high + 1].totalVolume : -1;

    if (leftVolume === -1 && rightVolume === -1) break;

    // Empate entre o candidato esquerdo e direito: por convenção
    // determinística, expandimos primeiro para o lado de MENOR preço
    // (esquerda) e, na iteração seguinte, para o outro lado.
    if (leftVolume >= rightVolume) {
      low -= 1;
      accumulated += leftVolume;
    } else {
      high += 1;
      accumulated += rightVolume;
    }
  }

  const val = levels[low].price;
  const vah = levels[high].price;

  // --- HVN / LVN: picos e vales locais de volume entre níveis internos. ---
  // Documentado: apenas níveis internos (não nas bordas do perfil) são
  // classificados, pois picos/vales de borda não têm os dois vizinhos
  // necessários para a comparação.
  const hvnPrices: number[] = [];
  const lvnPrices: number[] = [];
  for (let i = 1; i < levels.length - 1; i++) {
    const prev = levels[i - 1].totalVolume;
    const curr = levels[i].totalVolume;
    const next = levels[i + 1].totalVolume;
    if (curr >= prev && curr >= next && (curr > prev || curr > next)) {
      hvnPrices.push(levels[i].price);
    } else if (curr <= prev && curr <= next && (curr < prev || curr < next)) {
      lvnPrices.push(levels[i].price);
    }
  }

  return {
    binSize,
    levels,
    poc,
    vah,
    val,
    hvnPrices,
    lvnPrices,
    totalVolume,
    tradeCount,
    insufficientData: totalVolume < minTotalVolume,
    warnings,
  };
}
