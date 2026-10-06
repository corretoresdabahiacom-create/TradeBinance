type Env = Record<string, string | undefined>;

export type WhatsAppConfig =
  | { provider: "callmebot"; phone: string; apiKey: string }
  | { provider: "cloud"; token: string; phoneNumberId: string; to: string; template?: string; templateLang: string };

export interface NotifyConfig {
  telegram?: { token: string; chatId: string };
  whatsapp?: WhatsAppConfig;
  push?: { publicKey: string; privateKey: string; subject: string };
  /** Tempos gráficos que geram aviso de sinal (padrão: só 15m). */
  intervals: string[];
  /** Também avisa sinais que NÃO passaram na validação (marcados como "não validado"). */
  includeUnvalidated: boolean;
  /** Sem o painel aberto por tanto tempo, o app conta como "fechado". */
  absentAfterMs: number;
}

const val = (env: Env, k: string) => env[k]?.trim() || undefined;

function digits(raw: string): string {
  return raw.replace(/[^\d]/g, "");
}

/**
 * Lê as variáveis de aviso. Canal sem variáveis = canal desligado. Variáveis
 * pela metade (ex.: token sem chat) são ERRO: avisar "ligado" e nunca enviar
 * seria pior do que recusar com a mensagem certa.
 */
export function loadNotifyConfig(env: Env = process.env): NotifyConfig {
  const cfg: NotifyConfig = {
    intervals: (val(env, "NOTIFY_INTERVALS") ?? "15m").split(",").map((s) => s.trim()).filter(Boolean),
    includeUnvalidated: ["1", "true", "sim", "yes", "on"].includes((val(env, "NOTIFY_UNVALIDATED") ?? "").toLowerCase()),
    absentAfterMs: Math.max(1, Number(val(env, "NOTIFY_APP_ABSENT_MINUTES") ?? "5")) * 60_000,
  };
  if (!Number.isFinite(cfg.absentAfterMs)) throw new Error("NOTIFY_APP_ABSENT_MINUTES precisa ser um número.");

  const tgToken = val(env, "TELEGRAM_BOT_TOKEN");
  const tgChat = val(env, "TELEGRAM_CHAT_ID");
  if (tgToken || tgChat) {
    if (!tgToken || !tgChat) throw new Error("Telegram: defina TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID juntos.");
    cfg.telegram = { token: tgToken, chatId: tgChat };
  }

  const wa = (val(env, "WHATSAPP_PROVIDER") ?? "").toLowerCase();
  if (wa === "callmebot") {
    const phone = val(env, "WHATSAPP_PHONE");
    const apiKey = val(env, "WHATSAPP_APIKEY");
    if (!phone || !apiKey) throw new Error("WhatsApp (callmebot): defina WHATSAPP_PHONE (com DDI, ex.: 5571999999999) e WHATSAPP_APIKEY.");
    cfg.whatsapp = { provider: "callmebot", phone: digits(phone), apiKey };
  } else if (wa === "cloud") {
    const token = val(env, "WHATSAPP_CLOUD_TOKEN");
    const phoneNumberId = val(env, "WHATSAPP_PHONE_NUMBER_ID");
    const to = val(env, "WHATSAPP_TO");
    if (!token || !phoneNumberId || !to) throw new Error("WhatsApp (cloud): defina WHATSAPP_CLOUD_TOKEN, WHATSAPP_PHONE_NUMBER_ID e WHATSAPP_TO.");
    cfg.whatsapp = { provider: "cloud", token, phoneNumberId, to: digits(to), template: val(env, "WHATSAPP_TEMPLATE"), templateLang: val(env, "WHATSAPP_TEMPLATE_LANG") ?? "pt_BR" };
  } else if (wa) {
    throw new Error(`WHATSAPP_PROVIDER inválido: "${wa}". Use callmebot ou cloud.`);
  } else if (val(env, "WHATSAPP_PHONE") || val(env, "WHATSAPP_TO")) {
    throw new Error("WhatsApp: defina também WHATSAPP_PROVIDER (callmebot ou cloud).");
  }

  const pub = val(env, "VAPID_PUBLIC_KEY");
  const priv = val(env, "VAPID_PRIVATE_KEY");
  if (pub || priv) {
    if (!pub || !priv) throw new Error("Notificação no celular: defina VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY juntas.");
    cfg.push = { publicKey: pub, privateKey: priv, subject: val(env, "VAPID_SUBJECT") ?? "mailto:admin@example.com" };
  }
  return cfg;
}

export function channelsOf(cfg: NotifyConfig): string[] {
  return [cfg.telegram && "Telegram", cfg.whatsapp && "WhatsApp", cfg.push && "Notificação no celular/PC"].filter(Boolean) as string[];
}
