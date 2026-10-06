import type { ManagedPosition } from "./executors";

/**
 * Conta DEMO do modo Paper: saldo virtual que continua entre reinícios (fica no Worker),
 * com resultado, taxas, funding e as posições simuladas em aberto.
 * Mesmo formato de worker/src/lib/paper-account.ts.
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
  markPrice: number;
}

export interface PaperAccountState {
  startBalance: number;
  cash: number;
  realizedUsd: number;
  feesUsd: number;
  fundingUsd: number;
  trades: number;
  wins: number;
  unrealizedUsd: number;
  marginUsedUsd: number;
  createdAt: number;
  resetAt: number | null;
  positions: PaperPositionRow[];
}

export function freshAccount(startBalance: number, now: number): PaperAccountState {
  return { startBalance, cash: startBalance, realizedUsd: 0, feesUsd: 0, fundingUsd: 0, trades: 0, wins: 0, unrealizedUsd: 0, marginUsedUsd: 0, createdAt: now, resetAt: null, positions: [] };
}

export interface PaperAccountStore {
  load(): Promise<PaperAccountState | null>;
  /** `stale`: a conta foi zerada em outro lugar; o robô adota a conta nova. */
  save(state: PaperAccountState): Promise<{ stale?: PaperAccountState }>;
}

/** Guarda a conta no Worker (rota do connector, INGEST_TOKEN). */
export class WorkerPaperAccountStore implements PaperAccountStore {
  constructor(
    private readonly workerUrl: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  private headers() {
    return { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` };
  }

  async load(): Promise<PaperAccountState | null> {
    const r = await this.fetchImpl(`${this.workerUrl}/api/ingest/paper-account`, { headers: this.headers(), signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const b = (await r.json()) as { account?: PaperAccountState | null };
    return b.account ?? null;
  }

  async save(state: PaperAccountState): Promise<{ stale?: PaperAccountState }> {
    const r = await this.fetchImpl(`${this.workerUrl}/api/ingest/paper-account`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ account: state }),
      signal: AbortSignal.timeout(10_000),
    });
    if (r.status === 409) {
      const b = (await r.json()) as { account?: PaperAccountState };
      if (b.account) return { stale: b.account };
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return {};
  }
}

/** Resumo para o painel e para o log. */
export interface DemoSnapshot {
  startBalance: number;
  cash: number;
  equity: number;
  realizedUsd: number;
  feesUsd: number;
  fundingUsd: number;
  unrealizedUsd: number;
  marginUsedUsd: number;
  trades: number;
  wins: number;
  openPositions: number;
}

export type RestoredPosition = ManagedPosition;
