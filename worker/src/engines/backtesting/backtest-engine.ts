import type { OrderFlowCandle } from "../order-flow/order-flow-engine";
import type { MarketStructureDirection } from "../market-structure/market-structure-engine";

export type BacktestDirection = "bullish" | "bearish";

/**
 * Um setup histórico reconstruído a partir de dados reais. Quem MONTA este
 * objeto (camada de integração, ainda não implementada — ver pendências)
 * é responsável por garantir que TODOS os campos abaixo foram calculados
 * usando exclusivamente informação disponível até `timestamp` — nunca
 * dados futuros. Este engine confia nessa garantia e, por sua vez,
 * garante que a AVALIAÇÃO do setup (o que aconteceu depois) só usa
 * candles estritamente posteriores a `candleIndex`.
 */
export interface BacktestSetup {
  symbol: string;
  timestamp: number;
  /** Preço de entrada teórico (ex.: close do candle de sinal). */
  entryPrice: number;
  direction: BacktestDirection;
  score: number;
  confluenceFactors: string[];
  poc: number | null;
  vah: number | null;
  val: number | null;
  delta: number;
  imbalanceSummary: string | null;
  marketStructureDirection: MarketStructureDirection;
  /** Índice deste candle de sinal dentro do array de candles usado no backtest. */
  candleIndex: number;
}

export type ExitRuleConfig =
  /** costPct = custo de ida e volta (taxas + slippage) descontado de cada retorno. */
  | { kind: "excursionOnly"; costPct?: number }
  | { kind: "stopTarget"; stopDistance: number; rMultiple: number };

export interface SetupHorizonOutcome {
  setup: BacktestSetup;
  horizon: number;
  exitPrice: number;
  returnPct: number;
  favorableExcursionPct: number;
  adverseExcursionPct: number;
  /** "none" só ocorre no modo stopTarget quando nem stop nem target foram atingidos dentro do horizonte. */
  outcome: "win" | "loss" | "none";
}

export interface HorizonResult {
  horizon: number;
  sampleSize: number;
  wins: number;
  losses: number;
  undetermined: number;
  /** null se sampleSize=0. Calculado sobre wins+losses (undetermined não entra no denominador). */
  winRate: number | null;
  averageReturnPct: number | null;
  averageFavorableExcursionPct: number | null;
  averageAdverseExcursionPct: number | null;
  /** Soma dos retornos positivos / |soma dos retornos negativos|. Infinity se só houver ganhos. null se não houver dados. */
  profitFactor: number | null;
}

export interface BacktestConfig {
  horizons: number[];
  exitRule: ExitRuleConfig;
}

export interface BacktestResult {
  totalSetups: number;
  horizonResults: HorizonResult[];
}

function computeReturnPct(entryPrice: number, exitPrice: number, direction: BacktestDirection): number {
  const raw = ((exitPrice - entryPrice) / entryPrice) * 100;
  return direction === "bullish" ? raw : -raw;
}

/**
 * Avalia UM setup em UM horizonte (N candles à frente).
 *
 * PREVENÇÃO DE LOOKAHEAD BIAS: só usa candles com índice estritamente
 * maior que `setup.candleIndex`. Se não houver `horizon` candles
 * disponíveis à frente no array fornecido, retorna `null` — o setup é
 * excluído da amostra desse horizonte específico, em vez de truncar
 * silenciosamente ou extrapolar dado que não existe.
 */
export function evaluateSetupAtHorizon(
  setup: BacktestSetup,
  candles: OrderFlowCandle[],
  horizon: number,
  exitRule: ExitRuleConfig
): SetupHorizonOutcome | null {
  const pathStart = setup.candleIndex + 1;
  const pathEnd = setup.candleIndex + horizon; // inclusive

  if (pathEnd >= candles.length || pathStart > pathEnd) {
    return null;
  }

  const path = candles.slice(pathStart, pathEnd + 1);
  const maxHigh = Math.max(...path.map((c) => c.high));
  const minLow = Math.min(...path.map((c) => c.low));

  const favorableExcursionPct =
    setup.direction === "bullish"
      ? ((maxHigh - setup.entryPrice) / setup.entryPrice) * 100
      : ((setup.entryPrice - minLow) / setup.entryPrice) * 100;
  const adverseExcursionPct =
    setup.direction === "bullish"
      ? ((setup.entryPrice - minLow) / setup.entryPrice) * 100
      : ((maxHigh - setup.entryPrice) / setup.entryPrice) * 100;

  if (exitRule.kind === "excursionOnly") {
    const exitPrice = path[path.length - 1].close;
    const returnPct = computeReturnPct(setup.entryPrice, exitPrice, setup.direction) - (exitRule.costPct ?? 0);
    return {
      setup,
      horizon,
      exitPrice,
      returnPct,
      favorableExcursionPct,
      adverseExcursionPct,
      outcome: returnPct > 0 ? "win" : "loss",
    };
  }

  // --- Modo stopTarget ---
  const { stopDistance, rMultiple } = exitRule;
  const stopPrice =
    setup.direction === "bullish" ? setup.entryPrice - stopDistance : setup.entryPrice + stopDistance;
  const targetPrice =
    setup.direction === "bullish"
      ? setup.entryPrice + stopDistance * rMultiple
      : setup.entryPrice - stopDistance * rMultiple;

  for (const candle of path) {
    const stopHit = setup.direction === "bullish" ? candle.low <= stopPrice : candle.high >= stopPrice;
    const targetHit = setup.direction === "bullish" ? candle.high >= targetPrice : candle.low <= targetPrice;

    if (stopHit || targetHit) {
      // CONVENÇÃO CONSERVADORA DOCUMENTADA: se ambos ocorrem no mesmo
      // candle, assumimos que o stop foi atingido primeiro. Dados OHLC
      // não revelam a ordem intrabar real; assumir o pior caso evita
      // inflar artificialmente o resultado do backtest.
      const exitPrice = stopHit ? stopPrice : targetPrice;
      const outcome: "win" | "loss" = stopHit ? "loss" : "win";
      const returnPct = computeReturnPct(setup.entryPrice, exitPrice, setup.direction);
      return { setup, horizon, exitPrice, returnPct, favorableExcursionPct, adverseExcursionPct, outcome };
    }
  }

  const exitPrice = path[path.length - 1].close;
  const returnPct = computeReturnPct(setup.entryPrice, exitPrice, setup.direction);
  return { setup, horizon, exitPrice, returnPct, favorableExcursionPct, adverseExcursionPct, outcome: "none" };
}

/**
 * Agrega uma lista de resultados individuais (mesmo horizonte) em
 * estatísticas. `undetermined` (nem stop nem target atingidos) entra no
 * `sampleSize` e nas médias, mas NÃO no denominador do `winRate`.
 */
export function aggregateOutcomes(outcomes: SetupHorizonOutcome[], horizon: number): HorizonResult {
  const sampleSize = outcomes.length;
  if (sampleSize === 0) {
    return {
      horizon,
      sampleSize: 0,
      wins: 0,
      losses: 0,
      undetermined: 0,
      winRate: null,
      averageReturnPct: null,
      averageFavorableExcursionPct: null,
      averageAdverseExcursionPct: null,
      profitFactor: null,
    };
  }

  let wins = 0;
  let losses = 0;
  let undetermined = 0;
  let sumReturn = 0;
  let sumMfe = 0;
  let sumMae = 0;
  let grossProfit = 0;
  let grossLoss = 0;

  for (const o of outcomes) {
    sumReturn += o.returnPct;
    sumMfe += o.favorableExcursionPct;
    sumMae += o.adverseExcursionPct;

    if (o.outcome === "win") wins += 1;
    else if (o.outcome === "loss") losses += 1;
    else undetermined += 1;

    if (o.returnPct > 0) grossProfit += o.returnPct;
    else if (o.returnPct < 0) grossLoss += Math.abs(o.returnPct);
  }

  const decidedCount = wins + losses;
  const winRate = decidedCount > 0 ? wins / decidedCount : null;
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : null;

  return {
    horizon,
    sampleSize,
    wins,
    losses,
    undetermined,
    winRate,
    averageReturnPct: sumReturn / sampleSize,
    averageFavorableExcursionPct: sumMfe / sampleSize,
    averageAdverseExcursionPct: sumMae / sampleSize,
    profitFactor,
  };
}

/**
 * Executa o backtest completo: para cada horizonte configurado, avalia
 * todos os setups (excluindo, por horizonte, os que não têm candles
 * futuros suficientes) e agrega o resultado.
 *
 * IMPORTANTE PARA A INTERFACE (Etapa 11): `sampleSize` deve SEMPRE ser
 * exibido junto de `winRate` — nunca mostrar uma taxa histórica sem o
 * tamanho da amostra que a sustenta (regra geral do projeto).
 */
export function runBacktest(
  setups: BacktestSetup[],
  candles: OrderFlowCandle[],
  config: BacktestConfig
): BacktestResult {
  const horizonResults = config.horizons.map((horizon) => {
    const outcomes: SetupHorizonOutcome[] = [];
    for (const setup of setups) {
      const outcome = evaluateSetupAtHorizon(setup, candles, horizon, config.exitRule);
      if (outcome !== null) outcomes.push(outcome);
    }
    return aggregateOutcomes(outcomes, horizon);
  });

  return { totalSetups: setups.length, horizonResults };
}

/**
 * Executa o backtest separadamente para cada grupo definido por `keyFn`,
 * cobrindo o requisito de "resultados por score / por ativo / por
 * período / por regime de mercado" de forma genérica — quem decide o que
 * é um "grupo" é o `keyFn` fornecido pelo chamador.
 *
 * NOTA SOBRE SURVIVORSHIP BIAS: ao agrupar por ativo (ex.: symbol), este
 * engine nunca deve receber uma lista de símbolos já filtrada para
 * excluir ativos que "não performaram bem" ou foram deslistados — isso
 * cabe à camada que monta os setups, não a este engine, mas fica
 * documentado aqui como um lembrete para quando múltiplos símbolos forem
 * suportados (hoje o projeto só opera BTCUSDT).
 */
export function runBacktestGrouped<K extends string>(
  setups: BacktestSetup[],
  candles: OrderFlowCandle[],
  config: BacktestConfig,
  keyFn: (setup: BacktestSetup) => K
): Record<K, BacktestResult> {
  const groups = new Map<K, BacktestSetup[]>();
  for (const setup of setups) {
    const key = keyFn(setup);
    const arr = groups.get(key);
    if (arr) arr.push(setup);
    else groups.set(key, [setup]);
  }

  const result = {} as Record<K, BacktestResult>;
  for (const [key, groupSetups] of groups) {
    result[key] = runBacktest(groupSetups, candles, config);
  }
  return result;
}

export interface DevelopmentValidationSplit {
  development: BacktestSetup[];
  validation: BacktestSetup[];
}

/**
 * Separa setups em conjunto de DESENVOLVIMENTO (usado para calibrar
 * parâmetros/thresholds dos engines) e VALIDAÇÃO (usado só para confirmar
 * o resultado, nunca para recalibrar).
 *
 * O split é feito CRONOLOGICAMENTE (desenvolvimento = período mais
 * antigo, validação = período mais recente) — nunca aleatório. Embaralhar
 * aleatoriamente permitiria que o conjunto de "desenvolvimento" contivesse
 * setups posteriores aos de "validação" no tempo, o que efetivamente
 * vazaria informação futura para a calibração (uma forma de lookahead
 * bias). O split cronológico é a prática padrão de walk-forward testing.
 */
export function splitDevelopmentValidation(
  setups: BacktestSetup[],
  developmentRatio: number
): DevelopmentValidationSplit {
  if (developmentRatio <= 0 || developmentRatio >= 1) {
    throw new Error(`developmentRatio deve estar entre 0 e 1 (exclusivo), recebido: ${developmentRatio}`);
  }
  const sorted = [...setups].sort((a, b) => a.timestamp - b.timestamp);
  const splitIndex = Math.floor(sorted.length * developmentRatio);
  return { development: sorted.slice(0, splitIndex), validation: sorted.slice(splitIndex) };
}
