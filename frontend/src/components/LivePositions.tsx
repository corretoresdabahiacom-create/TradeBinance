import { useState } from "react";
import { HelpLink } from "../help/HelpContext";
import { usePolling } from "../hooks/usePolling";
import { useAdminSession } from "../lib/admin-session";
import { apiRequest, errorText } from "../lib/api";
import { BINANCE_REST } from "../lib/binance-live";
import { fmtAge, fmtNum, fmtQuote, fmtSigned, fmtTime } from "../lib/format";
import { exitNow, type Book } from "../lib/live-position";
import { BOT_STALE_MS, type BotStatusRow, type LivePosition } from "../types/bot-control";
import { STRATEGY_LABELS } from "../types/bot-settings";

interface OrderRow {
  id: string;
  status: "pending" | "done" | "rejected";
  message: string | null;
}
const ALL = "TODAS";
const muted: React.CSSProperties = { color: "var(--text-muted)" };
const danger: React.CSSProperties = { borderColor: "var(--bearish)", color: "var(--bearish)", fontWeight: 600 };
const tone = (v: number) => (v > 0 ? "var(--bullish)" : v < 0 ? "var(--bearish)" : "var(--text)");
const label = (id: string) => (id === "manual" ? "Entrada manual" : id === "pattern_memory" ? "Memória de padrões" : ((STRATEGY_LABELS as Record<string, string>)[id] ?? id));

async function readBook(symbol: string, signal: AbortSignal): Promise<Book> {
  const r = await fetch(`${BINANCE_REST}/fapi/v1/ticker/bookTicker?symbol=${encodeURIComponent(symbol)}`, { signal, cache: "no-store" });
  if (!r.ok) throw new Error(`Binance HTTP ${r.status}`);
  const b = (await r.json()) as { bidPrice: string; askPrice: string };
  return { bid: Number(b.bidPrice), ask: Number(b.askPrice) };
}

/** Operações abertas, com o resultado de agora pelo melhor preço de saída da Binance (1 vez por segundo), e abortar uma ou todas. */
export function LivePositions({ bots, editable }: { bots: BotStatusRow[]; editable: boolean }) {
  const admin = useAdminSession();
  const positions = bots.flatMap((b) => b.positions ?? []).sort((a, b) => a.openedAt - b.openedAt);
  const symbols = [...new Set(positions.map((p) => p.symbol))].sort();
  const books = usePolling(
    async (signal) => new Map(await Promise.all(symbols.map(async (s) => [s, await readBook(s, signal)] as const))),
    symbols.length ? 1_000 : 3_600_000,
    [symbols.join()]
  );
  const [confirming, setConfirming] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: string; target: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const orders = usePolling((signal) => (sent ? apiRequest<{ orders: OrderRow[] }>("/api/bot/paper-orders", { signal }).then((b) => b.orders) : Promise.resolve([])), sent ? 2_000 : 3_600_000, [sent?.id]);
  const result = sent ? orders.data?.find((o) => o.id === sent.id) : undefined;
  const waiting = sent !== null && (!result || result.status === "pending");
  const lost = positions.length > 0 && bots.some((b) => (b.positions ?? []).length > 0 && Date.now() - b.seenAt > BOT_STALE_MS);

  async function abort(target: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await apiRequest<{ order: OrderRow }>("/api/bot/paper-order", { method: "POST", token: admin.token ?? "", body: { order: { action: "close", symbol: target } } });
      setSent({ id: r.order.id, target });
      setConfirming(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const abortButton = (target: string, text: string) =>
    confirming === target ? (
      <span style={{ display: "inline-flex", gap: 6 }}>
        <button type="button" className="btn" style={{ ...danger, background: "var(--bearish)", color: "#fff" }} disabled={busy} onClick={() => void abort(target)}>
          {busy ? "Enviando…" : "Confirmar: fechar a mercado"}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => setConfirming(null)}>
          Cancelar
        </button>
      </span>
    ) : (
      <button type="button" className="btn" style={danger} disabled={!editable || !admin.token || waiting} title={admin.token ? undefined : "Clique em Destravar, no topo"} onClick={() => setConfirming(target)}>
        {text}
      </button>
    );

  const nets = positions.map((p) => exitNow(p, books.data?.get(p.symbol)));
  const total = nets.every((n) => n !== null) ? nets.reduce((a, n) => a + n!.usd, 0) : null;

  return (
    <section aria-label="Operações ao vivo" style={{ border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: 14, display: "flex", flexDirection: "column", gap: 10, fontSize: 13, background: "var(--surface)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <h2 style={{ margin: 0, fontSize: 15, display: "inline-flex", gap: 6, alignItems: "center" }}>
          Operações ao vivo ({positions.length}) <HelpLink section="operacoes-ao-vivo" label="Operações ao vivo" />
        </h2>
        {positions.length > 0 && (
          <span style={{ display: "inline-flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            {total !== null && (
              <strong style={{ color: tone(total) }}>
                {fmtSigned(total)} USDT se sair agora
              </strong>
            )}
            {abortButton(ALL, "Abortar todas")}
          </span>
        )}
      </div>
      {lost && (
        <div role="alert" style={{ color: "var(--bearish)" }}>
          O robô não dá sinal de vida: a lista pode estar velha. No modo Real, confira e feche direto na Binance.
        </div>
      )}
      {books.error && positions.length > 0 && <div role="alert" style={{ color: "var(--bearish)" }}>Preço ao vivo indisponível agora ({books.error}). O último valor fica na tela.</div>}
      {positions.length === 0 && <div style={muted}>Nenhuma operação aberta.</div>}
      {positions.map((p, i) => (
        <PositionRow key={`${p.symbol}-${p.openedAt}`} p={p} net={nets[i]} action={abortButton(p.symbol, "Abortar")} />
      ))}
      {!admin.token && positions.length > 0 && <div style={muted}>Para abortar, clique em Destravar, no topo.</div>}
      {error && <div role="alert" style={{ color: "var(--bearish)" }}>{error}</div>}
      {sent && (
        <div role="status" style={{ color: result?.status === "rejected" ? "var(--bearish)" : "var(--text-muted)" }}>
          {waiting ? `Pedido enviado (${sent.target}). O robô fecha a mercado em poucos segundos…` : result?.message}
        </div>
      )}
    </section>
  );
}

function PositionRow({ p, net, action }: { p: LivePosition; net: ReturnType<typeof exitNow>; action: React.ReactNode }) {
  const long = p.direction === "LONG";
  return (
    <article style={{ borderLeft: `3px solid ${long ? "var(--bullish)" : "var(--bearish)"}`, paddingLeft: 10, display: "flex", flexDirection: "column", gap: 4 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <span>
          <strong style={{ color: long ? "var(--bullish)" : "var(--bearish)" }}>{long ? "▲ COMPRA" : "▼ VENDA"}</strong> <strong>{p.symbol}</strong> · {p.interval} · {label(p.strategyId)} · aberta às {fmtTime(p.openedAt)} ({fmtAge(Date.now() - p.openedAt)})
        </span>
        <strong style={{ fontSize: 16, fontVariantNumeric: "tabular-nums", color: net ? tone(net.usd) : undefined }}>
          {net ? `${fmtSigned(net.usd)} USDT (${fmtSigned(net.pct)}%)` : "sem preço"}
        </strong>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <span style={{ fontVariantNumeric: "tabular-nums" }}>
          Entrada {fmtQuote(p.entryPrice)} · Agora {net ? fmtQuote(net.price) : "—"} · Stop {fmtQuote(p.stop)} · Alvo {fmtQuote(p.target)} · Valor {fmtNum(p.quantity * p.entryPrice)} USDT
        </span>
        {action}
      </div>
      {net && (
        <div role="img" aria-label={`${Math.round(net.progress * 100)}% do caminho entre o stop e o alvo`} style={{ height: 6, borderRadius: 3, background: "linear-gradient(90deg, var(--bearish), var(--border) 50%, var(--bullish))", position: "relative" }}>
          <span style={{ position: "absolute", top: -3, left: `calc(${net.progress * 100}% - 2px)`, width: 4, height: 12, borderRadius: 2, background: "var(--text)" }} />
        </div>
      )}
    </article>
  );
}
