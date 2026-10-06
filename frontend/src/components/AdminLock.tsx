import { useState } from "react";
import { fmtRemaining, useAdminSession } from "../lib/admin-session";

/** Botão do topo: destrava o painel por 30 min com a senha de administrador (trava sozinho depois). */
export function AdminLock() {
  const { token, remainingMs, unlock, lock } = useAdminSession();
  const [open, setOpen] = useState(false);
  const [pwd, setPwd] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (token) {
    return (
      <span style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 12 }}>
        <span title="Comprar/Vender e os controles funcionam com 1 clique até travar." style={{ color: "var(--bullish)", fontWeight: 600 }}>
          🔓 Destravado {fmtRemaining(remainingMs)}
        </span>
        <button type="button" className="btn" onClick={lock} style={{ minHeight: 34 }}>
          Travar agora
        </button>
      </span>
    );
  }
  if (!open) {
    return (
      <button type="button" className="btn" onClick={() => setOpen(true)} style={{ minHeight: 34 }} title="Digite a senha uma vez e opere com 1 clique por 30 minutos.">
        🔒 Destravar (30 min)
      </button>
    );
  }
  return (
    <form
      style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        const r = await unlock(pwd);
        setBusy(false);
        if (r.ok) {
          setPwd("");
          setOpen(false);
        } else setError(r.error);
      }}
    >
      <input
        className="field-input"
        type="password"
        autoComplete="current-password"
        aria-label="Senha de administrador"
        placeholder="Senha de administrador"
        value={pwd}
        onChange={(e) => setPwd(e.target.value)}
        style={{ width: 190 }}
        autoFocus
      />
      <button type="submit" className="btn btn-primary" disabled={busy || !pwd.trim()}>
        {busy ? "Conferindo…" : "Destravar"}
      </button>
      <button type="button" className="btn" onClick={() => setOpen(false)}>
        Cancelar
      </button>
      {error && (
        <span role="alert" style={{ fontSize: 12, color: "var(--bearish)", flexBasis: "100%" }}>
          {error}
        </span>
      )}
    </form>
  );
}
