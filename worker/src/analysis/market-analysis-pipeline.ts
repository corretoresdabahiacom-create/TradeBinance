import type { MarketTrade } from "../types/market-data";
import { buildVolumeProfile, buildVolumeProfileFromLevels, type VolumeProfileResult } from "../engines/volume-profile/volume-profile-engine";
import { candlesFromBars, levelsFromBars, type MinuteBar } from "../engines/bars/minute-bars";
import { buildOrderFlowCandles, type OrderFlowCandle } from "../engines/order-flow/order-flow-engine";
import { detectImbalance, type ImbalanceResult, type ImbalanceConfig } from "../engines/imbalance/imbalance-engine";
import { detectAbsorptionEvents, type AbsorptionEvent, type AbsorptionConfig } from "../engines/absorption-exhaustion/absorption-engine";
import { detectExhaustionEvents, type ExhaustionEvent, type ExhaustionConfig } from "../engines/absorption-exhaustion/exhaustion-engine";
import { analyzeMarketStructure, type MarketStructureResult, type MarketStructureConfig } from "../engines/market-structure/market-structure-engine";
import { computeConfluence, type AnalysisResult, type ConfluenceConfig } from "../engines/confluence/confluence-engine";
import { computeRelativeVolume } from "../engines/relative-volume/relative-volume-engine";
import { computeVolatility } from "../engines/volatility/volatility-engine";
import { deriveAdaptiveThresholds, type AdaptiveThresholds } from "./adaptive-thresholds";

export interface FullAnalysisConfig {
  binSize: number;
  windowMs: number;
  pivotLength: number;
  relativeVolumeLookback: number;
  /**
   * Se true (padrão), os thresholds de escala de Imbalance/Absorption/
   * Exhaustion são recalculados a partir da distribuição real de volume
   * observada no próprio período (ver adaptive-thresholds.ts), em vez de
   * usar as constantes fixas de `imbalance`/`absorption`/`exhaustion`
   * abaixo. As constantes fixas continuam valendo para os campos que não
   * são de escala (ratio, minTradeCount, minRepetition, etc.) e como
   * fallback caso `useAdaptiveThresholds` seja false.
   */
  useAdaptiveThresholds: boolean;
  imbalance: ImbalanceConfig;
  absorption: AbsorptionConfig;
  exhaustion: ExhaustionConfig;
  confluence: ConfluenceConfig;
}

export interface MarketAnalysisSummary {
  symbol: string;
  generatedAt: number;
  windowFromMs: number;
  windowToMs: number;
  tradesAnalyzed: number;
  currentPrice: number | null;
  volumeProfile: VolumeProfileResult | null;
  orderFlowCandles: OrderFlowCandle[];
  /** Último candle FECHADO (o score usa este — o candle em formação distorce delta e volume relativo). */
  latestCandle: OrderFlowCandle | null;
  /** Candle ainda em formação (informativo; não entra no score). */
  formingCandle: OrderFlowCandle | null;
  imbalance: ImbalanceResult | null;
  absorptionEvents: AbsorptionEvent[];
  exhaustionEvents: ExhaustionEvent[];
  marketStructure: MarketStructureResult | null;
  confluence: AnalysisResult | null;
  relativeVolume: number | null;
  volatilityAtrPct: number | null;
  /** De onde vieram os thresholds de escala usados nesta rodada — ver adaptive-thresholds.ts. */
  thresholdsSource: "adaptive" | "fallback" | "fixed";
  /** Avisos operacionais (ex.: um estágio falhou) — nunca escondidos do chamador. */
  warnings: string[];
}

function emptySummary(symbol: string, windowFromMs: number, windowToMs: number, warning: string): MarketAnalysisSummary {
  return {
    symbol,
    generatedAt: Date.now(),
    windowFromMs,
    windowToMs,
    tradesAnalyzed: 0,
    currentPrice: null,
    volumeProfile: null,
    orderFlowCandles: [],
    latestCandle: null,
    formingCandle: null,
    imbalance: null,
    absorptionEvents: [],
    exhaustionEvents: [],
    marketStructure: null,
    confluence: null,
    relativeVolume: null,
    volatilityAtrPct: null,
    thresholdsSource: "fixed",
    warnings: [warning],
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Orquestra os engines sobre trades reais já carregados (de D1 ou de
 * qualquer outra fonte). É uma função PURA — não busca dados, não faz
 * I/O. Quem chama é responsável por já ter os trades do período correto
 * (ver TradeStore.queryRange) e o preço atual.
 *
 * ISOLAMENTO DE FALHAS: cada estágio roda em seu próprio try/catch. Uma
 * falha em um engine (ex.: parâmetro inválido) vira um warning e um
 * resultado `null`/vazio para aquele estágio específico — nunca derruba
 * o pipeline inteiro.
 */
export function runFullAnalysisPipeline(
  symbol: string,
  trades: MarketTrade[],
  currentPrice: number | null,
  windowFromMs: number,
  windowToMs: number,
  config: FullAnalysisConfig,
  nowMs: number = windowToMs
): MarketAnalysisSummary {
  if (trades.length === 0) {
    return emptySummary(symbol, windowFromMs, windowToMs, "Nenhum trade real disponível no período selecionado.");
  }
  const warnings: string[] = [];
  let volumeProfile: VolumeProfileResult | null = null;
  try {
    volumeProfile = buildVolumeProfile(trades, { binSize: config.binSize });
  } catch (err) {
    warnings.push(`Volume Profile Engine falhou: ${errorMessage(err)}`);
  }
  let orderFlowCandles: OrderFlowCandle[] = [];
  try {
    orderFlowCandles = buildOrderFlowCandles(trades, { windowMs: config.windowMs, resetMode: { kind: "never" } });
  } catch (err) {
    warnings.push(`Order Flow Engine falhou: ${errorMessage(err)}`);
  }
  return runAnalysisCore(symbol, volumeProfile, orderFlowCandles, trades.length, currentPrice, windowFromMs, windowToMs, config, nowMs, warnings);
}

/**
 * Mesma análise a partir de barras de 1 minuto (o que o D1 guarda). O
 * resultado é o mesmo do cálculo a partir dos negócios (teste de
 * equivalência em market-analysis-pipeline.test.ts).
 */
export function runAnalysisFromBars(
  symbol: string,
  bars: MinuteBar[],
  currentPrice: number | null,
  windowFromMs: number,
  windowToMs: number,
  config: FullAnalysisConfig,
  nowMs: number = windowToMs
): MarketAnalysisSummary {
  if (bars.length === 0) {
    return emptySummary(symbol, windowFromMs, windowToMs, "Nenhum dado real disponível no período selecionado.");
  }
  const warnings: string[] = [];
  let volumeProfile: VolumeProfileResult | null = null;
  try {
    volumeProfile = buildVolumeProfileFromLevels(levelsFromBars(bars), { binSize: config.binSize });
  } catch (err) {
    warnings.push(`Volume Profile Engine falhou: ${errorMessage(err)}`);
  }
  let orderFlowCandles: OrderFlowCandle[] = [];
  try {
    orderFlowCandles = candlesFromBars(bars, config.windowMs);
  } catch (err) {
    warnings.push(`Order Flow Engine falhou: ${errorMessage(err)}`);
  }
  const trades = bars.reduce((a, b) => a + b.tradeCount, 0);
  return runAnalysisCore(symbol, volumeProfile, orderFlowCandles, trades, currentPrice, windowFromMs, windowToMs, config, nowMs, warnings);
}

/** Quantos candles fechados contam como "recentes" para eventos (absorção/exaustão) no score. */
export const RECENT_EVENT_CANDLES = 15;

function runAnalysisCore(
  symbol: string,
  volumeProfile: VolumeProfileResult | null,
  allCandles: OrderFlowCandle[],
  tradesAnalyzed: number,
  currentPrice: number | null,
  windowFromMs: number,
  windowToMs: number,
  config: FullAnalysisConfig,
  nowMs: number,
  warnings: string[]
): MarketAnalysisSummary {
  // Só candles FECHADOS entram nos engines e no score. O candle em formação
  // tem volume parcial (ex.: 5% da média no 3º segundo do minuto) e
  // distorceria delta, volume relativo e os eventos.
  const last = allCandles[allCandles.length - 1];
  const formingCandle = last && last.windowEnd > nowMs ? last : null;
  const orderFlowCandles = formingCandle ? allCandles.slice(0, -1) : allCandles;
  const latestCandle = orderFlowCandles.length > 0 ? orderFlowCandles[orderFlowCandles.length - 1] : null;

  // --- Thresholds adaptativos (achado de auditoria corrigido) ---
  // Constantes fixas de escala não faziam sentido para o volume real da
  // Binance. Derivamos da própria distribuição observada, a menos que o
  // chamador tenha pedido explicitamente para usar os valores fixos.
  let effectiveImbalanceConfig = config.imbalance;
  let effectiveAbsorptionConfig = config.absorption;
  let effectiveExhaustionConfig = config.exhaustion;
  let thresholdsSource: "adaptive" | "fallback" | "fixed" = "fixed";

  if (config.useAdaptiveThresholds && orderFlowCandles.length > 0) {
    let adaptive: AdaptiveThresholds | null = null;
    try {
      adaptive = deriveAdaptiveThresholds(orderFlowCandles, volumeProfile?.levels ?? []);
    } catch (err) {
      warnings.push(`Cálculo de thresholds adaptativos falhou, usando valores fixos: ${errorMessage(err)}`);
    }
    if (adaptive) {
      thresholdsSource = adaptive.source;
      effectiveImbalanceConfig = { ...config.imbalance, minVolume: adaptive.imbalanceMinVolume };
      effectiveAbsorptionConfig = {
        ...config.absorption,
        minAggressiveVolume: adaptive.absorptionMinAggressiveVolume,
        maxPriceDisplacement: adaptive.absorptionMaxPriceDisplacement,
      };
      effectiveExhaustionConfig = {
        ...config.exhaustion,
        minVolume: adaptive.exhaustionMinVolume,
        minAbsDelta: adaptive.exhaustionMinAbsDelta,
      };
    }
  }

  let imbalance: ImbalanceResult | null = null;
  if (volumeProfile) {
    try {
      imbalance = detectImbalance(volumeProfile.levels, effectiveImbalanceConfig);
    } catch (err) {
      warnings.push(`Imbalance Engine falhou: ${errorMessage(err)}`);
    }
  }

  let absorptionEvents: AbsorptionEvent[] = [];
  try {
    absorptionEvents = detectAbsorptionEvents(orderFlowCandles, effectiveAbsorptionConfig);
  } catch (err) {
    warnings.push(`Absorption Engine falhou: ${errorMessage(err)}`);
  }

  let exhaustionEvents: ExhaustionEvent[] = [];
  try {
    exhaustionEvents = detectExhaustionEvents(orderFlowCandles, effectiveExhaustionConfig);
  } catch (err) {
    warnings.push(`Exhaustion Engine falhou: ${errorMessage(err)}`);
  }

  let marketStructure: MarketStructureResult | null = null;
  try {
    marketStructure = analyzeMarketStructure(orderFlowCandles, { pivotLength: config.pivotLength });
  } catch (err) {
    warnings.push(`Market Structure Engine falhou: ${errorMessage(err)}`);
  }

  // --- Volume relativo (achado de auditoria corrigido: antes sempre null) ---
  let relativeVolume: number | null = null;
  if (orderFlowCandles.length >= 2) {
    try {
      const rv = computeRelativeVolume(orderFlowCandles, config.relativeVolumeLookback);
      relativeVolume = rv.relativeVolume;
    } catch (err) {
      warnings.push(`Relative Volume Engine falhou: ${errorMessage(err)}`);
    }
  }

  // --- Volatilidade (informativa, nunca entra no score) ---
  let volatilityAtrPct: number | null = null;
  try {
    const vol = computeVolatility(orderFlowCandles, Math.min(20, Math.max(orderFlowCandles.length, 1)));
    volatilityAtrPct = vol.averageTrueRangePct;
    if (volatilityAtrPct !== null) {
      warnings.push(
        `Volatilidade recente (ATR%): ${volatilityAtrPct.toLocaleString("pt-BR", { maximumFractionDigits: 3 })}% por minuto — informativo, não usado no score.`
      );
    }
  } catch (err) {
    warnings.push(`Volatility Engine falhou: ${errorMessage(err)}`);
  }

  const effectivePrice = currentPrice ?? formingCandle?.close ?? latestCandle?.close ?? null;
  const recentFrom =
    orderFlowCandles.length > RECENT_EVENT_CANDLES ? orderFlowCandles[orderFlowCandles.length - RECENT_EVENT_CANDLES].windowStart : -Infinity;

  // --- HVN/LVN (achado de auditoria corrigido: calculados mas nunca usados) ---
  // Adicionados como avisos informativos, não como fator de score: a
  // direção do efeito (suporte vs. resistência) depende de contexto que
  // não rastreamos com confiança suficiente para pontuar sem inventar
  // uma regra não validada.
  if (volumeProfile && effectivePrice !== null) {
    const nearHvn = volumeProfile.hvnPrices.find(
      (p) => Math.abs(p - effectivePrice) <= config.confluence.proximityToLevel
    );
    if (nearHvn !== undefined) {
      warnings.push(
        `Preço próximo a um HVN (nível de alto volume) em ${nearHvn.toLocaleString("pt-BR")} — historicamente pode agir como suporte ou resistência, dependendo da direção de aproximação.`
      );
    }
    const nearLvn = volumeProfile.lvnPrices.find(
      (p) => Math.abs(p - effectivePrice) <= config.confluence.proximityToLevel
    );
    if (nearLvn !== undefined) {
      warnings.push(
        `Preço em uma região de baixo volume (LVN) em ${nearLvn.toLocaleString("pt-BR")} — historicamente associada a deslocamento de preço mais rápido.`
      );
    }
  }

  let confluence: AnalysisResult | null = null;
  if (effectivePrice !== null) {
    try {
      confluence = computeConfluence(
        {
          currentPrice: effectivePrice,
          poc: volumeProfile?.poc ?? null,
          vah: volumeProfile?.vah ?? null,
          val: volumeProfile?.val ?? null,
          volumeProfileInsufficientData: volumeProfile?.insufficientData ?? true,
          delta: latestCandle?.delta ?? 0,
          cumulativeDelta: latestCandle?.cumulativeDelta ?? 0,
          relativeVolume,
          imbalanceZones: imbalance?.zones ?? [],
          // Só eventos dos últimos candles fechados: um evento de 20 h atrás perto do preço não é contexto atual.
          absorptionEvents: absorptionEvents.filter((e) => e.timestamp >= recentFrom),
          exhaustionEvents: exhaustionEvents.filter((e) => e.timestamp >= recentFrom),
          binSize: config.binSize,
          marketStructureDirection: marketStructure?.finalDirection ?? "neutral",
          lastStructuralEventType:
            marketStructure && marketStructure.events.length > 0
              ? marketStructure.events[marketStructure.events.length - 1].type
              : null,
        },
        config.confluence
      );
    } catch (err) {
      warnings.push(`Confluence Engine falhou: ${errorMessage(err)}`);
    }
  } else {
    warnings.push("Sem preço atual disponível — Confluence Score não pôde ser calculado.");
  }

  return {
    symbol,
    generatedAt: Date.now(),
    windowFromMs,
    windowToMs,
    tradesAnalyzed,
    currentPrice: effectivePrice,
    volumeProfile,
    orderFlowCandles,
    latestCandle,
    formingCandle,
    imbalance,
    absorptionEvents,
    exhaustionEvents,
    marketStructure,
    confluence,
    relativeVolume,
    volatilityAtrPct,
    thresholdsSource,
    warnings,
  };
}

export const DEFAULT_ANALYSIS_CONFIG: FullAnalysisConfig = {
  binSize: 1,
  windowMs: 60_000,
  pivotLength: 3,
  relativeVolumeLookback: 20,
  useAdaptiveThresholds: true,
  imbalance: {
    ratio: 3,
    minVolume: 0,
    minTradeCount: 3,
    minConsecutiveLevels: 2,
  },
  absorption: {
    minAggressiveVolume: 1,
    maxPriceDisplacement: 5,
    minRepetition: 3,
    priceBinSize: 1,
  },
  exhaustion: {
    minAbsDelta: 1,
    minVolume: 1,
    displacementShrinkRatio: 0.7,
    minConsecutiveShrinks: 3,
  },
  confluence: {
    proximityToLevel: 5,
    minReasonsForHighConfidence: 4,
    minReasonsForMediumConfidence: 2,
    minAbsScoreForHighConfidence: 4,
  },
};
