/**
 * Ordens MANUAIS: entrar só na conta demo (Paper); ABORTAR ("close") vale em qualquer modo. O painel pede (ADMIN_TOKEN), o robô executa e devolve o resultado.
 *  - action "open": entra comprado/vendido (agora ou num horário agendado; saída opcional num horário).
 *  - action "close": fecha a mercado a posição do símbolo, ou todas as do robô com o símbolo "TODAS".
 * Pedido "agora" vale 2 minutos. Agendado vale 2 minutos a partir do horário marcado. Nada antigo é executado.
 */
export const MANUAL_ORDER_TTL_MS = 120_000;
/** O robô recebe a ordem agendada até 30 s antes do horário e espera a hora exata para executar. */
export const DELIVER_AHEAD_MS = 30_000;
export const MAX_SCHEDULED = 60;
/** Pedidos "agora" esperando o robô ao mesmo tempo. */
export const MAX_IMMEDIATE = 3;
/** Abortar tem vagas próprias: fila cheia de entradas nunca pode impedir uma saída. */
const MAX_IMMEDIATE_CLOSE = MAX_IMMEDIATE + 20;
const queueLimit = (o: NewManualOrder) => (o.executeAt !== null ? MAX_SCHEDULED : o.action === "close" ? MAX_IMMEDIATE_CLOSE : MAX_IMMEDIATE);
export const MANUAL_INTERVALS = ["5m", "15m", "1h"] as const;
export type ManualInterval = (typeof MANUAL_INTERVALS)[number];
export type ManualAction = "open" | "close";

export interface ManualOrder {
  id: string;
  action: ManualAction;
  symbol: string;
  direction: "LONG" | "SHORT";
  /** Valor da posição em USDT (nocional). 0 em "close". */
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
  /** Horário agendado para executar (ms). null = agora. */
  executeAt: number | null;
  /** Horário para sair (ms). null = só stop/alvo/tempo máximo. */
  exitAt: number | null;
}

export interface NewManualOrder {
  action: ManualAction;
  symbol: string;
  direction: "LONG" | "SHORT";
  valueUsd: number;
  interval: ManualInterval;
  refPrice: number | null;
  maxSlippagePct: number | null;
  executeAt: number | null;
  exitAt: number | null;
}

export function validateNewOrder(input: unknown, nowMs = Date.now()): { ok: true; order: NewManualOrder } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, error: "Ordem inválida." };
  const o = input as Record<string, unknown>;
  const action: ManualAction = o.action === "close" ? "close" : "open";
  if (o.action !== undefined && o.action !== "open" && o.action !== "close") return { ok: false, error: "Ação precisa ser open ou close." };
  if (typeof o.symbol !== "string" || !/^[A-Z0-9]{5,20}$/.test(o.symbol)) return { ok: false, error: "Símbolo inválido." };
  if (action === "close") {
    return {
      ok: true,
      order: { action, symbol: o.symbol, direction: "LONG", valueUsd: 0, interval: "15m", refPrice: null, maxSlippagePct: null, executeAt: null, exitAt: null },
    };
  }
  if (o.direction !== "LONG" && o.direction !== "SHORT") return { ok: false, error: "Direção precisa ser LONG ou SHORT." };
  if (typeof o.valueUsd !== "number" || !Number.isFinite(o.valueUsd) || o.valueUsd < 10 || o.valueUsd > 10_000_000) {
    return { ok: false, error: "Informe o valor da posição em USDT (de 10 a 10.000.000)." };
  }
  if (!MANUAL_INTERVALS.includes(o.interval as ManualInterval)) return { ok: false, error: "O tempo precisa ser 5m, 15m ou 1h." };
  const refPrice = o.refPrice ?? null;
  if (refPrice !== null && (typeof refPrice !== "number" || !Number.isFinite(refPrice) || refPrice <= 0)) return { ok: false, error: "Preço de referência inválido." };
  const tol = o.maxSlippagePct ?? null;
  if (tol !== null && (typeof tol !== "number" || !(tol >= 0.01 && tol <= 5))) return { ok: false, error: "Tolerância de preço precisa ficar entre 0,01% e 5%." };
  const executeAt = o.executeAt ?? null;
  if (executeAt !== null) {
    if (typeof executeAt !== "number" || !Number.isFinite(executeAt)) return { ok: false, error: "Horário de entrada inválido." };
    if (executeAt < nowMs - 60_000) return { ok: false, error: "Horário de entrada já passou." };
    if (executeAt > nowMs + 7 * 86_400_000) return { ok: false, error: "Agende no máximo 7 dias à frente." };
  }
  const exitAt = o.exitAt ?? null;
  if (exitAt !== null) {
    const start = executeAt ?? nowMs;
    if (typeof exitAt !== "number" || !Number.isFinite(exitAt) || exitAt <= start) return { ok: false, error: "Horário de saída precisa ser depois da entrada." };
    if (exitAt > start + 86_400_000) return { ok: false, error: "Saída no máximo 24 h depois da entrada." };
  }
  return {
    ok: true,
    order: {
      action,
      symbol: o.symbol,
      direction: o.direction,
      valueUsd: Math.round(o.valueUsd * 100) / 100,
      interval: o.interval as ManualInterval,
      refPrice: executeAt !== null ? null : refPrice, // agendada: não há "preço do clique"
      maxSlippagePct: tol,
      executeAt,
      exitAt,
    },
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
  /** null = fila cheia. O limite é conferido na própria gravação: pedidos simultâneos não passam dele. */
  add(order: NewManualOrder, nowMs: number): Promise<ManualOrder | null>;
  /** Pendentes que o robô já pode receber (agora ou agendadas para os próximos 30 s). As vencidas viram "rejected". */
  pending(nowMs: number): Promise<ManualOrder[]>;
  /** Agendadas ainda no futuro (para o painel e para o robô saber quando acordar). */
  scheduled(nowMs: number): Promise<ManualOrder[]>;
  countPending(): Promise<number>;
  resolve(id: string, status: "done" | "rejected", message: string, nowMs: number): Promise<boolean>;
  recent(limit: number): Promise<ManualOrder[]>;
}

const CREATE_SQL =
  "CREATE TABLE IF NOT EXISTS manual_orders (id TEXT PRIMARY KEY, symbol TEXT NOT NULL, direction TEXT NOT NULL, value_usd REAL NOT NULL, interval TEXT NOT NULL, created_at INTEGER NOT NULL, status TEXT NOT NULL, message TEXT, resolved_at INTEGER, ref_price REAL, max_slip_pct REAL, action TEXT, execute_at INTEGER, exit_at INTEGER)";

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
  action?: string | null;
  execute_at?: number | null;
  exit_at?: number | null;
}
const fromRow = (r: Row): ManualOrder => ({
  id: r.id,
  action: r.action === "close" ? "close" : "open",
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
  executeAt: r.execute_at ?? null,
  exitAt: r.exit_at ?? null,
});
const newId = () => crypto.randomUUID();
const EXPIRED = "Expirou: o robô não executou em até 2 minutos do horário (parado, sem conexão ou fora do modo Paper). Nada foi executado.";
/** Momento a partir do qual a ordem vale (agendada: o horário; senão a criação). */
const dueAt = (o: { executeAt: number | null; createdAt: number }) => o.executeAt ?? o.createdAt;

export class D1ManualOrderStore implements ManualOrderStore {
  private ready = false;
  constructor(private readonly db: D1Database) {}
  private async ensure() {
    if (this.ready) return;
    await this.db.prepare(CREATE_SQL).run();
    // Bancos criados antes: acrescenta as colunas novas.
    const cols = await this.db.prepare("SELECT name FROM pragma_table_info('manual_orders')").all<{ name: string }>();
    const have = new Set((cols.results ?? []).map((c) => c.name));
    for (const [name, type] of [
      ["ref_price", "REAL"],
      ["max_slip_pct", "REAL"],
      ["action", "TEXT"],
      ["execute_at", "INTEGER"],
      ["exit_at", "INTEGER"],
    ] as const) {
      if (!have.has(name)) await this.db.prepare(`ALTER TABLE manual_orders ADD COLUMN ${name} ${type}`).run();
    }
    this.ready = true;
  }
  async add(order: NewManualOrder, nowMs: number) {
    await this.ensure();
    const id = newId();
    const now = order.executeAt === null;
    const r = await this.db
      .prepare(
        "INSERT INTO manual_orders (id, symbol, direction, value_usd, interval, created_at, status, ref_price, max_slip_pct, action, execute_at, exit_at) SELECT ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ? " +
          "WHERE (SELECT COUNT(*) FROM manual_orders WHERE status = 'pending' AND COALESCE(execute_at, created_at) >= ?" +
          (now ? " AND execute_at IS NULL" : "") +
          ") < ?"
      )
      .bind(id, order.symbol, order.direction, order.valueUsd, order.interval, nowMs, order.refPrice, order.maxSlippagePct, order.action, order.executeAt, order.exitAt, nowMs - MANUAL_ORDER_TTL_MS, queueLimit(order))
      .run();
    if ((r.meta?.changes ?? 0) === 0) return null;
    await this.db.prepare("DELETE FROM manual_orders WHERE created_at < ? AND status != 'pending'").bind(nowMs - 30 * 86_400_000).run();
    return { id, ...order, createdAt: nowMs, status: "pending" as const, message: null, resolvedAt: null };
  }
  private async expire(nowMs: number) {
    await this.db
      .prepare("UPDATE manual_orders SET status = 'rejected', message = ?, resolved_at = ? WHERE status = 'pending' AND COALESCE(execute_at, created_at) < ?")
      .bind(EXPIRED, nowMs, nowMs - MANUAL_ORDER_TTL_MS)
      .run();
  }
  async pending(nowMs: number) {
    await this.ensure();
    await this.expire(nowMs);
    const rs = await this.db
      .prepare("SELECT * FROM manual_orders WHERE status = 'pending' AND COALESCE(execute_at, created_at) <= ? ORDER BY action = 'close' DESC, COALESCE(execute_at, created_at) LIMIT 10")
      .bind(nowMs + DELIVER_AHEAD_MS)
      .all<Row>();
    return (rs.results ?? []).map(fromRow);
  }
  async scheduled(nowMs: number) {
    await this.ensure();
    await this.expire(nowMs);
    const rs = await this.db
      .prepare("SELECT * FROM manual_orders WHERE status = 'pending' AND execute_at IS NOT NULL ORDER BY execute_at LIMIT ?")
      .bind(MAX_SCHEDULED)
      .all<Row>();
    return (rs.results ?? []).map(fromRow);
  }
  async countPending() {
    await this.ensure();
    const r = await this.db.prepare("SELECT COUNT(*) AS n FROM manual_orders WHERE status = 'pending'").first<{ n: number }>();
    return r?.n ?? 0;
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
    const rs = await this.db.prepare("SELECT * FROM manual_orders WHERE execute_at IS NULL OR status != 'pending' ORDER BY COALESCE(resolved_at, created_at) DESC LIMIT ?").bind(limit).all<Row>();
    return (rs.results ?? []).map(fromRow);
  }
}

export class InMemoryManualOrderStore implements ManualOrderStore {
  private rows: ManualOrder[] = [];
  private expire(nowMs: number) {
    for (const r of this.rows) {
      if (r.status === "pending" && dueAt(r) < nowMs - MANUAL_ORDER_TTL_MS) {
        r.status = "rejected";
        r.message = EXPIRED;
        r.resolvedAt = nowMs;
      }
    }
  }
  async add(order: NewManualOrder, nowMs: number) {
    this.expire(nowMs);
    const now = order.executeAt === null;
    if (this.rows.filter((r) => r.status === "pending" && (!now || r.executeAt === null)).length >= queueLimit(order)) return null;
    const o: ManualOrder = { id: newId(), ...order, createdAt: nowMs, status: "pending", message: null, resolvedAt: null };
    this.rows.push(o);
    return o;
  }
  async pending(nowMs: number) {
    this.expire(nowMs);
    return this.rows
      .filter((r) => r.status === "pending" && dueAt(r) <= nowMs + DELIVER_AHEAD_MS)
      .sort((a, b) => Number(b.action === "close") - Number(a.action === "close") || dueAt(a) - dueAt(b))
      .slice(0, 10);
  }
  async scheduled(nowMs: number) {
    this.expire(nowMs);
    return this.rows
      .filter((r) => r.status === "pending" && r.executeAt !== null)
      .sort((a, b) => dueAt(a) - dueAt(b))
      .slice(0, MAX_SCHEDULED);
  }
  async countPending() {
    return this.rows.filter((r) => r.status === "pending").length;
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
    return this.rows
      .filter((r) => r.executeAt === null || r.status !== "pending")
      .sort((a, b) => (b.resolvedAt ?? b.createdAt) - (a.resolvedAt ?? a.createdAt))
      .slice(0, limit);
  }
}
