import { fitMarketQuantity, fitTriggerPrice, type SymbolRules } from "../exchange/filters";
import { averageTrueRange } from "../signals/indicators";
import { checkRiskDistance, DEFAULT_RISK_DISTANCE } from "../signals/risk-distance";
import type { Candle, Direction, StrategySignal } from "../signals/types";
import type { OrderPlan } from "./sizing";

/** Stop = 1,5 × ATR(14) do tempo escolhido; alvo = 2 × o risco (mesma relação R:R do robô). Limites 0,3%–6% do preço. */
export const MANUAL_STOP_ATR = 1.5;
export const MANUAL_REWARD_RISK = 2;
const MIN_STOP_PCT = 0.3;
const MAX_STOP_PCT = 6;
const MARGIN_USAGE = 0.9;

export interface ManualInput {
  symbol: string;
  interval: string;
  direction: Direction;
  valueUsd: number;
  entryPrice: number;
  /** Candles FECHADOS do tempo escolhido. */
  candles: Candle[];
  rules: SymbolRules;
  /** Saldo livre da conta demo. */
  freeBalance: number;
  maxLeverage: number;
  now: number;
}

export type ManualPlan = { ok: true; plan: OrderPlan; signal: StrategySignal } | { ok: false; reason: string };

/** Transforma "quero X USDT, comprado/vendido, em 15m ou 1h" em ordem com stop e alvo. Nunca entra sem stop. */
export function planManualEntry(i: ManualInput): ManualPlan {
  if (!(i.entryPrice > 0)) return { ok: false, reason: "Preço de referência inválido." };
  if (!(i.freeBalance > 0)) return { ok: false, reason: "Sem saldo livre na conta demo." };
  const atr = averageTrueRange(i.candles, 14);
  if (!(atr > 0)) return { ok: false, reason: `Poucos candles de ${i.interval} para calcular o stop (ATR). Tente de novo em alguns minutos.` };
  const minDist = (i.entryPrice * MIN_STOP_PCT) / 100;
  const maxDist = (i.entryPrice * MAX_STOP_PCT) / 100;
  const stopDist = Math.min(maxDist, Math.max(minDist, atr * MANUAL_STOP_ATR));
  const long = i.direction === "LONG";
  const stopRaw = long ? i.entryPrice - stopDist : i.entryPrice + stopDist;
  const targetRaw = long ? i.entryPrice + stopDist * MANUAL_REWARD_RISK : i.entryPrice - stopDist * MANUAL_REWARD_RISK;
  const stopTrigger = fitTriggerPrice(i.rules, stopRaw, "stop", i.direction);
  const targetTrigger = fitTriggerPrice(i.rules, targetRaw, "target", i.direction);
  const distance = checkRiskDistance(i.direction, i.entryPrice, Number(stopTrigger), Number(targetTrigger), DEFAULT_RISK_DISTANCE);
  if (!distance.ok) return { ok: false, reason: distance.reason };

  const fitted = fitMarketQuantity(i.rules, i.valueUsd / i.entryPrice, i.entryPrice);
  if (!fitted.ok) return { ok: false, reason: fitted.reason };
  const notional = Number(fitted.quantity) * i.entryPrice;
  const leverage = Math.max(1, Math.ceil(notional / (i.freeBalance * MARGIN_USAGE)));
  if (leverage > i.maxLeverage) {
    return {
      ok: false,
      reason: `Valor de ${notional.toFixed(2)} USDT passa do que há na banca (saldo livre ${i.freeBalance.toFixed(2)}, dos quais até ${MARGIN_USAGE * 100}% por entrada). O robô nunca usa dinheiro emprestado.`,
    };
  }
  const liquidationBufferPct = (100 / leverage - 1) * 0.7;
  if (distance.riskPct >= liquidationBufferPct) {
    return { ok: false, reason: `Stop a ${distance.riskPct.toFixed(2)}% fica perto demais da liquidação com ${leverage}×. Use um valor menor.` };
  }
  const plan: OrderPlan = {
    side: long ? "BUY" : "SELL",
    closeSide: long ? "SELL" : "BUY",
    quantity: fitted.quantity,
    notional: fitted.notional,
    leverage,
    stopTrigger,
    targetTrigger,
    riskUsd: Number(fitted.quantity) * Math.abs(i.entryPrice - Number(stopTrigger)),
    riskPct: distance.riskPct,
  };
  const signal: StrategySignal = {
    strategyId: "manual",
    strategyName: "Entrada manual",
    symbol: i.symbol,
    interval: i.interval,
    direction: i.direction,
    entryReference: i.entryPrice,
    stopLoss: Number(stopTrigger),
    takeProfit: Number(targetTrigger),
    rewardRisk: MANUAL_REWARD_RISK,
    candleCloseTime: i.now,
    reasons: [`Entrada manual de ${i.valueUsd.toFixed(2)} USDT em ${i.interval}: stop ${MANUAL_STOP_ATR}× ATR, alvo ${MANUAL_REWARD_RISK}× o risco.`],
    metrics: { atr, stopDistPct: distance.riskPct },
  };
  return { ok: true, plan, signal };
}
