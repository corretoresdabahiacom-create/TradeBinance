/**
 * Cliente HTTP único do painel. Antes cada hook montava a URL e chamava
 * fetch por conta própria: sem tempo limite (uma requisição presa parava
 * a atualização e o preço velho continuava aparecendo como "ao vivo"),
 * sem respeitar o limite de requisições e com mensagens em inglês.
 */

const READ_TOKEN_KEY = "tradebinance.readToken";
export const REQUEST_TIMEOUT_MS = 10_000;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    /** Segundos sugeridos pelo Worker para tentar de novo (429). */
    readonly retryAfterSec: number | null = null
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Valida VITE_WORKER_URL uma vez. Aceita barra no final e caminho (ex.: https://x.com/worker). */
export function resolveWorkerBase(raw: string | undefined): { base: string | null; error: string | null } {
  const value = (raw ?? "").trim() || "http://localhost:8787";
  try {
    const u = new URL(value);
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("protocolo");
    return { base: `${u.origin}${u.pathname.replace(/\/+$/, "")}`, error: null };
  } catch {
    return {
      base: null,
      error: `VITE_WORKER_URL inválida ("${value}"). Use o endereço completo do Worker, ex.: https://trade-binance-worker.seunome.workers.dev`,
    };
  }
}

const resolved = resolveWorkerBase(import.meta.env.VITE_WORKER_URL);
export const WORKER_BASE = resolved.base;
export const WORKER_URL_ERROR = resolved.error;

export function buildUrl(path: string, params: Record<string, string | number | undefined> = {}): string {
  if (!WORKER_BASE) throw new ApiError(WORKER_URL_ERROR ?? "Endereço do Worker não configurado.", null);
  const url = new URL(`${WORKER_BASE}${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
  return url.toString();
}

// ── Senha de leitura (opcional; só se o Worker tiver READ_TOKEN) ──────────

/**
 * A senha de leitura fica só na sessão da aba (sessionStorage): fechar o navegador apaga. Antes ia para o localStorage,
 * que persiste em disco e é legível por qualquer script da página — a cópia antiga é apagada aqui.
 */
export function getReadToken(): string {
  try {
    localStorage.removeItem(READ_TOKEN_KEY);
  } catch {
    /* sem armazenamento */
  }
  try {
    return sessionStorage.getItem(READ_TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setReadToken(token: string): void {
  try {
    localStorage.removeItem(READ_TOKEN_KEY);
    if (token) sessionStorage.setItem(READ_TOKEN_KEY, token);
    else sessionStorage.removeItem(READ_TOKEN_KEY);
  } catch {
    /* navegador sem armazenamento: vale só nesta sessão */
  }
}

/** "Infinity" (texto) vira Infinity de novo — o Worker manda assim porque JSON não tem infinito. */
function reviver(_key: string, value: unknown) {
  if (value === "Infinity") return Infinity;
  if (value === "-Infinity") return -Infinity;
  return value;
}

function friendly(err: unknown): string {
  if (err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return "O Worker demorou demais para responder.";
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/failed to fetch|networkerror|load failed/i.test(msg)) return "Sem conexão com o Worker (verifique a internet e o endereço VITE_WORKER_URL).";
  return msg;
}

export async function apiRequest<T>(
  path: string,
  opts: { method?: string; params?: Record<string, string | number | undefined>; body?: unknown; token?: string; signal?: AbortSignal } = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  const token = opts.token ?? getReadToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = opts.signal ? anySignal([opts.signal, timeout]) : timeout;

  let resp: Response;
  try {
    resp = await fetch(buildUrl(path, opts.params), {
      method: opts.method ?? "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal,
    });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(friendly(err), null);
  }
  const text = await resp.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text, reviver) : null;
  } catch {
    // Resposta não-JSON (ex.: página de erro do provedor): nunca tratar como sucesso.
    throw new ApiError(resp.ok ? "O Worker respondeu algo que não é JSON." : `HTTP ${resp.status}`, resp.status);
  }
  if (!resp.ok) {
    const b = body as { error?: string; errors?: string[] } | null;
    const retry = Number(resp.headers.get("Retry-After"));
    const msg =
      resp.status === 429
        ? "Muitas requisições — o painel vai esperar e tentar de novo."
        : resp.status === 401 && /leitura/i.test(b?.error ?? "")
          ? "Este painel exige a senha de leitura (veja Ajuda → Senhas)."
          : (b?.errors?.join(" ") || b?.error) ?? `HTTP ${resp.status}`;
    throw new ApiError(msg, resp.status, Number.isFinite(retry) && retry > 0 ? retry : null);
  }
  if (body === null) throw new ApiError("Resposta vazia do Worker.", resp.status);
  return body as T;
}

function anySignal(signals: AbortSignal[]): AbortSignal {
  const ctrl = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      ctrl.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => ctrl.abort(s.reason), { once: true });
  }
  return ctrl.signal;
}

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
