import { useEffect, useState } from "react";
import type { BotSettings, OperationSettings } from "../types/bot-settings";
import { DEFAULT_OPERATION, RISK_PROFILES, type RiskProfileId } from "../types/bot-settings";
import type { ControlState } from "../types/bot-control";
import type { ControlSaveResult } from "../hooks/useBotControl";
import type { SaveResult } from "../hooks/usePatternData";
import { useAdminSession } from "../lib/admin-session";

interface Props {
  settings: BotSettings | null;
  saveSettings: (next: BotSettings, token: string) => Promise<SaveResult>;
  control: ControlState | null;
  saveControl: (next: ControlState, token: string) => Promise<ControlSaveResult>;
  editable: boolean;
}

const PROFILE_NAME: Record<RiskProfileId, string> = { conservador: "Conservador", moderado: "Moderado", agressivo: "Agressivo" };
const n = (v: number) => v.toLocaleString("pt-BR");

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Iniciar / Finalizar o robô, horário de operação, valor por operação e entrada com a vela em movimento.
 *  - Iniciar = o robô pode abrir operações (Liberar). Finalizar = não abre mais nada (as posições abertas seguem com stop).
 *  - Valor por operação começa em 0: com 0 o robô SÓ SINALIZA. É um TETO — o tamanho pelo risco do .env vale se for menor.
 */
export function RobotOperationPanel({ settings, saveSettings, control, saveControl, editable }: Props) {
  const admin = useAdminSession();
  const op: OperationSettings = { ...DEFAULT_OPERATION, ...settings?.operation };
  const [value, setValue] = useState(String(op.tradeValueUsd));
  const [sched, setSched] = useState(op.schedule);
  const [early, setEarly] = useState(op.earlyEntry);
  const [profile, setProfile] = useState(op.profile);
  const [closeAtEnd, setCloseAtEnd] = useState(op.closeAtEnd);
  const [pwd, setPwd] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);

  // Configuração nova vinda do Worker (outra aba/aparelho): atualiza os campos.
  const opKey = JSON.stringify(op);
  useEffect(() => {
    setValue(String(op.tradeValueUsd));
    setSched(op.schedule);
    setEarly(op.earlyEntry);
    setProfile(op.profile);
    setCloseAtEnd(op.closeAtEnd);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opKey]);

  const token = admin.token ?? pwd.trim();
  const amount = Number(value.replace(",", "."));
  const valueOk = Number.isFinite(amount) && amount >= 0 && amount <= 10_000_000;
  const schedOk = HHMM.test(sched.start) && HHMM.test(sched.end) && sched.start !== sched.end;
  const next: OperationSettings = { tradeValueUsd: valueOk ? Math.round(amount * 100) / 100 : 0, schedule: sched, earlyEntry: early, profile, closeAtEnd };
  const limits = RISK_PROFILES[profile];
  const dirty = JSON.stringify(next) !== opKey;
  const running = control ? !control.stopAll && !control.disconnect && control.halt === "none" : false;
  const stateText = !control
    ? "estado desconhecido"
    : control.stopAll
      ? "DESLIGADO — operações fechadas e fora da Binance"
      : control.disconnect
        ? "conta desconectada"
        : control.halt === "emergency"
          ? "em EMERGÊNCIA"
          : control.halt === "pause"
            ? "pausado (não abre operações)"
            : op.tradeValueUsd > 0
              ? "LIGADO — pode abrir operações"
              : "ligado, mas valor por operação = 0 (só sinaliza)";

  async function run(fn: () => Promise<{ ok: boolean; error?: string; errors?: string[] }>, okText: string) {
    if (!token) return setMsg({ ok: false, text: "Destrave (30 min) ou digite a senha de administrador." });
    setBusy(true);
    setMsg(null);
    const r = await fn();
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: okText } : { ok: false, text: r.error ?? (r.errors ?? []).join(" ") });
  }

  const startStop = (start: boolean) =>
    run(async () => {
      if (!control) return { ok: false, error: "Estado do robô ainda não carregou." };
      const r = await saveControl({ ...control, halt: start ? "none" : "pause", disconnect: false }, token);
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    }, start ? "Robô ligado. Ele confirma em até ~10 s." : "Robô pausado: não abre mais operações (as abertas seguem com stop).");

  /** Depois de desligar, volta sempre PAUSADO: ligar para operar é um segundo clique. */
  const wake = () =>
    run(async () => {
      if (!control) return { ok: false, error: "Estado do robô ainda não carregou." };
      const r = await saveControl({ ...control, halt: "pause", disconnect: false, stopAll: false }, token);
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    }, "Religando, ainda pausado. Quando quiser que ele opere, clique em Ligar robô.");

  /** Robô parado: desconecta a conta E para a coleta/envio de dados (é o PARAR TUDO). */
  const disconnectAll = () =>
    run(async () => {
      if (!control) return { ok: false, error: "Estado do robô ainda não carregou." };
      const r = await saveControl({ ...control, halt: "emergency", disconnect: true, stopAll: true }, token);
      if (r.ok) setConfirmOff(false);
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    }, "Desligando: o robô fecha as operações que abriu e sai da Binance.");

  const saveOp = () =>
    run(async () => {
      if (!settings) return { ok: false, error: "Configuração ainda não carregou." };
      const r = await saveSettings({ ...settings, operation: next }, token);
      return r.ok ? { ok: true } : { ok: false, errors: r.errors };
    }, "Salvo. O robô aplica em até 1 minuto.");

  return (
    <section aria-label="Operação do robô" style={{ display: "flex", flexDirection: "column", gap: 10, border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: 12 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <strong style={{ fontSize: 13 }}>Robô:</strong>
        <span style={{ fontSize: 13, color: running && op.tradeValueUsd > 0 ? "var(--bullish)" : "var(--text-muted)", fontWeight: 600 }}>{stateText}</span>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn btn-primary" disabled={!editable || busy || !control || running} onClick={() => void (control?.stopAll ? wake() : startStop(true))} style={{ minWidth: 150 }}>
          {control?.stopAll ? "Religar (volta pausado)" : "▶ Ligar robô"}
        </button>
        <button type="button" className="btn" disabled={!editable || busy || !control || control.stopAll || !running} onClick={() => void startStop(false)} style={{ minWidth: 150 }}>
          ❚❚ Pausar robô
        </button>
        {control && !control.stopAll && !confirmOff && (
          <button
            type="button"
            className="btn"
            disabled={!editable || busy}
            onClick={() => setConfirmOff(true)}
            style={{ borderColor: "var(--bearish)", color: "var(--bearish)", fontWeight: 600 }}
            title="Fecha as operações do robô, sai da conta da Binance e para de ler o mercado."
          >
            ⏻ Desligar robô
          </button>
        )}
      </div>
      {confirmOff && control && !control.stopAll && (
        <div role="alertdialog" aria-label="Confirmar desligamento" style={{ display: "flex", flexDirection: "column", gap: 6, padding: 10, border: "1px solid var(--bearish)", borderRadius: "var(--radius)" }}>
          <strong style={{ fontSize: 13 }}>Desligar o robô?</strong>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
            Ele fecha a mercado as operações que abriu, sai da conta da Binance e para de ler o mercado. Operações que você abriu à mão na Binance não
            são tocadas. Para voltar, clique em Religar: ele volta pausado. Sem STOP_WAKE_MINUTES no Railway, depois de 1 minuto também é preciso reiniciar o serviço lá.
          </span>
          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" className="btn" disabled={busy || !token} onClick={() => void disconnectAll()} style={{ background: "var(--bearish)", borderColor: "var(--bearish)", color: "#fff", fontWeight: 600 }}>
              {busy ? "Desligando…" : "Fechar tudo e desligar"}
            </button>
            <button type="button" className="btn" onClick={() => setConfirmOff(false)} disabled={busy}>
              Cancelar
            </button>
          </div>
          {!token && <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Destrave (30 min) ou digite a senha abaixo.</span>}
        </div>
      )}

      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 6 }}>
        <legend style={{ fontSize: 12, padding: 0, marginBottom: 4 }}>Modelo do robô</legend>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {(Object.keys(RISK_PROFILES) as RiskProfileId[]).map((id) => (
            <button key={id} type="button" className="chip-toggle" aria-pressed={profile === id} onClick={() => setProfile(id)}>
              {PROFILE_NAME[id]}
            </button>
          ))}
        </div>
        <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
          Arrisca até {n(limits.riskPerTradePct)}% da banca por operação · para no dia ao perder {n(limits.maxDailyLossPct)}% · até {limits.maxOpenPositions} aberta(s) ao mesmo tempo · até {limits.maxTradesPerDay} por dia · pausa de {limits.cooldownMin} min depois de uma perda
        </span>
      </fieldset>

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
          Valor de cada entrada (USDT)
          <input className="field-input" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} style={{ width: 140, borderColor: valueOk ? undefined : "var(--bearish)" }} />
        </label>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
          <input type="checkbox" checked={sched.enabled} onChange={(e) => setSched({ ...sched, enabled: e.target.checked })} />
          Ligar e desligar por horário
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
          Liga às (Brasília)
          <input className="field-input" type="time" value={sched.start} onChange={(e) => setSched({ ...sched, start: e.target.value })} disabled={!sched.enabled} style={{ width: 110 }} />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
          Desliga às (Brasília)
          <input className="field-input" type="time" value={sched.end} onChange={(e) => setSched({ ...sched, end: e.target.value })} disabled={!sched.enabled} style={{ width: 110 }} />
        </label>
      </div>
      <label style={{ display: "flex", gap: 6, alignItems: "flex-start", fontSize: 12 }}>
        <input type="checkbox" checked={closeAtEnd} disabled={!sched.enabled} onChange={(e) => setCloseAtEnd(e.target.checked)} style={{ marginTop: 3 }} />
        <span>Na hora de desligar, fechar a mercado as operações que o robô abriu. Desmarcado, elas seguem com stop e alvo.</span>
      </label>
      <label style={{ display: "flex", gap: 6, alignItems: "flex-start", fontSize: 12 }}>
        <input type="checkbox" checked={early} onChange={(e) => setEarly(e.target.checked)} style={{ marginTop: 3 }} />
        <span>
          Entrar com a vela em movimento (antes de fechar) — <strong>só</strong> nas combinações que o robô aprovou no teste com velas de 1 minuto
          reais da Binance; nas demais continua esperando a vela fechar. Os pré-sinais aparecem no gráfico mesmo com isto desligado.
        </span>
      </label>
      <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
        {!admin.token && (
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
            Senha de administrador
            <input className="field-input" type="password" autoComplete="current-password" value={pwd} onChange={(e) => setPwd(e.target.value)} style={{ width: 200 }} />
          </label>
        )}
        {admin.token && <span style={{ fontSize: 12, color: "var(--bullish)" }}>🔓 Destravado</span>}
        <button type="button" className="btn btn-primary" disabled={!editable || busy || !dirty || !valueOk || (sched.enabled && !schedOk)} onClick={() => void saveOp()}>
          {busy ? "Salvando…" : "Salvar modelo, valor e horário"}
        </button>
      </div>
      {!schedOk && sched.enabled && <div style={{ fontSize: 11, color: "var(--bearish)" }}>Horário inválido: início e fim em HH:MM e diferentes.</div>}
      {msg && (
        <div role={msg.ok ? "status" : "alert"} style={{ fontSize: 12, color: msg.ok ? "var(--bullish)" : "var(--bearish)" }}>
          {msg.text}
        </div>
      )}
      <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
        Valor 0 = o robô só sinaliza. O valor é um teto: se o risco do modelo pedir uma entrada menor, vale a menor. O robô usa só o saldo livre da
        banca (1×, margem isolada): não toma empréstimo e não tem acesso a cartão. Nenhum modelo libera estratégia reprovada no backtest.
      </div>
    </section>
  );
}
