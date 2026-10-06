import { useState } from "react";
import { useAdminSession } from "../lib/admin-session";
import type { BotEvent } from "../hooks/useBotEvents";
import type { ControlSaveResult } from "../hooks/useBotControl";
import { fmtTime } from "../lib/format";
import {
  MODE_HINT,
  MODE_NAME,
  TRADING_MODES,
  describeBots,
  describeControl,
  modeMismatch,
  type BotStatusRow,
  type ControlState,
  type TradingMode,
} from "../types/bot-control";

interface Props {
  control: ControlState | null;
  bots: BotStatusRow[];
  updatedAt: number | null;
  editable: boolean;
  loadError: string | null;
  events: BotEvent[];
  save: (next: ControlState, adminToken: string) => Promise<ControlSaveResult>;
}

type Action = "pause" | "emergency" | "disconnect" | "stopAll" | "resume";
type Pending = { kind: "action"; action: Action } | { kind: "mode"; mode: TradingMode };

interface ActionSpec {
  label: string;
  next: (c: ControlState) => ControlState;
  title: string;
  text: string;
  confirm: string;
  danger: boolean;
}

const ACTIONS: Record<Action, ActionSpec> = {
  pause: {
    label: "Pausar",
    next: (c) => ({ ...c, halt: "pause", disconnect: false, stopAll: false }),
    title: "Pausar o robô",
    text: "O robô para de abrir operações novas. As posições que já estão abertas continuam com stop e seguem sendo acompanhadas.",
    confirm: "Pausar",
    danger: false,
  },
  emergency: {
    label: "EMERGÊNCIA",
    next: (c) => ({ ...c, halt: "emergency", disconnect: false, stopAll: false }),
    title: "Botão de emergência",
    text: "Bloqueia TODAS as operações novas e fecha a mercado as posições que o próprio robô abriu. Posições abertas por você na Binance não são tocadas (continuam só com o stop).",
    confirm: "Acionar emergência",
    danger: true,
  },
  disconnect: {
    label: "Desconectar conta",
    next: (c) => ({ ...c, halt: "emergency", disconnect: true, stopAll: false }),
    title: "Desconectar a conta da Binance",
    text: "Faz a emergência (bloqueia e fecha as posições do robô) e depois o robô PARA de usar a sua conta: nenhuma consulta de saldo, nenhuma ordem. Ele CONTINUA coletando o mercado e enviando dados ao painel. Para sair da conta E parar o envio de dados, use PARAR TUDO. Para cortar de vez, revogue também a chave em Binance → Gerenciamento de API.",
    confirm: "Desconectar conta",
    danger: true,
  },
  stopAll: {
    label: "PARAR TUDO",
    next: (c) => ({ ...c, halt: "emergency", disconnect: true, stopAll: true }),
    title: "Parar tudo",
    text: "Todos os robôs ligados a este painel: fecham as posições que eles abriram, SAEM da conta da Binance (desconectam), param de ler candles e de coletar o mercado, e deixam de enviar dados (Railway → Worker). Consultam este painel só por 1 minuto e depois param de perguntar. Posições abertas por você na Binance não são tocadas (ficam só com o stop). A coleta de dados do mercado fica com um buraco no período parado.",
    confirm: "Parar tudo",
    danger: true,
  },
  resume: {
    label: "Liberar / reconectar",
    next: (c) => ({ ...c, halt: c.stopAll ? "pause" : "none", disconnect: false, stopAll: false }),
    title: "Liberar o robô",
    text: "O robô volta a operar com as mesmas travas de risco de sempre (e reconecta a conta, se estava desconectada).",
    confirm: "Liberar",
    danger: false,
  },
};

const MODE_TEXT: Record<TradingMode, string> = {
  paper: "PAPER é a conta demo: preços reais, saldo virtual que continua entre reinícios, nenhuma ordem enviada à Binance.",
  testnet:
    "TESTNET: ordens na rede de testes da Binance (dinheiro de mentira). Exige as chaves da testnet no connector (Railway): BINANCE_TESTNET_API_KEY e BINANCE_TESTNET_API_SECRET.",
  live:
    "ATENÇÃO: dinheiro REAL. Exige BINANCE_API_KEY, BINANCE_API_SECRET e LIVE_TRADING_CONFIRM no connector (Railway) — sem isso o robô não troca e segue no modo atual.",
};

/** Religar depois de PARAR TUDO é diferente de Liberar: o robô volta PAUSADO e só opera quando o usuário mandar. */
const RESUME_AFTER_STOP: ActionSpec = {
  ...ACTIONS.resume,
  label: "Religar tudo",
  title: "Religar tudo",
  text: "Religa a leitura de mercado e a conta, mas o robô volta PAUSADO: ele NÃO opera sozinho. Quando quiser que ele opere, use Liberar. Se você escolheu outro modo enquanto estava parado, é ele que sobe agora. Se o serviço ficou dormindo (parado há mais de 1 minuto), reinicie-o no Railway depois de religar.",
  confirm: "Religar tudo",
};
const specOf = (a: Action, c: ControlState | null): ActionSpec => (a === "resume" && c?.stopAll ? RESUME_AFTER_STOP : ACTIONS[a]);

const TONE_COLOR = { ok: "var(--bullish)", warn: "var(--accent)", danger: "var(--bearish)", muted: "var(--text-muted)" } as const;
const MODE_COLOR: Record<TradingMode, string> = { paper: "var(--text)", testnet: "var(--accent)", live: "var(--bearish)" };

/** O modo só muda com tudo parado (PARAR TUDO); religar e liberar são passos manuais depois. */
const modeNext = (c: ControlState, mode: TradingMode): ControlState => ({ ...c, mode });

/**
 * Barra de controle do robô: mostra QUEM está trabalhando agora (modo, símbolo,
 * estado), deixa escolher Paper/Testnet/Real e traz pausa, emergência,
 * desconectar, PARAR TUDO e liberar. Toda mudança pede a senha de
 * administrador (só na memória desta aba) e confirmação. O estado fica no
 * Worker — vale mesmo com o seu computador desligado, e o robô lê a cada ~10 s.
 */
export function EmergencyBar({ control, bots, updatedAt, editable, loadError, events, save }: Props) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [typedToken, setToken] = useState(""); // só na memória desta aba
  const admin = useAdminSession();
  const token = admin.token ?? typedToken;
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const now = Date.now();
  const label = control ? describeControl(control) : null;
  const lines = describeBots(bots, now, control);
  const mismatch = modeMismatch(control, bots, now);
  const confirmedAt = updatedAt ? events.find((e) => e.type === "control_applied" && e.ts >= updatedAt - 1000)?.ts ?? null : null;
  // Última explicação do robô sobre a troca de modo (chave faltando, posição aberta...).
  const modeProblem = mismatch
    ? events.find((e) => e.type === "error" && new RegExp(`(Troca para|Modo) ${mismatch.wanted.toUpperCase()}( N[ÃA]O foi ligado| adiada|:)`).test(e.message))?.message ?? null
    : null;
  const selectedMode: TradingMode = control?.mode ?? "paper"; // padrão: Paper (conta demo)
  const stopped = control?.stopAll === true;
  // Parado há mais de 1 min: o robô deixou de consultar o painel.
  const asleep = (stopped && updatedAt !== null && now - updatedAt > 60_000) || bots.some((b) => b.state === "stopped" && now - b.seenAt > 120_000 && !stopped);

  const open = (p: Pending) => {
    setPending(p);
    setError(null);
    setTyped("");
  };
  const cancel = () => {
    setPending(null);
    setToken("");
    setTyped("");
    setError(null);
  };
  const needsTyping = pending?.kind === "mode" && pending.mode === "live";
  const spec = pending?.kind === "action" ? specOf(pending.action, control) : null;
  const submit = async () => {
    if (!pending || !control) return;
    setBusy(true);
    setError(null);
    const next = pending.kind === "action" ? specOf(pending.action, control).next(control) : modeNext(control, pending.mode);
    const r = await save(next, token.trim());
    setBusy(false);
    if (r.ok) cancel();
    else setError(r.error);
  };

  const visible: Action[] = !control
    ? []
    : control.stopAll
      ? ["resume"]
      : control.disconnect
        ? ["stopAll", "resume"]
        : control.halt === "emergency"
          ? ["disconnect", "stopAll", "resume"]
          : control.halt === "pause"
            ? ["emergency", "disconnect", "stopAll", "resume"]
            : ["pause", "emergency", "disconnect", "stopAll"];
  const danger = (a: Action) => specOf(a, control).danger;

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
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          {control?.stopAll && (
            <span
              title="Com PARAR TUDO a conta já está desconectada e o Railway não envia mais dados."
              style={{ fontSize: 12, fontWeight: 600, padding: "4px 10px", border: "1px solid var(--border)", borderRadius: 999, color: "var(--text-muted)" }}
            >
              🔌 Conta desconectada · envio de dados parado
            </span>
          )}
          {visible.map((a) => (
            <button
              key={a}
              type="button"
              className="btn"
              disabled={!editable || busy}
              onClick={() => open({ kind: "action", action: a })}
              style={danger(a) ? { borderColor: "var(--bearish)", color: "var(--bearish)", fontWeight: 600 } : undefined}
            >
              {specOf(a, control).label}
            </button>
          ))}
        </div>
      </div>

      {/* Quem está trabalhando agora */}
      <div aria-label="Robô trabalhando agora" style={{ display: "flex", flexDirection: "column", gap: 3, borderTop: "1px solid var(--border)", paddingTop: 6 }}>
        <span style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.03em" }}>Trabalhando agora</span>
        {lines.length === 0 ? (
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
            {loadError ? "—" : "Nenhum robô avisou ainda. O connector envia o status a cada ~30 s depois que ligar."}
          </span>
        ) : (
          lines.map((l) => (
            <div key={l.key} style={{ fontSize: 13, lineHeight: 1.5 }}>
              <span aria-hidden style={{ color: TONE_COLOR[l.tone], marginRight: 6 }}>
                ●
              </span>
              <strong style={{ color: l.mode ? MODE_COLOR[l.mode] : "var(--text)" }}>{l.text}</strong>{" "}
              <span style={{ fontSize: 11, color: l.stale ? "var(--accent)" : "var(--text-muted)" }}>· {l.seen}</span>
            </div>
          ))
        )}
        {asleep && (
          <div role="status" style={{ fontSize: 12, color: "var(--accent)" }}>
            Parado há mais de 1 minuto: o robô deixou de consultar o painel (de propósito). Para ele voltar: Religar tudo aqui e reiniciar o serviço no Railway
            (Deployments → ⋯ → Restart). Ele volta pausado.
          </div>
        )}
        {mismatch && (
          <div role="status" style={{ fontSize: 12, color: "var(--accent)" }}>
            Você pediu {MODE_NAME[mismatch.wanted].toUpperCase()}, mas o robô ainda roda em {mismatch.running ? MODE_NAME[mismatch.running].toUpperCase() : "—"}.
            {modeProblem ? ` ${modeProblem}` : " Aguardando o robô trocar (até ~10 s)."}
          </div>
        )}
      </div>

      {/* Escolha do modo */}
      <div role="group" aria-label="Modo de operação" style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Modo:</span>
        {TRADING_MODES.map((m) => {
          const active = selectedMode === m;
          return (
            <button
              key={m}
              type="button"
              className="btn"
              aria-pressed={active}
              title={MODE_HINT[m]}
              disabled={!editable || busy || !control || active || !stopped}
              onClick={() => open({ kind: "mode", mode: m })}
              style={active ? { borderColor: MODE_COLOR[m], color: MODE_COLOR[m], fontWeight: 700 } : undefined}
            >
              {MODE_NAME[m]}
            </button>
          );
        })}
        <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
          {MODE_HINT[selectedMode]}
          {control && !stopped ? " · para trocar: PARAR TUDO → escolha o modo → Religar tudo → Liberar" : ""}
        </span>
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
          <strong style={{ fontSize: 13 }}>{spec ? spec.title : `Escolher o modo ${MODE_NAME[(pending as { mode: TradingMode }).mode].toUpperCase()}`}</strong>
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>{spec ? spec.text : MODE_TEXT[(pending as { mode: TradingMode }).mode]}</p>
          {pending.kind === "mode" && (
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>
              Isto só guarda a escolha. O robô NÃO troca sozinho: o modo novo sobe quando você usar <strong>Religar tudo</strong> (ele volta pausado) e,
              depois, <strong>Liberar</strong> para operar.
            </p>
          )}
          {needsTyping && (
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              Digite REAL para confirmar que entende que é dinheiro de verdade
              <input className="field-input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" style={{ maxWidth: 160 }} />
            </label>
          )}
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
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || !token.trim() || (needsTyping && typed.trim().toUpperCase() !== "REAL")}
              style={
                (spec ? spec.danger : pending.kind === "mode" && pending.mode === "live")
                  ? { background: "var(--bearish)", borderColor: "var(--bearish)", color: "#fff" }
                  : undefined
              }
            >
              {busy ? "Enviando…" : spec ? spec.confirm : `Escolher ${MODE_NAME[(pending as { mode: TradingMode }).mode]}`}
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
