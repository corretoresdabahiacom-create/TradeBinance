import { useMemo, useState } from "react";
import { apiRequest, errorText } from "../lib/api";
import { usePolling } from "../hooks/usePolling";
import { fetchHistory } from "../lib/binance-history";
import { buildList, catalogHoldout, catalogSlots, DEFAULT_CATALOG, fmtBrt, parseList, type SlotStat } from "../lib/time-catalog";
import { useAdminSession } from "../lib/admin-session";
import type { ControlState } from "../types/bot-control";
import { CHART_INTERVALS, INTERVAL_MS, intervalLabel } from "../lib/chart-overlays";

interface Scheduled {
  id: string;
  direction: "LONG" | "SHORT";
  interval: "5m" | "15m" | "1h";
  valueUsd: number;
  executeAt: number | null;
  exitAt: number | null;
}

const th: React.CSSProperties = { textAlign: "left", color: "var(--text-muted)", fontSize: 11, padding: "4px 6px", borderBottom: "1px solid var(--border)", whiteSpace: "nowrap" };
const td: React.CSSProperties = { padding: "3px 6px", borderBottom: "1px solid var(--border)", fontSize: 12, whiteSpace: "nowrap" };

function todayBrt(offsetDays = 0): string {
  const d = new Date(Date.now() - 3 * 3_600_000 + offsetDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}
function nowBrtHHMM(): string {
  const d = new Date(Date.now() - 3 * 3_600_000);
  return d.toISOString().slice(11, 16);
}

/**
 * ROBÔ MANUAL — catalogar horários e agendar operações (conta demo, BTC/USDT, 5 min, 15 min ou 1 h).
 *  1. Catalogar: velas reais da Binance dos últimos N dias, por horário (entrar na abertura, sair no fechamento, com custos).
 *  2. Gerar a lista do período (data + horário de início/fim) e COPIAR.
 *  3. COLAR (essa lista ou outra no formato de lista de sinais) e AGENDAR: o robô entra no horário e sai no fim da vela.
 */
export function CatalogScheduler({ symbol, control, editable }: { symbol: string; control: ControlState | null; editable: boolean }) {
  const admin = useAdminSession();
  // ── catalogador ──
  const [tf, setTf] = useState<"5m" | "15m" | "1h">("15m");
  const [days, setDays] = useState(30);
  const [minWin, setMinWin] = useState(String(DEFAULT_CATALOG.minWinPct));
  const [minN, setMinN] = useState(String(DEFAULT_CATALOG.minSamples));
  const [stats, setStats] = useState<SlotStat[] | null>(null);
  const [catInfo, setCatInfo] = useState<string | null>(null);
  const [catBusy, setCatBusy] = useState(false);
  const [date, setDate] = useState(todayBrt());
  const [from, setFrom] = useState(nowBrtHHMM());
  const [to, setTo] = useState("23:59");
  const [copied, setCopied] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [onlyRobust, setOnlyRobust] = useState(false);
  const [holdout, setHoldout] = useState<ReturnType<typeof catalogHoldout>>(null);
  // ── agendador ──
  const [text, setText] = useState("");
  const [value, setValue] = useState("0");
  const [exitAtClose, setExitAtClose] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const orders = usePolling((signal) => apiRequest<{ scheduled?: Scheduled[] }>("/api/bot/paper-orders", { signal }), 15_000, []);

  const list = useMemo(() => (stats ? buildList(stats, { date, from, to, interval: tf, symbol, onlyRobust }) : []), [stats, date, from, to, tf, symbol, onlyRobust]);
  const parsed = useMemo(() => parseList(text, { interval: tf, symbol }, Date.now()), [text, tf, symbol]);
  const amount = Number(value.replace(",", "."));
  const paper = (control?.mode ?? "paper") === "paper";

  async function catalog() {
    setCatBusy(true);
    setCatInfo(null);
    try {
      const { candles, via } = await fetchHistory(symbol, tf, days);
      const params = { minWinPct: Number(minWin) || DEFAULT_CATALOG.minWinPct, minSamples: Number(minN) || DEFAULT_CATALOG.minSamples, costPct: DEFAULT_CATALOG.costPct };
      const s = catalogSlots(candles, params);
      setStats(s);
      setHoldout(catalogHoldout(candles, params));
      const approved = s.filter((x) => x.direction).length;
      setCatInfo(`${candles.length} velas reais de ${tf} (${days} dias, ${via === "direct" ? "direto da Binance" : "Binance via Worker"}) · ${approved} de ${s.length} horários passaram nos filtros; ${s.filter((x) => x.robust).length} resistem ao teste de sorte.`);
    } catch (err) {
      setCatInfo(`Não consegui baixar as velas da Binance: ${errorText(err)}`);
    } finally {
      setCatBusy(false);
    }
  }

  async function copy() {
    const txt = list.join("\n");
    try {
      await navigator.clipboard.writeText(txt);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setText(txt); // sem permissão de área de transferência: joga direto no agendador
    }
  }

  async function schedule() {
    if (!admin.token) return setMsg({ ok: false, text: "Destrave (30 min) para agendar." });
    setBusy(true);
    setMsg(null);
    try {
      const body = {
        orders: parsed.ops.map((o) => ({
          symbol: o.symbol,
          direction: o.direction,
          interval: o.interval,
          valueUsd: amount,
          maxSlippagePct: 0.15,
          executeAt: o.executeAt,
          exitAt: exitAtClose ? o.executeAt + INTERVAL_MS[o.interval] - 2_000 : null,
        })),
      };
      const r = await apiRequest<{ created: number }>("/api/bot/paper-orders/batch", { method: "POST", token: admin.token, body });
      setMsg({ ok: true, text: `${r.created} operações agendadas. O robô entra no horário (mesmo com o painel fechado) e você acompanha abaixo.` });
      setText("");
      orders.refresh();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  async function cancel(ids: string[]) {
    if (!admin.token) return setMsg({ ok: false, text: "Destrave (30 min) para cancelar." });
    try {
      const r = await apiRequest<{ cancelled: number }>("/api/bot/paper-orders/cancel", { method: "POST", token: admin.token, body: { ids } });
      setMsg({ ok: true, text: `${r.cancelled} cancelada(s).` });
      orders.refresh();
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    }
  }

  const agenda = orders.data?.scheduled ?? [];
  const canSchedule = editable && paper && parsed.ops.length > 0 && amount >= 10 && !!admin.token && !busy;

  return (
    <details open className="card" style={{ padding: 12 }} aria-label="Catalogar e agendar">
      <summary style={{ cursor: "pointer", fontSize: 13 }}>
        <strong>Robô manual: catalogar e agendar</strong>
        <span style={{ color: "var(--text-muted)" }}>
          {" "}
          · {symbol} 15 min / 1 h · {agenda.length > 0 ? `${agenda.length} operação(ões) agendada(s)` : "nada agendado"}
        </span>
      </summary>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 14, marginTop: 10 }}>
        {/* 1 · CATALOGAR */}
        <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <h3 style={{ fontSize: 13, margin: 0 }}>1 · Catalogar horários</h3>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "flex-end" }}>
            {CHART_INTERVALS.map((i) => (
              <button key={i} type="button" className="chip-toggle" aria-pressed={tf === i} onClick={() => setTf(i)}>
                {intervalLabel(i)}
              </button>
            ))}
            <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12 }}>
              Dias
              <select className="field-input" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {[7, 14, 30, 60].map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12 }}>
              Acerto mín. (%)
              <input className="field-input" inputMode="numeric" value={minWin} onChange={(e) => setMinWin(e.target.value)} style={{ width: 70 }} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12 }}>
              Amostra mín.
              <input className="field-input" inputMode="numeric" value={minN} onChange={(e) => setMinN(e.target.value)} style={{ width: 70 }} />
            </label>
            <button type="button" className="btn btn-primary" onClick={() => void catalog()} disabled={catBusy}>
              {catBusy ? "Baixando…" : "Catalogar"}
            </button>
          </div>
          {catInfo && <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{catInfo}</div>}
          {stats && (
            <>
              <div style={{ fontSize: 12, border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: 8 }}>
                <strong>Seguir a lista teria funcionado?</strong>{" "}
                {holdout ? (
                  <>
                    Horários escolhidos nos primeiros 60% dos dias ({holdout.slots}) e medidos nos 40% seguintes: {holdout.n} operações, {holdout.winPct.toFixed(0)}% de acerto,{" "}
                    <strong style={{ color: holdout.avgNetPct > 0 ? "var(--bullish)" : "var(--bearish)" }}>
                      {holdout.avgNetPct >= 0 ? "+" : ""}
                      {holdout.avgNetPct.toFixed(3)}% por operação
                    </strong>{" "}
                    já com custos.
                  </>
                ) : (
                  "Nenhum horário passou nos primeiros 60% dos dias, então não há o que medir. Use mais dias."
                )}
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "flex-end" }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12 }}>
                  Data (Brasília)
                  <input className="field-input" type="date" value={date} min={todayBrt()} max={todayBrt(6)} onChange={(e) => setDate(e.target.value)} />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12 }}>
                  Das
                  <input className="field-input" type="time" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 105 }} />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12 }}>
                  Às
                  <input className="field-input" type="time" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 105 }} />
                </label>
                <button type="button" className="btn" onClick={() => void copy()} disabled={list.length === 0}>
                  {copied ? "Copiado ✓" : `Copiar lista (${list.length})`}
                </button>
                <button type="button" className="btn" onClick={() => setText(list.join("\n"))} disabled={list.length === 0}>
                  Colar no agendador →
                </button>
              </div>
              <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
                <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> mostrar todos os horários (não só os aprovados)
              </label>
              <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
                <input type="checkbox" checked={onlyRobust} onChange={(e) => setOnlyRobust(e.target.checked)} /> na lista, só os que resistem ao teste de sorte
              </label>
              <div style={{ maxHeight: 220, overflow: "auto", border: "1px solid var(--border)", borderRadius: "var(--radius)" }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead>
                    <tr>
                      <th style={th}>Horário</th>
                      <th style={th}>n</th>
                      <th style={th}>Compra: acerto · média</th>
                      <th style={th}>Venda: acerto · média</th>
                      <th style={th}>Lista</th>
                      <th style={th}>Sorte?</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.filter((s) => showAll || s.direction).length === 0 && (
                      <tr>
                        <td style={td} colSpan={6}>
                          Nenhum horário passou nos filtros. Diminua o acerto mínimo ou aumente os dias — ou aceite que não há padrão por horário.
                        </td>
                      </tr>
                    )}
                    {stats.filter((s) => showAll || s.direction).map((s) => (
                      <tr key={s.slot} style={{ opacity: s.direction ? 1 : 0.55 }}>
                        <td style={td}>{s.slot}</td>
                        <td style={td}>{s.n}</td>
                        <td style={td}>
                          {s.longWinPct.toFixed(0)}% · {s.longAvgNetPct >= 0 ? "+" : ""}
                          {s.longAvgNetPct.toFixed(3)}%
                        </td>
                        <td style={td}>
                          {s.shortWinPct.toFixed(0)}% · {s.shortAvgNetPct >= 0 ? "+" : ""}
                          {s.shortAvgNetPct.toFixed(3)}%
                        </td>
                        <td style={{ ...td, fontWeight: 600, color: s.direction === "LONG" ? "var(--bullish)" : s.direction === "SHORT" ? "var(--bearish)" : "var(--text-muted)" }}>
                          {s.direction === "LONG" ? "▲ COMPRA" : s.direction === "SHORT" ? "▼ VENDA" : "—"}
                        </td>
                        <td style={td}>{s.robust ? "resiste" : s.direction ? "talvez" : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                Operação medida: entrar na abertura da vela e sair no fechamento, já descontando 0,14% de taxas + slippage. Com muitos horários
                testados, alguns passam por acaso; o teste de sorte (Benjamini-Hochberg, 10%) desconta isso. Estatística do passado não garante resultado.
              </div>
            </>
          )}
        </section>

        {/* 2 · COLAR E AGENDAR */}
        <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <h3 style={{ fontSize: 13, margin: 0 }}>2 · Colar a lista e agendar</h3>
          <textarea
            className="field-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={6}
            placeholder={"Uma operação por linha. Exemplos:\n08/10 14:15;BTCUSDT;M15;COMPRA\nM15;BTCUSDT;16:30;PUT\n17:00 CALL H1"}
            style={{ fontFamily: "var(--font-display)", fontSize: 12, resize: "vertical", width: "100%" }}
          />
          <div style={{ fontSize: 12 }}>
            {parsed.ops.length} operação(ões) válida(s)
            {parsed.errors.length > 0 && <span style={{ color: "var(--bearish)" }}> · {parsed.errors.length} linha(s) com problema</span>}
          </div>
          {parsed.errors.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 11, color: "var(--bearish)" }}>
              {parsed.errors.slice(0, 5).map((e) => (
                <li key={e.line}>
                  linha {e.line}: {e.error} — “{e.text}”
                </li>
              ))}
            </ul>
          )}
          {parsed.ops.length > 0 && (
            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
              {parsed.ops
                .slice(0, 6)
                .map((o) => `${fmtBrt(o.executeAt)} ${o.direction === "LONG" ? "▲" : "▼"} ${o.interval}`)
                .join(" · ")}
              {parsed.ops.length > 6 && ` · +${parsed.ops.length - 6}`}
            </div>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12 }}>
              Valor por operação (USDT)
              <input className="field-input" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} style={{ width: 120 }} />
            </label>
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
              <input type="checkbox" checked={exitAtClose} onChange={(e) => setExitAtClose(e.target.checked)} />
              Sair no fechamento da vela
            </label>
            <button type="button" className="btn btn-primary" disabled={!canSchedule} onClick={() => void schedule()}>
              {busy ? "Agendando…" : `Agendar ${parsed.ops.length || ""}`}
            </button>
          </div>
          {!paper && <div style={{ fontSize: 11, color: "var(--bearish)" }}>Agendamento só existe no modo Paper (conta demo).</div>}
          {!admin.token && <div style={{ fontSize: 11, color: "var(--text-muted)" }}>Destrave (30 min) no topo para agendar.</div>}
          {amount < 10 && <div style={{ fontSize: 11, color: "var(--text-muted)" }}>Valor por operação começa em 0: informe pelo menos 10 USDT (a Binance costuma exigir ~100).</div>}
          {msg && (
            <div role={msg.ok ? "status" : "alert"} style={{ fontSize: 12, color: msg.ok ? "var(--bullish)" : "var(--bearish)" }}>
              {msg.text}
            </div>
          )}
          <h3 style={{ fontSize: 13, margin: "6px 0 0" }}>Agenda</h3>
          {agenda.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Nenhuma operação agendada.</div>
          ) : (
            <>
              <div style={{ maxHeight: 200, overflow: "auto", border: "1px solid var(--border)", borderRadius: "var(--radius)" }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead>
                    <tr>
                      <th style={th}>Entrada</th>
                      <th style={th}>Saída</th>
                      <th style={th}>Direção</th>
                      <th style={th}>Valor</th>
                      <th style={th} />
                    </tr>
                  </thead>
                  <tbody>
                    {agenda.map((o) => (
                      <tr key={o.id}>
                        <td style={td}>{o.executeAt ? fmtBrt(o.executeAt) : "agora"}</td>
                        <td style={td}>{o.exitAt ? fmtBrt(o.exitAt) : "stop/alvo"}</td>
                        <td style={{ ...td, color: o.direction === "LONG" ? "var(--bullish)" : "var(--bearish)", fontWeight: 600 }}>{o.direction === "LONG" ? "▲ compra" : "▼ venda"} {o.interval}</td>
                        <td style={td}>{o.valueUsd.toFixed(2)}</td>
                        <td style={td}>
                          <button type="button" className="btn" onClick={() => void cancel([o.id])} style={{ padding: "2px 8px" }}>
                            Cancelar
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button type="button" className="btn" onClick={() => void cancel(agenda.map((o) => o.id))} style={{ alignSelf: "flex-start" }}>
                Cancelar todas
              </button>
            </>
          )}
          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
            O robô (Railway) executa no horário mesmo com o painel fechado, com as mesmas proteções da entrada manual (stop 1,5× ATR, custos e
            atrasos). Horários de Brasília. Agendada que não executar em 2 min expira sem operar.
          </div>
        </section>
      </div>
    </details>
  );
}
