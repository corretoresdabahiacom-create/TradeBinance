import { apiRequest } from "./api";

/** Chave pública VAPID (base64url) → bytes, no formato que o navegador exige. */
export function urlBase64ToUint8Array(b64: string): Uint8Array {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export interface PushSupport {
  ok: boolean;
  /** Explicação em português quando não dá. */
  reason?: string;
}

export function pushSupport(): PushSupport {
  if (typeof window === "undefined") return { ok: false, reason: "Indisponível aqui." };
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
  if (ios && !standalone) return { ok: false, reason: "No iPhone/iPad, primeiro instale o app (Compartilhar → Adicionar à Tela de Início) e abra pelo ícone." };
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return { ok: false, reason: "Este navegador não suporta notificações. Use Chrome, Edge, Firefox ou o app instalado." };
  }
  if (!import.meta.env.PROD) return { ok: false, reason: "Notificações só funcionam no site publicado (não no modo de desenvolvimento)." };
  return { ok: true };
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  try {
    const reg = await navigator.serviceWorker.ready;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

/** Pede permissão, inscreve este aparelho e grava no Worker (exige a senha de administrador). */
export async function enablePush(adminToken: string): Promise<void> {
  const cfg = await apiRequest<{ publicKey: string | null }>("/api/push/config");
  if (!cfg.publicKey) throw new Error("Falta criar as chaves dos avisos (não é a sua senha). Passo a passo em Ajuda → Avisos.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Permissão negada. Libere as notificações deste site nas configurações do navegador.");
  const reg = await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(cfg.publicKey) as BufferSource }));
  await apiRequest("/api/push/subscribe", { method: "POST", token: adminToken, body: { subscription: sub.toJSON() } });
}

export async function disablePush(adminToken: string): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await apiRequest("/api/push/unsubscribe", { method: "POST", token: adminToken, body: { subscription: sub.toJSON() } });
  await sub.unsubscribe();
}

type BadgeNav = Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
export const setBadge = (on: boolean) => {
  const n = navigator as BadgeNav;
  try {
    void (on ? n.setAppBadge?.() : n.clearAppBadge?.())?.catch(() => undefined);
  } catch {
    /* sem suporte */
  }
};
