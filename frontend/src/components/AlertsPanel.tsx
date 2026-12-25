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
  const admin = useAdminSession();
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
      await (enable ? enablePush(admin.token ?? "") : disablePush(admin.token ?? ""));
      setMsg({ kind: "ok", text: enable ? "Avisos ligados neste aparelho." : "Avisos desligados neste aparelho." });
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
          <button type="button" className="btn" onClick={() => void run(!on)} disabled={busy || !admin.token} title={admin.token ? undefined : "Destrave no quadro do robô"}>
            {busy ? "Aguarde…" : on ? "Desligar avisos" : "Ativar avisos"}
          </button>
        ) : null}
      </div>
      {!support.ok && <span style={{ color: "var(--text-muted)" }}>{support.reason}</span>}
      {msg && (
        <span role={msg.kind === "error" ? "alert" : "status"} style={{ color: msg.kind === "error" ? "var(--bearish)" : "var(--bullish)" }}>
          {msg.text}
        </span>
      )}
    </section>
  );
}
