import { fitMarketQuantity, fitTriggerPrice, type SymbolRules } from "../exchange/filters";
import { checkRiskDistance, type RiskDistanceConfig, DEFAULT_RISK_DISTANCE } from "../signals/risk-distance";
import type { Direction } from "../signals/types";

export interface SizingInput {
  direction: Direction;
  /** Preço atual de referência (mark price) — a entrada real será a mercado. */
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  balance: number;
  rules: SymbolRules;
  riskPerTradePct: number;
  maxLeverage: number;
  /** 0 = sem teto extra além de saldo × alavancagem. */
  maxPositionNotionalUsdt: number;
  riskDistance?: RiskDistanceConfig;
  /** Custo total por unidade em % (taxas + spread + atrasos MEDIDOS). Padrão: COST_ALLOWANCE_PCT. */
  costPct?: number;
}

export interface OrderPlan {
  side: "BUY" | "SELL";
  closeSide: "BUY" | "SELL";
  quantity: string;
  notional: string;
  leverage: number;
  stopTrigger: string;
  targetTrigger: string;
  /** Perda se o stop for executado no preço de disparo (sem custos — 1R; o tamanho já reserva os custos). */
  riskUsd: number;
  riskPct: number;
}

export type PlanResult = { ok: true; plan: OrderPlan } | { ok: false; reason: string };

/** Fração do saldo que pode virar margem — deixa folga para taxas e oscilação. */
const MARGIN_USAGE = 0.9;

/**
 * Custo estimado por unidade, em % do preço, incluído no orçamento de
 * risco: taxa taker 0,05% × 2 lados + slippage 0,02% × 2 lados + 0,05% de
 * slippage extra no stop (a mesma premissa do backtest). Sem isso, a
 * perda real num stop passaria do risco configurado.
 */
export const COST_ALLOWANCE_PCT = 0.19;

/**
 * Dimensionamento por RISCO FIXO: a quantidade é escolhida para que, se o
 * stop for atingido, a perda seja ~riskPerTradePct% do saldo. A
 * alavancagem é consequência (a mínima que comporta a posição), nunca o
 * ponto de partida — a abordagem inversa ("use 10x") é como contas zeram.
 */
export function planOrder(input: SizingInput): PlanResult {
  const { direction, entryPrice, balance, rules } = input;
  if (!(balance > 0)) return { ok: false, reason: "Saldo disponível zero ou desconhecido." };
  if (!(entryPrice > 0)) return { ok: false, reason: "Preço de referência inválido." };
  if (rules.status !== "TRADING") return { ok: false, reason: `Símbolo ${rules.symbol} não está em negociação (${rules.status}).` };

  // Gatilhos ajustados ao tickSize ANTES de medir o risco, para medir o que vai de fato à Binance.
  const stopTrigger = fitTriggerPrice(rules, input.stopLoss, "stop", direction);
  const targetTrigger = fitTriggerPrice(rules, input.takeProfit, "target", direction);

  const distance = checkRiskDistance(
    direction,
    entryPrice,
    Number(stopTrigger),
    Number(targetTrigger),
    input.riskDistance ?? DEFAULT_RISK_DISTANCE
  );
  if (!distance.ok) return { ok: false, reason: distance.reason };

  const perUnitRisk = Math.abs(entryPrice - Number(stopTrigger));
  const perUnitCost = (entryPrice * Math.max(COST_ALLOWANCE_PCT, input.costPct ?? 0)) / 100;
  const riskBudget = (balance * input.riskPerTradePct) / 100;
  let desiredQty = riskBudget / (perUnitRisk + perUnitCost);

  const leverageCap = balance * MARGIN_USAGE * input.maxLeverage;
  const notionalCap = input.maxPositionNotionalUsdt > 0 ? Math.min(leverageCap, input.maxPositionNotionalUsdt) : leverageCap;
  desiredQty = Math.min(desiredQty, notionalCap / entryPrice);

  const fitted = fitMarketQuantity(rules, desiredQty, entryPrice);
  if (!fitted.ok) return { ok: false, reason: fitted.reason };

  const notional = Number(fitted.quantity) * entryPrice;
  const leverage = Math.min(input.maxLeverage, Math.max(1, Math.ceil(notional / (balance * MARGIN_USAGE))));

  // Segurança de liquidação (margem isolada): com alavancagem L, a
  // liquidação fica a ~(100/L)% da entrada, menos a margem de manutenção.
  // Exigimos que o stop esteja bem antes disso (70% do caminho, −1 p.p.).
  //
  // Com os limites atuais (risco ≤ 2%, stop ≥ 0,2%) o dimensionamento por
  // risco nunca chega a uma alavancagem que viole isto — é uma rede de
  // segurança redundante, mantida de propósito caso os limites mudem.
  // Verificado por teste de propriedade (bot-core.test.ts).
  const liquidationBufferPct = (100 / leverage - 1) * 0.7;
  if (distance.riskPct >= liquidationBufferPct) {
    return {
      ok: false,
      reason: `Stop a ${distance.riskPct.toFixed(2)}% fica perto demais da liquidação com ${leverage}x (limite ${liquidationBufferPct.toFixed(2)}%).`,
    };
  }

  return {
    ok: true,
    plan: {
      side: direction === "LONG" ? "BUY" : "SELL",
      closeSide: direction === "LONG" ? "SELL" : "BUY",
      quantity: fitted.quantity,
      notional: fitted.notional,
      leverage,
      stopTrigger,
      targetTrigger,
      riskUsd: Number(fitted.quantity) * perUnitRisk,
      riskPct: distance.riskPct,
    },
  };
}
