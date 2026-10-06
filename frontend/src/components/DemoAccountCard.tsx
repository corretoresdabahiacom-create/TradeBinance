import { useState } from "react";
import { useAdminSession } from "../lib/admin-session";
import { apiRequest, errorText } from "../lib/api";
import { usePolling } from "../hooks/usePolling";
import type { ControlState } from "../types/bot-control";

interface DemoAccount {
  startBalance: number;
  cash: number;
  realizedUsd: number;
  feesUsd: number;
  fundingUsd: number;
  trades: number;
  wins: number;
  unrealizedUsd: number;
  marginUsedUsd: number;
  createdAt: number;
  positions: Array<{ symbol: string; direction: "LONG" | "SHORT"; entryPrice: number; quantity: string; leverage: number; markPrice: number }>;
}

const usd = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const tone = (n: number) => (n > 0 ? "var(--bullish)" : n < 0 ? "var(--bearish)" : undefined);

/**
 * Conta demo do modo Paper: saldo virtual que continua entre reinícios. Entradas e saídas usam o
 * livro de ofertas real, taxas, funding e margem — mas nenhuma ordem vai à Binance.
 */
export function DemoAccountCard({ control, editable }: { control: ControlState | null; editable: boolean }) {
  const s = usePolling((signal) => apiRequest<{ account: DemoAccount | null }>("/api/bot/paper-account", { signal }), 30_000, []);
  const [open, setOpen] = useState(false);
  const [typedToken, setToken] = useState(""); // só na memória desta aba
  const admin = useAdminSession();
  const token = admin.token ?? typedToken;
  const [start, setStart] = useState("10000");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const acc = s.data?.account ?? null;
  const stopped = !!control?.stopAll;
  if (!acc) {
    return (
      <section className="card" aria-label="Conta demo" style={{ padding: 12, fontSize: 12, color: "var(--text-muted)" }}>
        <strong style={{ color: "var(--text)" }}>Conta demo (Paper)</strong> — ainda não existe. Ela é criada quando o robô sobe em modo Paper com o Worker configurado.
      </section>
    );
  }
  const equity = acc.cash + acc.unrealizedUsd;
  const result = equity - acc.startBalance;
  const winRate = acc.trades > 0 ? Math.round((acc.wins / acc.trades) * 100) : null;

  async function reset(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiRequest("/api/bot/paper-account/reset", { method: "POST", token, body: { startBalance: Number(start) } });
      setOpen(false);
      setToken("");
      s.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const cell = (label: string, value: string, color?: string) => (
    <div style={{ minWidth: 110 }}>
      <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{label}</div>
      <div style={{ fontSize: 15, fontWeight: 600, color }}>{value}</div>
    </div>
  );

  return (
    <details className="card" aria-label="Conta demo" style={{ padding: 12 }}>
      <summary style={{ cursor: "pointer", fontSize: 13 }}>
        <strong>Conta demo (Paper)</strong> — patrimônio {usd(equity)} · resultado{" "}
        <span style={{ color: tone(result) }}>{usd(result)}</span>
        <span style={{ fontSize: 11, color: "var(--text-muted)" }}> · toque para ver detalhes</span>
      </summary>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
      <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Dinheiro virtual: simula livro de ofertas, taxas, funding e margem reais.</span>
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
        {cell("Patrimônio", usd(equity))}
        {cell("Resultado", `${usd(result)} (${((result / acc.startBalance) * 100).toFixed(2)}%)`, tone(result))}
        {cell("Saldo livre", usd(acc.cash - acc.marginUsedUsd))}
        {cell("Margem em uso", usd(acc.marginUsedUsd))}
        {cell("Em aberto", usd(acc.unrealizedUsd), tone(acc.unrealizedUsd))}
        {cell("Taxas pagas", usd(-acc.feesUsd))}
        {cell("Funding", usd(acc.fundingUsd), tone(acc.fundingUsd))}
        {cell("Operações", `${acc.trades}${winRate !== null ? ` · ${winRate}% ganhas` : ""}`)}
      </div>
      {acc.positions.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
          {acc.positions.map((p) => (
            <li key={p.symbol}>
              {p.symbol} {p.direction} {p.quantity} @ {p.entryPrice} ({p.leverage}×)
            </li>
          ))}
        </ul>
      )}
      <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
        Limites da simulação: sem fila de ordens nem latência real, liquidação aproximada (manutenção 0,5%), funding calculado com o preço do candle.
      </div>
      <div>
        {!open && (
          <button type="button" className="btn" disabled={!editable || !stopped} onClick={() => setOpen(true)} title={stopped ? "" : "Só com PARAR TUDO ativo"}>
            Zerar conta demo
          </button>
        )}
        {!stopped && <span style={{ fontSize: 11, color: "var(--text-muted)", marginLeft: 8 }}>Para zerar, use PARAR TUDO antes.</span>}
      </div>
      {open && (
        <form onSubmit={reset} style={{ display: "flex", flexDirection: "column", gap: 8, borderTop: "1px solid var(--border)", paddingTop: 8 }}>
          <p style={{ margin: 0, fontSize: 12 }}>Isto apaga o histórico da conta demo e recomeça com saldo novo. Não afeta dinheiro real.</p>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
            Saldo inicial (USDT)
            <input className="field-input" inputMode="decimal" value={start} onChange={(e) => setStart(e.target.value)} style={{ maxWidth: 160 }} />
          </label>
          {admin.token ? (
            <span style={{ fontSize: 12, color: "var(--bullish)" }}>🔓 Destravado — não precisa de senha</span>
          ) : (
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
            Senha de administrador (ADMIN_TOKEN)
            <input className="field-input" type="password" autoComplete="current-password" value={typedToken} onChange={(e) => setToken(e.target.value)} style={{ maxWidth: 280 }} />
          </label>
          )}
          {error && (
            <div role="alert" style={{ fontSize: 12, color: "var(--bearish)" }}>
              {error}
            </div>
          )}
          <div style={{ display: "flex", gap: 6 }}>
            <button type="submit" className="btn btn-primary" disabled={busy || !token.trim() || !(Number(start) > 0)}>
              {busy ? "Enviando…" : "Zerar"}
            </button>
            <button type="button" className="btn" onClick={() => setOpen(false)} disabled={busy}>
              Cancelar
            </button>
          </div>
        </form>
      )}
      </div>
    </details>
  );
}
