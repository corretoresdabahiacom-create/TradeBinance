import { describe, expect, it } from "vitest";
import webpush from "web-push";
import type { BotEvent } from "../bot/events";
import { loadNotifyConfig } from "../notify/config";
import { Notifier } from "../notify/notifier";

const vapid = webpush.generateVAPIDKeys();
const sleep = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function harness(env: Record<string, string>, mode: "paper" | "testnet" | "live", state: { appSeenAt: number | null; halt?: string } = { appSeenAt: null }) {
  const sent: Array<{ url: string; body: string }> = [];
  const pushes: string[] = [];
  const gone: string[] = [];
  let pushStatus = 201;
  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/bot/control")) return new Response(JSON.stringify({ control: { halt: state.halt ?? "none", disconnect: false }, appSeenAt: state.appSeenAt }));
    if (url.includes("/api/ingest/push-subscriptions")) return new Response(JSON.stringify({ subscriptions: [{ endpoint: "https://fcm.googleapis.com/fcm/send/1", p256dh: "p", auth: "a" }] }));
    if (url.includes("/api/ingest/push-gone")) {
      gone.push(...(JSON.parse(String(init?.body)) as { endpoints: string[] }).endpoints);
      return new Response("{}");
    }
    sent.push({ url, body: String(init?.body ?? "") });
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  const notifier = new Notifier(
    loadNotifyConfig({ TELEGRAM_BOT_TOKEN: "T", TELEGRAM_CHAT_ID: "42", WHATSAPP_PROVIDER: "callmebot", WHATSAPP_PHONE: "+55 71 99999-0000", WHATSAPP_APIKEY: "K", VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, ...env }),
    mode,
    { workerUrl: "https://w.test", token: "ing" },
    {
      fetchImpl,
      pushSender: async (_s, payload) => {
        pushes.push(payload);
        return pushStatus;
      },
    }
  );
  return { notifier, sent, pushes, gone, setPushStatus: (n: number) => (pushStatus = n) };
}

const ev = (type: string, over: Partial<BotEvent> = {}): BotEvent => ({ ts: Date.now(), mode: "paper", symbol: "BTCUSDT", type: type as BotEvent["type"], severity: "info", message: type, ...over });
const patternSignal = (interval: string, over: Record<string, unknown> = {}) =>
  ev("pattern_signal", {
    data: {
      validated: true,
      willTrade: false,
      signal: { strategyName: "Memória de padrões · Martelo", direction: "LONG", symbol: "BTCUSDT", interval, entryReference: 66500, stopLoss: 64831.25, takeProfit: 69837.5, rewardRisk: 2, candleCloseTime: 1000, metrics: { winRatePct: 72, samples: 45 } },
      ...over,
    },
  });

describe("avisos de sinal (laranja)", () => {
  it("sinal de 15m vai para Telegram, WhatsApp e celular, uma vez só", async () => {
    const h = harness({}, "paper");
    h.notifier.handle(patternSignal("15m"));
    h.notifier.handle(patternSignal("15m")); // repetido: ignorado
    await sleep();
    const tg = h.sent.find((s) => s.url.includes("api.telegram.org"))!;
    expect(JSON.parse(tg.body)).toMatchObject({ chat_id: "42" });
    expect(tg.body).toContain("🟠 SINAL DE COMPRA");
    expect(tg.body).toContain("66.500,00");
    expect(tg.body).toContain("Stop: 64.831,25");
    expect(tg.body).toContain("só simulada");
    const wa = h.sent.find((s) => s.url.includes("callmebot"))!;
    expect(wa.url).toContain("phone=5571999990000");
    expect(wa.url).toContain("apikey=K");
    expect(h.pushes).toHaveLength(1);
    expect(JSON.parse(h.pushes[0]).level).toBe("signal");
    expect(h.sent.filter((s) => s.url.includes("api.telegram.org"))).toHaveLength(1);
  });
  it("com IA, o aviso só sai depois da aprovação; em estudo ou recusado, silêncio", async () => {
    const h = harness({}, "paper");
    const signal = (patternSignal("15m").data as { signal: object }).signal;
    h.notifier.handle(ev("signal", { data: { signal, eligible: true, aiPending: true } }));
    h.notifier.handle(ev("ai_read", { data: { robot: true, approved: false, entry: signal } }));
    await sleep();
    expect(h.sent).toHaveLength(0);
    h.notifier.handle(ev("ai_read", { data: { robot: true, approved: true, entry: signal, willTrade: false } }));
    await sleep();
    expect(h.sent.find((s) => s.url.includes("api.telegram.org"))!.body).toContain("SINAL DE COMPRA");
  });
  it("ignora outros tempos gráficos e sinais não validados; liga com as opções", async () => {
    const h = harness({}, "paper");
    h.notifier.handle(patternSignal("1h"));
    h.notifier.handle(patternSignal("15m", { validated: false }));
    await sleep();
    expect(h.sent).toHaveLength(0);
    const h2 = harness({ NOTIFY_INTERVALS: "15m,1h", NOTIFY_UNVALIDATED: "true" }, "paper");
    h2.notifier.handle(patternSignal("1h"));
    h2.notifier.handle(patternSignal("15m", { validated: false }));
    await sleep();
    expect(h2.sent.filter((s) => s.url.includes("api.telegram.org"))).toHaveLength(2);
  });
  it("estratégia: só avisa a elegível", async () => {
    const h = harness({}, "paper");
    const sig = (patternSignal("15m").data as { signal: object }).signal;
    h.notifier.handle(ev("signal", { data: { signal: sig, eligible: false } }));
    await sleep();
    expect(h.sent).toHaveLength(0);
    h.notifier.handle(ev("signal", { data: { signal: sig, eligible: true } }));
    await sleep();
    expect(h.sent.length).toBeGreaterThan(0);
  });
  it("falha de um canal não impede os outros", async () => {
    const h = harness({}, "paper");
    const r = await h.notifier.dispatch({ level: "signal", title: "t", body: "b", tag: "x" }, true);
    expect(Object.keys(r).sort()).toEqual(["Notificação no celular/PC", "Telegram", "WhatsApp"]);
  });
});

describe("conta real com o aplicativo fechado (vermelho)", () => {
  it("app ausente: abertura de posição avisa em vermelho; app aberto: silêncio, mas crítico sempre avisa", async () => {
    const t = Date.now();
    const absent = harness({}, "live", { appSeenAt: t - 60 * 60_000 });
    await absent.notifier.tick();
    absent.sent.length = 0;
    absent.pushes.length = 0;
    absent.notifier.handle(ev("position_opened", { mode: "live", message: "LONG aberto com stop na exchange." }));
    await sleep();
    expect(absent.sent.find((s) => s.url.includes("api.telegram.org"))!.body).toContain("🔴");
    expect(JSON.parse(absent.pushes[0]).level).toBe("real");

    const present = harness({}, "live", { appSeenAt: t });
    await present.notifier.tick();
    present.sent.length = 0;
    present.notifier.handle(ev("position_opened", { mode: "live" }));
    await sleep();
    expect(present.sent).toHaveLength(0);
    present.notifier.handle(ev("protection_failed", { mode: "live", severity: "critical", message: "Stop não confirmado" }));
    await sleep();
    expect(present.sent.find((s) => s.url.includes("api.telegram.org"))!.body).toContain("ALERTA CRÍTICO");
  });
  it("avisa uma vez quando o app é fechado, e de novo só depois de ele voltar", async () => {
    const state: { appSeenAt: number | null } = { appSeenAt: Date.now() - 30 * 60_000 };
    const h = harness({}, "live", state);
    await h.notifier.tick();
    await sleep();
    const tgCount = () => h.sent.filter((s) => s.url.includes("api.telegram.org")).length;
    expect(tgCount()).toBe(1);
    expect(h.sent.find((s) => s.url.includes("api.telegram.org"))!.body).toContain("segue em CONTA REAL");
    await h.notifier.tick();
    await sleep();
    expect(tgCount()).toBe(1); // sem repetir
    state.appSeenAt = Date.now(); // voltou
    await h.notifier.tick();
    state.appSeenAt = Date.now() - 30 * 60_000; // fechou de novo
    await h.notifier.tick();
    await sleep();
    expect(tgCount()).toBe(2);
  });
  it("em papel nunca acusa ausência", async () => {
    const h = harness({}, "paper", { appSeenAt: null });
    await h.notifier.tick();
    await sleep();
    expect(h.sent).toHaveLength(0);
  });
});

describe("push e configuração", () => {
  it("inscrição expirada (410) é removida no Worker", async () => {
    const h = harness({}, "paper");
    h.setPushStatus(410);
    await h.notifier.dispatch({ level: "signal", title: "t", body: "b", tag: "y" }, true);
    expect(h.gone).toEqual(["https://fcm.googleapis.com/fcm/send/1"]);
  });
  it("chaves VAPID erradas desligam só o celular, não o Telegram", () => {
    const n = new Notifier(loadNotifyConfig({ TELEGRAM_BOT_TOKEN: "T", TELEGRAM_CHAT_ID: "1", VAPID_PUBLIC_KEY: "ruim", VAPID_PRIVATE_KEY: "ruim" }), "paper", null);
    expect(n.channels).toEqual(["Telegram"]);
  });
  it("configuração pela metade é recusada com a causa; vazia = nenhum canal", () => {
    expect(() => loadNotifyConfig({ TELEGRAM_BOT_TOKEN: "x" })).toThrow(/TELEGRAM_CHAT_ID/);
    expect(() => loadNotifyConfig({ WHATSAPP_PROVIDER: "zap" })).toThrow(/callmebot ou cloud/);
    expect(() => loadNotifyConfig({ WHATSAPP_PHONE: "5571" })).toThrow(/WHATSAPP_PROVIDER/);
    expect(() => loadNotifyConfig({ VAPID_PUBLIC_KEY: "a" })).toThrow(/VAPID/);
    const c = loadNotifyConfig({});
    expect(c.telegram || c.whatsapp || c.push).toBeUndefined();
    expect(c.intervals).toEqual(["15m"]);
  });
});
