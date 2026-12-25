import { useEffect, useRef, useState } from "react";
import { apiRequest } from "../lib/api";
import { applyLiveCandle, applyTrade, BINANCE_REST, bookStreamUrl, klinesToCandles, marketStreamUrls, parseStreamMessage } from "../lib/binance-live";
import { INTERVAL_MS, type ChartCandle } from "../lib/chart-overlays";
import type { BookTop } from "../lib/binance-live";
import { setLivePrice } from "../lib/live-price";

/**
 * Velas do gráfico — SEMPRE dados oficiais da Binance Futures, o mais rápido que a Binance entrega:
 *
 *  1. WebSocket (fstream.binance.com), formato combinado: kline (vela oficial) + aggTrade (CADA negócio, no instante em que
 *     acontece). O preço/vela se move a cada negócio; a tela redesenha a cada quadro (~16 ms, o limite do monitor).
 *     Reconexão imediata (0 → 0,5 → 1 → 2 → 5 s, alternando endereços), vigia de silêncio (5 s sem mensagem = reconecta),
 *     reconecta ao voltar a rede/aba e NÃO fecha com a aba escondida.
 *  2. Sem WebSocket: REST da Binance em sequência contínua — cada pedido sai assim que o anterior responde, com no mínimo
 *     250 ms entre eles (≈4 por segundo, ~10% do limite de uso da Binance). Mais rápido que isso a Binance bloqueia o IP
 *     (HTTP 429/418). Se o navegador não alcança a Binance, o REST vai pela ponte do Worker a cada 5 s (cota do plano grátis).
 *  3. Sem resposta por nenhum caminho: nada no gráfico, aviso "Binance sem resposta" e nova tentativa a cada 10 s.
 */
export type LiveSource = "ws" | "poll" | "loading" | "error";
export type RestPath = "direct" | "worker";

const MIN_DIRECT_GAP_MS = 250;
const WORKER_GAP_MS = 5_000;
const SILENCE_MS = 5_000;
const RETRY_ERROR_MS = 10_000;
const WS_BACKOFF = [0, 500, 1_000, 2_000, 5_000];

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface LiveStats {
  /** Mensagens recebidas no último segundo (negócios + velas). */
  perSecond: number;
  /** Diferença entre o relógio deste aparelho e a hora do evento na Binance (ms). Aproximada. */
  delayMs: number | null;
}

export function useLiveCandles(symbol: string, interval: "5m" | "15m" | "1h") {
  const limit = interval === "1h" ? 72 : interval === "5m" ? 144 : 96;
  const intervalMs = INTERVAL_MS[interval];
  const [candles, setCandles] = useState<ChartCandle[] | null>(null);
  const [source, setSource] = useState<LiveSource>("loading");
  const [restPath, setRestPath] = useState<RestPath>("direct");
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<LiveStats>({ perSecond: 0, delayMs: null });
  const [retry, setRetry] = useState(0);
  const [book, setBook] = useState<BookTop | null>(null);
  const pathRef = useRef<RestPath>("direct");

  useEffect(() => {
    const urls = marketStreamUrls(symbol, interval);
    let stopped = false;
    let list: ChartCandle[] = [];
    let ws: WebSocket | null = null;
    /** Só vira true com vela ou negócio recebido: conexão aberta e muda não conta como "ao vivo". */
    let live = false;
    let wsTry = 0;
    let bookWs: WebSocket | null = null;
    let bookTimer: ReturnType<typeof setTimeout> | undefined;
    let wsTimer: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let pollStarter: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    let backoffUntil = 0;
    let raf = 0;
    let dirty = false;
    let bookDirty = false;
    /** Atraso medido NA CHEGADA da última mensagem (chegada aqui − hora do evento na Binance). */
    let lastDelay: number | null = null;
    /** Relógio da Binance − relógio local (ms). */
    let clockOffset = 0;
    let count = 0;
    let bookNow: BookTop | null = null;
    const ctrl = new AbortController();
    setCandles(null);
    setBook(null);
    setSource("loading");
    setError(null);

    // ── desenho: no máximo uma vez por quadro, com tudo o que chegou desde o anterior ──
    const flush = () => {
      raf = 0;
      if (stopped) return;
      if (bookDirty) {
        bookDirty = false;
        setBook(bookNow);
      }
      if (!dirty) return; // só o livro mudou: não renova a hora do último preço
      dirty = false;
      setCandles(list);
      setUpdatedAt(Date.now());
      const last = list[list.length - 1];
      if (last) setLivePrice(symbol, last.c);
    };
    const schedule = (what: "candles" | "book" = "candles") => {
      if (what === "book") bookDirty = true;
      else dirty = true;
      if (!raf) raf = requestAnimationFrame(flush);
    };
    const statsTimer = setInterval(() => {
      setStats({ perSecond: count, delayMs: lastDelay !== null && lastDelay > -60_000 && lastDelay < 60_000 ? lastDelay : null });
      count = 0;
    }, 1_000);

    // ── REST ──
    const restDirect = async (n: number): Promise<unknown> => {
      const r = await fetch(`${BINANCE_REST}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${n}`, { signal: ctrl.signal, cache: "no-store" });
      if (r.status === 429 || r.status === 418) {
        const wait = Number(r.headers.get("Retry-After")) || 60;
        backoffUntil = Date.now() + wait * 1_000; // obedece a Binance: nunca arrisca bloqueio do IP
        throw new Error(`a Binance pediu pausa de ${wait}s (HTTP ${r.status})`);
      }
      if (!r.ok) throw new Error(`Binance HTTP ${r.status}`);
      return r.json();
    };
    const rest = async (n: number): Promise<{ rows: ChartCandle[]; path: RestPath }> => {
      const order: RestPath[] = pathRef.current === "worker" ? ["worker", "direct"] : ["direct", "worker"];
      let last: unknown = new Error("sem resposta");
      for (const path of order) {
        if (path === "direct" && Date.now() < backoffUntil) continue;
        try {
          const raw = path === "direct" ? await restDirect(n) : await apiRequest<unknown>(`/api/binance/${symbol}/klines`, { signal: ctrl.signal, params: { interval, limit: n } });
          const rows = klinesToCandles(raw, Date.now());
          if (rows.length === 0) throw new Error("a Binance não devolveu velas");
          pathRef.current = path;
          setRestPath(path);
          return { rows, path };
        } catch (err) {
          if (ctrl.signal.aborted) throw err;
          last = err;
        }
      }
      throw last instanceof Error ? last : new Error(String(last));
    };

    const pollLoop = async () => {
      if (polling || stopped) return;
      polling = true;
      setSource((cur) => (cur === "ws" ? cur : "poll"));
      while (polling && !stopped) {
        const started = Date.now();
        try {
          const { rows, path } = await rest(2);
          if (!polling || stopped) break;
          list = rows.reduce((acc, c) => applyLiveCandle(acc, c, limit), list);
          lastDelay = null; // REST não traz hora do evento: o atraso exibido é só o do WebSocket
          count++;
          setError(null);
          schedule();
          const gap = path === "direct" ? MIN_DIRECT_GAP_MS : WORKER_GAP_MS;
          await sleep(Math.max(0, gap - (Date.now() - started)));
        } catch (err) {
          if (stopped) break;
          setError((err as Error).message);
          await sleep(Math.max(1_000, backoffUntil - Date.now()));
        }
      }
      polling = false;
    };

    // ── WebSocket ──
    const armWatchdog = () => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(() => ws?.close(), SILENCE_MS); // conexão "muda": derruba e reconecta
    };
    const fail = () => {
      if (stopped) return;
      if (watchdog) clearTimeout(watchdog);
      wsTry++;
      if (list.length > 0) void pollLoop(); // enquanto o WebSocket volta, o REST mantém o gráfico real
      if (wsTimer) clearTimeout(wsTimer);
      wsTimer = setTimeout(connect, WS_BACKOFF[Math.min(wsTry - 1, WS_BACKOFF.length - 1)]);
    };
    const connect = () => {
      if (stopped) return;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
      let sock: WebSocket;
      try {
        sock = new WebSocket(urls[wsTry % urls.length]);
      } catch {
        fail();
        return;
      }
      ws = sock;
      sock.onopen = armWatchdog;
      sock.onmessage = (ev) => {
        const e = parseStreamMessage(String(ev.data));
        if (!e || e.kind === "book") return;
        if (!live) {
          live = true;
          wsTry = 0;
          polling = false; // tempo real de volta: para o REST
          setSource("ws");
          setError(null);
        }
        armWatchdog();
        count++;
        if (e.eventTime) lastDelay = Date.now() + clockOffset - e.eventTime;
        list = e.kind === "kline" ? applyLiveCandle(list, e.candle, limit) : applyTrade(list, e.trade, intervalMs, limit);
        schedule();
      };
      sock.onclose = () => {
        if (stopped || ws !== sock) return;
        ws = null;
        live = false;
        setSource((cur) => (cur === "ws" ? (list.length ? "poll" : "loading") : cur));
        fail();
      };
      sock.onerror = () => sock.close();
    };
    const connectBook = () => {
      if (stopped) return;
      const sock = new WebSocket(bookStreamUrl(symbol));
      bookWs = sock;
      sock.onmessage = (ev) => {
        const e = parseStreamMessage(String(ev.data));
        if (e?.kind !== "book") return;
        bookNow = e.book;
        schedule("book");
      };
      sock.onclose = () => {
        if (stopped) return;
        setBook(null); // sem livro, some da tela em vez de ficar parado
        bookTimer = setTimeout(connectBook, 5_000);
      };
    };
    const reconnectNow = () => {
      if (stopped || (ws && ws.readyState === WebSocket.OPEN)) return;
      wsTry = 0;
      if (wsTimer) clearTimeout(wsTimer);
      connect();
    };
    window.addEventListener("online", reconnectNow);
    const onVisible = () => {
      if (document.visibilityState === "visible") reconnectNow();
    };
    document.addEventListener("visibilitychange", onVisible);

    // Relógio da Binance: o "atraso" mostrado desconta a diferença entre o relógio deste aparelho e o da Binance.
    const t0 = Date.now();
    fetch(`${BINANCE_REST}/fapi/v1/time`, { signal: ctrl.signal, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { serverTime?: number } | null) => {
        const t1 = Date.now();
        if (b && typeof b.serverTime === "number") clockOffset = b.serverTime - Math.round((t0 + t1) / 2);
      })
      .catch(() => undefined);

    // ── partida: histórico oficial + WebSocket em paralelo ──
    connect();
    connectBook();
    rest(limit)
      .then(({ rows }) => {
        if (stopped) return;
        list = list.reduce((acc, c) => applyLiveCandle(acc, c, limit), rows); // o que já chegou pelo WebSocket vale por cima
        schedule();
        // Se o WebSocket não abrir logo, o REST contínuo assume até ele voltar.
        pollStarter = setTimeout(() => {
          if (!live) void pollLoop();
        }, 1_500);
      })
      .catch((err: Error) => {
        if (stopped) return;
        // Nenhum caminho até a Binance: gráfico vazio, aviso e nova tentativa em 10 s.
        stopped = true;
        if (ws) {
          ws.onclose = null;
          ws.close();
        }
        bookWs?.close();
        list = [];
        setCandles(null);
        setError(err.message);
        setSource("error");
        retryTimer = setTimeout(() => setRetry((n) => n + 1), RETRY_ERROR_MS);
      });

    return () => {
      stopped = true;
      polling = false;
      ctrl.abort();
      clearInterval(statsTimer);
      for (const t of [wsTimer, watchdog, pollStarter, retryTimer, bookTimer]) if (t) clearTimeout(t);
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("online", reconnectNow);
      document.removeEventListener("visibilitychange", onVisible);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
      bookWs?.close();
    };
  }, [symbol, interval, limit, intervalMs, retry]);

  return { candles, source, restPath, updatedAt, error, stats, book };
}
