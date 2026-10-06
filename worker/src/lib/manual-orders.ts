/**
 * Entradas MANUAIS na conta demo (modo Paper). O painel pede (ADMIN_TOKEN), o robô executa na
 * conta demo e devolve o resultado. Ordem antiga nunca é executada: vale por 2 minutos.
 */
export const MANUAL_ORDER_TTL_MS = 120_000;
export const MANUAL_INTERVALS = ["15m", "1h"] as const;
export type ManualInterval = (typeof MANUAL_INTERVALS)[number];

export interface ManualOrder {
  id: string;
  symbol: string;
  direction: "LONG" | "SHORT";
  /** Valor da posição em USDT (nocional). */
  valueUsd: number;
  /** Tempo gráfico: define o stop/alvo (ATR) e o tempo máximo da operação. */
  interval: ManualInterval;
  createdAt: number;
  status: "pending" | "done" | "rejected";
  message: string | null;
  resolvedAt: number | null;
  /** Preço que o usuário via ao clicar (proteção: o robô não entra se o mercado andou contra além da tolerância). */
  refPrice: number | null;
  /** Tolerância de preço em % (0,01 a 5). */
  maxSlippagePct: number | null;
}

export interface NewManualOrder {
  symbol: string;
  direction: "LONG" | "SHORT";
  valueUsd: number;
  interval: ManualInterval;
  refPrice: number | null;
  maxSlippagePct: number | null;
}

export function validateNewOrder(input: unknown): { ok: true; order: NewManualOrder } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, error: "Ordem inválida." };
  const o = input as Record<string, unknown>;
  if (typeof o.symbol !== "string" || !/^[A-Z0-9]{5,20}$/.test(o.symbol)) return { ok: false, error: "Símbolo inválido." };
  if (o.direction !== "LONG" && o.direction !== "SHORT") return { ok: false, error: "Direção precisa ser LONG ou SHORT." };
  if (typeof o.valueUsd !== "number" || !Number.isFinite(o.valueUsd) || o.valueUsd < 10 || o.valueUsd > 10_000_000) {
    return { ok: false, error: "Informe o valor da posição em USDT (de 10 a 10.000.000)." };
  }
  if (o.interval !== "15m" && o.interval !== "1h") return { ok: false, error: "O tempo precisa ser 15m ou 1h." };
  const refPrice = o.refPrice ?? null;
  if (refPrice !== null && (typeof refPrice !== "number" || !Number.isFinite(refPrice) || refPrice <= 0)) return { ok: false, error: "Preço de referência inválido." };
  const tol = o.maxSlippagePct ?? null;
  if (tol !== null && (typeof tol !== "number" || !(tol >= 0.01 && tol <= 5))) return { ok: false, error: "Tolerância de preço precisa ficar entre 0,01% e 5%." };
  return {
    ok: true,
    order: { symbol: o.symbol, direction: o.direction, valueUsd: Math.round(o.valueUsd * 100) / 100, interval: o.interval, refPrice, maxSlippagePct: tol },
  };
}

export function validateResult(input: unknown): { ok: true; id: string; status: "done" | "rejected"; message: string } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null) return { ok: false, error: "Resultado inválido." };
  const o = input as Record<string, unknown>;
  if (typeof o.id !== "string" || !/^[a-z0-9-]{8,40}$/.test(o.id)) return { ok: false, error: "id inválido." };
  if (o.status !== "done" && o.status !== "rejected") return { ok: false, error: "status inválido." };
  if (typeof o.message !== "string" || o.message.length > 500) return { ok: false, error: "message inválida." };
  return { ok: true, id: o.id, status: o.status, message: o.message };
}

export interface ManualOrderStore {
  add(order: NewManualOrder, nowMs: number): Promise<ManualOrder>;
  /** Pendentes ainda válidas (as vencidas viram "rejected" aqui mesmo). */
  pending(nowMs: number): Promise<ManualOrder[]>;
  resolve(id: string, status: "done" | "rejected", message: string, nowMs: number): Promise<boolean>;
  recent(limit: number): Promise<ManualOrder[]>;
}

const CREATE_SQL =
  "CREATE TABLE IF NOT EXISTS manual_orders (id TEXT PRIMARY KEY, symbol TEXT NOT NULL, direction TEXT NOT NULL, value_usd REAL NOT NULL, interval TEXT NOT NULL, created_at INTEGER NOT NULL, status TEXT NOT NULL, message TEXT, resolved_at INTEGER)";

interface Row {
  id: string;
  symbol: string;
  direction: string;
  value_usd: number;
  interval: string;
  created_at: number;
  status: string;
  message: string | null;
  resolved_at: number | null;
  ref_price?: number | null;
  max_slip_pct?: number | null;
}
const fromRow = (r: Row): ManualOrder => ({
  id: r.id,
  symbol: r.symbol,
  direction: r.direction as ManualOrder["direction"],
  valueUsd: r.value_usd,
  interval: r.interval as ManualInterval,
  createdAt: r.created_at,
  status: r.status as ManualOrder["status"],
  message: r.message,
  resolvedAt: r.resolved_at,
  refPrice: r.ref_price ?? null,
  maxSlippagePct: r.max_slip_pct ?? null,
});
const newId = () => crypto.randomUUID();
const EXPIRED = "Expirou: o robô não respondeu em 2 minutos (parado, pausado por rede ou fora do modo Paper). Nada foi executado.";

export class D1ManualOrderStore implements ManualOrderStore {
  private ready = false;
  constructor(private readonly db: D1Database) {}
  private async ensure() {
    if (this.ready) return;
    await this.db.prepare(CREATE_SQL).run();
    // Bancos criados antes da proteção de preço: acrescenta as colunas novas.
    const cols = await this.db.prepare("SELECT name FROM pragma_table_info('manual_orders')").all<{ name: string }>();
    const have = new Set((cols.results ?? []).map((c) => c.name));
    if (!have.has("ref_price")) await this.db.prepare("ALTER TABLE manual_orders ADD COLUMN ref_price REAL").run();
    if (!have.has("max_slip_pct")) await this.db.prepare("ALTER TABLE manual_orders ADD COLUMN max_slip_pct REAL").run();
    this.ready = true;
  }
  async add(order: NewManualOrder, nowMs: number) {
    await this.ensure();
    const id = newId();
    await this.db
      .prepare("INSERT INTO manual_orders (id, symbol, direction, value_usd, interval, created_at, status, ref_price, max_slip_pct) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)")
      .bind(id, order.symbol, order.direction, order.valueUsd, order.interval, nowMs, order.refPrice, order.maxSlippagePct)
      .run();
    // Mantém a tabela pequena: nada com mais de 7 dias.
    await this.db.prepare("DELETE FROM manual_orders WHERE created_at < ?").bind(nowMs - 7 * 86_400_000).run();
    return { id, ...order, createdAt: nowMs, status: "pending" as const, message: null, resolvedAt: null };
  }
  async pending(nowMs: number) {
    await this.ensure();
    await this.db
      .prepare("UPDATE manual_orders SET status = 'rejected', message = ?, resolved_at = ? WHERE status = 'pending' AND created_at < ?")
      .bind(EXPIRED, nowMs, nowMs - MANUAL_ORDER_TTL_MS)
      .run();
    const rs = await this.db.prepare("SELECT * FROM manual_orders WHERE status = 'pending' ORDER BY created_at LIMIT 5").all<Row>();
    return (rs.results ?? []).map(fromRow);
  }
  async resolve(id: string, status: "done" | "rejected", message: string, nowMs: number) {
    await this.ensure();
    const r = await this.db
      .prepare("UPDATE manual_orders SET status = ?, message = ?, resolved_at = ? WHERE id = ? AND status = 'pending'")
      .bind(status, message, nowMs, id)
      .run();
    return (r.meta?.changes ?? 0) > 0;
  }
  async recent(limit: number) {
    await this.ensure();
    const rs = await this.db.prepare("SELECT * FROM manual_orders ORDER BY created_at DESC LIMIT ?").bind(limit).all<Row>();
    return (rs.results ?? []).map(fromRow);
  }
}

export class InMemoryManualOrderStore implements ManualOrderStore {
  private rows: ManualOrder[] = [];
  async add(order: NewManualOrder, nowMs: number) {
    const o: ManualOrder = { id: newId(), ...order, createdAt: nowMs, status: "pending", message: null, resolvedAt: null };
    this.rows.push(o);
    return o;
  }
  async pending(nowMs: number) {
    for (const r of this.rows) {
      if (r.status === "pending" && r.createdAt < nowMs - MANUAL_ORDER_TTL_MS) {
        r.status = "rejected";
        r.message = EXPIRED;
        r.resolvedAt = nowMs;
      }
    }
    return this.rows.filter((r) => r.status === "pending").slice(0, 5);
  }
  async resolve(id: string, status: "done" | "rejected", message: string, nowMs: number) {
    const r = this.rows.find((x) => x.id === id && x.status === "pending");
    if (!r) return false;
    r.status = status;
    r.message = message;
    r.resolvedAt = nowMs;
    return true;
  }
  async recent(limit: number) {
    return [...this.rows].reverse().slice(0, limit);
  }
}
