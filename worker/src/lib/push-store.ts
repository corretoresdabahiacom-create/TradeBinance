/**
 * Presença do aplicativo (quando alguém olhou o painel pela última vez) e
 * inscrições de notificação no celular/computador (Web Push).
 *
 * As tabelas são criadas sozinhas se faltarem. Gravações: 1 por minuto com o
 * painel aberto (presença) + 1 por aparelho inscrito — bem abaixo da cota grátis.
 */

export interface PushSubscriptionRecord {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Só provedores oficiais de notificação (Chrome/Edge/Brave/Samsung, Firefox, Safari, Windows). O robô envia o aviso para
 * este endereço; sem a lista, quem tivesse a senha poderia mandá-lo a qualquer site (SSRF).
 */
const PUSH_HOST_SUFFIXES = ["fcm.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"];

export function isKnownPushHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return PUSH_HOST_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`));
}

export type SubResult = { ok: true; sub: PushSubscriptionRecord } | { ok: false; error: string };

export function validateSubscription(input: unknown): SubResult {
  if (typeof input !== "object" || input === null) return { ok: false, error: "Inscrição inválida." };
  const o = input as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const { endpoint } = o;
  if (typeof endpoint !== "string" || endpoint.length > 1000) return { ok: false, error: "Endereço da inscrição inválido." };
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return { ok: false, error: "Endereço da inscrição inválido." };
  }
  if (u.protocol !== "https:") return { ok: false, error: "A inscrição precisa ser https." };
  if (u.username || u.password || (u.port && u.port !== "443") || !isKnownPushHost(u.hostname)) {
    return { ok: false, error: "Provedor de notificação não reconhecido." };
  }
  const p256dh = o.keys?.p256dh;
  const auth = o.keys?.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string" || p256dh.length > 200 || auth.length > 100 || !p256dh || !auth) {
    return { ok: false, error: "Chaves da inscrição ausentes." };
  }
  return { ok: true, sub: { endpoint, p256dh, auth } };
}

export interface PushStore {
  touchPresence(nowMs: number): Promise<void>;
  presence(): Promise<number | null>;
  addSubscription(sub: PushSubscriptionRecord, nowMs: number): Promise<void>;
  removeSubscriptions(endpoints: string[]): Promise<void>;
  listSubscriptions(): Promise<PushSubscriptionRecord[]>;
}

const SQL = [
  "CREATE TABLE IF NOT EXISTS app_presence (id INTEGER PRIMARY KEY CHECK (id = 1), seen_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL)",
];
const MAX_SUBSCRIPTIONS = 20;

export class D1PushStore implements PushStore {
  private ready = false;
  constructor(private readonly db: D1Database) {}

  private async ensure(): Promise<void> {
    if (this.ready) return;
    for (const s of SQL) await this.db.prepare(s).run();
    this.ready = true;
  }

  async touchPresence(nowMs: number) {
    await this.ensure();
    await this.db
      .prepare("INSERT INTO app_presence (id, seen_at) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET seen_at = excluded.seen_at")
      .bind(nowMs)
      .run();
  }

  async presence() {
    await this.ensure();
    const row = await this.db.prepare("SELECT seen_at FROM app_presence WHERE id = 1").first<{ seen_at: number }>();
    return row?.seen_at ?? null;
  }

  async addSubscription(sub: PushSubscriptionRecord, nowMs: number) {
    await this.ensure();
    await this.db
      .prepare(
        "INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES (?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth"
      )
      .bind(sub.endpoint, sub.p256dh, sub.auth, nowMs)
      .run();
    // Teto: mantém só as mais recentes (evita encher o banco com inscrições velhas).
    await this.db
      .prepare(
        "DELETE FROM push_subscriptions WHERE endpoint NOT IN (SELECT endpoint FROM push_subscriptions ORDER BY created_at DESC LIMIT ?)"
      )
      .bind(MAX_SUBSCRIPTIONS)
      .run();
  }

  async removeSubscriptions(endpoints: string[]) {
    if (endpoints.length === 0) return;
    await this.ensure();
    await this.db.batch(endpoints.slice(0, 50).map((e) => this.db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(e)));
  }

  async listSubscriptions() {
    await this.ensure();
    const r = await this.db.prepare("SELECT endpoint, p256dh, auth FROM push_subscriptions ORDER BY created_at DESC").all<PushSubscriptionRecord>();
    return r.results ?? [];
  }
}

export class InMemoryPushStore implements PushStore {
  private seen: number | null = null;
  private subs = new Map<string, PushSubscriptionRecord>();
  async touchPresence(nowMs: number) {
    this.seen = nowMs;
  }
  async presence() {
    return this.seen;
  }
  async addSubscription(sub: PushSubscriptionRecord) {
    this.subs.set(sub.endpoint, sub);
    for (const k of [...this.subs.keys()].slice(0, Math.max(0, this.subs.size - MAX_SUBSCRIPTIONS))) this.subs.delete(k);
  }
  async removeSubscriptions(endpoints: string[]) {
    for (const e of endpoints) this.subs.delete(e);
  }
  async listSubscriptions() {
    return [...this.subs.values()];
  }
}
