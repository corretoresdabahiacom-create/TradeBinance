import { useCallback, useEffect, useState } from "react";
import { apiRequest, errorText } from "./api";

/**
 * Painel DESTRAVADO por 30 minutos: a senha de administrador é conferida no Worker uma vez e fica SÓ na memória desta aba
 * (nunca em disco). Comprar/Vender e os botões de controle passam a funcionar com 1 clique. Depois de 30 min trava sozinho;
 * "Travar agora" trava na hora. Fechar a aba também trava.
 */
export const UNLOCK_MS = 30 * 60_000;

let session: { token: string; until: number } | null = null;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

function notify() {
  for (const l of listeners) l();
}

export function adminToken(now = Date.now()): string | null {
  if (session && now < session.until) return session.token;
  if (session) {
    session = null;
    notify();
  }
  return null;
}

export function lockAdmin(): void {
  session = null;
  if (timer) clearTimeout(timer);
  notify();
}

/** Destrava sem conferir (uso interno/testes). */
export function setAdminSession(token: string, ms = UNLOCK_MS, now = Date.now()): void {
  session = { token, until: now + ms };
  if (timer) clearTimeout(timer);
  timer = setTimeout(lockAdmin, ms);
  notify();
}

export async function unlockAdmin(password: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const token = password.trim();
  if (!token) return { ok: false, error: "Digite a senha de administrador." };
  try {
    await apiRequest("/api/admin/check", { method: "POST", token, body: {} });
    setAdminSession(token);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

/** Estado do destravamento, com contagem regressiva (atualiza a cada segundo). */
export function useAdminSession() {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    const tick = setInterval(l, 1_000);
    return () => {
      listeners.delete(l);
      clearInterval(tick);
    };
  }, []);
  const token = adminToken();
  const remainingMs = session && token ? Math.max(0, session.until - Date.now()) : 0;
  const unlock = useCallback((pwd: string) => unlockAdmin(pwd), []);
  return { token, remainingMs, unlock, lock: lockAdmin };
}

export const fmtRemaining = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
