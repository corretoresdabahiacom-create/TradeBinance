import { useCallback, useEffect, useState } from "react";
import { useAdminSession } from "../lib/admin-session";
import { disablePush, enablePush, currentSubscription, pushSupport } from "../lib/push";
import { errorText } from "../lib/api";
import { HelpLink } from "../help/HelpContext";

/**
 * Avisos neste aparelho (computador ou celular). Laranja = sinal novo de 15
 * minutos; vermelho = alerta do robô, inclusive em conta real com o app
 * fechado. Telegram e WhatsApp são configurados no Railway (Ajuda → Avisos).
 */
export function AlertsPanel() {
  const support = pushSupport();
  const [on, setOn] = useState<boolean | null>(null);
  const [open, setOpen] = useState(false);
  const [typedToken, setToken] = useState(""); // só na memória desta aba
  const admin = useAdminSession();
  const token = admin.token ?? typedToken;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const refresh = useCallback(async () => {
    if (!support.ok) return setOn(false);
    setOn(Boolean(await currentSubscription()) && Notification.permission === "granted");
  }, [support.ok]);
  useEffect(() => void refresh(), [refresh]);

  const run = async (enable: boolean) => {
    setBusy(true);
    setMsg(null);
    try {
      await (enable ? enablePush(token.trim()) : disablePush(token.trim()));
      setMsg({ kind: "ok", text: enable ? "Avisos ligados neste aparelho." : "Avisos desligados neste aparelho." });
      setToken("");
      setOpen(false);
      await refresh();
    } catch (err) {
      setMsg({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Avisos neste aparelho" style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ color: "var(--text-muted)" }}>
          🟠 sinal novo (15 min) · 🔴 alerta do robô / conta real · Avisos neste aparelho:{" "}
          <strong style={{ color: on ? "var(--bullish)" : "var(--text)" }}>{on === null ? "…" : on ? "ligados" : "desligados"}</strong>
        </span>
        <HelpLink section="avisos-robo" label="avisos" />
        {support.ok ? (
          <button type="button" className="btn" onClick={() => setOpen((o) => !o)} disabled={busy}>
            {on ? "Desligar avisos" : "Ativar avisos"}
          </button>
        ) : null}
      </div>
      {!support.ok && <span style={{ color: "var(--text-muted)" }}>{support.reason}</span>}
      {open && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(!on);
          }}
          style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}
        >
          {admin.token ? (
            <span style={{ fontSize: 12, color: "var(--bullish)" }}>🔓 Destravado — não precisa de senha</span>
          ) : (
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            Senha de administrador (ADMIN_TOKEN)
            <input className="field-input" type="password" autoComplete="current-password" value={typedToken} onChange={(e) => setToken(e.target.value)} style={{ width: 240 }} />
          </label>
          )}
          <button type="submit" className="btn btn-primary" disabled={busy || !token.trim()}>
            {busy ? "Aguarde…" : on ? "Desligar" : "Ligar"}
          </button>
        </form>
      )}
      {msg && (
        <span role={msg.kind === "error" ? "alert" : "status"} style={{ color: msg.kind === "error" ? "var(--bearish)" : "var(--bullish)" }}>
          {msg.text}
        </span>
      )}
    </section>
  );
}
