import { useState } from "react";
import { apiRequest, errorText } from "../lib/api";
import { usePolling } from "../hooks/usePolling";
import { fmtDateTime } from "../lib/format";
import type { ControlState } from "../types/bot-control";
import type { BotEvent } from "../hooks/useBotEvents";
import { getLivePrice, useLivePrice } from "../lib/live-price";
import { fmtRemaining, useAdminSession } from "../lib/admin-session";
import { latestHint } from "../lib/entry-hint";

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
 * Comprar/Vender com 1 CLIQUE, logo abaixo do gráfico (conta demo, modo Paper). A senha é pedida uma vez ("Destravar por
 * 30 min"); o valor começa em 0 e precisa ser informado. O robô executa na conta demo com o livro real e responde aqui.
 *  - COMPRAR (LONG): ganha se o preço SUBIR depois da entrada.
 *  - VENDER (SHORT): ganha se o preço CAIR depois da entrada.
 */
export function ManualEntryForm({ symbol, control, editable, events = [] }: { symbol: string; control: ControlState | null; editable: boolean; events?: BotEvent[] }) {
  const orders = usePolling((signal) => apiRequest<{ orders: OrderRow[] }>("/api/bot/paper-orders", { signal }), 5_000, []);
  const [interval, setInterval_] = useState<"15m" | "1h">("15m");
  const [value, setValue] = useState("0");
  const [tolerance, setTolerance] = useState("0.15");
  const [busy, setBusy] = useState<"LONG" | "SHORT" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pwd, setPwd] = useState("");
  const admin = useAdminSession();
  const live = useLivePrice(symbol);

  const mode = control?.mode ?? "paper";
  if (mode !== "paper") {
    return (
      <section className="card" aria-label="Entrada manual na conta demo" style={{ padding: 12, fontSize: 12, color: "var(--text-muted)" }}>
        <strong style={{ color: "var(--text)" }}>Comprar / Vender</strong> — a entrada manual só existe no modo <strong>Paper</strong> (conta demo). O
        modo atual é {mode === "live" ? "Real" : "Testnet"}: use PARAR TUDO, escolha Paper, Religar tudo e Liberar.
      </section>
    );
  }
  const blocked = !control
    ? "Estado do robô desconhecido."
    : control.stopAll
      ? "Tudo está parado (PARAR TUDO). Use Religar tudo para poder entrar."
      : control.disconnect || control.halt === "emergency"
        ? "Emergência ou conta desconectada: nenhuma entrada, nem manual."
        : null;
  const amount = Number(value.replace(",", "."));
  const tol = Number(tolerance.replace(",", "."));
  const tolValid = Number.isFinite(tol) && tol >= 0.01 && tol <= 5;
  const amountValid = Number.isFinite(amount) && amount >= 10;
  const hint = latestHint(events, symbol, interval, Date.now());
  const ready = editable && !blocked && amountValid && tolValid && !!admin.token && !busy;
  const why = !editable
    ? "Controle desligado no Worker (falta ADMIN_TOKEN)."
    : blocked
      ? blocked
      : !admin.token
        ? "Destrave por 30 min para operar com 1 clique."
        : !amountValid
          ? "Informe o valor da posição (mínimo 10 USDT; a Binance costuma exigir ~100 USDT)."
          : !tolValid
            ? "Tolerância entre 0,01% e 5%."
            : null;

  async function send(direction: "LONG" | "SHORT") {
    if (!ready || !admin.token) return;
    setBusy(direction);
    setError(null);
    try {
      // Preço REAL que você está vendo agora: o robô não entra se o mercado andar contra você além da tolerância.
      const refPrice = getLivePrice(symbol);
      await apiRequest("/api/bot/paper-order", {
        method: "POST",
        token: admin.token,
        body: { order: { symbol, direction, valueUsd: amount, interval, refPrice, maxSlippagePct: tol } },
      });
      orders.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  const rows = orders.data?.orders ?? [];
  const big = (dir: "LONG" | "SHORT") => {
    const long = dir === "LONG";
    const color = long ? "var(--bullish)" : "var(--bearish)";
    const suggested = hint?.direction === dir;
    return (
      <button
        type="button"
        onClick={() => void send(dir)}
        disabled={!ready}
        title={why ?? (long ? "Compra a mercado: ganha se o preço subir." : "Venda a mercado: ganha se o preço cair.")}
        style={{
          flex: "1 1 200px",
          minHeight: 56,
          borderRadius: "var(--radius)",
          border: `2px solid ${color}`,
          background: ready ? color : "transparent",
          color: ready ? "#fff" : color,
          fontWeight: 700,
          fontSize: 16,
          cursor: ready ? "pointer" : "not-allowed",
          boxShadow: suggested ? `0 0 0 3px color-mix(in srgb, ${color} 35%, transparent)` : undefined,
        }}
      >
        {busy === dir ? "Enviando…" : long ? "▲ COMPRAR (LONG)" : "▼ VENDER (SHORT)"}
        <div style={{ fontSize: 11, fontWeight: 400 }}>{long ? "ganha se subir" : "ganha se cair"}{suggested ? " · sinal agora" : ""}</div>
      </button>
    );
  };

  return (
    <section className="card" aria-label="Entrada manual na conta demo" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <strong style={{ fontSize: 13 }}>Comprar / Vender · conta demo (dinheiro virtual)</strong>
        <span style={{ fontSize: 12 }}>
          Preço agora: <strong>{live && Date.now() - live.at < 5_000 ? live.price.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) : "—"}</strong>
        </span>
      </div>

      {hint && (
        <div style={{ fontSize: 12, padding: "6px 10px", borderRadius: "var(--radius)", border: `1px solid ${hint.direction === "LONG" ? "var(--bullish)" : "var(--bearish)"}` }}>
          <strong style={{ color: hint.direction === "LONG" ? "var(--bullish)" : "var(--bearish)" }}>{hint.title}</strong> — {hint.text}
        </div>
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {big("LONG")}
        {big("SHORT")}
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
          Valor da posição (USDT)
          <input className="field-input" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} style={{ width: 130 }} />
        </label>
        <div role="group" aria-label="Tempo" style={{ display: "flex", gap: 6 }}>
          {(["15m", "1h"] as const).map((i) => (
            <button key={i} type="button" className="chip-toggle" aria-pressed={interval === i} onClick={() => setInterval_(i)}>
              {i === "15m" ? "15 min" : "1 hora"}
            </button>
          ))}
        </div>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }} title="Se o preço andar contra você mais que isto entre o clique e a execução, a ordem é recusada.">
          Tolerância de preço (%)
          <input className="field-input" inputMode="decimal" value={tolerance} onChange={(e) => setTolerance(e.target.value)} style={{ width: 90 }} />
        </label>
        {admin.token ? (
          <span style={{ fontSize: 12, color: "var(--bullish)" }}>
            🔓 1 clique por mais {fmtRemaining(admin.remainingMs)}{" "}
            <button type="button" className="btn" onClick={admin.lock} style={{ marginLeft: 4 }}>
              Travar
            </button>
          </span>
        ) : (
          <form
            style={{ display: "flex", gap: 6, alignItems: "flex-end" }}
            onSubmit={async (e) => {
              e.preventDefault();
              setError(null);
              const r = await admin.unlock(pwd);
              if (r.ok) setPwd("");
              else setError(r.error);
            }}
          >
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              Senha (destrava 30 min)
              <input className="field-input" type="password" autoComplete="current-password" value={pwd} onChange={(e) => setPwd(e.target.value)} style={{ width: 160 }} />
            </label>
            <button type="submit" className="btn btn-primary" disabled={!pwd.trim()}>
              🔒 Destravar
            </button>
          </form>
        )}
      </div>

      {why && <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{why}</div>}
      {error && (
        <div role="alert" style={{ fontSize: 12, color: "var(--bearish)" }}>
          {error}
        </div>
      )}
      <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
        Stop = 1,5× ATR do tempo escolhido; alvo = 2× o risco (antecipado se os atrasos medidos pedirem). O robô recusa se o preço andar mais que a
        tolerância contra você até executar, ou se custos + atrasos comerem mais da metade do alvo. Funciona com o robô pausado.
      </div>
      {rows.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, display: "flex", flexDirection: "column", gap: 2 }}>
          {rows.slice(0, 3).map((o) => (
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
