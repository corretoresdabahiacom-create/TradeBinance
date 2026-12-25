import webpush from "web-push";
import { logger } from "../logger";

const PUSH_HOST_SUFFIXES = ["fcm.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"];
export function isKnownPushEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    const h = u.hostname.toLowerCase();
    return u.protocol === "https:" && !u.username && !u.password && (!u.port || u.port === "443") && PUSH_HOST_SUFFIXES.some((x) => h === x || h.endsWith(`.${x}`));
  } catch {
    return false;
  }
}
import type { BotEvent } from "../bot/events";
import { channelsOf, type NotifyConfig } from "./config";
import { absenceNotice, alertNotice, plainText, signalNotice, type Notice } from "./format";

export interface PushSub {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface NotifierDeps {
  fetchImpl?: typeof fetch;
  /** Só para testes: envia uma notificação push e devolve o status HTTP. */
  pushSender?: (sub: PushSub, payload: string) => Promise<number>;
  now?: () => number;
}

const REMIND_MS = 6 * 3_600_000;
const MAX_PER_HOUR = 40;
const FETCH_TIMEOUT_MS = 10_000;

/**
 * Avisos automáticos: Telegram, WhatsApp e notificação no celular/computador.
 *
 *  - SINAL NOVO (laranja): memória de padrões e estratégias validadas, só nos
 *    tempos gráficos escolhidos (padrão 15m), uma vez por candle.
 *  - ALERTA (vermelho): qualquer evento crítico, e — em CONTA REAL com o
 *    aplicativo fechado — cada abertura/fechamento/problema do robô, mais um
 *    aviso quando o aplicativo é fechado e um lembrete a cada 6 h.
 *
 * Falha de envio nunca derruba o robô: vira linha de log. Teto de 40 avisos
 * por hora para um defeito nunca virar enxurrada de mensagens.
 */
export class Notifier {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly seen = new Set<string>();
  private sentThisHour: number[] = [];
  private appSeenAt: number | null = null;
  private halt = "none";
  private presenceKnown = false;
  private absenceSentAt = 0;
  private subsCache: { at: number; subs: PushSub[] } | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  private readonly cfg: NotifyConfig;

  constructor(
    cfgIn: NotifyConfig,
    private readonly mode: "paper" | "testnet" | "live",
    private readonly worker: { workerUrl: string; token: string } | null,
    private readonly deps: NotifierDeps = {}
  ) {
    this.cfg = { ...cfgIn };
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? Date.now;
    if (this.cfg.push) {
      try {
        webpush.setVapidDetails(this.cfg.push.subject, this.cfg.push.publicKey, this.cfg.push.privateKey);
      } catch (err) {
        // Chaves VAPID erradas desligam só a notificação no celular; Telegram e WhatsApp seguem.
        logger.warn("Chaves VAPID inválidas — notificação no celular/PC DESLIGADA", { error: (err as Error).message });
        delete this.cfg.push;
      }
    }
  }

  get channels(): string[] {
    return channelsOf(this.cfg);
  }

  start(): void {
    if (this.timer || this.channels.length === 0) return;
    this.timer = setInterval(() => void this.tick(), 60_000);
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Chamado a cada evento do robô. Nunca lança erro. */
  handle(e: BotEvent): void {
    try {
      if (this.channels.length === 0) return;
      const notice = this.noticeFor(e);
      if (notice) void this.dispatch(notice);
    } catch (err) {
      logger.warn("Aviso não pôde ser preparado", { error: (err as Error).message });
    }
  }

  private noticeFor(e: BotEvent): Notice | null {
    if (e.type === "ai_read" && e.data?.robot === true && e.data.approved === true) {
      // As IAs aprovaram: é este o aviso de compra ou venda (o sinal das regras ficou esperando).
      const d = e.data as { entry: unknown; willTrade?: boolean };
      const n = signalNotice(e, d.entry as never, true, d.willTrade === true);
      return this.firstTime(n.tag) ? n : null;
    }
    if (e.data?.aiPending === true) return null;
    if (e.type === "pattern_signal" || e.type === "signal") {
      const d = e.data as { signal?: { interval?: string; direction?: string }; eligible?: boolean; validated?: boolean; willTrade?: boolean; ai?: boolean } | undefined;
      const sig = d?.signal;
      if (sig && d?.ai) {
        // Leitor de mercado: você ligou o botão para receber estes avisos, então os filtros do robô não se aplicam.
        const n = signalNotice(e, sig as never, false, false);
        return this.firstTime(n.tag) ? n : null;
      }
      if (!sig || !this.cfg.intervals.includes(sig.interval ?? "")) return null;
      const validated = e.type === "pattern_signal" ? d?.validated !== false : d?.eligible === true;
      if (!validated && !this.cfg.includeUnvalidated) return null;
      const auto = e.type === "pattern_signal" ? (d?.willTrade ?? false) : validated;
      const n = signalNotice(e, sig as never, validated, auto);
      return this.firstTime(n.tag) ? n : null;
    }
    const a = alertNotice(e);
    if (!a) return null;
    // Em conta real, os avisos de rotina só interessam a quem NÃO está com o app aberto; crítico sempre vai.
    if (a.level === "real" && !this.appAbsent()) return null;
    return this.firstTime(a.tag) ? a : null;
  }

  private firstTime(tag: string): boolean {
    if (this.seen.has(tag)) return false;
    this.seen.add(tag);
    if (this.seen.size > 500) this.seen.delete(this.seen.values().next().value as string);
    return true;
  }

  private appAbsent(): boolean {
    const t = this.now();
    // Sem saber da presença (Worker fora do ar), trata como ausente: avisar a mais é melhor que deixar de avisar.
    return this.appSeenAt === null || t - this.appSeenAt > this.cfg.absentAfterMs;
  }

  /** A cada minuto: lê a presença no Worker e avisa quando o app fica fechado com o robô em conta real. */
  async tick(): Promise<void> {
    await this.refreshPresence();
    if (this.mode !== "live") return;
    const t = this.now();
    if (!this.appAbsent()) {
      this.absenceSentAt = 0; // o app voltou: o próximo fechamento avisa de novo
      return;
    }
    if (!this.presenceKnown) return; // ainda sem resposta do Worker: não acusa ausência por engano
    if (this.absenceSentAt === 0 || t - this.absenceSentAt >= REMIND_MS) {
      const first = this.absenceSentAt === 0;
      this.absenceSentAt = t;
      await this.dispatch(absenceNotice(this.mode, this.halt, first, this.appSeenAt), true);
    }
  }

  private async refreshPresence(): Promise<void> {
    if (!this.worker) return;
    try {
      const r = await this.fetchImpl(`${this.worker.workerUrl}/api/bot/control`, {
        headers: { Authorization: `Bearer ${this.worker.token}` },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!r.ok) return;
      const b = (await r.json()) as { appSeenAt?: number | null; control?: { halt?: string } };
      this.appSeenAt = typeof b.appSeenAt === "number" ? b.appSeenAt : null;
      this.halt = b.control?.halt ?? "none";
      this.presenceKnown = true;
    } catch {
      /* mantém o último conhecimento */
    }
  }

  private allow(): boolean {
    const t = this.now();
    this.sentThisHour = this.sentThisHour.filter((x) => t - x < 3_600_000);
    if (this.sentThisHour.length >= MAX_PER_HOUR) {
      logger.warn("Teto de avisos por hora atingido — aviso descartado");
      return false;
    }
    this.sentThisHour.push(t);
    return true;
  }

  /** Envia a todos os canais configurados, cada um isolado dos outros. */
  async dispatch(n: Notice, force = false): Promise<Record<string, string>> {
    if (!force && !this.allow()) return {};
    if (force) this.sentThisHour.push(this.now());
    const jobs: Array<[string, Promise<void>]> = [];
    if (this.cfg.telegram) jobs.push(["Telegram", this.sendTelegram(n)]);
    if (this.cfg.whatsapp) jobs.push(["WhatsApp", this.sendWhatsApp(n)]);
    if (this.cfg.push) jobs.push(["Notificação no celular/PC", this.sendPush(n)]);
    const out: Record<string, string> = {};
    await Promise.all(
      jobs.map(async ([name, p]) => {
        try {
          await p;
          out[name] = "ok";
        } catch (err) {
          out[name] = (err as Error).message;
          logger.warn(`Aviso por ${name} falhou`, { error: (err as Error).message });
        }
      })
    );
    return out;
  }

  private async http(url: string, init: RequestInit, label: string): Promise<Response> {
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (r.ok) return r;
        const text = (await r.text().catch(() => "")).slice(0, 200);
        lastErr = new Error(`${label}: HTTP ${r.status} ${text}`.trim());
        if (r.status < 500 && r.status !== 429) break; // erro de configuração: repetir não adianta
      } catch (err) {
        lastErr = new Error(`${label}: ${(err as Error).message}`);
      }
      await new Promise((res) => setTimeout(res, attempt === 0 ? 1500 : 0));
    }
    throw lastErr ?? new Error(`${label}: falhou`);
  }

  private async sendTelegram(n: Notice): Promise<void> {
    const t = this.cfg.telegram!;
    await this.http(
      `https://api.telegram.org/bot${t.token}/sendMessage`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: t.chatId, text: plainText(n), disable_web_page_preview: true }) },
      "Telegram"
    );
  }

  private async sendWhatsApp(n: Notice): Promise<void> {
    const w = this.cfg.whatsapp!;
    if (w.provider === "callmebot") {
      const u = new URL("https://api.callmebot.com/whatsapp.php");
      u.searchParams.set("phone", w.phone);
      u.searchParams.set("text", plainText(n));
      u.searchParams.set("apikey", w.apiKey);
      await this.http(u.toString(), { method: "GET" }, "WhatsApp");
      return;
    }
    const message = w.template
      ? {
          type: "template",
          template: {
            name: w.template,
            language: { code: w.templateLang },
            // Modelos da Meta não aceitam quebra de linha nas variáveis.
            components: [{ type: "body", parameters: [{ type: "text", text: plainText(n).replace(/\s*\n+\s*/g, " | ").slice(0, 900) }] }],
          },
        }
      : { type: "text", text: { body: plainText(n) } };
    await this.http(
      `https://graph.facebook.com/v21.0/${w.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${w.token}` },
        body: JSON.stringify({ messaging_product: "whatsapp", to: w.to, ...message }),
      },
      "WhatsApp"
    );
  }

  private async subscriptions(): Promise<PushSub[]> {
    if (!this.worker) return [];
    const t = this.now();
    if (this.subsCache && t - this.subsCache.at < 60_000) return this.subsCache.subs;
    const r = await this.http(`${this.worker.workerUrl}/api/ingest/push-subscriptions`, { headers: { Authorization: `Bearer ${this.worker.token}` } }, "Inscrições");
    const subs = ((await r.json()) as { subscriptions?: PushSub[] }).subscriptions ?? [];
    this.subsCache = { at: t, subs };
    return subs;
  }

  private async sendPush(n: Notice): Promise<void> {
    // Defesa em profundidade: mesmo que o banco tenha um endereço estranho, só enviamos a provedores oficiais de push.
    const subs = (await this.subscriptions()).filter((s) => isKnownPushEndpoint(s.endpoint));
    if (subs.length === 0) return;
    const payload = JSON.stringify({ title: n.title, body: n.body, level: n.level, tag: n.tag, url: "/" });
    const send =
      this.deps.pushSender ??
      (async (s: PushSub, p: string) => {
        try {
          const r = await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, p, { TTL: 3600, urgency: "high" });
          return r.statusCode;
        } catch (err) {
          return (err as { statusCode?: number }).statusCode ?? 0;
        }
      });
    const gone: string[] = [];
    let ok = 0;
    for (const s of subs) {
      const status = await send(s, payload);
      if (status >= 200 && status < 300) ok++;
      else if (status === 404 || status === 410) gone.push(s.endpoint); // inscrição expirada
    }
    if (gone.length && this.worker) {
      this.subsCache = null;
      await this.fetchImpl(`${this.worker.workerUrl}/api/ingest/push-gone`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.worker.token}` },
        body: JSON.stringify({ endpoints: gone }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      }).catch(() => undefined);
    }
    if (ok === 0 && gone.length < subs.length) throw new Error("nenhum aparelho recebeu a notificação");
  }
}
