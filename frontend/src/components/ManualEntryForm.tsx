import { useState } from "react";
import { apiRequest, errorText } from "../lib/api";
import { usePolling } from "../hooks/usePolling";
import { fmtDateTime } from "../lib/format";
import type { ControlState } from "../types/bot-control";
import { getLivePrice, useLivePrice } from "../lib/live-price";

interface OrderRow {
  id: string;
  symbol: string;
  direction: "LONG" | "SHORT";
  valueUsd: number;
  interval: "15m" | "1h";
  createdAt: number;
  status: "pending" | "done" | "rejected";
  message: string | null;
}

const STATUS: Record<OrderRow["status"], string> = { pending: "esperando o robô…", done: "executada", rejected: "recusada" };

/**
 * Entrada MANUAL na conta demo (só Paper). O painel pede, o robô executa na conta virtual e responde. Stop e alvo saem do
 * ATR do tempo escolhido; a operação segue as mesmas regras de saída do robô. Nunca envia ordem à Binance.
 */
export function ManualEntryForm({ symbol, control, editable }: { symbol: string; control: ControlState | null; editable: boolean }) {
  const orders = usePolling((signal) => apiRequest<{ orders: OrderRow[] }>("/api/bot/paper-orders", { signal }), 8_000, []);
  const [direction, setDirection] = useState<"LONG" | "SHORT">("LONG");
  const [interval, setInterval_] = useState<"15m" | "1h">("15m");
  const [value, setValue] = useState("500");
  const [tolerance, setTolerance] = useState("0.15");
  const live = useLivePrice(symbol);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mode = control?.mode ?? "paper";
  if (mode !== "paper") {
    return (
      <section className="card" aria-label="Entrada manual na conta demo" style={{ padding: 12, fontSize: 12, color: "var(--text-muted)" }}>
        <strong style={{ color: "var(--text)" }}>Entrada manual</strong> — só existe no modo <strong>Paper</strong> (conta demo). O modo atual é{" "}
        {mode === "live" ? "Real" : "Testnet"}: use PARAR TUDO, escolha Paper, Religar tudo e Liberar.
      </section>
    );
  }
  const blocked = !control ? "Estado do robô desconhecido." : control.stopAll ? "Tudo está parado (PARAR TUDO). Use Religar tudo para poder entrar." : control.disconnect || control.halt === "emergency" ? "Emergência ou conta desconectada: nenhuma entrada, nem manual." : null;
  const amount = Number(value.replace(",", "."));
  const tol = Number(tolerance.replace(",", "."));
  const tolValid = Number.isFinite(tol) && tol >= 0.01 && tol <= 5;
  const valid = Number.isFinite(amount) && amount >= 10 && tolValid;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // Preço REAL que você está vendo agora (do gráfico ao vivo da Binance): o robô não entra se o mercado andar contra
      // você mais que a tolerância até a ordem sair.
      const refPrice = getLivePrice(symbol);
      await apiRequest("/api/bot/paper-order", {
        method: "POST",
        token,
        body: { order: { symbol, direction, valueUsd: amount, interval, refPrice, maxSlippagePct: tol } },
      });
      orders.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const rows = orders.data?.orders ?? [];
  return (
    <section className="card" aria-label="Entrada manual na conta demo" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
      <strong style={{ fontSize: 13 }}>Entrada manual · conta demo (dinheiro virtual)</strong>
      <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>
        Simula uma operação feita por você, com o livro de ofertas, taxas e funding reais. Stop = 1,5× ATR do tempo escolhido e alvo = 2× o risco; a posição fecha por stop, alvo ou tempo máximo, como as do robô. Funciona mesmo com o robô pausado.
      </p>
      {blocked && (
        <div role="note" className="no-data" style={{ padding: "8px 12px", borderRadius: "var(--radius)", fontSize: 12 }}>
          {blocked}
        </div>
      )}
      <form onSubmit={submit} style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
        <div role="group" aria-label="Direção" style={{ display: "flex", gap: 6 }}>
          <button type="button" className="chip-toggle" aria-pressed={direction === "LONG"} onClick={() => setDirection("LONG")}>
            Comprar (LONG)
          </button>
          <button type="button" className="chip-toggle" aria-pressed={direction === "SHORT"} onClick={() => setDirection("SHORT")}>
            Vender (SHORT)
          </button>
        </div>
        <div role="group" aria-label="Tempo" style={{ display: "flex", gap: 6 }}>
          {(["15m", "1h"] as const).map((i) => (
            <button key={i} type="button" className="chip-toggle" aria-pressed={interval === i} onClick={() => setInterval_(i)}>
              {i === "15m" ? "15 min" : "1 hora"}
            </button>
          ))}
        </div>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
          Valor da posição (USDT)
          <input className="field-input" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} style={{ width: 140 }} />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }} title="Se o preço andar contra você mais que isto entre o clique e a execução, a ordem é recusada.">
          Tolerância de preço (%)
          <input className="field-input" inputMode="decimal" value={tolerance} onChange={(e) => setTolerance(e.target.value)} style={{ width: 90 }} />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
          Senha de administrador
          <input className="field-input" type="password" autoComplete="current-password" value={token} onChange={(e) => setToken(e.target.value)} style={{ width: 170 }} />
        </label>
        <button type="submit" className="btn btn-primary" disabled={busy || !editable || !!blocked || !valid || !token.trim()}>
          {busy ? "Enviando…" : `Enviar ${direction === "LONG" ? "compra" : "venda"}`}
        </button>
      </form>
      <div style={{ fontSize: 12 }}>
        Preço agora (Binance):{" "}
        <strong>{live && Date.now() - live.at < 5_000 ? live.price.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) : "—"}</strong>
        <span style={{ color: "var(--text-muted)" }}>
          {" "}— vai junto com o pedido. O robô recusa se o preço andar mais de {tolValid ? tol : "?"}% contra você até executar, e também se custos +
          atrasos medidos comerem mais da metade do alvo.
        </span>
      </div>
      {!valid && (
        <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
          Informe pelo menos 10 USDT (a Binance costuma exigir ~100 USDT por ordem) e uma tolerância entre 0,01% e 5%.
        </div>
      )}
      {error && (
        <div role="alert" style={{ fontSize: 12, color: "var(--bearish)" }}>
          {error}
        </div>
      )}
      {rows.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, display: "flex", flexDirection: "column", gap: 2 }}>
          {rows.slice(0, 5).map((o) => (
            <li key={o.id}>
              {fmtDateTime(o.createdAt)} · {o.direction === "LONG" ? "compra" : "venda"} {o.valueUsd.toFixed(2)} USDT em {o.interval} ·{" "}
              <strong style={{ color: o.status === "done" ? "var(--bullish)" : o.status === "rejected" ? "var(--bearish)" : undefined }}>{STATUS[o.status]}</strong>
              {o.message && <span style={{ color: "var(--text-muted)" }}> — {o.message}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
