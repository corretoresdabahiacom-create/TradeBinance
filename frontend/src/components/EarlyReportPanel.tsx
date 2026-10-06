import type { BotEvent } from "../hooks/useBotEvents";
import { fmtDateTime, fmtNum, fmtPct } from "../lib/format";

interface Row {
  symbol: string;
  interval: string;
  strategyName: string;
  eligible: boolean;
  reason: string;
  validation: { trades: number; winRatePct: number | null; profitFactor: number | null; expectancyR: number | null; expectancyLowerR?: number | null };
}

const th: React.CSSProperties = { textAlign: "left", color: "var(--text-muted)", fontSize: 11, padding: "4px 8px", borderBottom: "1px solid var(--border)", whiteSpace: "nowrap" };
const td: React.CSSProperties = { padding: "4px 8px", borderBottom: "1px solid var(--border)", fontSize: 12 };

/** Resultado do teste da ENTRADA COM A VELA EM MOVIMENTO (velas de 1 min reais, rodado pelo robô no Railway). */
export function EarlyReportPanel({ events }: { events: BotEvent[] | null }) {
  const rep = events?.find((e) => e.type === "early_report") ?? null;
  const d = (rep?.data ?? null) as { days?: number; checkpoints?: Record<string, number[]>; combosTested?: number; results?: Row[] } | null;
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <h3 style={{ fontSize: 13, margin: 0 }}>Entrada com a vela em movimento (teste com velas de 1 min reais)</h3>
      <p style={{ fontSize: 12, color: "var(--text-muted)", margin: 0 }}>
        O robô monta a vela parcial com 5 e 10 min (15m) ou 20 e 40 min (1h), roda a mesma estratégia e simula a entrada antes do fechamento,
        minuto a minuto, com taxas e slippage. Mesmos critérios de aprovação do backtest normal. Só as combinações aprovadas podem entrar
        antes do fechamento — e só com a opção ligada acima.
        {rep && ` Último teste: ${fmtDateTime(rep.ts)} (${d?.days ?? "?"} dias${typeof d?.combosTested === "number" ? `, ${d.combosTested} combinações` : ""}).`}
      </p>
      {!d?.results?.length ? (
        <div className="no-data" style={{ padding: 12, borderRadius: "var(--radius)", fontSize: 12 }}>
          Ainda sem teste. O robô baixa as velas de 1 min da Binance ~30 s depois de ligar e repete a cada 24 h (pode levar alguns minutos).
        </div>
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
                <th style={th}>Situação</th>
              </tr>
            </thead>
            <tbody>
              {d.results.map((r) => (
                <tr key={`${r.symbol}-${r.interval}-${r.strategyName}`}>
                  <td style={td}>
                    {r.symbol} · {r.interval}
                  </td>
                  <td style={td}>{r.strategyName}</td>
                  <td style={td}>{r.validation.trades}</td>
                  <td style={td}>{r.validation.winRatePct === null ? "—" : fmtPct(r.validation.winRatePct, 1)}</td>
                  <td style={td}>{fmtNum(r.validation.profitFactor, 2, 2)}</td>
                  <td style={td}>{fmtNum(r.validation.expectancyR, 2, 2)}</td>
                  <td style={{ ...td, color: r.eligible ? "var(--bullish)" : "var(--text-muted)" }}>{r.eligible ? "Aprovada para entrar antes" : r.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
