import { useState } from "react";
import type { BotEvent } from "../hooks/useBotEvents";
import type { ControlSaveResult } from "../hooks/useBotControl";
import { fmtTime } from "../lib/format";
import { describeControl, type ControlState } from "../types/bot-control";

interface Props {
  control: ControlState | null;
  updatedAt: number | null;
  editable: boolean;
  loadError: string | null;
  events: BotEvent[];
  save: (next: ControlState, adminToken: string) => Promise<ControlSaveResult>;
}

type Action = "pause" | "emergency" | "disconnect" | "resume";

const ACTIONS: Record<Action, { label: string; next: ControlState; title: string; text: string; confirm: string; danger: boolean }> = {
  pause: {
    label: "Pausar",
    next: { halt: "pause", disconnect: false },
    title: "Pausar o robô",
    text: "O robô para de abrir operações novas. As posições que já estão abertas continuam com stop e seguem sendo acompanhadas.",
    confirm: "Pausar",
    danger: false,
  },
  emergency: {
    label: "EMERGÊNCIA",
    next: { halt: "emergency", disconnect: false },
    title: "Botão de emergência",
    text: "Bloqueia TODAS as operações novas e fecha a mercado as posições que o próprio robô abriu. Posições abertas por você na Binance não são tocadas (continuam só com o stop).",
    confirm: "Acionar emergência",
    danger: true,
  },
  disconnect: {
    label: "Desconectar conta",
    next: { halt: "emergency", disconnect: true },
    title: "Desconectar a conta da Binance",
    text: "Faz a emergência (bloqueia e fecha as posições do robô) e depois o robô PARA de usar a sua conta: nenhuma consulta de saldo, nenhuma ordem. Ele continua só observando o mercado. Para cortar de vez, revogue também a chave em Binance → Gerenciamento de API.",
    confirm: "Desconectar conta",
    danger: true,
  },
  resume: {
    label: "Liberar / reconectar",
    next: { halt: "none", disconnect: false },
    title: "Liberar o robô",
    text: "O robô volta a operar com as mesmas travas de risco de sempre (e reconecta a conta, se estava desconectada).",
    confirm: "Liberar",
    danger: false,
  },
};

const TONE_COLOR = { ok: "var(--bullish)", warn: "var(--accent)", danger: "var(--bearish)" } as const;

/**
 * Barra de controle do robô: pausa, emergência, desconectar a conta e
 * liberar. Toda mudança pede a senha de administrador (só na memória
 * desta aba) e confirmação. O estado fica no Worker — vale mesmo com o
 * seu computador desligado, e o robô lê a cada ~10 s.
 */
export function EmergencyBar({ control, updatedAt, editable, loadError, events, save }: Props) {
  const [pending, setPending] = useState<Action | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const label = control ? describeControl(control) : null;
  const confirmedAt = updatedAt
    ? events.find((e) => e.type === "control_applied" && e.ts >= updatedAt - 1000)?.ts ?? null
    : null;

  const open = (a: Action) => {
    setPending(a);
    setError(null);
  };
  const cancel = () => {
    setPending(null);
    setToken("");
    setError(null);
  };
  const submit = async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    const r = await save(ACTIONS[pending].next, token.trim());
    setBusy(false);
    if (r.ok) cancel();
    else setError(r.error);
  };

  const visible: Action[] = !control
    ? []
    : control.disconnect
      ? ["resume"]
      : control.halt === "emergency"
        ? ["disconnect", "resume"]
        : control.halt === "pause"
          ? ["emergency", "disconnect", "resume"]
          : ["pause", "emergency", "disconnect"];

  return (
    <section
      aria-label="Controle do robô"
      style={{
        border: `1px solid ${label ? TONE_COLOR[label.tone] : "var(--border)"}`,
        borderRadius: "var(--radius)",
        padding: "10px 12px",
        background: "var(--surface)",
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <strong role="status" style={{ color: label ? TONE_COLOR[label.tone] : "var(--text-muted)", fontSize: 14 }}>
            {label ? label.text : loadError ? "Estado do robô indisponível" : "Lendo estado do robô…"}
          </strong>
          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
            {loadError
              ? `Não consegui ler o controle (${loadError}).`
              : updatedAt
                ? confirmedAt
                  ? `Alterado às ${fmtTime(updatedAt)} · robô confirmou às ${fmtTime(confirmedAt)}.`
                  : `Alterado às ${fmtTime(updatedAt)} · aguardando o robô confirmar (até ~10 s).`
                : "Nenhum bloqueio já acionado."}
          </span>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {visible.map((a) => (
            <button
              key={a}
              type="button"
              className="btn"
              disabled={!editable || busy}
              onClick={() => open(a)}
              style={ACTIONS[a].danger ? { borderColor: "var(--bearish)", color: "var(--bearish)", fontWeight: 600 } : undefined}
            >
              {ACTIONS[a].label}
            </button>
          ))}
        </div>
      </div>

      {!editable && control && (
        <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
          Os botões ficam ligados quando o Worker tem um ADMIN_TOKEN (diferente do INGEST_TOKEN). Veja Ajuda → Senhas.
        </span>
      )}

      {pending && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          style={{ display: "flex", flexDirection: "column", gap: 8, borderTop: "1px solid var(--border)", paddingTop: 8 }}
        >
          <strong style={{ fontSize: 13 }}>{ACTIONS[pending].title}</strong>
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>{ACTIONS[pending].text}</p>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
            Senha de administrador (ADMIN_TOKEN)
            <input className="field-input" type="password" autoComplete="current-password" value={token} onChange={(e) => setToken(e.target.value)} style={{ maxWidth: 280 }} />
          </label>
          {error && (
            <div role="alert" style={{ fontSize: 12, color: "var(--bearish)" }}>
              {error}
            </div>
          )}
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || !token.trim()}
              style={ACTIONS[pending].danger ? { background: "var(--bearish)", borderColor: "var(--bearish)", color: "#fff" } : undefined}
            >
              {busy ? "Enviando…" : ACTIONS[pending].confirm}
            </button>
            <button type="button" className="btn" onClick={cancel} disabled={busy}>
              Cancelar
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
