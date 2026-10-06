import type { PaperAccountState } from "../bot/paper-account";

/** Rota falsa da conta demo do Worker (em memória) para os testes do robô. */
export function paperRoute(store: { account: PaperAccountState | null } = { account: null }) {
  return async (url: URL, init?: RequestInit): Promise<Response | null> => {
    if (url.pathname !== "/api/ingest/paper-account") return null;
    if (init?.method === "POST") {
      store.account = (JSON.parse(String(init.body)) as { account: PaperAccountState }).account;
      return new Response(JSON.stringify({ ok: true }));
    }
    return new Response(JSON.stringify({ account: store.account }));
  };
}
