import { useMemo, useState } from "react";
import { apiRequest, errorText } from "../lib/api";
import { usePolling } from "../hooks/usePolling";
import type { BotEvent } from "../hooks/useBotEvents";
import { buildCatalog } from "../lib/signal-catalog";
import { fmtDateTime, fmtNum, fmtQuote } from "../lib/format";
import { fetchHistory } from "../lib/binance-history";
import { forwardTest, MIN_CONCLUSIVE, type ForwardGroup } from "../lib/forward-test";
import { CHART_INTERVALS, type ChartCandle } from "../lib/chart-overlays";

type Preset = "today" | "7d" | "30d" | "custom";
const DAY = 86_400_000;

function range(preset: Preset, from: string, to: string, now: number): { from: number; to: number } {
  if (preset === "custom") {
    const f = from ? new Date(`${from}T00:00:00`).getTime() : now - 7 * DAY;
    const t = to ? new Date(`${to}T23:59:59`).getTime() : now;
    return { from: f, to: t };
  }
  if (preset === "today") {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return { from: d.getTime(), to: now };
  }
  return { from: now - (preset === "7d" ? 7 : 30) * DAY, to: now };
}

const th: React.CSSProperties = { textAlign: "left", color: "var(--text-muted)", fontSize: 11, padding: "4px 6px", borderBottom: "1px solid var(--border)", whiteSpace: "nowrap" };
const td: React.CSSProperties = { padding: "4px 6px", borderBottom: "1px solid var(--border)", fontSize: 12, whiteSpace: "nowrap" };

/** Sinais catalogados no período escolhido, com o que o robô fez e o resultado real. Guarda de até 45 dias. */
export function SignalCatalog() {
  const [preset, setPreset] = useState<Preset>("7d");
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(new Date(Date.now() - 7 * DAY).toISOString().slice(0, 10));
  const [to, setTo] = useState(today);
  const [onlyTraded, setOnlyTraded] = useState(false);
  const r = range(preset, from, to, Date.now());
  const key = `${preset}|${preset === "custom" ? `${from}|${to}` : ""}`;
  const s = usePolling(
    (signal) => {
      const { from: f, to: t } = range(preset, from, to, Date.now());
      return apiRequest<{ events: BotEvent[] }>("/api/bot/events", {
        signal,
        params: { from: f, to: t, limit: 500, types: "signal,pre_signal,ai_read,position_opened,position_closed" },
      }).then((b) => b.events);
    },
    60_000,
    [key]
  );
  const cat = useMemo(() => buildCatalog(s.data ?? []), [s.data]);
  const [forward, setForward] = useState<{ key: string; groups: ForwardGroup[] } | null>(null);
  const [fwBusy, setFwBusy] = useState(false);
  const [fwError, setFwError] = useState<string | null>(null);

  async function runForward() {
    setFwBusy(true);
    setFwError(null);
    try {
      const signals = cat.rows.filter((x) => x.kind !== "pre_signal");
      const since = Math.min(...signals.map((x) => x.ts));
      const candles = new Map<string, ChartCandle[]>();
      for (const x of signals) {
        const k = `${x.symbol}|${x.interval}`;
        const tf = CHART_INTERVALS.find((i) => i === x.interval);
        if (tf && !candles.has(k)) candles.set(k, (await fetchHistory(x.symbol, tf, Math.ceil((Date.now() - since) / DAY) + 1)).candles);
      }
      setForward({ key, groups: forwardTest(signals, (sym, i) => candles.get(`${sym}|${i}`) ?? []) });
    } catch (err) {
      setFwError(errorText(err));
    } finally {
      setFwBusy(false);
    }
  }
  const rows = onlyTraded ? cat.rows.filter((x) => x.traded) : cat.rows;

  return (
    <section aria-label="Sinais catalogados" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <h3 style={{ fontSize: 13, margin: 0 }}>Sinais catalogados no período</h3>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "flex-end" }}>
        {(
          [
            ["today", "Hoje"],
            ["7d", "7 dias"],
            ["30d", "30 dias"],
            ["custom", "Personalizado"],
          ] as Array<[Preset, string]>
        ).map(([p, l]) => (
          <button key={p} type="button" className="chip-toggle" aria-pressed={preset === p} onClick={() => setPreset(p)}>
            {l}
          </button>
        ))}
        {preset === "custom" && (
          <>
            <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12 }}>
              De
              <input className="field-input" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12 }}>
              Até
              <input className="field-input" type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} />
            </label>
          </>
        )}
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
          <input type="checkbox" checked={onlyTraded} onChange={(e) => setOnlyTraded(e.target.checked)} /> só os operados
        </label>
      </div>
      <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
        {fmtDateTime(r.from)} → {fmtDateTime(r.to)} · {cat.summary.signals} sinais ({cat.summary.approved} aprovados no backtest) · {cat.summary.preSignals} pré-sinais ·{" "}
        {cat.summary.traded} operados · {cat.summary.wins} ganhos / {cat.summary.losses} perdas · resultado{" "}
        <strong style={{ color: cat.summary.resultUsd > 0 ? "var(--bullish)" : cat.summary.resultUsd < 0 ? "var(--bearish)" : "var(--text)" }}>
          {fmtNum(cat.summary.resultUsd, 2, 2)} USDT
        </strong>
        {s.error && ` · (falha ao atualizar: ${s.error})`}
      </div>
      {cat.summary.byStrategy.length > 0 && (
        <div style={{ fontSize: 12, display: "flex", gap: 10, flexWrap: "wrap" }}>
          {cat.summary.byStrategy.map((b) => (
            <span key={b.strategy} style={{ border: "1px solid var(--border)", borderRadius: 999, padding: "2px 8px" }}>
              {b.strategy}: {b.signals} sinais · {b.traded} operados · {b.wins} ganhos · {fmtNum(b.resultUsd, 2, 2)} USDT
            </span>
          ))}
        </div>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 12 }}>
        <button type="button" className="btn" onClick={() => void runForward()} disabled={fwBusy || !cat.rows.some((x) => x.kind !== "pre_signal")}>
          {fwBusy ? "Medindo…" : "Medir o que cada sinal teria dado"}
        </button>
        <span style={{ color: "var(--text-muted)" }}>Teste em frente com velas reais da Binance: inclui os sinais que o robô não operou.</span>
        {fwError && <span role="alert" style={{ color: "var(--bearish)" }}>Não consegui medir: {fwError}</span>}
      </div>
      {forward?.key === key && (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={th}>Estratégia</th>
                <th style={th}>Ativo · TF</th>
                <th style={th}>Backtest</th>
                <th style={th}>Encerradas</th>
                <th style={th}>Acerto</th>
                <th style={th}>Média por operação</th>
                <th style={th}>Conclusão</th>
              </tr>
            </thead>
            <tbody>
              {forward.groups.map((g) => (
                <tr key={`${g.symbol}|${g.interval}|${g.strategy}|${g.approved}`}>
                  <td style={{ ...td, whiteSpace: "normal" }}>{g.strategy}</td>
                  <td style={td}>
                    {g.symbol} · {g.interval}
                  </td>
                  <td style={td}>{g.approved ? "aprovado" : "reprovado"}</td>
                  <td style={td}>
                    {g.n}
                    {g.open > 0 && ` (+${g.open} aberta)`}
                  </td>
                  <td style={td}>{g.n ? `${((g.wins / g.n) * 100).toFixed(0)}%` : "—"}</td>
                  <td style={{ ...td, color: (g.avgR ?? 0) > 0 ? "var(--bullish)" : (g.avgR ?? 0) < 0 ? "var(--bearish)" : undefined }}>
                    {g.avgR === null ? "—" : `${g.avgR > 0 ? "+" : ""}${g.avgR.toFixed(2)}R`}
                  </td>
                  <td style={td}>{g.verdict === "coletando" ? `cedo demais (${g.n} de ${MIN_CONCLUSIVE})` : g.verdict === "vantagem" ? "vantagem provável" : "sem vantagem comprovada"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
            1R = o valor arriscado até o stop. Já desconta taxas e slippage; stop vence se stop e alvo caem na mesma vela; sinais sobrepostos da mesma estratégia contam uma vez.
          </div>
        </div>
      )}
      {s.data === null && !s.error ? (
        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Carregando…</div>
      ) : rows.length === 0 ? (
        <div className="no-data" style={{ padding: 12, borderRadius: "var(--radius)", fontSize: 12 }}>
          Nenhum sinal neste período. Os sinais aparecem quando o robô está ligado (BOT_ENABLED=true) e uma estratégia dispara.
        </div>
      ) : (
        <div style={{ overflowX: "auto", maxHeight: 420, overflowY: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={th}>Quando</th>
                <th style={th}>Ativo · TF</th>
                <th style={th}>Sinal</th>
                <th style={th}>Direção</th>
                <th style={th}>Entrada</th>
                <th style={th}>Stop</th>
                <th style={th}>Alvo</th>
                <th style={th}>Aprovado?</th>
                <th style={th}>Operado?</th>
                <th style={th}>Resultado</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x, i) => (
                <tr key={`${x.ts}-${i}`} style={{ opacity: x.kind === "pre_signal" ? 0.8 : 1 }}>
                  <td style={td}>{fmtDateTime(x.ts)}</td>
                  <td style={td}>
                    {x.symbol} · {x.interval}
                  </td>
                  <td style={{ ...td, whiteSpace: "normal" }}>{x.strategy}</td>
                  <td style={{ ...td, color: x.direction === "LONG" ? "var(--bullish)" : "var(--bearish)", fontWeight: 600 }}>{x.direction === "LONG" ? "▲ compra" : "▼ venda"}</td>
                  <td style={td}>{x.entry === null ? "—" : fmtQuote(x.entry)}</td>
                  <td style={td}>{x.stop === null ? "—" : fmtQuote(x.stop)}</td>
                  <td style={td}>{x.target === null ? "—" : fmtQuote(x.target)}</td>
                  <td style={td}>{x.approved ? "sim" : "não"}</td>
                  <td style={td}>{x.traded ? "sim" : "não"}</td>
                  <td style={{ ...td, color: (x.resultUsd ?? 0) > 0 ? "var(--bullish)" : (x.resultUsd ?? 0) < 0 ? "var(--bearish)" : undefined }}>
                    {x.resultUsd === null ? (x.traded ? "aberta" : "—") : `${fmtNum(x.resultUsd, 2, 2)} USDT (${x.exitReason})`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div style={{ fontSize: 11, color: "var(--text-muted)" }}>Até 500 eventos por consulta; o Worker guarda 45 dias de eventos.</div>
    </section>
  );
}
