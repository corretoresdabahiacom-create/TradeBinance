import { useState } from "react";
import type { BotEvent } from "../hooks/useBotEvents";
import { usePatternEvents, usePatternStats } from "../hooks/usePatternData";
import { PATTERN_LABELS, PROFILE_LABELS, type BotSettings, type ProfileId } from "../types/bot-settings";
import { fmtDateTime, fmtNum, fmtPrice } from "../lib/format";

const card: React.CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: "var(--radius)",
  padding: "10px 12px",
  background: "var(--surface-raised)",
};
const empty: React.CSSProperties = {
  color: "var(--text-muted)",
  fontSize: 13,
  border: "1px dashed var(--border)",
  borderRadius: "var(--radius)",
  padding: 14,
  textAlign: "center",
};
const th: React.CSSProperties = {
  textAlign: "left",
  color: "var(--text-muted)",
  fontSize: 11,
  textTransform: "uppercase",
  letterSpacing: "0.03em",
  padding: "4px 8px",
  borderBottom: "1px solid var(--border)",
  whiteSpace: "nowrap",
};
const td: React.CSSProperties = { padding: "4px 8px", borderBottom: "1px solid var(--border)", fontFamily: "var(--font-display)", fontSize: 12 };
const fmt = (v: number | null | undefined, d = 0) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : fmtNum(v, d, d));
const time = (ts: number) => fmtDateTime(ts);
const patternName = (p: string) => PATTERN_LABELS[p] ?? p;

interface Summary {
  trades: number;
  winRatePct: number | null;
  predictedWinRatePct: number | null;
  expectancyR: number | null;
  tradesPerWeek: number;
  profitFactor: number | null;
}
interface ComboReport {
  symbol: string;
  interval: string;
  occurrences: number;
  resolved: number;
  profiles: Record<ProfileId, { summary: Summary; eligible: boolean; reason: string; calibration: Array<{ minWinRatePct: number; summary: Summary }> }>;
}

/** Cartão de SINAL DE ENTRADA — com a evidência inteira ao lado do número. */
function SignalCard({ e }: { e: BotEvent }) {
  const d = e.data as {
    signal?: { direction: string; interval: string; strategyName: string; entryReference: number; stopLoss: number; takeProfit: number; rewardRisk: number };
    gate?: { n: number; winRatePct: number; adjustedWinRatePct?: number; wilsonLowerPct: number; breakevenPct: number; expectancyR: number };
    willTrade?: boolean;
    whyNotTrade?: string | null;
    validated?: boolean;
  };
  const s = d.signal;
  const g = d.gate;
  if (!s || !g) return null;
  const buy = s.direction === "LONG";
  const color = buy ? "var(--bullish)" : "var(--bearish)";
  return (
    <div style={{ ...card, borderLeft: `3px solid ${color}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <strong style={{ color, fontSize: 14 }}>
          SINAL DE {buy ? "COMPRA" : "VENDA"} · {e.symbol} {s.interval}{" "}
          {d.validated === false && (
            <span className="badge" style={{ color: "var(--accent)" }} title="O walk-forward deste par ainda não aprovou a memória de padrões — trate como informativo.">
              não validado
            </span>
          )}
        </strong>
        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>{time(e.ts)}</span>
      </div>
      <div style={{ fontSize: 13, marginTop: 2 }}>{s.strategyName}</div>
      <div style={{ fontFamily: "var(--font-display)", fontSize: 12, marginTop: 6 }}>
        Acerto histórico <strong>{fmt(g.winRatePct)}%</strong> <span style={{ color: "var(--text-muted)" }}>(n={g.n})</span>
        {g.adjustedWinRatePct !== undefined && <> · ajustado {fmt(g.adjustedWinRatePct)}%</>} · mínimo provável {fmt(g.wilsonLowerPct)}% · empate{" "}
        {fmt(g.breakevenPct)}% · resultado médio {fmt(g.expectancyR, 2)}R
      </div>
      <div style={{ fontFamily: "var(--font-display)", fontSize: 12, color: "var(--text-muted)" }}>
        ref {fmtPrice(s.entryReference)} · stop {fmtPrice(s.stopLoss)} · alvo {fmtPrice(s.takeProfit)} ({fmtNum(s.rewardRisk, 2, 0)}R)
      </div>
      <div style={{ fontSize: 12, marginTop: 4, color: d.willTrade ? "var(--accent)" : "var(--text-muted)" }}>
        {d.willTrade ? "O robô tentou entrar (passa ainda pelas travas de risco)." : `Só sinal — ${d.whyNotTrade ?? "não operado"}`}
      </div>
    </div>
  );
}

export function PatternPanel({ settings, symbol }: { settings: BotSettings | null; symbol: string }) {
  const { signals, seen, report, error } = usePatternEvents();
  const combos = ((report?.data?.combos as ComboReport[] | undefined) ?? []).slice();
  const intervals = [...new Set(combos.map((c) => c.interval))];
  const [chosenInterval, setChosenInterval] = useState<string | null>(null);
  const activeInterval = chosenInterval ?? intervals[0] ?? "15m";
  const profileId = settings?.patternMemory.activeProfile ?? null;
  const profile = profileId && settings ? settings.profiles[profileId] : null;
  const { data: stats, error: statsError } = usePatternStats(
    symbol,
    activeInterval,
    profileId,
    profile && settings
      ? { ...profile, indicators: settings.patternMemory.indicators, includeStrategies: settings.patternMemory.learnFromStrategies }
      : null
  );

  if (error && !signals) return <div style={empty}>Sem dados da memória de padrões ({error}).</div>;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <p style={{ fontSize: 12, color: "var(--text-muted)", margin: 0 }}>
        A memória registra cada padrão de vela e cada sinal que aparece num candle fechado, junto com o contexto dos indicadores, e mede o
        que o preço fez depois. Quando o mesmo padrão volta no mesmo contexto e o histórico dele passa no filtro, sai um sinal de entrada.
        Taxa de acerto sempre com a amostra (n), a taxa ajustada (puxada para a média do padrão — corrige a sorte de escolher a melhor entre
        muitas combinações) e o mínimo provável (Wilson 95%). Histórico não garante resultado futuro.
      </p>

      <section>
        <h3 style={{ fontSize: 13, margin: "0 0 6px" }}>Sinais de entrada</h3>
        {!signals ? (
          <div style={empty}>Carregando…</div>
        ) : signals.length === 0 ? (
          <div style={empty}>
            Nenhum padrão passou no filtro ainda. Isso é esperado no começo: a memória precisa de pelo menos{" "}
            {profile?.minSamples ?? 30} repetições do mesmo padrão no mesmo contexto antes de confiar nele.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {signals.slice(0, 6).map((e, i) => (
              <SignalCard key={i} e={e} />
            ))}
          </div>
        )}
      </section>

      <section>
        <h3 style={{ fontSize: 13, margin: "0 0 6px" }}>Padrões vistos nos últimos fechamentos</h3>
        {!seen || seen.length === 0 ? (
          <div style={empty}>Nenhum padrão registrado ainda.</div>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
            {seen.slice(0, 8).flatMap((e, i) =>
              ((e.data?.patterns as Array<{ label: string; direction: string; n: number; winRatePct: number; pass: boolean; reason: string }>) ?? []).map(
                (p, j) => (
                  <li key={`${i}-${j}`} style={{ color: p.pass ? "var(--text)" : "var(--text-muted)" }}>
                    {time(e.ts)} · {String(e.data?.interval ?? "")} · {p.label} {p.direction === "LONG" ? "compra" : "venda"} —{" "}
                    {p.n > 0 ? `${fmt(p.winRatePct)}% em ${p.n}` : "sem histórico"} · {p.pass ? "SINAL" : p.reason}
                  </li>
                )
              )
            )}
          </ul>
        )}
      </section>

      <section>
        <h3 style={{ fontSize: 13, margin: "0 0 6px" }}>Calibração: quanto o filtro de acerto custa em entradas</h3>
        <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "0 0 8px" }}>
          Simulação fora da amostra (walk-forward): em cada momento a memória só conhecia o que já tinha acontecido. "Prometido" é o acerto
          que o histórico mostrava na hora da entrada; "realizado" é o que de fato aconteceu depois. Se os dois ficam longe, o padrão era sorte.
          {report && ` Atualizado em ${time(report.ts)}.`}
        </p>
        {combos.length === 0 ? (
          <div style={empty}>O robô ainda não enviou o relatório da memória (ligue BOT_ENABLED=true no connector).</div>
        ) : (
          combos.map((c) => (
            <div key={`${c.symbol}-${c.interval}`} style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, marginBottom: 4 }}>
                <strong>
                  {c.symbol} · {c.interval}
                </strong>{" "}
                <span style={{ color: "var(--text-muted)" }}>
                  {c.occurrences} ocorrências, {c.resolved} já encerradas
                </span>
              </div>
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead>
                    <tr>
                      <th style={th}>Perfil</th>
                      <th style={th}>Acerto mín.</th>
                      <th style={th}>Entradas/semana</th>
                      <th style={th}>Acerto realizado</th>
                      <th style={th}>Prometido</th>
                      <th style={th}>E[R]</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(Object.keys(c.profiles) as ProfileId[]).flatMap((pid) =>
                      c.profiles[pid].calibration.map((row) => {
                        const isCurrent = settings?.patternMemory.activeProfile === pid && settings.profiles[pid].minWinRatePct === row.minWinRatePct;
                        return (
                          <tr key={`${pid}-${row.minWinRatePct}`} style={isCurrent ? { background: "color-mix(in srgb, var(--accent) 10%, transparent)" } : undefined}>
                            <td style={{ ...td, fontFamily: "var(--font-body)" }}>{PROFILE_LABELS[pid].split(" (")[0]}</td>
                            <td style={td}>{row.minWinRatePct}%</td>
                            <td style={td}>{fmt(row.summary.tradesPerWeek, 1)}</td>
                            <td style={td}>
                              {row.summary.trades ? `${fmt(row.summary.winRatePct)}%` : "—"}
                              <span style={{ color: "var(--text-muted)" }}> (n={row.summary.trades})</span>
                            </td>
                            <td style={td}>{row.summary.trades ? `${fmt(row.summary.predictedWinRatePct)}%` : "—"}</td>
                            <td style={{ ...td, color: (row.summary.expectancyR ?? 0) > 0 ? "var(--bullish)" : "var(--text-muted)" }}>
                              {fmt(row.summary.expectancyR, 2)}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
              {(Object.keys(c.profiles) as ProfileId[]).map((pid) => (
                <div key={pid} style={{ fontSize: 12, color: c.profiles[pid].eligible ? "var(--bullish)" : "var(--text-muted)" }}>
                  {PROFILE_LABELS[pid].split(" (")[0]}: {c.profiles[pid].eligible ? "liberado para operar" : c.profiles[pid].reason}
                </div>
              ))}
            </div>
          ))
        )}
      </section>

      <section>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
          <h3 style={{ fontSize: 13, margin: "0 0 6px" }}>Padrões salvos ({activeInterval})</h3>
          {intervals.length > 1 && (
            <div role="group" aria-label="Tempo gráfico" style={{ display: "flex", gap: 6 }}>
              {intervals.map((i) => (
                <button key={i} type="button" className="chip-toggle" aria-pressed={i === activeInterval} onClick={() => setChosenInterval(i)}>
                  {i}
                </button>
              ))}
            </div>
          )}
        </div>
        {statsError ? (
          <div style={empty}>Sem dados salvos ({statsError}).</div>
        ) : !stats ? (
          <div style={empty}>{settings ? "Carregando…" : "Aguardando as configurações do robô (o painel tenta de novo sozinho)…"}</div>
        ) : stats.signatures.length === 0 ? (
          <div style={empty}>Nenhuma ocorrência salva para {activeInterval} ainda.</div>
        ) : (
          <>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 6 }}>
              {fmt(stats.totalOccurrences)} ocorrências salvas · {stats.passing} combinação(ões) passam no filtro atual (alvo {fmtNum(stats.params.targetR, 2, 0)}R,
              acerto ≥ {stats.params.minWinRatePct}%, n ≥ {stats.params.minSamples})
              {stats.typicalBreakevenPct != null && ` · empate típico ${fmt(stats.typicalBreakevenPct)}%`}
            </div>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    <th style={th}>Padrão</th>
                    <th style={th}>Contexto</th>
                    <th style={th}>n</th>
                    <th style={th}>Acerto</th>
                    <th style={th}>Ajustado</th>
                    <th style={th}>Mín. provável</th>
                    <th style={th}>Empate</th>
                    <th style={th}>E[R]</th>
                    <th style={th}>Situação</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.signatures.slice(0, 30).map((r, i) => (
                    <tr key={i}>
                      <td style={{ ...td, fontFamily: "var(--font-body)", color: r.direction === "LONG" ? "var(--bullish)" : "var(--bearish)" }}>
                        {patternName(r.pattern)} {r.direction === "LONG" ? "↑" : "↓"}
                      </td>
                      <td style={{ ...td, fontFamily: "var(--font-body)", color: "var(--text-muted)" }}>
                        {Object.values(r.buckets).join(" · ") || "qualquer"}
                      </td>
                      <td style={td}>{r.n}</td>
                      <td style={td}>{fmt(r.winRatePct)}%</td>
                      <td style={td}>{r.adjustedWinRatePct !== undefined ? `${fmt(r.adjustedWinRatePct)}%` : "—"}</td>
                      <td style={td}>{fmt(r.wilsonLowerPct)}%</td>
                      <td style={td}>{fmt(r.breakevenPct)}%</td>
                      <td style={td}>{fmt(r.expectancyR, 2)}</td>
                      <td style={{ ...td, fontFamily: "var(--font-body)", color: r.pass ? "var(--bullish)" : "var(--text-muted)" }}>
                        {r.pass ? "dá sinal" : r.reason}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
