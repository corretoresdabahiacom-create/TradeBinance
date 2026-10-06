import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useAdminSession } from "../lib/admin-session";
import { usePatternStats, type SaveResult } from "../hooks/usePatternData";
import { fmtDateTime, fmtNum } from "../lib/format";
import {
  INDICATOR_LABELS,
  PROFILE_LABELS,
  SETTINGS_LIMITS,
  STRATEGY_LABELS,
  type BotSettings,
  type IndicatorId,
  type ProfileId,
  type StrategyToggle,
} from "../types/bot-settings";

const box: React.CSSProperties = { border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: 12 };
const legendStyle: React.CSSProperties = { fontWeight: 600, padding: "0 4px" };
const ALL_INDICATOR_IDS = Object.keys(INDICATOR_LABELS) as IndicatorId[];
const ALL_STRATEGY_IDS = Object.keys(STRATEGY_LABELS) as StrategyToggle[];

interface Props {
  settings: BotSettings | null;
  editable: boolean;
  updatedAt: number | null;
  loadError: string | null;
  symbol: string;
  save: (next: BotSettings, adminToken: string) => Promise<SaveResult>;
  onRetry?: () => void;
}

type NumField = "targetR" | "minWinRatePct" | "minSamples";
type Drafts = Record<ProfileId, Record<NumField, string>>;

const FIELD_INFO: Record<NumField, { label: string; step: number; integer: boolean; help: string }> = {
  targetR: { label: "Alvo (R)", step: 0.05, integer: false, help: "Distância do alvo em múltiplos do stop." },
  minWinRatePct: { label: "Acerto mínimo (%)", step: 1, integer: true, help: "Só dá sinal com histórico de acerto ≥ este valor." },
  minSamples: { label: "Amostra mínima", step: 1, integer: true, help: "Repetições do padrão antes de confiar nele." },
};

function toDrafts(s: BotSettings): Drafts {
  const out = {} as Drafts;
  for (const pid of Object.keys(s.profiles) as ProfileId[]) {
    const p = s.profiles[pid];
    out[pid] = { targetR: String(p.targetR), minWinRatePct: String(p.minWinRatePct), minSamples: String(p.minSamples) };
  }
  return out;
}

/** Valida um campo digitado. Devolve o número ou a mensagem de erro (nunca troca vazio por 0). */
function parseField(field: NumField, raw: string): { value: number } | { error: string } {
  const lim = SETTINGS_LIMITS[field];
  const text = raw.trim().replace(",", ".");
  if (text === "") return { error: "Preencha este campo." };
  if (!/^\d+(\.\d+)?$/.test(text)) return { error: "Use só números (ex.: 0.75)." };
  const v = Number(text);
  if (FIELD_INFO[field].integer && !Number.isInteger(v)) return { error: "Use um número inteiro." };
  if (v < lim.min || v > lim.max) return { error: `Entre ${fmtNum(lim.min, 2, 0)} e ${fmtNum(lim.max, 2, 0)}.` };
  return { value: v };
}

/** Forma canônica (ordem fixa das listas) — marcar e desmarcar a mesma caixa não conta como alteração. */
function canonical(s: BotSettings): string {
  return JSON.stringify({
    ...s,
    patternMemory: { ...s.patternMemory, indicators: ALL_INDICATOR_IDS.filter((i) => s.patternMemory.indicators.includes(i)) },
    strategies: ALL_STRATEGY_IDS.filter((i) => s.strategies.includes(i)),
  });
}

/**
 * Editor do robô. Só mexe na SELEÇÃO de sinais. Modo (papel/teste/real),
 * risco por operação, alavancagem e chaves ficam nas variáveis do
 * connector — de propósito, para que a senha deste painel nunca baste
 * para arriscar mais dinheiro.
 */
export function BotSettingsEditor({ settings, editable, updatedAt, loadError, symbol, save, onRetry }: Props) {
  const formId = useId();
  const [draft, setDraft] = useState<BotSettings | null>(settings);
  const [drafts, setDrafts] = useState<Drafts | null>(settings ? toDrafts(settings) : null);
  const [typedToken, setToken] = useState(""); // só na memória desta aba
  const admin = useAdminSession();
  const token = admin.token ?? typedToken;
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  // Só recarrega o rascunho quando a configuração do SERVIDOR mudou de fato.
  // (O painel relê as configurações a cada 5 min e ao voltar para a aba — antes
  // isso apagava o que você estava editando.) Com edição em andamento, mantém
  // o que você digitou e avisa.
  const serverCanon = settings ? canonical(settings) : null;
  const lastServerCanon = useRef<string | null>(null);
  const [serverChangedWhileEditing, setServerChangedWhileEditing] = useState(false);
  useEffect(() => {
    if (!settings || serverCanon === lastServerCanon.current) return;
    const firstLoad = lastServerCanon.current === null;
    lastServerCanon.current = serverCanon;
    const editing = !firstLoad && draft !== null && drafts !== null && dirtyRef.current;
    if (editing) {
      setServerChangedWhileEditing(true);
      return;
    }
    setDraft(structuredClone(settings));
    setDrafts(toDrafts(settings));
    setServerChangedWhileEditing(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverCanon]);
  const dirtyRef = useRef(false);

  // Junta os campos digitados ao rascunho; erros por campo.
  const { merged, errors } = useMemo(() => {
    if (!draft || !drafts) return { merged: null, errors: {} as Record<string, string> };
    const errs: Record<string, string> = {};
    const next = structuredClone(draft);
    for (const pid of Object.keys(drafts) as ProfileId[]) {
      for (const f of Object.keys(FIELD_INFO) as NumField[]) {
        const r = parseField(f, drafts[pid][f]);
        if ("error" in r) errs[`${pid}.${f}`] = r.error;
        else next.profiles[pid][f] = r.value;
      }
    }
    return { merged: next, errors: errs };
  }, [draft, drafts]);
  const valid = Object.keys(errors).length === 0;

  const active = draft?.patternMemory.activeProfile ?? null;
  const prof = merged && active ? merged.profiles[active] : null;
  const { data: preview, error: previewError, loading: previewLoading } = usePatternStats(
    symbol,
    "15m",
    active,
    valid && prof && merged ? { ...prof, indicators: merged.patternMemory.indicators, includeStrategies: merged.patternMemory.learnFromStrategies } : null
  );

  if (loadError && !settings) {
    return (
      <div className="no-data" style={{ padding: 14, borderRadius: "var(--radius)", fontSize: 13 }}>
        Não foi possível carregar as configurações ({loadError}). O painel tenta de novo sozinho.{" "}
        {onRetry && (
          <button type="button" className="btn" onClick={onRetry}>
            Tentar agora
          </button>
        )}
      </div>
    );
  }
  if (!draft || !drafts || !merged) return <div style={{ fontSize: 13, color: "var(--text-muted)" }}>Carregando configurações…</div>;

  const edit = (fn: (d: BotSettings) => void) => {
    setStatus(null);
    setDraft((d) => {
      if (!d) return d;
      const next = structuredClone(d);
      fn(next);
      return next;
    });
  };
  const editField = (pid: ProfileId, f: NumField, value: string) => {
    setStatus(null);
    setDrafts((d) => (d ? { ...d, [pid]: { ...d[pid], [f]: value } } : d));
  };

  const toggleIndicator = (id: IndicatorId) =>
    edit((d) => {
      const on = d.patternMemory.indicators.includes(id);
      if (on) d.patternMemory.indicators = d.patternMemory.indicators.filter((x) => x !== id);
      else if (d.patternMemory.indicators.length < SETTINGS_LIMITS.maxIndicators) d.patternMemory.indicators.push(id);
    });
  const toggleStrategy = (id: StrategyToggle) =>
    edit((d) => {
      d.strategies = d.strategies.includes(id) ? d.strategies.filter((x) => x !== id) : [...d.strategies, id];
    });

  const dirty = settings !== null && canonical(merged) !== canonical(settings);
  dirtyRef.current = dirty;
  const canSave = editable && dirty && valid && token.trim() !== "" && !saving;
  const disabledReason = !editable
    ? "Edição desligada no Worker (falta ADMIN_TOKEN)."
    : !dirty
      ? "Nenhuma alteração para salvar."
      : !valid
        ? "Corrija os campos marcados em vermelho."
        : !token.trim()
          ? "Digite a senha de administrador."
          : null;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSave || !merged) return;
    setSaving(true);
    setStatus(null);
    try {
      const r = await save(merged, token.trim());
      setStatus(r.ok ? { kind: "ok", text: "Salvo. O robô aplica em até 1 minuto." } : { kind: "error", text: r.errors.join(" ") });
      if (r.ok) setServerChangedWhileEditing(false);
    } catch (err) {
      setStatus({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form id={formId} onSubmit={onSubmit} style={{ display: "flex", flexDirection: "column", gap: 12, fontSize: 13 }}>
      {serverChangedWhileEditing && (
        <div role="alert" className="no-data" style={{ padding: "8px 12px", borderRadius: "var(--radius)", fontSize: 12 }}>
          As configurações foram alteradas em outro lugar enquanto você editava. Suas alterações foram mantidas; salvar vai sobrescrever a versão
          nova. Use “Descartar” para ver a versão atual.
        </div>
      )}
      <p style={{ fontSize: 12, color: "var(--text-muted)", margin: 0 }}>
        Aqui você escolhe COMO o robô escolhe os sinais. O modo (Paper/Testnet/Real) é escolhido na barra de controle; valor por operação e
        horário ficam em “Robô e sinais”. Risco por operação, alavancagem e as chaves da Binance ficam no connector (Railway) e não podem ser
        aumentados por este painel.
        {updatedAt && ` Última alteração: ${fmtDateTime(updatedAt)}.`}
      </p>

      <fieldset disabled={saving} style={{ ...box, margin: 0 }}>
        <legend style={legendStyle}>Memória de padrões</legend>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <label>
            <input type="checkbox" checked={draft.patternMemory.enabled} onChange={(e) => edit((d) => void (d.patternMemory.enabled = e.target.checked))} />{" "}
            Gerar sinais de entrada quando um padrão aprovado se repetir
          </label>
          <label>
            <input type="checkbox" checked={draft.patternMemory.trade} onChange={(e) => edit((d) => void (d.patternMemory.trade = e.target.checked))} />{" "}
            O robô também <strong>opera</strong> esses sinais (respeitando as travas de risco; em testnet/real exige PATTERN_TRADING_ALLOWED=true no
            connector)
          </label>
          <label>
            <input
              type="checkbox"
              checked={draft.patternMemory.learnFromStrategies}
              onChange={(e) => edit((d) => void (d.patternMemory.learnFromStrategies = e.target.checked))}
            />{" "}
            Aprender também com os sinais das estratégias (além dos padrões de vela)
          </label>
        </div>
      </fieldset>

      <fieldset disabled={saving} style={{ ...box, margin: 0 }}>
        <legend style={legendStyle}>Perfil ativo</legend>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {(Object.keys(PROFILE_LABELS) as ProfileId[]).map((pid) => {
            const p = merged.profiles[pid];
            const isActive = active === pid;
            const be = isActive && preview?.typicalBreakevenPct != null ? preview.typicalBreakevenPct : null;
            return (
              <div key={pid} style={{ ...box, borderColor: isActive ? "var(--accent)" : "var(--border)" }}>
                <label style={{ fontWeight: 600 }}>
                  <input type="radio" name={`${formId}-profile`} checked={isActive} onChange={() => edit((d) => void (d.patternMemory.activeProfile = pid))} />{" "}
                  {PROFILE_LABELS[pid]}
                </label>
                <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginTop: 8 }}>
                  {(Object.keys(FIELD_INFO) as NumField[]).map((f) => {
                    const id = `${formId}-${pid}-${f}`;
                    const err = errors[`${pid}.${f}`];
                    return (
                      <div key={f} style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 110 }}>
                        <label htmlFor={id} style={{ fontSize: 12, color: "var(--text-muted)" }}>
                          {FIELD_INFO[f].label}
                        </label>
                        <input
                          id={id}
                          className="field-input"
                          style={{ width: 110 }}
                          inputMode="decimal"
                          value={drafts[pid][f]}
                          aria-invalid={err ? true : undefined}
                          aria-describedby={err ? `${id}-err` : undefined}
                          title={FIELD_INFO[f].help}
                          onChange={(e) => editField(pid, f, e.target.value)}
                        />
                        {err && (
                          <span id={`${id}-err`} className="field-error">
                            {err}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 8 }}>
                  {isActive ? (
                    be !== null ? (
                      <>
                        Com alvo de {fmtNum(p.targetR, 2, 0)}R e os stops reais registrados, só para <strong>empatar</strong> é preciso acertar ~
                        {fmtNum(be, 0)}% (taxas e slippage incluídos). O robô exige acerto ≥ {p.minWinRatePct}% <em>e</em> que o mínimo provável
                        (ajustado) fique acima do empate.
                        {p.minWinRatePct <= be && (
                          <span style={{ color: "var(--bearish)" }}> Seu acerto mínimo está abaixo do empate — aumente-o; só o filtro de confiança está segurando.</span>
                        )}
                      </>
                    ) : previewLoading ? (
                      "Calculando o acerto de empate com os stops reais…"
                    ) : (
                      "O acerto de empate aparece aqui quando houver ocorrências salvas (o robô precisa estar ligado)."
                    )
                  ) : (
                    "Selecione este perfil para ver o acerto de empate com os dados reais."
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </fieldset>

      <fieldset disabled={saving} style={{ ...box, margin: 0 }}>
        <legend style={legendStyle}>
          Indicadores que formam o “contexto” do padrão <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>(até {SETTINGS_LIMITS.maxIndicators})</span>
        </legend>
        <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "0 0 8px" }}>
          Cada indicador a mais deixa o padrão mais específico — mas divide a amostra: menos repetições de cada combinação, menos sinais.
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {ALL_INDICATOR_IDS.map((id) => (
            <label key={id}>
              <input
                type="checkbox"
                checked={draft.patternMemory.indicators.includes(id)}
                disabled={!draft.patternMemory.indicators.includes(id) && draft.patternMemory.indicators.length >= SETTINGS_LIMITS.maxIndicators}
                onChange={() => toggleIndicator(id)}
              />{" "}
              {INDICATOR_LABELS[id]}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset disabled={saving} style={{ ...box, margin: 0 }}>
        <legend style={legendStyle}>Estratégias clássicas ligadas</legend>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {ALL_STRATEGY_IDS.map((id) => (
            <label key={id}>
              <input type="checkbox" checked={draft.strategies.includes(id)} onChange={() => toggleStrategy(id)} /> {STRATEGY_LABELS[id]}
            </label>
          ))}
        </div>
      </fieldset>

      <div style={{ ...box, background: "var(--surface-raised)" }} aria-live="polite">
        <strong>Pré-visualização (15m, dados salvos)</strong>
        <div style={{ fontSize: 12, marginTop: 4 }}>
          {!valid
            ? "Corrija os campos para ver a pré-visualização."
            : previewError
              ? `Não foi possível calcular agora (${previewError}).`
              : previewLoading && !preview
                ? "Calculando…"
                : preview && preview.totalOccurrences > 0
                  ? `${preview.passing} padrão(ões) passariam com estes ajustes, de ${preview.signatures.length} combinações já vistas (${fmtNum(preview.totalOccurrences, 0)} ocorrências salvas).`
                  : "Sem ocorrências salvas ainda — ligue o robô para a memória começar a ser formada."}
        </div>
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
        {admin.token ? (
          <span style={{ fontSize: 12, color: "var(--bullish)" }}>🔓 Destravado — não precisa de senha</span>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <label htmlFor={`${formId}-token`} style={{ fontSize: 12, color: "var(--text-muted)" }}>
            Senha de administrador (ADMIN_TOKEN)
          </label>
          <input
            id={`${formId}-token`}
            className="field-input"
            style={{ width: 240 }}
            type="password"
            autoComplete="off"
            value={typedToken}
            onChange={(e) => setToken(e.target.value)}
            placeholder={editable ? "" : "edição desligada no Worker"}
            disabled={!editable || saving}
          />
        </div>
        )}
        <button type="submit" className="btn btn-primary" disabled={!canSave} title={disabledReason ?? undefined}>
          {saving ? "Salvando…" : "Salvar configurações"}
        </button>
        {dirty && (
          <button
            type="button"
            className="btn"
            disabled={saving}
            onClick={() => {
              if (!settings) return;
              setDraft(structuredClone(settings));
              setDrafts(toDrafts(settings));
              setStatus(null);
              setServerChangedWhileEditing(false);
            }}
          >
            Descartar
          </button>
        )}
      </div>
      {disabledReason && dirty && !saving && <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{disabledReason}</div>}
      {!editable && (
        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
          Para editar, configure um ADMIN_TOKEN no Worker (diferente do INGEST_TOKEN): <code>npx wrangler secret put ADMIN_TOKEN</code>.
        </div>
      )}
      <div role="status" aria-live="polite" style={{ fontSize: 12, minHeight: 16, color: status?.kind === "ok" ? "var(--bullish)" : "var(--bearish)" }}>
        {status?.text ?? ""}
      </div>
    </form>
  );
}
