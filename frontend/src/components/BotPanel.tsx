import { useState } from "react";
import { deriveBotState, type BotEvent, type BotMode } from "../hooks/useBotEvents";
import { fmtDateTime, fmtNum, fmtPct, fmtPrice, fmtSigned, utcMidnightLocalLabel } from "../lib/format";

const MODE_LABEL: Record<BotMode, string> = {
  paper: "PAPER — conta demo (dinheiro virtual)",
  testnet: "TESTNET (dinheiro de teste)",
  live: "REAL (dinheiro real)",
};

const empty: React.CSSProperties = {
  color: "var(--text-muted)",
  fontSize: 13,
  border: "1px dashed var(--border)",
  borderRadius: "var(--radius)",
  padding: 16,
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
const fmt = (v: number | null | undefined, d = 2) => fmtNum(v, d, d);
const time = (ts: number) => fmtDateTime(ts);

const DISMISS_KEY = "tb-dismissed-alerts";
function readDismissed(): number {
  try {
    return Number(localStorage.getItem(DISMISS_KEY)) || 0;
  } catch {
    return 0;
  }
}

/**
 * Banner de alertas críticos — fica no topo do painel, fora de qualquer acordeão. "Robô não iniciou" some sozinho quando
 * ele inicia depois; "Dispensar" esconde neste aparelho os alertas já vistos (um alerta NOVO volta a aparecer).
 */
export function BotCriticalBanner({ events }: { events: BotEvent[] | null }) {
  const [dismissedUpTo, setDismissedUpTo] = useState(readDismissed);
  if (!events) return null;
  const criticals = deriveBotState(events).criticals.filter((e) => e.ts > dismissedUpTo);
  if (criticals.length === 0) return null;
  const dismiss = () => {
    const upTo = Math.max(...criticals.map((e) => e.ts));
    setDismissedUpTo(upTo);
    try {
      localStorage.setItem(DISMISS_KEY, String(upTo));
    } catch {
      /* sem armazenamento: vale até recarregar */
    }
  };
  return (
    <div
      role="alert"
      style={{
        border: "1px solid var(--bearish)",
        background: "color-mix(in srgb, var(--bearish) 12%, transparent)",
        borderRadius: "var(--radius)",
        padding: "10px 14px",
        fontSize: 13,
        display: "flex",
        gap: 10,
        alignItems: "flex-start",
      }}
    >
      <div style={{ flex: 1 }}>
        <strong style={{ color: "var(--bearish)" }}>Atenção — alerta crítico do robô nas últimas 24h</strong>
        {criticals.slice(0, 3).map((e, i) => (
          <div key={i} style={{ marginTop: 4 }}>
            {time(e.ts)} · {e.symbol} · {e.message}
          </div>
        ))}
      </div>
      <button type="button" className="btn" onClick={dismiss} title="Esconde estes alertas neste aparelho. Alertas novos voltam a aparecer.">
        Dispensar
      </button>
    </div>
  );
}

export function BotPanel({ events, error }: { events: BotEvent[] | null; error: string | null }) {
  if (error && !events) {
    return <div style={empty}>Sem dados do robô — não foi possível ler os eventos ({error}).</div>;
  }
  if (!events) return <div style={empty}>Carregando eventos do robô…</div>;
  if (events.length === 0) {
    return (
      <div style={empty}>
        O robô ainda não enviou eventos. Ele fica desligado por padrão — ligue com BOT_ENABLED=true no connector (veja o
        README do connector). Começa em modo PAPEL: preços reais, nenhuma ordem enviada.
      </div>
    );
  }

  const s = deriveBotState(events);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "baseline", fontSize: 13 }}>
        <span>
          Modo:{" "}
          <strong style={{ color: s.mode === "live" ? "var(--bearish)" : s.mode === "testnet" ? "var(--accent)" : "var(--text)" }}>
            {s.mode ? MODE_LABEL[s.mode] : "—"}
          </strong>
        </span>
        {s.startedAt && <span style={{ color: "var(--text-muted)" }}>iniciado em {time(s.startedAt)}</span>}
        <span style={{ color: "var(--text-muted)" }}>
          {s.openPositions.length === 0
            ? "sem posição aberta"
            : s.openPositions.map((p) => `${p.symbol} aberta desde ${time(p.ts)}`).join(" · ")}
        </span>
        <span style={{ color: "var(--text-muted)" }}>· o dia do robô vira às {utcMidnightLocalLabel()} (00:00 UTC)</span>
      </div>

      <section>
        <h3 style={{ fontSize: 13, margin: "0 0 6px" }}>Elegibilidade (backtest com dados reais)</h3>
        <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "0 0 8px" }}>
          O robô só opera combinações aprovadas na validação (último 40% do período): ≥ 30 operações, profit factor ≥ 1,10,
          expectância positiva nas duas metades, limite inferior de confiança (90%) da expectância acima de zero e resistência à
          correção por múltiplos testes (Benjamini-Hochberg, 10%). Aprovação
          não garante resultado futuro.
          {typeof s.report?.data?.combosTested === "number" &&
            ` Foram testadas ${s.report.data.combosTested} combinações; a correção já desconta as que passariam por acaso.`}
          {s.report && ` Último cálculo: ${time(s.report.ts)}.`}
        </p>
        {s.eligibility.length === 0 ? (
          <div style={empty}>Nenhum relatório de backtest recebido ainda.</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={th}>Ativo · TF</th>
                  <th style={th}>Estratégia</th>
                  <th style={th}>Validação n</th>
                  <th style={th}>Acerto</th>
                  <th style={th}>PF</th>
                  <th style={th}>E[R]</th>
                  <th style={th} title="Limite inferior do intervalo de confiança de 90% da expectância. Acima de zero = improvável que seja só sorte da amostra.">
                    E[R] mín. 90%
                  </th>
                  <th style={th}>Situação</th>
                </tr>
              </thead>
              <tbody>
                {s.eligibility.map((r) => (
                  <tr key={`${r.symbol}-${r.interval}-${r.strategyId}`}>
                    <td style={td}>
                      {r.symbol} · {r.interval}
                    </td>
                    <td style={{ ...td, fontFamily: "var(--font-body)" }}>{r.strategyName}</td>
                    <td style={td}>{r.validation.trades}</td>
                    <td style={td}>
                      {r.validation.winRatePct === null ? "—" : fmtPct(r.validation.winRatePct, 1)}
                      {r.validation.trades > 0 && <span style={{ color: "var(--text-muted)" }}> (n={r.validation.trades})</span>}
                    </td>
                    <td style={td}>{fmt(r.validation.profitFactor)}</td>
                    <td style={td}>{fmt(r.validation.expectancyR)}</td>
                    <td style={td}>{fmt(r.validation.expectancyLowerR)}</td>
                    <td style={{ ...td, fontFamily: "var(--font-body)", color: r.eligible ? "var(--bullish)" : "var(--text-muted)" }}>
                      {r.eligible ? "Liberada" : r.reason}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h3 style={{ fontSize: 13, margin: "0 0 6px" }}>Sinais recentes</h3>
        {s.signals.length === 0 ? (
          <div style={empty}>Nenhum sinal nas últimas horas — as condições das estratégias não foram atingidas. Isso é normal.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {s.signals.map((e, i) => {
              const sig = (e.data?.signal ?? {}) as {
                strategyName?: string;
                direction?: string;
                interval?: string;
                entryReference?: number;
                stopLoss?: number;
                takeProfit?: number;
                reasons?: string[];
              };
              const eligible = Boolean(e.data?.eligible);
              const color = sig.direction === "LONG" ? "var(--bullish)" : "var(--bearish)";
              return (
                <div key={i} style={{ borderLeft: `2px solid ${color}`, paddingLeft: 8, fontSize: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                    <span>
                      <strong style={{ color }}>{sig.direction}</strong> {e.symbol} {sig.interval} · {sig.strategyName}
                      <span style={{ color: "var(--text-muted)" }}> · {eligible ? "elegível" : "não elegível (não operado)"}</span>
                    </span>
                    <span style={{ color: "var(--text-muted)" }}>{time(e.ts)}</span>
                  </div>
                  <div style={{ fontFamily: "var(--font-display)", color: "var(--text-muted)" }}>
                    ref {fmtPrice(sig.entryReference)} · stop {fmtPrice(sig.stopLoss)} · alvo {fmtPrice(sig.takeProfit)}
                  </div>
                  {sig.reasons && <div style={{ color: "var(--text-muted)" }}>{sig.reasons.join(" ")}</div>}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section>
        <h3 style={{ fontSize: 13, margin: "0 0 6px" }}>Operações</h3>
        {s.trades.length === 0 ? (
          <div style={empty}>Nenhuma operação registrada.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
            {s.trades.map((e, i) => {
              const result = e.data?.resultUsd as number | undefined;
              const resultR = e.data?.resultR as number | null | undefined;
              return (
                <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span>
                    {e.symbol} · {e.message}
                    {result !== undefined && (
                      <strong style={{ color: result >= 0 ? "var(--bullish)" : "var(--bearish)" }}>
                        {" "}
                        {fmtSigned(result, 2)} USDT
                        {resultR !== null && resultR !== undefined ? ` (${fmtSigned(resultR, 2)}R)` : ""}
                      </strong>
                    )}
                  </span>
                  <span style={{ color: "var(--text-muted)" }}>{time(e.ts)}</span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {s.rejections.length > 0 && (
        <section>
          <h3 style={{ fontSize: 13, margin: "0 0 6px" }}>Por que o robô não entrou (últimos)</h3>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: "var(--text-muted)" }}>
            {s.rejections.map((e, i) => (
              <li key={i}>
                {time(e.ts)} · {e.symbol} · {e.message}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
