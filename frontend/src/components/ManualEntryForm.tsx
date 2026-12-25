import { useState } from "react";
import { apiRequest, errorText } from "../lib/api";
import { usePolling } from "../hooks/usePolling";
import type { ControlState } from "../types/bot-control";
import type { BotEvent } from "../hooks/useBotEvents";
import { getLivePrice } from "../lib/live-price";
import { useAdminSession } from "../lib/admin-session";
import { latestHint } from "../lib/entry-hint";
import { HelpLink } from "../help/HelpContext";
import { intervalLabel } from "../lib/chart-overlays";
import { AutoEntryPanel } from "./AutoEntryPanel";

interface OrderRow {
  id: string;
  action?: "open" | "close";
  direction: "LONG" | "SHORT";
  valueUsd: number;
  interval: "5m" | "15m" | "1h";
  createdAt: number;
  executeAt?: number | null;
  status: "pending" | "done" | "rejected";
  message: string | null;
}


/**
 * Barra de operação COLADA ao gráfico (conta demo, modo Paper): ▲ COMPRAR · valor · ▼ VENDER com 1 clique depois de
 * destravar. A posição aberta e o Abortar ficam em Operações ao vivo. O tempo da operação é o do gráfico (5 min, 15 min ou 1 h).
 *  - COMPRAR (LONG): ganha se o preço SUBIR.  VENDER (SHORT): ganha se o preço CAIR.
 */
export function ManualEntryForm({
  symbol,
  interval,
  control,
  editable,
  events = [],
}: {
  symbol: string;
  interval: "5m" | "15m" | "1h";
  control: ControlState | null;
  editable: boolean;
  events?: BotEvent[];
}) {
  const orders = usePolling((signal) => apiRequest<{ orders: OrderRow[] }>("/api/bot/paper-orders", { signal }), 4_000, []);
  const [value, setValue] = useState("0");
  const [tolerance, setTolerance] = useState("0.15");
  const [busy, setBusy] = useState<"LONG" | "SHORT" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const admin = useAdminSession();

  const mode = control?.mode ?? "paper";
  if (mode !== "paper") {
    return (
      <div style={{ fontSize: 12, color: "var(--text-muted)", border: "1px dashed var(--border)", borderRadius: "var(--radius)", padding: "8px 10px" }}>
        Comprar/Vender manual só existe no modo <strong>Paper</strong> (conta demo). Modo atual: {mode === "live" ? "Real" : "Testnet"}.
      </div>
    );
  }
  const blocked = !control
    ? "Estado do robô desconhecido."
    : control.stopAll
      ? "Tudo parado (PARAR TUDO): use Religar tudo para operar."
      : control.disconnect || control.halt === "emergency"
        ? "Emergência/conta desconectada: nenhuma entrada."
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
        ? "Destrave no quadro do robô para operar com 1 clique."
        : !amountValid
          ? "Informe o valor da posição (mín. 10 USDT; a Binance costuma exigir ~100)."
          : !tolValid
            ? "Tolerância entre 0,01% e 5%."
            : null;

  async function post(order: Record<string, unknown>, kind: "LONG" | "SHORT") {
    if (!admin.token) return;
    setBusy(kind);
    setError(null);
    try {
      await apiRequest("/api/bot/paper-order", { method: "POST", token: admin.token, body: { order } });
      orders.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }
  const send = (direction: "LONG" | "SHORT") =>
    ready && post({ symbol, direction, valueUsd: amount, interval, refPrice: getLivePrice(symbol), maxSlippagePct: tol }, direction);

  const last = (orders.data?.orders ?? [])[0];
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
          minHeight: 52,
          borderRadius: "var(--radius)",
          border: `2px solid ${color}`,
          background: ready ? color : "transparent",
          color: ready ? "#fff" : color,
          fontWeight: 700,
          fontSize: 15,
          cursor: ready ? "pointer" : "not-allowed",
          boxShadow: suggested ? `0 0 0 3px color-mix(in srgb, ${color} 40%, transparent)` : undefined,
          lineHeight: 1.15,
        }}
      >
        {busy === dir ? "Enviando…" : long ? "▲ COMPRAR" : "▼ VENDER"}
        <div style={{ fontSize: 11, fontWeight: 400 }}>
          {long ? "LONG · ganha se subir" : "SHORT · ganha se cair"}
          {suggested ? " · sinal" : ""}
        </div>
      </button>
    );
  };

  return (
    <div aria-label="Comprar e vender" role="group" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {hint && (
        <div style={{ fontSize: 12, padding: "4px 8px", borderRadius: "var(--radius)", borderLeft: `3px solid ${hint.direction === "LONG" ? "var(--bullish)" : "var(--bearish)"}`, background: "var(--surface-raised)" }}>
          <strong style={{ color: hint.direction === "LONG" ? "var(--bullish)" : "var(--bearish)" }}>{hint.title}</strong> — {hint.text}
        </div>
      )}
      <div className="trade-bar">
        {big("LONG")}
        <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11, color: "var(--text-muted)", textAlign: "center" }}>
          Valor (USDT)
          <input
            className="field-input"
            inputMode="decimal"
            aria-label="Valor da posição (USDT)"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onFocus={(e) => e.target.select()}
            style={{ width: "100%", textAlign: "center", fontSize: 16, fontWeight: 600 }}
          />
        </label>
        {big("SHORT")}
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", fontSize: 12, color: "var(--text-muted)" }}>
        <span>
          Tempo: <strong style={{ color: "var(--text)" }}>{intervalLabel(interval)}</strong> (o do gráfico)
        </span>
        <label style={{ display: "inline-flex", gap: 4, alignItems: "center" }} title="Se o preço andar contra você mais que isto entre o clique e a execução, a ordem é recusada.">
          Tolerância
          <input className="field-input" inputMode="decimal" aria-label="Tolerância de preço (%)" value={tolerance} onChange={(e) => setTolerance(e.target.value)} style={{ width: 58, padding: "2px 6px" }} />%
        </label>
        <HelpLink section="comprar-vender" label="Comprar e vender" />
      </div>

      <AutoEntryPanel
        symbol={symbol}
        interval={interval}
        valueUsd={amount}
        tolerancePct={tol}
        token={admin.token}
        editable={editable}
        blocked={blocked}
        paused={control?.halt === "pause"}
      />

      {(why || error) && <div style={{ fontSize: 11, color: error ? "var(--bearish)" : "var(--text-muted)" }} role={error ? "alert" : undefined}>{error ?? why}</div>}
      {last && Date.now() - last.createdAt < 10 * 60_000 && (
        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
          Última ordem ({last.action === "close" ? "fechar" : last.direction === "LONG" ? "compra" : "venda"}):{" "}
          <strong style={{ color: last.status === "done" ? "var(--bullish)" : last.status === "rejected" ? "var(--bearish)" : "var(--text)" }}>
            {last.status === "pending" ? "esperando o robô…" : last.status === "done" ? "executada" : "recusada"}
          </strong>
          {last.message && ` — ${last.message}`}
        </div>
      )}
    </div>
  );
}
