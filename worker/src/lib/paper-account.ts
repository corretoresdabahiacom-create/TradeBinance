/**
 * Conta DEMO do modo Paper: saldo virtual, resultado, taxas, funding e posições simuladas.
 * Fica no banco para sobreviver a reinícios do robô (Railway). Quem escreve é só o connector
 * (INGEST_TOKEN); o painel lê, e o ADMIN_TOKEN zera — e só com tudo parado.
 */

export interface PaperPositionRow {
  symbol: string;
  interval: string;
  strategyId: string;
  direction: "LONG" | "SHORT";
  quantity: string;
  entryPrice: number;
  stopTrigger: string;
  targetTrigger: string;
  openedAt: number;
  riskUsd: number;
  clientOrderId: string;
  signalCloseTime: number;
  entryFeeUsd: number;
  leverage: number;
  marginUsd: number;
  liqPrice: number;
  fundingCursor: number;
  fundingUsd: number;
  /** Último preço de referência visto (para o saldo com resultado em aberto). */
  markPrice: number;
}

export interface PaperAccount {
  startBalance: number;
  /** Saldo da carteira: inicial + resultado realizado − taxas ± funding (sem o resultado em aberto). */
  cash: number;
  realizedUsd: number;
  feesUsd: number;
  fundingUsd: number;
  trades: number;
  wins: number;
  /** Resultado ainda em aberto das posições (calculado pelo connector). */
  unrealizedUsd: number;
  marginUsedUsd: number;
  createdAt: number;
  /** Muda quando a conta é zerada: escrita atrasada de um robô antigo é recusada. */
  resetAt: number | null;
  positions: PaperPositionRow[];
}

/** O teto precisa caber datas em ms (hoje ~1,8e12): com 1e12 a conta demo nunca era gravada. */
const num = (v: unknown, min = -1e12, max = 1e15): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const numStr = (v: unknown): v is string => typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) && v.length <= 24;

function validatePosition(p: unknown): PaperPositionRow | null {
  if (typeof p !== "object" || p === null) return null;
  const o = p as Record<string, unknown>;
  if (typeof o.symbol !== "string" || !/^[A-Z0-9]{5,20}$/.test(o.symbol)) return null;
  if (typeof o.interval !== "string" || !/^\d{1,2}[mhd]$/.test(o.interval)) return null;
  if (typeof o.strategyId !== "string" || !/^[a-z_]{2,40}$/.test(o.strategyId)) return null;
  if (o.direction !== "LONG" && o.direction !== "SHORT") return null;
  if (!numStr(o.quantity) || !numStr(o.stopTrigger) || !numStr(o.targetTrigger)) return null;
  if (!num(o.entryPrice, 1e-9) || !num(o.openedAt, 0) || !num(o.riskUsd, 0) || !num(o.signalCloseTime, 0) || !num(o.entryFeeUsd, 0)) return null;
  if (typeof o.clientOrderId !== "string" || !/^[.A-Za-z0-9:/_-]{1,60}$/.test(o.clientOrderId)) return null;
  if (!num(o.leverage, 1, 125) || !num(o.marginUsd, 0) || !num(o.liqPrice, 0) || !num(o.fundingCursor, 0) || !num(o.fundingUsd) || !num(o.markPrice, 0)) return null;
  return {
    symbol: o.symbol,
    interval: o.interval,
    strategyId: o.strategyId,
    direction: o.direction,
    quantity: o.quantity as string,
    entryPrice: o.entryPrice as number,
    stopTrigger: o.stopTrigger as string,
    targetTrigger: o.targetTrigger as string,
    openedAt: o.openedAt as number,
    riskUsd: o.riskUsd as number,
    clientOrderId: o.clientOrderId,
    signalCloseTime: o.signalCloseTime as number,
    entryFeeUsd: o.entryFeeUsd as number,
    leverage: o.leverage as number,
    marginUsd: o.marginUsd as number,
    liqPrice: o.liqPrice as number,
    fundingCursor: o.fundingCursor as number,
    fundingUsd: o.fundingUsd as number,
    markPrice: o.markPrice as number,
  };
}

export function validatePaperAccount(input: unknown): { ok: true; account: PaperAccount } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, error: "Conta demo precisa ser um objeto." };
  const o = input as Record<string, unknown>;
  if (!num(o.startBalance, 1, 1e9)) return { ok: false, error: "startBalance inválido (1 a 1.000.000.000)." };
  if (!num(o.cash, -1e9, 1e12)) return { ok: false, error: "cash inválido." };
  for (const k of ["realizedUsd", "feesUsd", "fundingUsd", "unrealizedUsd"] as const) if (!num(o[k])) return { ok: false, error: `${k} inválido.` };
  if (!num(o.marginUsedUsd, 0)) return { ok: false, error: "marginUsedUsd inválido." };
  for (const k of ["trades", "wins"] as const) if (typeof o[k] !== "number" || !Number.isInteger(o[k]) || (o[k] as number) < 0 || (o[k] as number) > 1e7) return { ok: false, error: `${k} inválido.` };
  if (!num(o.createdAt, 0)) return { ok: false, error: "createdAt inválido." };
  if (o.resetAt !== null && !num(o.resetAt, 0)) return { ok: false, error: "resetAt inválido." };
  if (!Array.isArray(o.positions) || o.positions.length > 10) return { ok: false, error: "positions inválido (no máximo 10)." };
  const positions: PaperPositionRow[] = [];
  for (const p of o.positions) {
    const v = validatePosition(p);
    if (!v) return { ok: false, error: "Posição simulada inválida." };
    positions.push(v);
  }
  return {
    ok: true,
    account: {
      startBalance: o.startBalance as number,
      cash: o.cash as number,
      realizedUsd: o.realizedUsd as number,
      feesUsd: o.feesUsd as number,
      fundingUsd: o.fundingUsd as number,
      trades: o.trades as number,
      wins: o.wins as number,
      unrealizedUsd: o.unrealizedUsd as number,
      marginUsedUsd: o.marginUsedUsd as number,
      createdAt: o.createdAt as number,
      resetAt: (o.resetAt as number | null) ?? null,
      positions,
    },
  };
}

export function freshPaperAccount(startBalance: number, now: number, resetAt: number | null): PaperAccount {
  return { startBalance, cash: startBalance, realizedUsd: 0, feesUsd: 0, fundingUsd: 0, trades: 0, wins: 0, unrealizedUsd: 0, marginUsedUsd: 0, createdAt: now, resetAt, positions: [] };
}

export interface PaperAccountStore {
  get(): Promise<{ account: PaperAccount; updatedAt: number } | null>;
  put(account: PaperAccount, nowMs: number): Promise<void>;
}

const CREATE_SQL = "CREATE TABLE IF NOT EXISTS paper_account (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, updated_at INTEGER NOT NULL)";

export class D1PaperAccountStore implements PaperAccountStore {
  private ready = false;
  constructor(private readonly db: D1Database) {}

  private async ensure(): Promise<void> {
    if (this.ready) return;
    await this.db.prepare(CREATE_SQL).run();
    this.ready = true;
  }

  async get() {
    await this.ensure();
    const row = await this.db.prepare("SELECT json, updated_at FROM paper_account WHERE id = 1").first<{ json: string; updated_at: number }>();
    if (!row) return null;
    try {
      const v = validatePaperAccount(JSON.parse(row.json));
      return v.ok ? { account: v.account, updatedAt: row.updated_at } : null;
    } catch {
      return null;
    }
  }

  async put(account: PaperAccount, nowMs: number) {
    await this.ensure();
    await this.db
      .prepare("INSERT INTO paper_account (id, json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at")
      .bind(JSON.stringify(account), nowMs)
      .run();
  }
}

export class InMemoryPaperAccountStore implements PaperAccountStore {
  private value: { account: PaperAccount; updatedAt: number } | null = null;
  async get() {
    return this.value;
  }
  async put(account: PaperAccount, nowMs: number) {
    this.value = { account, updatedAt: nowMs };
  }
}
