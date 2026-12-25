import { averageTrueRange, mean } from "./indicators";
import { priceLevels, reversalAt } from "./support-resistance";
import type { Candle, Direction, StrategyContext, StrategyDefinition, StrategyId, StrategySignal } from "./types";

/**
 * Estratégias de sinal.
 *
 * ORIGEM DAS IDEIAS: as cinco estratégias abaixo foram inspiradas nas
 * descrições do projeto Ueliton32/robo-trade (lib/strategies.ts). Aquele
 * repositório não tem licença publicada — por isso NENHUMA linha de código
 * foi copiada: cada detector foi escrito do zero aqui, a partir da ideia,
 * com parâmetros e regras de stop/alvo próprios.
 *
 * A estratégia "Pullback na EMA20" daquele projeto foi deixada de fora de
 * propósito: o próprio autor a pausou por expectância líquida negativa
 * com amostra suficiente (comentário em STRATEGY_DEFS, 05/09/2026).
 *
 * NENHUMA destas estratégias foi validada nos dados deste projeto ainda.
 * Os parâmetros são pontos de partida. Quem decide se uma combinação
 * (estratégia × símbolo × timeframe) pode operar é o backtest com dados
 * reais (src/backtest), não a existência do detector.
 *
 * Regras comuns a todas:
 *  - Recebem só candles FECHADOS (ver closedCandlesOnly) e decidem no último.
 *  - Usam apenas candles anteriores ou iguais ao último — nada do futuro.
 *  - O alvo é sempre um múltiplo do risco REAL (distância até o stop), para
 *    nunca gerar operação com retorno/risco abaixo do configurado. O
 *    robo-trade documentou ter tido payoff de 0,1–0,3× por usar alvo fixo
 *    em ATR com stop estrutural largo; aqui isso é impossível por construção.
 */

function makeSignal(
  def: { id: StrategyId; name: string },
  candles: Candle[],
  ctx: StrategyContext,
  direction: Direction,
  stopLoss: number,
  rewardRisk: number,
  reasons: string[],
  metrics: Record<string, number>
): StrategySignal | null {
  const last = candles[candles.length - 1];
  const entry = last.close;
  const risk = direction === "LONG" ? entry - stopLoss : stopLoss - entry;
  if (!(risk > 0) || !Number.isFinite(risk)) return null; // stop do lado errado: descarta
  const takeProfit = direction === "LONG" ? entry + risk * rewardRisk : entry - risk * rewardRisk;
  return {
    strategyId: def.id,
    strategyName: def.name,
    symbol: ctx.symbol,
    interval: ctx.interval,
    direction,
    entryReference: entry,
    stopLoss,
    takeProfit,
    rewardRisk,
    candleCloseTime: last.closeTime,
    reasons,
    metrics: { ...metrics, riskPct: (risk / entry) * 100 },
  };
}

const pct = (v: number) => `${v.toFixed(2)}%`;

// ─────────────────────────────────────────────────────────────────────────
// 1. Rompimento de range de consolidação com volume
// ─────────────────────────────────────────────────────────────────────────
export const rangeBreakout: StrategyDefinition = {
  id: "range_breakout",
  name: "Rompimento de range",
  lookback: 40,
  description:
    "Preço preso num range estreito por 20 candles e o candle atual fecha fora dele com volume bem acima da média.",
  detect(candles, ctx) {
    if (candles.length < 40) return null;
    const last = candles[candles.length - 1];
    const range = candles.slice(-21, -1); // 20 candles ANTES do atual
    const rangeHigh = Math.max(...range.map((c) => c.high));
    const rangeLow = Math.min(...range.map((c) => c.low));
    const widthPct = ((rangeHigh - rangeLow) / last.close) * 100;
    if (widthPct > 4) return null; // não é consolidação

    const avgVol = mean(range.slice(-10).map((c) => c.volume));
    const volRatio = avgVol > 0 ? last.volume / avgVol : 0;
    if (volRatio < 1.5) return null;

    const atr = averageTrueRange(candles.slice(-30), 14);
    if (atr <= 0) return null;
    const mid = (rangeHigh + rangeLow) / 2;

    let direction: Direction | null = null;
    if (last.close > rangeHigh) direction = "LONG";
    else if (last.close < rangeLow) direction = "SHORT";
    if (!direction) return null;

    // Invalidação: o rompimento falhou se o preço volta para o meio do range.
    const stop = direction === "LONG" ? mid - atr * 0.25 : mid + atr * 0.25;
    return makeSignal(
      rangeBreakout,
      candles,
      ctx,
      direction,
      stop,
      2,
      [
        `Range de 20 candles com largura de ${pct(widthPct)} (consolidação).`,
        `Fechamento ${direction === "LONG" ? "acima" : "abaixo"} do range com volume ${volRatio.toFixed(1)}× a média.`,
        "Stop no meio do range: um rompimento verdadeiro não deveria voltar até lá.",
      ],
      { widthPct, volRatio, atr }
    );
  },
};

// ─────────────────────────────────────────────────────────────────────────
// 2. Varredura de liquidez (falso rompimento de nível-chave)
// ─────────────────────────────────────────────────────────────────────────
export const liquiditySweep: StrategyDefinition = {
  id: "liquidity_sweep",
  name: "Varredura de liquidez",
  lookback: 40,
  description:
    "Um dos últimos 3 candles passa da máxima/mínima das últimas ~27 velas com volume forte e o último fecha de volta para dentro.",
  detect(candles, ctx) {
    if (candles.length < 40) return null;
    const reference = candles.slice(-30, -3);
    const recent = candles.slice(-3);
    const last = candles[candles.length - 1];
    const keyHigh = Math.max(...reference.map((c) => c.high));
    const keyLow = Math.min(...reference.map((c) => c.low));

    const sweptHigh = recent.some((c) => c.high > keyHigh) && last.close < keyHigh;
    const sweptLow = recent.some((c) => c.low < keyLow) && last.close > keyLow;
    if (sweptHigh === sweptLow) return null; // nenhum, ou ambos (ambíguo)

    const avgVol = mean(candles.slice(-13, -3).map((c) => c.volume));
    const maxRecentVol = Math.max(...recent.map((c) => c.volume));
    const volRatio = avgVol > 0 ? maxRecentVol / avgVol : 0;
    if (volRatio < 1.8) return null;

    const atr = averageTrueRange(candles.slice(-30), 14);
    if (atr <= 0) return null;

    const direction: Direction = sweptHigh ? "SHORT" : "LONG";
    const extreme = sweptHigh ? Math.max(...recent.map((c) => c.high)) : Math.min(...recent.map((c) => c.low));
    const stop = sweptHigh ? extreme + atr * 0.25 : extreme - atr * 0.25;

    return makeSignal(
      liquiditySweep,
      candles,
      ctx,
      direction,
      stop,
      2,
      [
        `Preço passou ${sweptHigh ? "da máxima" : "da mínima"} de referência (${(sweptHigh ? keyHigh : keyLow).toFixed(2)}) e fechou de volta para dentro.`,
        `Volume no movimento: ${volRatio.toFixed(1)}× a média — possível captura de stops.`,
        "Stop além do extremo da varredura: se o preço voltar lá, a hipótese falhou.",
      ],
      { keyLevel: sweptHigh ? keyHigh : keyLow, volRatio, atr }
    );
  },
};

// ─────────────────────────────────────────────────────────────────────────
// 3. Funding extremo com confirmação de preço
// ─────────────────────────────────────────────────────────────────────────
export const fundingExtreme: StrategyDefinition = {
  id: "funding_extreme",
  name: "Funding extremo",
  lookback: 30,
  description:
    "Funding muito positivo (posições compradas lotadas) ou muito negativo, e o último candle já anda contra a multidão.",
  detect(candles, ctx) {
    if (candles.length < 20 || ctx.fundingRate === undefined) return null;
    const rate = ctx.fundingRate;
    const last = candles[candles.length - 1];

    let direction: Direction | null = null;
    if (rate >= 0.001) direction = "SHORT"; // ≥ 0,10% a cada 8h
    else if (rate <= -0.0005) direction = "LONG"; // ≤ -0,05%
    if (!direction) return null;

    // Diferente da ideia original (que entrava só pelo funding), exige que
    // o candle fechado já se mova contra a multidão — funding extremo pode
    // persistir por dias com o preço indo a favor dela.
    const confirms = direction === "SHORT" ? last.close < last.open : last.close > last.open;
    if (!confirms) return null;

    const atr = averageTrueRange(candles.slice(-20), 14);
    if (atr <= 0) return null;
    const stop = direction === "SHORT" ? last.close + atr * 1.5 : last.close - atr * 1.5;

    return makeSignal(
      fundingExtreme,
      candles,
      ctx,
      direction,
      stop,
      2,
      [
        `Funding de ${(rate * 100).toFixed(4)}% por janela de 8h: ${direction === "SHORT" ? "compradores" : "vendedores"} pagando caro para manter posição.`,
        `Candle fechado ${direction === "SHORT" ? "de baixa" : "de alta"}: preço começando a andar contra a multidão.`,
      ],
      { fundingRate: rate, atr }
    );
  },
};

// ─────────────────────────────────────────────────────────────────────────
// 4. Reversão após capitulação (cascata de candles na mesma direção)
// ─────────────────────────────────────────────────────────────────────────
export const capitulationReversal: StrategyDefinition = {
  id: "capitulation_reversal",
  name: "Reversão após capitulação",
  lookback: 30,
  description:
    "Cinco candles seguidos na mesma direção com corpo médio 3× maior que o normal — típico de liquidações em cascata; aposta na reversão.",
  detect(candles, ctx) {
    if (candles.length < 20) return null;
    const cascade = candles.slice(-5);
    const before = candles.slice(-15, -5);
    const body = (c: Candle) => Math.abs(c.close - c.open);
    const avgBefore = mean(before.map(body));
    const avgCascade = mean(cascade.map(body));
    if (avgBefore <= 0) return null;
    const ratio = avgCascade / avgBefore;
    if (ratio < 3) return null;

    const allDown = cascade.every((c) => c.close < c.open);
    const allUp = cascade.every((c) => c.close > c.open);
    if (!allDown && !allUp) return null;

    const atr = averageTrueRange(candles.slice(-20), 14);
    if (atr <= 0) return null;
    const direction: Direction = allDown ? "LONG" : "SHORT";
    const extreme = allDown ? Math.min(...cascade.map((c) => c.low)) : Math.max(...cascade.map((c) => c.high));
    const stop = allDown ? extreme - atr * 0.5 : extreme + atr * 0.5;

    return makeSignal(
      capitulationReversal,
      candles,
      ctx,
      direction,
      stop,
      1.5,
      [
        `5 candles seguidos ${allDown ? "de queda" : "de alta"} com corpo médio ${ratio.toFixed(1)}× o normal.`,
        "Movimento desse tamanho costuma vir de liquidações forçadas, que se esgotam.",
        "Hipótese de reversão — o stop fica além do extremo da cascata.",
      ],
      { bodyRatio: ratio, atr }
    );
  },
};

// ─────────────────────────────────────────────────────────────────────────
// 5. Rompimento após compressão de volatilidade
// ─────────────────────────────────────────────────────────────────────────
export const volatilitySqueeze: StrategyDefinition = {
  id: "volatility_squeeze",
  name: "Compressão de volatilidade",
  lookback: 50,
  description:
    "Volatilidade recente cai para menos de 65% do normal e o último candle rompe com corpo grande.",
  detect(candles, ctx) {
    if (candles.length < 50) return null;
    const last = candles[candles.length - 1];
    const atrNormal = averageTrueRange(candles.slice(0, -6), 14);
    const atrRecent = averageTrueRange(candles.slice(-11, -1), 5); // exclui o candle de rompimento
    if (atrNormal <= 0 || atrRecent <= 0) return null;
    const compression = atrRecent / atrNormal;
    if (compression > 0.65) return null;

    const bodySize = Math.abs(last.close - last.open);
    if (bodySize < atrNormal * 0.5) return null;

    const direction: Direction = last.close > last.open ? "LONG" : "SHORT";
    const stop = direction === "LONG" ? last.low - atrNormal * 0.25 : last.high + atrNormal * 0.25;

    return makeSignal(
      volatilitySqueeze,
      candles,
      ctx,
      direction,
      stop,
      2,
      [
        `Volatilidade recente em ${(compression * 100).toFixed(0)}% do normal (compressão).`,
        `Candle de rompimento ${direction === "LONG" ? "de alta" : "de baixa"} com corpo de ${(bodySize / atrNormal).toFixed(2)} ATR.`,
      ],
      { compression, atrNormal }
    );
  },
};

// ─────────────────────────────────────────────────────────────────────────
// 6. Vela de reversão em suporte/resistência, a favor da tendência
// ─────────────────────────────────────────────────────────────────────────
/** Espaço mínimo (em R) até o próximo nível contrário: sem ele o alvo fica atrás de uma parede. */
const MIN_ROOM_R = 1.2;

export const srCandle: StrategyDefinition = {
  id: "sr_candle",
  name: "Vela em suporte/resistência",
  lookback: 200,
  description:
    "Martelo, martelo invertido, enforcado, estrela cadente, engolfo, harami e outras velas de reversão tocando um suporte ou resistência já testado, na direção da tendência.",
  detect(candles, ctx) {
    if (candles.length < 60) return null;
    const last = candles[candles.length - 1];
    const atr = averageTrueRange(candles.slice(-30), 14);
    if (atr <= 0) return null;
    const trend = mean(candles.slice(-20).map((c) => c.close)) - mean(candles.slice(-50).map((c) => c.close));
    const direction: Direction = trend >= 0 ? "LONG" : "SHORT";
    const long = direction === "LONG";
    const pattern = reversalAt(long ? "support" : "resistance", candles, atr);
    if (!pattern) return null;

    const levels = priceLevels(candles.slice(0, -1), atr);
    const recent = candles.slice(-2);
    const extreme = long ? Math.min(...recent.map((c) => c.low)) : Math.max(...recent.map((c) => c.high));
    // Tocou o nível (até 0,3 ATR) e fechou do lado certo dele.
    const level = levels.find((l) => (long ? extreme <= l.price + 0.3 * atr && last.close > l.price : extreme >= l.price - 0.3 * atr && last.close < l.price) && Math.abs(last.close - l.price) <= 1.5 * atr);
    if (!level) return null;

    const stop = long ? Math.min(extreme, level.price) - 0.25 * atr : Math.max(extreme, level.price) + 0.25 * atr;
    const risk = Math.abs(last.close - stop);
    const ahead = levels.filter((l) => l !== level && (long ? l.price > last.close : l.price < last.close)).map((l) => Math.abs(l.price - last.close));
    const roomR = ahead.length ? Math.min(...ahead) / risk : Infinity;
    if (roomR < MIN_ROOM_R) return null;

    return makeSignal(
      srCandle,
      candles,
      ctx,
      direction,
      stop,
      2,
      [
        `${pattern} ${long ? "no suporte" : "na resistência"} de ${Number(level.price.toPrecision(6))}, região já testada ${level.touches} vezes.`,
        `A favor da tendência de ${long ? "alta" : "baixa"} (média de 20 contra a de 50 velas).`,
        roomR === Infinity ? "Sem nível conhecido à frente." : `Próximo nível a ${roomR.toFixed(1)}× o risco.`,
      ],
      { atr, touches: level.touches }
    );
  },
};

// ─────────────────────────────────────────────────────────────────────────
// 7. Rompimento das Tartarugas (Richard Dennis, 1983, sistema 2)
// ─────────────────────────────────────────────────────────────────────────
const TURTLE_CHANNEL = 55;

/**
 * Regras originais: entra no rompimento da máxima/mínima de 55 períodos, com stop de 2N (N = ATR de 20). A saída original
 * (canal oposto de 20) não cabe num alvo fixo; aqui é 3R, com o tempo máximo de sempre. O original era em velas diárias.
 */
export const turtleBreakout: StrategyDefinition = {
  id: "turtle_breakout",
  name: "Rompimento das Tartarugas",
  lookback: 120,
  description: "A favor da tendência: fechamento acima da máxima (ou abaixo da mínima) das 55 velas anteriores, com stop de 2 ATR.",
  detect(candles, ctx) {
    if (candles.length < TURTLE_CHANNEL + 2) return null;
    const last = candles[candles.length - 1];
    const prev = candles[candles.length - 2];
    const channel = candles.slice(-TURTLE_CHANNEL - 1, -1);
    const top = Math.max(...channel.map((c) => c.high));
    const bottom = Math.min(...channel.map((c) => c.low));
    const direction: Direction | null = last.close > top ? "LONG" : last.close < bottom ? "SHORT" : null;
    if (!direction) return null;
    // Só o PRIMEIRO rompimento: a vela anterior ainda fechou dentro do canal dela.
    const before = candles.slice(-TURTLE_CHANNEL - 2, -2);
    if (direction === "LONG" ? prev.close > Math.max(...before.map((c) => c.high)) : prev.close < Math.min(...before.map((c) => c.low))) return null;
    const n = averageTrueRange(candles, 20);
    if (n <= 0) return null;
    const long = direction === "LONG";
    return makeSignal(
      turtleBreakout,
      candles,
      ctx,
      direction,
      long ? last.close - 2 * n : last.close + 2 * n,
      3,
      [
        `Fechou ${long ? "acima da máxima" : "abaixo da mínima"} das últimas ${TURTLE_CHANNEL} velas (${Number((long ? top : bottom).toPrecision(6))}).`,
        "Stop de 2 ATR e alvo de 3× o risco: erra mais do que acerta e depende de poucas tendências longas.",
      ],
      { atr: n }
    );
  },
};

export const ALL_STRATEGIES: StrategyDefinition[] = [
  rangeBreakout,
  liquiditySweep,
  fundingExtreme,
  capitulationReversal,
  volatilitySqueeze,
  srCandle,
  turtleBreakout,
];

export function strategyById(id: string): StrategyDefinition | undefined {
  return ALL_STRATEGIES.find((s) => s.id === id);
}

/** Roda todas as estratégias pedidas sobre o mesmo conjunto de candles fechados. */
export function detectAll(
  candles: Candle[],
  ctx: StrategyContext,
  strategies: StrategyDefinition[] = ALL_STRATEGIES
): StrategySignal[] {
  const out: StrategySignal[] = [];
  for (const s of strategies) {
    const window = candles.slice(-Math.max(s.lookback, 1));
    const signal = s.detect(window, ctx);
    if (signal) out.push(signal);
  }
  return out;
}
