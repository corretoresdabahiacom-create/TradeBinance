import { useEffect, useState } from "react";
import type { BotSettings, OperationSettings } from "../types/bot-settings";
import { DEFAULT_OPERATION, RISK_PROFILES, type RiskProfileId } from "../types/bot-settings";
import { describeBots, MODE_NAME, type BotStatusRow, type ControlState } from "../types/bot-control";
import type { ControlSaveResult } from "../hooks/useBotControl";
import type { SaveResult } from "../hooks/usePatternData";
import { HelpLink } from "../help/HelpContext";
import { useAdminSession } from "../lib/admin-session";
import { fetchMinEntries } from "../lib/min-entry";
import type { BotEvent } from "../hooks/useBotEvents";
import { AdminLock } from "./AdminLock";
import { AiGate } from "./AiGate";
import { SymbolPicker } from "./SymbolPicker";

interface Props {
  settings: BotSettings | null;
  saveSettings: (next: BotSettings, token: string) => Promise<SaveResult>;
  control: ControlState | null;
  saveControl: (next: ControlState, token: string) => Promise<ControlSaveResult>;
  bots: BotStatusRow[];
  loadError: string | null;
  editable: boolean;
  events: BotEvent[];
}

const PROFILE_NAME: Record<RiskProfileId, string> = { conservador: "Conservador", moderado: "Moderado", agressivo: "Agressivo" };
const n = (v: number) => v.toLocaleString("pt-BR");
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const muted: React.CSSProperties = { fontSize: 12, color: "var(--text-muted)" };
const danger: React.CSSProperties = { borderColor: "var(--bearish)", color: "var(--bearish)" };

type Risky = "emergency" | "off";
const CONFIRM: Record<Risky, { title: string; text: string; button: string }> = {
  emergency: {
    title: "Acionar a emergência?",
    text: "Fecha a mercado as operações que o robô abriu e bloqueia entradas novas. Ele continua lendo o mercado.",
    button: "Fechar tudo e bloquear",
  },
  off: {
    title: "Desligar o robô?",
    text: "Fecha a mercado as operações que ele abriu, sai da conta da Binance e para de ler o mercado. O que você abriu à mão na Binance não é tocado. Ao religar, ele volta pausado.",
    button: "Fechar tudo e desligar",
  },
};

/**
 * Cabine do robô, sempre visível no computador: estado, ligar, pausar, emergência, desligar, modelo de risco, valor das
 * entradas e horário. O valor começa em 0 (só sinaliza) e é um TETO: o tamanho pelo risco do modelo vale se for menor.
 */
export function RobotOperationPanel({ settings, saveSettings, control, saveControl, bots, loadError, editable, events }: Props) {
  const admin = useAdminSession();
  const op: OperationSettings = { ...DEFAULT_OPERATION, ...settings?.operation };
  const [value, setValue] = useState(String(op.tradeValueUsd));
  const [sched, setSched] = useState(op.schedule);
  const [early, setEarly] = useState(op.earlyEntry);
  const [profile, setProfile] = useState(op.profile);
  const [closeAtEnd, setCloseAtEnd] = useState(op.closeAtEnd);
  const [symbols, setSymbols] = useState(op.symbols ?? []);
  const [claudeMax, setClaudeMax] = useState(String(op.claudeMaxUsd ?? 2));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [minNote, setMinNote] = useState<{ ok: boolean; text: string } | null>(null);
  /** Mínimo que serve para todas as moedas, lido da Binance; 100 enquanto não foi consultado. */
  const [minValue, setMinValue] = useState(100);
  const [minBusy, setMinBusy] = useState(false);
  const [confirming, setConfirming] = useState<Risky | null>(null);

  // Configuração nova vinda do Worker (outra aba/aparelho): atualiza os campos.
  const opKey = JSON.stringify(op);
  useEffect(() => {
    setValue(String(op.tradeValueUsd));
    setSched(op.schedule);
    setEarly(op.earlyEntry);
    setProfile(op.profile);
    setCloseAtEnd(op.closeAtEnd);
    setSymbols(op.symbols ?? []);
    setClaudeMax(String(op.claudeMaxUsd ?? 2));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opKey]);

  const amount = Number(value.replace(",", "."));
  const valueOk = Number.isFinite(amount) && amount >= 0 && amount <= 10_000_000;
  const schedOk = !sched.enabled || (HHMM.test(sched.start) && HHMM.test(sched.end) && sched.start !== sched.end);
  const claudeUsd = Number(claudeMax.replace(",", "."));
  const claudeOk = claudeUsd >= 0 && claudeUsd <= 50; // NaN também reprova
  const next: OperationSettings = { tradeValueUsd: valueOk ? Math.round(amount * 100) / 100 : 0, schedule: sched, earlyEntry: early, profile, closeAtEnd, symbols, claudeMaxUsd: claudeOk ? claudeUsd : 0 };
  const dirty = settings !== null && JSON.stringify(next) !== JSON.stringify({ tradeValueUsd: op.tradeValueUsd, schedule: op.schedule, earlyEntry: op.earlyEntry, profile: op.profile, closeAtEnd: op.closeAtEnd, symbols: op.symbols ?? [], claudeMaxUsd: op.claudeMaxUsd ?? 2 });
  const robot = bots.find((b) => b.mode !== null && b.symbols.length > 0);
  /** Sem escolha salva no painel, valem as moedas que o robô está operando (BOT_SYMBOLS). */
  const shownSymbols = symbols.length > 0 ? symbols : (robot?.symbols ?? []);
  const limits = RISK_PROFILES[profile];
  const running = control ? !control.stopAll && !control.disconnect && control.halt === "none" : false;
  const state: { text: string; color: string } = !control
    ? { text: loadError ? `Sem contato com o Worker (${loadError})` : "Lendo o estado…", color: "var(--text-muted)" }
    : control.stopAll
      ? { text: "Desligado", color: "var(--text-muted)" }
      : control.disconnect
        ? { text: "Conta desconectada", color: "var(--bearish)" }
        : control.halt === "emergency"
          ? { text: "Emergência: entradas bloqueadas", color: "var(--bearish)" }
          : control.halt === "pause"
            ? { text: "Pausado", color: "var(--accent)" }
            : op.tradeValueUsd > 0
              ? { text: "Ligado", color: "var(--bullish)" }
              : { text: "Ligado, só sinaliza (valor 0)", color: "var(--accent)" };
  const usable = editable && !!admin.token && !busy;

  async function run(fn: (token: string) => Promise<{ ok: boolean; error?: string; errors?: string[] }>, okText: string) {
    if (!admin.token) return setMsg({ ok: false, text: "O painel travou. Destrave de novo." });
    setBusy(true);
    setMsg(null);
    const r = await fn(admin.token);
    setBusy(false);
    setConfirming(null);
    setMsg(r.ok ? { ok: true, text: okText } : { ok: false, text: r.error ?? (r.errors ?? []).join(" ") });
  }
  const setControl = (change: Partial<ControlState>, okText: string) =>
    run(async (token) => (control ? saveControl({ ...control, ...change }, token) : { ok: false, error: "O estado do robô ainda não carregou." }), okText);

  const start = () =>
    control?.stopAll
      ? // Depois de desligar, volta sempre PAUSADO: operar é um segundo clique.
        setControl({ halt: "pause", disconnect: false, stopAll: false }, "Religando, ainda pausado. Quando quiser que ele opere, clique em Ligar.")
      : setControl({ halt: "none", disconnect: false }, "Ligado. O robô confirma em até 10 s.");
  const pause = () => setControl({ halt: "pause", disconnect: false }, "Pausado: não abre mais nada. As operações abertas seguem com stop.");
  const doRisky = (r: Risky) =>
    r === "off"
      ? setControl({ halt: "emergency", disconnect: true, stopAll: true }, "Desligando: o robô fecha as operações dele e sai da Binance.")
      : setControl({ halt: "emergency", disconnect: false }, "Emergência acionada: fechando as operações do robô.");
  const save = () =>
    run(async (token) => (settings ? saveSettings({ ...settings, operation: next }, token) : { ok: false, error: "A configuração ainda não carregou." }), "Salvo. O robô aplica em até 1 minuto.");

  const applyMinimum = async () => {
    setMinBusy(true);
    try {
      const mins = await fetchMinEntries(shownSymbols.length > 0 ? shownSymbols : ["BTCUSDT"]);
      const top = Math.max(...mins.map((m) => m.value));
      setValue(String(top));
      setMinValue(top);
      setMinNote({ ok: true, text: `Mínimo agora: ${mins.map((m) => `${m.symbol.replace("USDT", "")} ${n(m.value)}`).join(" · ")}. Coloquei ${n(top)}, que serve para todas. Falta salvar.` });
    } catch (err) {
      setMinNote({ ok: false, text: `Não consegui ler os mínimos da Binance (${(err as Error).message}).` });
    } finally {
      setMinBusy(false);
    }
  };

  return (
    <section aria-label="Robô" className="panel">
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
        <strong role="status" style={{ fontSize: 16, color: state.color }}>
          ● {state.text}
        </strong>
        <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
          <span className="badge" style={{ color: control?.mode === "live" ? "var(--bearish)" : "var(--text-muted)" }}>{MODE_NAME[control?.mode ?? "paper"]}</span>
          <HelpLink section="robo-operacao" label="Robô" />
        </span>
      </div>
      {describeBots(bots, Date.now(), control).map((l) => (
        <div key={l.key} style={{ ...muted, color: l.stale ? "var(--bearish)" : "var(--text-muted)" }}>
          {l.text} · {l.seen}
        </div>
      ))}
      {bots.length === 0 && <div style={muted}>O robô no Railway ainda não deu sinal.</div>}
      {!editable && control && <div style={{ ...muted, color: "var(--bearish)" }}>Botões desligados: o Worker está sem ADMIN_TOKEN (Ajuda → Senhas).</div>}
      <SymbolPicker value={shownSymbols} onChange={setSymbols} changed={JSON.stringify(symbols) !== JSON.stringify(op.symbols ?? [])} />
      {editable && <AdminLock />}

      <div className="robot-buttons">
        <button type="button" className="btn btn-primary" disabled={!usable || !control || running} onClick={() => void start()}>
          {control?.stopAll ? "▶ Religar" : "▶ Ligar"}
        </button>
        <button type="button" className="btn" disabled={!usable || !running} onClick={() => void pause()}>
          ❚❚ Pausar
        </button>
        <button type="button" className="btn" style={danger} disabled={!usable || !control || control.stopAll || control.halt === "emergency"} onClick={() => setConfirming("emergency")}>
          ⚠ Emergência
        </button>
        <button type="button" className="btn" style={danger} disabled={!usable || !control || control.stopAll} onClick={() => setConfirming("off")}>
          ■ Desligar
        </button>
      </div>
      {confirming && (
        <div role="alertdialog" aria-label={CONFIRM[confirming].title} style={{ display: "flex", flexDirection: "column", gap: 6, padding: 10, border: "1px solid var(--bearish)", borderRadius: "var(--radius)" }}>
          <strong style={{ fontSize: 13 }}>{CONFIRM[confirming].title}</strong>
          <span style={muted}>{CONFIRM[confirming].text}</span>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button type="button" className="btn" disabled={!usable} onClick={() => void doRisky(confirming)} style={{ background: "var(--bearish)", borderColor: "var(--bearish)", color: "#fff" }}>
              {busy ? "Enviando…" : CONFIRM[confirming].button}
            </button>
            <button type="button" className="btn" onClick={() => setConfirming(null)} disabled={busy}>
              Cancelar
            </button>
          </div>
        </div>
      )}
      {msg && (
        <div role={msg.ok ? "status" : "alert"} style={{ fontSize: 12, color: msg.ok ? "var(--bullish)" : "var(--bearish)" }}>
          {msg.text}
        </div>
      )}

      <AiGate ai={robot?.ai} events={events} limit={claudeMax} onLimit={setClaudeMax} />
      {!claudeOk && <div role="alert" className="field-error">O limite da Claude vai de 0 a 50 dólares por mês.</div>}

      <hr style={{ border: 0, borderTop: "1px solid var(--border)", width: "100%", margin: 0 }} />

      <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, fontSize: 13 }}>
        Valor de cada entrada (USDT)
        <input className="field-input" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!valueOk} style={{ width: 96, textAlign: "right" }} />
      </label>
      <button type="button" className="btn" disabled={minBusy} onClick={() => void applyMinimum()}>
        {minBusy ? "Consultando a Binance…" : "Usar o valor mínimo"}
      </button>
      {minNote && (
        <span role={minNote.ok ? "status" : "alert"} style={{ ...muted, color: minNote.ok ? "var(--text-muted)" : "var(--bearish)" }}>
          {minNote.text}
        </span>
      )}
      {valueOk && amount > 0 && amount < minValue && (
        <div role="status" className="field-error">
          Valor baixo: a Binance pode recusar entradas em alguma das moedas. Clique em “Usar o valor mínimo”.
        </div>
      )}
      <div role="group" aria-label="Modelo do robô" className="profile-toggle">
        {(Object.keys(RISK_PROFILES) as RiskProfileId[]).map((id) => (
          <button key={id} type="button" className="chip-toggle" aria-pressed={profile === id} onClick={() => setProfile(id)}>
            {PROFILE_NAME[id]}
          </button>
        ))}
      </div>
      <span style={muted}>
        Risco de {n(limits.riskPerTradePct)}% da banca por operação. Para no dia ao perder {n(limits.maxDailyLossPct)}%. Até {limits.maxOpenPositions} aberta(s) e {limits.maxTradesPerDay} por dia. Pausa de {limits.cooldownMin} min após perda.
      </span>
      <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
        <input type="checkbox" checked={sched.enabled} onChange={(e) => setSched({ ...sched, enabled: e.target.checked })} />
        Ligar e desligar por horário
      </label>
      {sched.enabled && (
        <>
          <div style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
            das
            <input className="field-input" type="time" aria-label="Liga às (Brasília)" value={sched.start} onChange={(e) => setSched({ ...sched, start: e.target.value })} style={{ flex: 1, minWidth: 0 }} />
            às
            <input className="field-input" type="time" aria-label="Desliga às (Brasília)" value={sched.end} onChange={(e) => setSched({ ...sched, end: e.target.value })} style={{ flex: 1, minWidth: 0 }} />
          </div>
          {!schedOk && <div className="field-error">Início e fim precisam ser diferentes.</div>}
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
            <input type="checkbox" checked={closeAtEnd} onChange={(e) => setCloseAtEnd(e.target.checked)} />
            Fechar as operações do robô no fim
          </label>
        </>
      )}
      <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }} title="Só nas combinações aprovadas no teste com velas de 1 minuto reais; nas demais ele espera a vela fechar.">
        <input type="checkbox" checked={early} onChange={(e) => setEarly(e.target.checked)} />
        Entrar antes de a vela fechar
      </label>
      <button type="button" className={`btn ${dirty ? "btn-primary" : ""}`} disabled={!usable || !dirty || !valueOk || !schedOk || !claudeOk} onClick={() => void save()}>
        {busy ? "Salvando…" : dirty ? "Salvar alterações" : "Tudo salvo"}
      </button>
      <span style={{ ...muted, fontSize: 11 }}>Usa só o saldo livre da banca, sem empréstimo. Valor 0 = só sinaliza.</span>
    </section>
  );
}
