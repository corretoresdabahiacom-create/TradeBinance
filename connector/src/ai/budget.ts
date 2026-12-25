/** Erro que a IA não cobra (o pedido foi recusado antes de responder). */
export class NotCharged extends Error {}

export interface SpendStore {
  load(): Promise<{ month: string; usd: number } | null>;
  save(month: string, usd: number): Promise<void>;
}

/**
 * Gasto da Claude no mês (UTC). Fica no Worker para um reinício do Railway não zerar a conta. Antes de cada consulta
 * reserva o PIOR custo possível: se não couber no limite, ou se a reserva não puder ser gravada, a consulta não acontece.
 */
export class ClaudeBudget {
  private month = "";
  usd: number | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: SpendStore,
    private readonly now: () => number = Date.now
  ) {}

  async refresh(): Promise<void> {
    const month = new Date(this.now()).toISOString().slice(0, 7);
    const saved = await this.store.load();
    this.usd = saved?.month === month ? saved.usd : 0;
    this.month = month;
  }

  /** Uma consulta por vez: duas juntas poderiam passar do limite sem uma ver a outra. */
  spend<T>(limitUsd: number, worstUsd: number, call: () => Promise<{ usd: number; value: T }>): Promise<T> {
    const p = this.queue.then(() => this.run(limitUsd, worstUsd, call));
    this.queue = p.catch(() => undefined);
    return p;
  }

  private async run<T>(limitUsd: number, worstUsd: number, call: () => Promise<{ usd: number; value: T }>): Promise<T> {
    const month = new Date(this.now()).toISOString().slice(0, 7);
    if (this.usd === null || this.month !== month) await this.refresh();
    const before = this.usd ?? 0;
    if (before + worstUsd > limitUsd) throw new Error(`limite de US$ ${limitUsd.toFixed(2)} por mês (já foram US$ ${before.toFixed(2)})`);
    await this.store.save(month, before + worstUsd);
    let cost = worstUsd; // sem saber o custo real (queda no meio), conta o pior
    try {
      const r = await call();
      cost = r.usd;
      return r.value;
    } catch (err) {
      if (err instanceof NotCharged) cost = 0;
      throw err;
    } finally {
      this.usd = before + cost;
      await this.store.save(month, this.usd).catch(() => undefined); // falhou: no banco fica a reserva, que é maior
    }
  }
}

export function workerSpendStore(workerUrl: string, token: string, fetchImpl: typeof fetch = fetch): SpendStore {
  const call = async (init: RequestInit) => {
    const r = await fetchImpl(`${workerUrl}/api/ingest/ai-spend`, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`não consegui conferir o gasto no banco (HTTP ${r.status})`);
    return (await r.json()) as { spend?: { month: string; usd: number } | null };
  };
  return {
    load: async () => (await call({})).spend ?? null,
    save: async (month, usd) => void (await call({ method: "POST", body: JSON.stringify({ month, usd }) })),
  };
}
