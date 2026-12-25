/**
 * Segurança do Worker (auditoria 2026-12):
 *  - cabeçalhos de segurança em TODA resposta da API;
 *  - CORS por lista de origens (antes era "*");
 *  - bloqueio progressivo de tentativas de senha, gravado no D1 (vale para todos os servidores da Cloudflare,
 *    diferente do limite por IP em memória);
 *  - trilha de auditoria só de escrita (quem mudou o quê, tentativas negadas, bloqueios).
 *
 * Minimização de dados: nunca se guarda o IP nem a senha. A chave de cada cliente é um HMAC do IP (agrupado /64
 * no IPv6) com um segredo do próprio Worker — serve para contar tentativas e correlacionar eventos, não para
 * descobrir o IP.
 */

// ── Cabeçalhos ────────────────────────────────────────────────────────────

/** A API só devolve JSON: nada dela deve ser exibido, embutido em moldura ou guardado em cache. */
export const API_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};

/** Acrescenta os cabeçalhos de segurança (e Cache-Control: no-store, salvo se o handler já definiu um). */
export function withSecurityHeaders(resp: Response, extra: Record<string, string> = {}): Response {
  const headers = new Headers(resp.headers);
  for (const [k, v] of Object.entries(API_SECURITY_HEADERS)) headers.set(k, v);
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers });
}

// ── CORS ──────────────────────────────────────────────────────────────────

/** Origens sempre aceitas: o painel publicado, as prévias dele no Cloudflare Pages e o computador local (desenvolvimento). */
const DEFAULT_ORIGIN_PATTERNS: RegExp[] = [
  /^https:\/\/painel-sinais-ba\.pages\.dev$/,
  /^https:\/\/[a-z0-9-]+\.painel-sinais-ba\.pages\.dev$/,
  /^https:\/\/tradebinance\.pages\.dev$/,
  /^https:\/\/[a-z0-9-]+\.tradebinance\.pages\.dev$/,
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/,
];

function patternFromEntry(entry: string): RegExp | null {
  const e = entry.trim();
  if (!e || e === "*") return null;
  const escaped = e.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[a-z0-9-]+");
  return new RegExp(`^${escaped}$`, "i");
}

/**
 * Origem permitida? `extra` é a variável ALLOWED_ORIGINS (lista separada por vírgula; aceita curinga de subdomínio,
 * ex.: https://*.meusite.com). O valor "*" volta ao comportamento antigo (qualquer site) — só use se souber o motivo.
 */
export function originAllowed(origin: string | null, extra?: string): boolean {
  if (!origin) return false;
  if (DEFAULT_ORIGIN_PATTERNS.some((p) => p.test(origin))) return true;
  for (const entry of (extra ?? "").split(",")) {
    if (entry.trim() === "*") return true;
    if (entry.trim() === origin) return true;
    const p = patternFromEntry(entry);
    if (p?.test(origin)) return true;
  }
  return false;
}

export function corsHeaders(origin: string | null, extra?: string): Record<string, string> {
  const h: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
  if (origin && originAllowed(origin, extra)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}

// ── Chave anônima do cliente ──────────────────────────────────────────────

/** HMAC-SHA256 (hex, 24 caracteres) — identifica o cliente sem guardar o IP. */
export async function anonymousKey(pepper: string, value: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(pepper || "trade-binance"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(value)));
  return [...sig.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ── Bloqueio progressivo de tentativas ────────────────────────────────────

/** Falhas contam dentro desta janela móvel; ficando 1 h sem errar, o contador zera. */
export const AUTH_FAIL_WINDOW_MS = 3_600_000;

/**
 * Quanto tempo bloquear depois de N senhas erradas seguidas. Escalonado e com TETO de 1 hora: quem erra a senha
 * algumas vezes espera pouco, quem tenta adivinhar espera cada vez mais — e ninguém fica preso para sempre.
 */
export function lockMsFor(fails: number): number {
  if (fails >= 20) return 3_600_000;
  if (fails >= 12) return 1_800_000;
  if (fails >= 8) return 300_000;
  if (fails >= 5) return 60_000;
  return 0;
}

export interface FailureResult {
  fails: number;
  /** Instante até quando o cliente está bloqueado (0 = livre). */
  lockedUntil: number;
  /** true se ESTA falha foi a que iniciou (ou renovou) o bloqueio — vira um registro de auditoria. */
  newlyLocked: boolean;
}

export interface AuthGuardStore {
  /** Até quando o cliente está bloqueado (0 = livre). */
  lockedUntil(key: string, now: number): Promise<number>;
  registerFailure(key: string, now: number): Promise<FailureResult>;
  /** Senha correta conferida na tela de destravar: zera o contador desse cliente. */
  clear(key: string): Promise<void>;
  deleteOlderThan(ts: number): Promise<void>;
}

export class InMemoryAuthGuard implements AuthGuardStore {
  private rows = new Map<string, { fails: number; lockedUntil: number; updatedAt: number }>();
  async lockedUntil(key: string, now: number) {
    const r = this.rows.get(key);
    return r && r.lockedUntil > now ? r.lockedUntil : 0;
  }
  async registerFailure(key: string, now: number): Promise<FailureResult> {
    const cur = this.rows.get(key);
    const fails = cur && now - cur.updatedAt <= AUTH_FAIL_WINDOW_MS ? cur.fails + 1 : 1;
    const ms = lockMsFor(fails);
    const lockedUntil = ms > 0 ? now + ms : 0;
    this.rows.set(key, { fails, lockedUntil, updatedAt: now });
    if (this.rows.size > 20_000) this.deleteOlderThanSync(now - AUTH_FAIL_WINDOW_MS);
    return { fails, lockedUntil, newlyLocked: ms > 0 && !(cur && cur.lockedUntil > now) };
  }
  async clear(key: string) {
    this.rows.delete(key);
  }
  async deleteOlderThan(ts: number) {
    this.deleteOlderThanSync(ts);
  }
  private deleteOlderThanSync(ts: number) {
    for (const [k, r] of this.rows) if (r.updatedAt < ts) this.rows.delete(k);
  }
}

// ── Auditoria ─────────────────────────────────────────────────────────────

export type AuditOutcome = "ok" | "negado" | "recusado";

export interface AuditEntry {
  ts: number;
  /** Quem agiu: "admin" (senha de administrador), "robo" (token do connector), "leitura", "anonimo". */
  actor: string;
  action: string;
  outcome: AuditOutcome;
  /** Chave anônima do cliente (HMAC do IP) — nunca o IP. */
  ipHash: string | null;
  detail: string | null;
}

export interface AuditRow extends AuditEntry {
  id: number;
}

export interface AuditStore {
  add(entry: AuditEntry): Promise<void>;
  recent(limit: number): Promise<AuditRow[]>;
  deleteOlderThan(ts: number): Promise<void>;
}

/** Texto curto e sem caracteres de controle (a trilha nunca guarda senha, token, corpo de requisição nem IP). */
export function cleanText(value: string | null | undefined, max = 300): string | null {
  if (value === null || value === undefined) return null;
  // eslint-disable-next-line no-control-regex
  const t = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return t ? t.slice(0, max) : null;
}

export class InMemoryAuditStore implements AuditStore {
  private rows: AuditRow[] = [];
  private seq = 0;
  async add(e: AuditEntry) {
    this.rows.push({ ...e, action: e.action.slice(0, 60), detail: cleanText(e.detail), id: ++this.seq });
    if (this.rows.length > 5_000) this.rows.splice(0, this.rows.length - 5_000);
  }
  async recent(limit: number) {
    return [...this.rows].reverse().slice(0, limit);
  }
  async deleteOlderThan(ts: number) {
    this.rows = this.rows.filter((r) => r.ts >= ts);
  }
}

// ── D1 ────────────────────────────────────────────────────────────────────

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS auth_failures (key TEXT PRIMARY KEY, fails INTEGER NOT NULL, locked_until INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, outcome TEXT NOT NULL, ip_hash TEXT, detail TEXT)",
  "CREATE INDEX IF NOT EXISTS idx_audit_log_ts ON audit_log (ts)",
];
const prepared = new WeakSet<object>();

async function ensureSchema(db: D1Database): Promise<void> {
  if (prepared.has(db)) return;
  for (const s of SCHEMA) await db.prepare(s).run();
  prepared.add(db);
}

export class D1AuthGuard implements AuthGuardStore {
  constructor(private readonly db: D1Database) {}

  async lockedUntil(key: string, now: number) {
    await ensureSchema(this.db);
    const row = await this.db.prepare("SELECT locked_until FROM auth_failures WHERE key = ?").bind(key).first<{ locked_until: number }>();
    return row && row.locked_until > now ? row.locked_until : 0;
  }

  async registerFailure(key: string, now: number): Promise<FailureResult> {
    await ensureSchema(this.db);
    const before = await this.db.prepare("SELECT locked_until FROM auth_failures WHERE key = ?").bind(key).first<{ locked_until: number }>();
    const row = await this.db
      .prepare(
        "INSERT INTO auth_failures (key, fails, locked_until, updated_at) VALUES (?, 1, 0, ?) " +
          "ON CONFLICT(key) DO UPDATE SET fails = CASE WHEN ? - updated_at > ? THEN 1 ELSE fails + 1 END, updated_at = ? " +
          "RETURNING fails"
      )
      .bind(key, now, now, AUTH_FAIL_WINDOW_MS, now)
      .first<{ fails: number }>();
    const fails = row?.fails ?? 1;
    const ms = lockMsFor(fails);
    const lockedUntil = ms > 0 ? now + ms : 0;
    if (ms > 0) await this.db.prepare("UPDATE auth_failures SET locked_until = ? WHERE key = ?").bind(lockedUntil, key).run();
    return { fails, lockedUntil, newlyLocked: ms > 0 && !(before && before.locked_until > now) };
  }

  async clear(key: string) {
    await ensureSchema(this.db);
    await this.db.prepare("DELETE FROM auth_failures WHERE key = ?").bind(key).run();
  }

  async deleteOlderThan(ts: number) {
    await ensureSchema(this.db);
    await this.db.prepare("DELETE FROM auth_failures WHERE updated_at < ? AND locked_until < ?").bind(ts, ts).run();
  }
}

export class D1AuditStore implements AuditStore {
  constructor(private readonly db: D1Database) {}

  async add(e: AuditEntry) {
    await ensureSchema(this.db);
    await this.db
      .prepare("INSERT INTO audit_log (ts, actor, action, outcome, ip_hash, detail) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(e.ts, e.actor.slice(0, 20), e.action.slice(0, 60), e.outcome, e.ipHash, cleanText(e.detail))
      .run();
  }

  async recent(limit: number) {
    await ensureSchema(this.db);
    const r = await this.db
      .prepare("SELECT id, ts, actor, action, outcome, ip_hash AS ipHash, detail FROM audit_log ORDER BY id DESC LIMIT ?")
      .bind(Math.max(1, Math.min(500, Math.round(limit))))
      .all<AuditRow>();
    return r.results ?? [];
  }

  async deleteOlderThan(ts: number) {
    await ensureSchema(this.db);
    await this.db.prepare("DELETE FROM audit_log WHERE ts < ?").bind(ts).run();
  }
}
