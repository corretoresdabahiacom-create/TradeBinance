/**
 * Travas de risco do bot — funções puras. Só podem IMPEDIR uma entrada,
 * nunca aumentar exposição. Inspiradas nos circuit breakers do
 * Ueliton32/robo-trade (lib/circuit-breakers.ts), reimplementadas aqui.
 */

export interface RiskLimits {
  maxDailyLossPct: number;
  maxOpenPositions: number;
  maxTradesPerDay: number;
  cooldownAfterLossMs: number;
  killSwitch: boolean;
}

export interface RiskState {
  dayKey: string;
  dayStartBalance: number;
  realizedToday: number;
  tradesToday: number;
  lastLossAt: number | null;
  openSymbols: Set<string>;
  /** Símbolos com posição que o bot NÃO abriu (manual ou de execução anterior) — bloqueados. */
  blockedSymbols: Map<string, string>;
}

export const utcDayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function createRiskState(balance: number, nowMs: number, realizedToday = 0): RiskState {
  return {
    dayKey: utcDayKey(nowMs),
    dayStartBalance: balance,
    realizedToday,
    tradesToday: 0,
    lastLossAt: null,
    openSymbols: new Set(),
    blockedSymbols: new Map(),
  };
}

/** Vira o dia (UTC): zera contadores diários. Posições abertas continuam. */
export function rollDayIfNeeded(state: RiskState, nowMs: number, balance: number): boolean {
  const key = utcDayKey(nowMs);
  if (key === state.dayKey) return false;
  state.dayKey = key;
  state.dayStartBalance = balance;
  state.realizedToday = 0;
  state.tradesToday = 0;
  return true;
}

export type EntryCheck = { ok: true } | { ok: false; reason: string };

export function canOpenPosition(state: RiskState, limits: RiskLimits, symbol: string, nowMs: number): EntryCheck {
  if (limits.killSwitch) return { ok: false, reason: "Kill switch ligado (BOT_KILL_SWITCH) — nenhuma entrada nova." };

  const blocked = state.blockedSymbols.get(symbol);
  if (blocked) return { ok: false, reason: `Símbolo bloqueado: ${blocked}` };

  const lossLimit = (state.dayStartBalance * limits.maxDailyLossPct) / 100;
  if (state.realizedToday <= -lossLimit) {
    return {
      ok: false,
      reason: `Perda do dia (${state.realizedToday.toFixed(2)}) atingiu o limite de ${limits.maxDailyLossPct}% — pausado até 00:00 UTC.`,
    };
  }
  if (state.tradesToday >= limits.maxTradesPerDay) {
    return { ok: false, reason: `Limite de ${limits.maxTradesPerDay} operações por dia atingido.` };
  }
  if (state.openSymbols.has(symbol)) return { ok: false, reason: `Já existe posição aberta em ${symbol}.` };
  if (state.openSymbols.size >= limits.maxOpenPositions) {
    return { ok: false, reason: `Limite de ${limits.maxOpenPositions} posição(ões) simultânea(s) atingido.` };
  }
  if (state.lastLossAt !== null && nowMs - state.lastLossAt < limits.cooldownAfterLossMs) {
    const minutes = Math.ceil((limits.cooldownAfterLossMs - (nowMs - state.lastLossAt)) / 60_000);
    return { ok: false, reason: `Pausa após perda: faltam ${minutes} min.` };
  }
  return { ok: true };
}

export function registerOpen(state: RiskState, symbol: string): void {
  state.openSymbols.add(symbol);
  state.tradesToday += 1;
}

export function registerClose(state: RiskState, symbol: string, resultUsd: number, nowMs: number): void {
  state.openSymbols.delete(symbol);
  state.realizedToday += resultUsd;
  if (resultUsd < 0) state.lastLossAt = nowMs;
}

export interface IncomeRow {
  symbol: string;
  incomeType: string;
  income: number;
  time: number;
}

/**
 * Resume as receitas do dia (vindas da Binance) para restaurar as travas
 * após um reinício. Operação encerrada = grupo de REALIZED_PNL do mesmo
 * símbolo com até 60 s entre si (uma ordem a mercado pode gerar vários
 * preenchimentos). Funções puras — testadas em bot-core.test.ts.
 */
export function summarizeIncomeToday(rows: IncomeRow[], symbols: string[]) {
  const relevant = rows.filter(
    (r) => symbols.includes(r.symbol) && ["REALIZED_PNL", "COMMISSION", "FUNDING_FEE"].includes(r.incomeType)
  );
  const realizedToday = relevant.reduce((a, r) => a + r.income, 0);
  const closes: Array<{ symbol: string; time: number; last: number; pnl: number }> = [];
  for (const r of relevant.filter((x) => x.incomeType === "REALIZED_PNL").sort((a, b) => a.time - b.time)) {
    const prev = closes.find((c) => c.symbol === r.symbol && r.time - c.last <= 60_000);
    if (prev) {
      prev.pnl += r.income;
      prev.last = r.time;
    } else closes.push({ symbol: r.symbol, time: r.time, last: r.time, pnl: r.income });
  }
  const losses = closes.filter((c) => c.pnl < 0);
  return {
    realizedToday,
    closedTrades: closes.length,
    lastLossAt: losses.length ? losses[losses.length - 1].last : null,
    rowCount: relevant.length,
  };
}
