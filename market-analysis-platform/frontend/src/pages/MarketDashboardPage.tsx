import { useGatewayDiagnostics } from "../hooks/useGatewayDiagnostics";
import { useMarketAnalysis } from "../hooks/useMarketAnalysis";
import { Level1Summary } from "../components/Level1Summary";
import { Level2Context } from "../components/Level2Context";
import { Level3Detail } from "../components/Level3Detail";

interface MarketDashboardPageProps {
  symbol?: string;
}

/**
 * Dashboard completo: Nível 1 usa o WebSocket de diagnóstico (Etapa 2,
 * dado ao vivo trade a trade). Níveis 2 e 3 usam o resumo de análise
 * (Etapa "ligar aos dados reais", poll periódico via REST) — que roda os
 * 8 engines sobre trades reais armazenados. Se a amostra ainda for
 * pequena (gateway acabou de conectar), os engines retornam
 * `insufficientData`/listas vazias honestamente, e a interface reflete
 * isso em vez de inventar um valor.
 */
export function MarketDashboardPage({ symbol = "BTCUSDT" }: MarketDashboardPageProps) {
  const { diagnostics, connectionState } = useGatewayDiagnostics(symbol);
  const { summary, status: analysisStatus, error: analysisError } = useMarketAnalysis(symbol, 1);

  const confluenceScore = summary?.confluence?.score ?? null;
  const direction = summary?.confluence?.direction ?? null;

  const imbalanceLabel = summary?.imbalance
    ? summary.imbalance.zones.some((z) => z.classification === "BUY_IMBALANCE")
      ? "BUY_IMBALANCE"
      : summary.imbalance.zones.some((z) => z.classification === "SELL_IMBALANCE")
        ? "SELL_IMBALANCE"
        : "NEUTRAL"
    : null;

  return (
    <div
      style={{
        minHeight: "100%",
        padding: "16px",
        display: "flex",
        flexDirection: "column",
        gap: 12,
        maxWidth: 960,
        margin: "0 auto",
      }}
    >
      <Level1Summary
        symbol={symbol}
        diagnostics={diagnostics}
        connectionState={connectionState}
        confluenceScore={confluenceScore}
        direction={direction}
      />

      {analysisStatus === "error" && (
        <div
          className="no-data"
          style={{ padding: "8px 12px", borderRadius: "var(--radius)", fontSize: 12 }}
        >
          Não foi possível buscar a análise consolidada agora ({analysisError}). Os dados de
          preço do Nível 1 continuam ao vivo pelo WebSocket; tentando de novo automaticamente.
        </div>
      )}

      <Level2Context
        poc={summary?.volumeProfile?.poc ?? null}
        vah={summary?.volumeProfile?.vah ?? null}
        val={summary?.volumeProfile?.val ?? null}
        delta={summary?.latestCandle?.delta ?? null}
        volume={summary?.latestCandle?.totalVolume ?? null}
        imbalance={imbalanceLabel}
        marketStructure={summary?.marketStructure?.finalDirection ?? null}
      />

      <Level3Detail summary={summary} />

      <footer style={{ fontSize: 11, color: "var(--text-muted)", textAlign: "center", padding: "8px 0" }}>
        Dados de preço via Binance Futures (aggTrade). Nenhum valor exibido é simulado.
        {summary && ` · última análise: ${new Date(summary.generatedAt).toLocaleTimeString()}`}
      </footer>
    </div>
  );
}
