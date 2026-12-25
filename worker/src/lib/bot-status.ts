import { TRADING_MODES, type TradingModeName } from "./bot-control";

/**
 * Status de cada robô/coletor, enviado pelo connector a cada ~30 s e mostrado
 * no painel ("quem está trabalhando agora"). Uma linha por botId (um por
 * símbolo coletado), no máximo 10.
 */
export type BotState = "running" | "paused" | "emergency" | "disconnected" | "stopped" | "collecting";
export const BOT_STATES: BotState[] = ["running", "paused", "emergency", "disconnected", "stopped", "collecting"];

export interface BotStatus {
  botId: string;
  /** Modo em que o robô está de fato rodando (null = só coletando, sem robô). */
  mode: TradingModeName | null;
  state: BotState;
  symbols: string[];
  intervals: string[];
  strategies: string[];
  openPositions: number;
  /** Operações abertas, para o acompanhamento ao vivo. */
  positions: LivePosition[];
  startedAt: number | null;
  /** Tempos medidos pelo connector (ms; slippage em %). Opcional: connectors antigos não mandam. */
  latency?: LatencyInfo | null;
  /** IAs com chave no Railway (só os nomes; a chave nunca passa por aqui). null = connector antigo ou sem robô. */
  ai?: AiStatus | null;
}

export interface AiStatus {
  names: string[];
  used: number;
  max: number;
  error: string | null;
  /** A Claude só desempata. usd = gasto do mês; null = ainda não lido. */
  claude: { key: boolean; usd: number | null; limit: number } | null;
}

function validateAi(v: unknown): AiStatus | null {
  const o = v as Record<string, unknown> | null | undefined;
  const count = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 1e6;
  const names = strList(o?.names, 5, 20);
  if (!o || !names || !count(o.used) || !count(o.max)) return null;
  const c = o.claude as Record<string, unknown> | null | undefined;
  const money = (x: unknown): x is number => typeof x === "number" && x >= 0 && x <= 1e6;
  const claude = c && typeof c.key === "boolean" && money(c.limit) ? { key: c.key, usd: money(c.usd) ? c.usd : null, limit: c.limit } : null;
  return { names, used: o.used, max: o.max, claude, error: typeof o.error === "string" ? o.error.slice(0, 300) : null };
}

export interface LivePosition {
  symbol: string;
  direction: "LONG" | "SHORT";
  quantity: number;
  entryPrice: number;
  stop: number;
  target: number;
  interval: string;
  strategyId: string;
  openedAt: number;
}

function validatePositions(v: unknown): LivePosition[] | null {
  if (v === undefined) return []; // connector anterior a este campo
  if (!Array.isArray(v) || v.length > 20) return null;
  const pos = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;
  const word = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9_]{1,40}$/.test(x);
  const out: LivePosition[] = [];
  for (const p of v as Array<Record<string, unknown> | null>) {
    if (!p || typeof p !== "object") return null;
    const { symbol, direction, quantity, entryPrice, stop, target, interval, strategyId, openedAt } = p;
    if (!word(symbol) || !word(interval) || !word(strategyId) || (direction !== "LONG" && direction !== "SHORT")) return null;
    if (!pos(quantity) || !pos(entryPrice) || !pos(stop) || !pos(target) || !pos(openedAt)) return null;
    out.push({ symbol, direction, quantity, entryPrice, stop, target, interval, strategyId, openedAt });
  }
  return out;
}

export type LatencyKindName = "signal" | "rest" | "order" | "stream" | "slippage" | "exit";
export type LatencyInfo = Record<LatencyKindName, { n: number; p50: number | null; p95: number | null; last: number | null }> & { clockOffsetMs: number | null };
const LATENCY_KEYS: LatencyKindName[] = ["signal", "rest", "order", "stream", "slippage", "exit"];

function validateLatency(v: unknown): LatencyInfo | null | "invalid" {
  if (v === undefined || v === null) return null;
  if (typeof v !== "object" || Array.isArray(v)) return "invalid";
  const o = v as Record<string, unknown>;
  const n = (x: unknown) => x === null || (typeof x === "number" && Number.isFinite(x) && Math.abs(x) < 1e9);
  const out = { clockOffsetMs: null } as LatencyInfo;
  if (!n(o.clockOffsetMs ?? null)) return "invalid";
  out.clockOffsetMs = (o.clockOffsetMs as number | null) ?? null;
  for (const k of LATENCY_KEYS) {
    const s = o[k] as Record<string, unknown> | undefined;
    if (s === undefined && k === "exit") {
      out[k] = { n: 0, p50: null, p95: null, last: null }; // connector anterior a esta medida
      continue;
    }
    if (!s || typeof s !== "object") return "invalid";
    if (typeof s.n !== "number" || !Number.isInteger(s.n) || s.n < 0 || s.n > 1e6 || !n(s.p50) || !n(s.p95) || !n(s.last)) return "invalid";
    out[k] = { n: s.n, p50: s.p50 as number | null, p95: s.p95 as number | null, last: s.last as number | null };
  }
  return out;
}

export interface BotStatusRow extends BotStatus {
  seenAt: number;
}

const MAX_BOTS = 10;
const MAX_AGE_MS = 7 * 86_400_000;

function strList(v: unknown, maxItems: number, maxLen: number): string[] | null {
  if (!Array.isArray(v) || v.length > maxItems) return null;
  if (!v.every((s) => typeof s === "string" && s.length > 0 && s.length <= maxLen && /^[A-Za-z0-9_.-]+$/.test(s))) return null;
  return v as string[];
}

export function validateStatus(input: unknown): { ok: true; status: BotStatus } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, error: "Status precisa ser um objeto." };
  const o = input as Record<string, unknown>;
  if (typeof o.botId !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(o.botId)) return { ok: false, error: "botId inválido." };
  if (!BOT_STATES.includes(o.state as BotState)) return { ok: false, error: "state inválido." };
  if (o.mode !== null && !TRADING_MODES.includes(o.mode as TradingModeName)) return { ok: false, error: "mode inválido." };
  const symbols = strList(o.symbols, 20, 24);
  const intervals = strList(o.intervals, 10, 8);
  const strategies = strList(o.strategies, 20, 40);
  if (!symbols || !intervals || !strategies) return { ok: false, error: "symbols/intervals/strategies inválidos." };
  const open = o.openPositions;
  if (typeof open !== "number" || !Number.isInteger(open) || open < 0 || open > 100) return { ok: false, error: "openPositions inválido." };
  const positions = validatePositions(o.positions);
  if (!positions) return { ok: false, error: "positions inválido." };
  const startedAt = o.startedAt;
  if (startedAt !== null && (typeof startedAt !== "number" || !Number.isFinite(startedAt) || startedAt < 0)) return { ok: false, error: "startedAt inválido." };
  const latency = validateLatency(o.latency);
  if (latency === "invalid") return { ok: false, error: "latency inválido." };
  return {
    ok: true,
    status: { botId: o.botId, mode: o.mode as TradingModeName | null, state: o.state as BotState, symbols, intervals, strategies, openPositions: open, positions, startedAt: startedAt as number | null, latency, ai: validateAi(o.ai) },
  };
}

export interface BotStatusStore {
  put(status: BotStatus, nowMs: number): Promise<void>;
  list(nowMs: number): Promise<BotStatusRow[]>;
}

const CREATE_SQL = "CREATE TABLE IF NOT EXISTS bot_status (bot_id TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at INTEGER NOT NULL)";

export class D1BotStatusStore implements BotStatusStore {
  private ready = false;
  constructor(private readonly db: D1Database) {}

  private async ensure(): Promise<void> {
    if (this.ready) return;
    await this.db.prepare(CREATE_SQL).run();
    this.ready = true;
  }

  async put(status: BotStatus, nowMs: number): Promise<void> {
    await this.ensure();
    await this.db
      .prepare("INSERT INTO bot_status (bot_id, json, updated_at) VALUES (?, ?, ?) ON CONFLICT(bot_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at")
      .bind(status.botId, JSON.stringify(status), nowMs)
      .run();
    // Limpeza barata: some o que está velho e mantém só os MAX_BOTS mais recentes.
    await this.db.prepare("DELETE FROM bot_status WHERE updated_at < ?").bind(nowMs - MAX_AGE_MS).run();
    await this.db
      .prepare("DELETE FROM bot_status WHERE bot_id NOT IN (SELECT bot_id FROM bot_status ORDER BY updated_at DESC LIMIT ?)")
      .bind(MAX_BOTS)
      .run();
  }

  async list(nowMs: number): Promise<BotStatusRow[]> {
    await this.ensure();
    const rows = await this.db.prepare("SELECT json, updated_at FROM bot_status WHERE updated_at >= ? ORDER BY bot_id").bind(nowMs - MAX_AGE_MS).all<{ json: string; updated_at: number }>();
    const out: BotStatusRow[] = [];
    for (const r of rows.results ?? []) {
      try {
        const v = validateStatus(JSON.parse(r.json));
        if (v.ok) out.push({ ...v.status, seenAt: r.updated_at });
      } catch {
        /* linha corrompida: ignorada */
      }
    }
    return out;
  }
}

export class InMemoryBotStatusStore implements BotStatusStore {
  private rows = new Map<string, BotStatusRow>();
  async put(status: BotStatus, nowMs: number): Promise<void> {
    this.rows.set(status.botId, { ...status, seenAt: nowMs });
    if (this.rows.size > MAX_BOTS) {
      const oldest = [...this.rows.values()].sort((a, b) => a.seenAt - b.seenAt)[0];
      this.rows.delete(oldest.botId);
    }
  }
  async list(nowMs: number): Promise<BotStatusRow[]> {
    return [...this.rows.values()].filter((r) => nowMs - r.seenAt <= MAX_AGE_MS).sort((a, b) => a.botId.localeCompare(b.botId));
  }
}
