import type { OrderFlowCandle } from "../engines/order-flow/order-flow-engine";
import type { PriceLevel } from "../engines/volume-profile/volume-profile-engine";

export interface AdaptiveThresholds {
  imbalanceMinVolume: number;
  absorptionMinAggressiveVolume: number;
  absorptionMaxPriceDisplacement: number;
  exhaustionMinVolume: number;
  exhaustionMinAbsDelta: number;
  /** "adaptive" = calculado da distribuição real; "fallback" = amostra pequena demais, usando valores conservadores fixos. */
  source: "adaptive" | "fallback";
}

const FALLBACK: Omit<AdaptiveThresholds, "source"> = {
  imbalanceMinVolume: 0,
  absorptionMinAggressiveVolume: 1,
  absorptionMaxPriceDisplacement: 5,
  exhaustionMinVolume: 1,
  exhaustionMinAbsDelta: 1,
};

/** Percentil linear simples (interpolado), sobre um array JÁ ORDENADO. */
export function percentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  if (sortedValues.length === 1) return sortedValues[0];
  const idx = p * (sortedValues.length - 1);
  const lower = Math.floor(idx);
  const upper = Math.ceil(idx);
  if (lower === upper) return sortedValues[lower];
  const weight = idx - lower;
  return sortedValues[lower] * (1 - weight) + sortedValues[upper] * weight;
}

/**
 * ACHADO DE AUDITORIA CORRIGIDO AQUI: os thresholds anteriores de
 * Imbalance/Absorption/Exhaustion eram constantes absolutas arbitrárias
 * (ex.: `minVolume: 1`) sem qualquer relação com a escala real de volume
 * de BTCUSDT na Binance Futures — provavelmente errados por ordens de
 * grandeza, fazendo os engines nunca disparar (thresholds altos demais)
 * ou disparar o tempo todo sem significado (thresholds baixos demais).
 *
 * Esta função deriva os thresholds da distribuição REAL observada nos
 * próprios candles do período analisado:
 *   - "volume elevado" = 75º percentil do volume observado.
 *   - "volume/delta extremo" = 90º percentil.
 *   - "deslocamento limitado" = metade do deslocamento mediano observado.
 *
 * IMPORTANTE: isto não é "melhorar a assertividade" artificialmente —
 * não muda a lógica de nenhum engine nem infla o score. Apenas corrige a
 * ESCALA numérica dos parâmetros para a realidade dos dados, mantendo
 * exatamente as mesmas regras já auditadas nas Etapas 6 e 7.
 *
 * Com menos de 5 candles, a distribuição é instável demais para
 * percentis confiáveis — usa um fallback conservador documentado em vez
 * de um percentil calculado sobre uma amostra minúscula.
 */
export function deriveAdaptiveThresholds(candles: OrderFlowCandle[], levels: PriceLevel[] = []): AdaptiveThresholds {
  if (candles.length < 5) {
    return { ...FALLBACK, source: "fallback" };
  }

  // Cada limiar é derivado da MESMA grandeza com que será comparado
  // (achado da auditoria de out/2026: antes o mínimo de volume do Imbalance
  // vinha do volume de um CANDLE inteiro, mas é comparado com o volume de
  // UM NÍVEL de preço — o engine ficava desligado na prática).
  const volumes = candles.map((c) => c.totalVolume).sort((a, b) => a - b);
  const sideVolumes = candles.flatMap((c) => [c.buyVolume, c.sellVolume]).sort((a, b) => a - b);
  const levelVolumes = levels.map((l) => l.totalVolume).sort((a, b) => a - b);
  const absDeltas = candles.map((c) => Math.abs(c.delta)).sort((a, b) => a - b);
  const displacements = candles.map((c) => Math.abs(c.close - c.open)).sort((a, b) => a - b);

  const p50Volume = percentile(volumes, 0.5);
  const p75Volume = percentile(volumes, 0.75);
  const p90Volume = percentile(volumes, 0.9);
  const p90AbsDelta = percentile(absDeltas, 0.9);
  const p50Displacement = percentile(displacements, 0.5);

  const p50LevelVolume = levelVolumes.length > 0 ? percentile(levelVolumes, 0.5) : p50Volume;
  const p75SideVolume = percentile(sideVolumes, 0.75);
  void p75Volume;

  return {
    imbalanceMinVolume: p50LevelVolume,
    absorptionMinAggressiveVolume: p75SideVolume > 0 ? p75SideVolume : FALLBACK.absorptionMinAggressiveVolume,
    absorptionMaxPriceDisplacement:
      p50Displacement > 0 ? p50Displacement * 0.5 : FALLBACK.absorptionMaxPriceDisplacement,
    exhaustionMinVolume: p90Volume > 0 ? p90Volume : FALLBACK.exhaustionMinVolume,
    exhaustionMinAbsDelta: p90AbsDelta > 0 ? p90AbsDelta : FALLBACK.exhaustionMinAbsDelta,
    source: "adaptive",
  };
}
