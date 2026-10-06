import { useEffect, useState } from "react";
import { Tooltip } from "./Tooltip";
import { glossary } from "../lib/glossary";
import { DIRECTION_LABEL, fmtAge, fmtNum, fmtPrice } from "../lib/format";
import type { GatewayDiagnostics } from "../types/market-data";

interface Level1SummaryProps {
  symbol: string;
  diagnostics: GatewayDiagnostics | null;
  /** Quando o painel recebeu o último diagnóstico bom (relógio do aparelho). */
  diagnosticsUpdatedAt: number | null;
  diagnosticsError: string | null;
  confluenceScore: number | null;
  direction: "bullish" | "bearish" | "neutral" | null;
  /** true quando a análise não pôde ser atualizada — Contexto e Score ficam marcados como antigos. */
  analysisStale: boolean;
}

/** Idade do dado: usa o relógio do Worker (serverTime) para não depender do relógio do aparelho. */
function dataAgeMs(d: GatewayDiagnostics | null, receivedAt: number | null, now: number): number | null {
  if (!d || d.lastTradeTimestamp === null || receivedAt === null) return null;
  const ageAtResponse = (d.serverTime ?? receivedAt) - d.lastTradeTimestamp;
  return Math.max(0, ageAtResponse + (now - receivedAt));
}

export function Level1Summary({ symbol, diagnostics, diagnosticsUpdatedAt, diagnosticsError, confluenceScore, direction, analysisStale }: Level1SummaryProps) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(t);
  }, []);

  const age = dataAgeMs(diagnostics, diagnosticsUpdatedAt, now);
  // Status decidido AQUI com a idade real: se o painel parou de receber
  // resposta, o preço antigo não pode continuar aparecendo como "recente".
  const state: "live" | "stale" | "down" =
    age === null ? "down" : age <= 45_000 ? "live" : age <= 5 * 60_000 ? "stale" : "down";
  const color = state === "live" ? "var(--bullish)" : state === "stale" ? "var(--accent)" : "var(--bearish)";
  const statusText =
    diagnostics === null
      ? diagnosticsError
        ? `Sem conexão com o Worker — ${diagnosticsError}`
        : "Aguardando o Worker…"
      : state === "live"
        ? `Ao vivo · último negócio ${fmtAge(age)}`
        : state === "stale"
          ? `Desatualizado · último negócio ${fmtAge(age)}`
          : age === null
            ? "Sem dados — o connector ainda não enviou negócios"
            : `Parado · último negócio ${fmtAge(age)}`;

  const price = diagnostics?.lastPrice ?? null;
  const directionColor = direction === "bullish" ? "var(--bullish)" : direction === "bearish" ? "var(--bearish)" : "var(--text-muted)";

  return (
    <section
      aria-label="Resumo do mercado"
      style={{
        background: "var(--surface)",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius)",
        padding: "14px 16px",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 16,
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 160, flex: "1 1 200px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span aria-hidden style={{ width: 9, height: 9, borderRadius: 999, background: color, flexShrink: 0 }} />
          <span style={{ fontFamily: "var(--font-display)", fontSize: 18, fontWeight: 600 }}>{symbol}</span>
          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Perpétuo USDⓈ-M</span>
        </div>
        <span role="status" style={{ fontSize: 12, color: state === "live" ? "var(--text-muted)" : color }}>
          {statusText}
        </span>
      </div>

      <div style={{ minWidth: 140 }}>
        <div className="kicker">Preço</div>
        {price !== null ? (
          <div style={{ fontFamily: "var(--font-display)", fontSize: 24, fontWeight: 600, opacity: state === "live" ? 1 : 0.6 }}>{fmtPrice(price)}</div>
        ) : (
          <div className="no-data-tag" style={{ display: "inline-block", marginTop: 4 }}>
            Sem dados
          </div>
        )}
      </div>

      <div style={{ minWidth: 100 }}>
        <div className="kicker" style={{ display: "flex", alignItems: "center" }}>
          Contexto
          <Tooltip label="Contexto">Viés do momento segundo o Confluence Score: Alta, Baixa ou Neutro. É uma leitura, não uma ordem de compra ou venda.</Tooltip>
        </div>
        {direction ? (
          <div style={{ fontFamily: "var(--font-display)", fontSize: 16, color: directionColor, fontWeight: 600, opacity: analysisStale ? 0.55 : 1 }}>
            {DIRECTION_LABEL[direction]}
            {analysisStale && <span className="badge" style={{ marginLeft: 6, color: "var(--accent)" }}>antigo</span>}
          </div>
        ) : (
          <div className="no-data-tag" style={{ display: "inline-block", marginTop: 4 }}>
            Sem dados
          </div>
        )}
      </div>

      <div style={{ minWidth: 160 }}>
        <div className="kicker" style={{ display: "flex", alignItems: "center" }}>
          Confluence Score
          <Tooltip label={glossary.confluenceScore.term}>{glossary.confluenceScore.definition}</Tooltip>
        </div>
        {confluenceScore !== null ? (
          <div style={{ fontFamily: "var(--font-display)", fontSize: 20, fontWeight: 600, opacity: analysisStale ? 0.55 : 1 }}>
            {confluenceScore > 0 ? "+" : ""}
            {fmtNum(confluenceScore, 1, 1)}
            <span style={{ fontSize: 12, color: "var(--text-muted)", fontWeight: 400 }}> (−10 a +10)</span>
          </div>
        ) : (
          <div className="no-data-tag" style={{ display: "inline-block", marginTop: 4 }}>
            Sem dados
          </div>
        )}
      </div>
    </section>
  );
}
