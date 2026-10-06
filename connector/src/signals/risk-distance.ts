import type { Direction } from "./types";

/**
 * Regra ÚNICA, usada pelo backtest E pelo bot, para decidir se a distância
 * entre o preço de entrada efetivo e o stop é aceitável. Mantê-la num só
 * lugar garante que o backtest mede exatamente as operações que o bot
 * faria — se o bot recusa, o backtest também não conta.
 *
 *  - Stop perto demais (< minRiskPct): a taxa de ida e volta (~0,10%)
 *    come uma fração grande do risco e qualquer ruído aciona o stop.
 *  - Stop longe demais (> maxRiskPct): exige alavancagem/posição
 *    desproporcionais e costuma indicar um sinal em candle anômalo.
 */
export interface RiskDistanceConfig {
  minRiskPct: number;
  maxRiskPct: number;
}

export const DEFAULT_RISK_DISTANCE: RiskDistanceConfig = { minRiskPct: 0.2, maxRiskPct: 8 };

export type RiskDistanceCheck = { ok: true; riskPct: number } | { ok: false; reason: string };

export function checkRiskDistance(
  direction: Direction,
  entryPrice: number,
  stopLoss: number,
  takeProfit: number,
  cfg: RiskDistanceConfig = DEFAULT_RISK_DISTANCE
): RiskDistanceCheck {
  const risk = direction === "LONG" ? entryPrice - stopLoss : stopLoss - entryPrice;
  const reward = direction === "LONG" ? takeProfit - entryPrice : entryPrice - takeProfit;
  if (!(risk > 0)) return { ok: false, reason: "Preço de entrada já está além do stop (sinal invalidado antes de entrar)." };
  if (!(reward > 0)) return { ok: false, reason: "Preço de entrada já está além do alvo." };
  const riskPct = (risk / entryPrice) * 100;
  if (riskPct < cfg.minRiskPct) {
    return { ok: false, reason: `Stop a ${riskPct.toFixed(3)}% da entrada, abaixo do mínimo de ${cfg.minRiskPct}% (taxas dominariam).` };
  }
  if (riskPct > cfg.maxRiskPct) {
    return { ok: false, reason: `Stop a ${riskPct.toFixed(2)}% da entrada, acima do máximo de ${cfg.maxRiskPct}%.` };
  }
  return { ok: true, riskPct };
}
