import { Tooltip } from "./Tooltip";
import { glossary } from "../lib/glossary";
import type { GatewayDiagnostics } from "../types/market-data";

const STATUS_LABEL: Record<string, string> = {
  CONNECTING: "Conectando…",
  CONNECTED: "Conectado",
  RECONNECTING: "Reconectando…",
  DISCONNECTED: "Desconectado",
};

const STATUS_COLOR: Record<string, string> = {
  CONNECTING: "var(--accent)",
  CONNECTED: "var(--bullish)",
  RECONNECTING: "var(--accent)",
  DISCONNECTED: "var(--bearish)",
};

interface Level1SummaryProps {
  symbol: string;
  diagnostics: GatewayDiagnostics | null;
  connectionState: "connecting" | "open" | "closed" | "error";
  /**
   * Estes três campos dependem do Confluence Engine estar conectado a
   * dados reais (pendência em aberto — ver docs/ARCHITECTURE.md). Ficam
   * `null` até essa integração existir; a interface mostra isso de forma
   * honesta em vez de inventar um valor.
   */
  confluenceScore: number | null;
  direction: "bullish" | "bearish" | "neutral" | null;
}

export function Level1Summary({
  symbol,
  diagnostics,
  connectionState,
  confluenceScore,
  direction,
}: Level1SummaryProps) {
  const isLive = connectionState === "open" && diagnostics !== null;
  const status = diagnostics?.status ?? "DISCONNECTED";

  const directionColor =
    direction === "bullish" ? "var(--bullish)" : direction === "bearish" ? "var(--bearish)" : "var(--text-muted)";
  const directionLabel =
    direction === "bullish" ? "Bullish" : direction === "bearish" ? "Bearish" : direction === "neutral" ? "Neutral" : null;

  return (
    <header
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
      {/* Ativo + conexão + fonte */}
      <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 160 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span
            aria-hidden
            style={{
              width: 8,
              height: 8,
              borderRadius: "999px",
              background: isLive ? STATUS_COLOR[status] : "var(--text-muted)",
              flexShrink: 0,
            }}
          />
          <span style={{ fontFamily: "var(--font-display)", fontSize: 18, fontWeight: 600 }}>{symbol}</span>
        </div>
        <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
          {isLive ? STATUS_LABEL[status] : "SEM DADOS — canal fechado"} · Binance Futures (aggTrade)
        </span>
      </div>

      {/* Preço */}
      <div style={{ minWidth: 140 }}>
        <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
          Preço
        </div>
        {(() => {
          const price = isLive ? (diagnostics?.lastPrice ?? null) : null;
          return price !== null ? (
            <div style={{ fontFamily: "var(--font-display)", fontSize: 24, fontWeight: 600 }}>
              {price.toLocaleString("en-US", { minimumFractionDigits: 2 })}
            </div>
          ) : (
            <div className="no-data-tag" style={{ display: "inline-block", marginTop: 4 }}>
              Sem dados
            </div>
          );
        })()}
      </div>

      {/* Contexto direcional */}
      <div style={{ minWidth: 100 }}>
        <div style={{ fontSize: 11, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
          Contexto
        </div>
        {directionLabel ? (
          <div style={{ fontFamily: "var(--font-display)", fontSize: 16, color: directionColor, fontWeight: 600 }}>
            {directionLabel}
          </div>
        ) : (
          <div className="no-data-tag" style={{ display: "inline-block", marginTop: 4 }}>
            Sem dados
          </div>
        )}
      </div>

      {/* Confluence Score */}
      <div style={{ minWidth: 160, marginLeft: "auto" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            fontSize: 11,
            color: "var(--text-muted)",
            textTransform: "uppercase",
            letterSpacing: "0.04em",
          }}
        >
          <span>Confluence Score</span>
          <Tooltip label={glossary.confluenceScore.term}>{glossary.confluenceScore.definition}</Tooltip>
        </div>
        {confluenceScore !== null ? (
          <div style={{ fontFamily: "var(--font-display)", fontSize: 20, fontWeight: 600 }}>
            {confluenceScore.toFixed(1)} / 10
          </div>
        ) : (
          <div className="no-data-tag" style={{ display: "inline-block", marginTop: 4 }}>
            Sem dados
          </div>
        )}
      </div>
    </header>
  );
}
