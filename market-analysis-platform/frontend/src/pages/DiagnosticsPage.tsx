import { useGatewayDiagnostics } from "../hooks/useGatewayDiagnostics";

const STATUS_LABEL: Record<string, string> = {
  CONNECTING: "Conectando…",
  CONNECTED: "Conectado",
  RECONNECTING: "Reconectando…",
  DISCONNECTED: "Desconectado",
};

const STATUS_COLOR: Record<string, string> = {
  CONNECTING: "#f5a623",
  CONNECTED: "#2ecc71",
  RECONNECTING: "#f5a623",
  DISCONNECTED: "#e74c3c",
};

function formatTimestamp(ts: number | null): string {
  if (ts === null) return "—";
  return new Date(ts).toISOString();
}

interface DiagnosticsPageProps {
  symbol?: string;
}

/**
 * Página de diagnóstico da Etapa 2. Mostra exclusivamente o estado real do
 * Market Data Gateway (Durable Object). Se o socket cair ou o gateway não
 * responder, isso aparece explicitamente — nunca é mascarado com valores
 * anteriores apresentados como "ao vivo".
 */
export function DiagnosticsPage({ symbol = "BTCUSDT" }: DiagnosticsPageProps) {
  const { diagnostics, connectionState } = useGatewayDiagnostics(symbol);

  const noData = !diagnostics || connectionState !== "open";

  return (
    <div style={{ fontFamily: "system-ui, sans-serif", padding: 24, maxWidth: 640 }}>
      <h1 style={{ fontSize: 20, marginBottom: 4 }}>Diagnóstico — Market Data Gateway</h1>
      <p style={{ color: "#666", marginTop: 0, marginBottom: 24 }}>
        Fonte: Binance Futures (aggTrade stream). Nenhum valor abaixo é simulado.
      </p>

      {noData && (
        <div
          style={{
            background: "#fdecea",
            border: "1px solid #e74c3c",
            color: "#a83226",
            padding: "10px 14px",
            borderRadius: 6,
            marginBottom: 16,
            fontWeight: 600,
          }}
        >
          SEM DADOS — canal com o gateway ({connectionState}). Nenhum dado exibido é ao vivo neste momento.
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <Field label="Símbolo" value={diagnostics?.symbol ?? symbol} />
        <Field
          label="Status da conexão"
          value={
            <span
              style={{
                color: diagnostics ? STATUS_COLOR[diagnostics.status] : "#999",
                fontWeight: 600,
              }}
            >
              {diagnostics ? STATUS_LABEL[diagnostics.status] : "SEM DADOS"}
            </span>
          }
        />
        <Field
          label="Último preço real"
          value={diagnostics?.lastPrice !== null && diagnostics?.lastPrice !== undefined ? diagnostics.lastPrice : "—"}
        />
        <Field label="Último trade ID" value={diagnostics?.lastTradeId ?? "—"} />
        <Field
          label="Timestamp do último trade"
          value={formatTimestamp(diagnostics?.lastTradeTimestamp ?? null)}
        />
        <Field label="Trades recebidos" value={diagnostics?.tradesReceived ?? "—"} />
        <Field
          label="Trades por segundo"
          value={diagnostics ? diagnostics.tradesPerSecond.toFixed(2) : "—"}
        />
        <Field
          label="Latência aproximada"
          value={diagnostics?.approxLatencyMs !== null && diagnostics?.approxLatencyMs !== undefined ? `${diagnostics.approxLatencyMs} ms` : "—"}
        />
        <Field label="Reconexões" value={diagnostics?.reconnectCount ?? "—"} />
        <Field
          label="Último gap detectado"
          value={
            diagnostics?.lastGap
              ? `${diagnostics.lastGap.missingCount} trade(s) ausente(s) — backfill ${
                  diagnostics.lastGap.backfilled ? "concluído" : "pendente/indisponível"
                }`
              : "Nenhum"
          }
        />
        <Field label="Último erro" value={diagnostics?.lastError ?? "Nenhum"} />
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 12 }}>
      <div style={{ fontSize: 12, color: "#888", marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: 15, fontFamily: "ui-monospace, monospace" }}>{value}</div>
    </div>
  );
}
