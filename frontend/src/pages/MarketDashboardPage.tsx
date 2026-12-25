import { useState } from "react";
import { useGatewayDiagnostics } from "../hooks/useGatewayDiagnostics";
import { useMarketAnalysis } from "../hooks/useMarketAnalysis";
import { Level1Summary } from "../components/Level1Summary";
import { Level2Context } from "../components/Level2Context";
import { Level3Detail } from "../components/Level3Detail";
import { BotCriticalBanner } from "../components/BotPanel";
import { SectionBoundary } from "../components/ErrorBoundary";
import { useBotEvents } from "../hooks/useBotEvents";
import { useBotControl } from "../hooks/useBotControl";
import { EmergencyBar } from "../components/EmergencyBar";
import { CandleChart } from "../components/CandleChart";
import { ManualEntryForm } from "../components/ManualEntryForm";
import { CatalogScheduler } from "../components/CatalogScheduler";
import { DemoAccountCard } from "../components/DemoAccountCard";
import { AwaySummary } from "../components/AwaySummary";
import { AdminLock } from "../components/AdminLock";
import { ThemeToggle } from "../components/ThemeToggle";
import { InstallButton } from "../components/InstallButton";
import { LivePositions } from "../components/LivePositions";
import { RobotOperationPanel } from "../components/RobotOperationPanel";
import { useBotSettings } from "../hooks/usePatternData";
import { AiReaderPanel } from "../components/AiReaderPanel";
import { AccordionSection } from "../components/AccordionSection";
import { AlertsPanel } from "../components/AlertsPanel";
import { usePresence } from "../hooks/usePresence";
import { useAlertIcon } from "../hooks/useAlertIcon";
import { HelpButton, HelpLink, HelpProvider } from "../help/HelpContext";
import { getReadToken, setReadToken, WORKER_URL_ERROR } from "../lib/api";
import { fmtTime } from "../lib/format";

interface MarketDashboardPageProps {
  symbol?: string;
}

/** Aparece só quando o Worker exige a senha de leitura (READ_TOKEN). */
function ReadTokenGate() {
  const [value, setValue] = useState(getReadToken());
  return (
    <form
      className="no-data"
      style={{ padding: "12px 14px", borderRadius: "var(--radius)", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}
      onSubmit={(e) => {
        e.preventDefault();
        setReadToken(value.trim());
        window.location.reload();
      }}
    >
      <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, color: "var(--text)" }}>
        Este painel é protegido. Senha de leitura (READ_TOKEN):
        <input className="field-input" type="password" autoComplete="current-password" value={value} onChange={(e) => setValue(e.target.value)} style={{ width: 260 }} />
      </label>
      <button type="submit" className="btn btn-primary" disabled={!value.trim()}>
        Entrar
      </button>
      <span style={{ fontSize: 11, color: "var(--text-muted)", flexBasis: "100%" }}>A senha fica guardada só neste navegador.</span>
    </form>
  );
}

/**
 * Painel do Robô Trader IA. Os dados chegam por consultas periódicas ao
 * Worker (o connector agrega os negócios reais da Binance em barras de
 * 1 minuto). Se uma consulta falha, o último dado bom continua na tela,
 * marcado como antigo — nunca é substituído por valor inventado.
 */
export function MarketDashboardPage({ symbol = "BTCUSDT" }: MarketDashboardPageProps) {
  const diag = useGatewayDiagnostics(symbol);
  const { summary, status: analysisStatus, error: analysisError } = useMarketAnalysis(symbol);
  const { events: botEvents, error: botError } = useBotEvents();
  const botControl = useBotControl();
  const bot = useBotSettings();
  usePresence();
  useAlertIcon(botEvents ?? []);

  const confluenceScore = summary?.confluence?.score ?? null;
  const direction = summary?.confluence?.direction ?? null;
  const needsReadToken = [diag.error, analysisError, botError].some((e) => e && /senha de leitura/i.test(e));

  const imbalanceLabel = summary?.imbalance
    ? summary.imbalance.zones.some((z) => z.classification === "BUY_IMBALANCE")
      ? "BUY_IMBALANCE"
      : summary.imbalance.zones.some((z) => z.classification === "SELL_IMBALANCE")
        ? "SELL_IMBALANCE"
        : "NEUTRAL"
    : null;

  return (
    <HelpProvider>
      <main style={{ minHeight: "100%", padding: 16, display: "flex", flexDirection: "column", gap: 12, maxWidth: 960, margin: "0 auto" }}>
        <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <h1 className="app-title">
              Robô Trader <span>IA</span>
            </h1>
            <span style={{ fontSize: 12, color: "var(--text-muted)", display: "inline-flex", alignItems: "center", gap: 4 }}>
              Robô de sinais e operações · dados da Binance USDⓈ-M Futures
              <HelpLink section="barra-superior" label="barra superior e cartões" />
            </span>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
            <AdminLock />
            <ThemeToggle />
            <InstallButton />
            <HelpButton />
          </div>
        </header>

        {WORKER_URL_ERROR && (
          <div role="alert" className="no-data" style={{ padding: "8px 12px", borderRadius: "var(--radius)", fontSize: 12 }}>
            {WORKER_URL_ERROR}
          </div>
        )}
        {needsReadToken && <ReadTokenGate />}

        <SectionBoundary name="controle do robô">
          <EmergencyBar
            control={botControl.control}
            bots={botControl.bots}
            updatedAt={botControl.updatedAt}
            editable={botControl.editable}
            loadError={botControl.error}
            events={botEvents ?? []}
            save={botControl.save}
          />
        </SectionBoundary>

        <SectionBoundary name="operações ao vivo">
          <LivePositions bots={botControl.bots} editable={botControl.editable} />
        </SectionBoundary>

        <AccordionSection title="Modelo, valor das entradas e horário" helpId="robo-operacao" defaultOpen>
          <RobotOperationPanel settings={bot.settings} saveSettings={bot.save} control={botControl.control} saveControl={botControl.save} editable={bot.editable && botControl.editable} />
        </AccordionSection>

        <SectionBoundary name="leitor de mercado com IA">
          <AiReaderPanel editable={botControl.editable} robotOnline={botControl.bots.length > 0} />
        </SectionBoundary>

        <SectionBoundary name="avisos">
          <AlertsPanel />
        </SectionBoundary>

        <SectionBoundary name="alertas do robô">
          <BotCriticalBanner events={botEvents} />
        </SectionBoundary>

        <AccordionSection title={`Gráfico ${symbol} e entrada manual`} helpId="grafico-entrada-manual">
          <CandleChart
            symbol={symbol}
            events={botEvents}
            bots={botControl.bots}
            below={(interval) => (
              <ManualEntryForm symbol={symbol} interval={interval} control={botControl.control} editable={botControl.editable} events={botEvents ?? []} />
            )}
          />
        </AccordionSection>

        <SectionBoundary name="catalogar e agendar">
          <CatalogScheduler symbol={symbol} control={botControl.control} editable={botControl.editable} />
        </SectionBoundary>

        {(botControl.control?.mode ?? "paper") === "paper" && (
          <SectionBoundary name="conta demo">
            <DemoAccountCard control={botControl.control} editable={botControl.editable} />
          </SectionBoundary>
        )}

        <SectionBoundary name="resumo do que aconteceu fora">
          <AwaySummary events={botEvents ?? []} loaded={botEvents !== null} />
        </SectionBoundary>

        <SectionBoundary name="resumo">
          <Level1Summary
            symbol={symbol}
            diagnostics={diag.diagnostics}
            diagnosticsUpdatedAt={diag.updatedAt}
            diagnosticsError={diag.error}
            confluenceScore={confluenceScore}
            direction={direction}
            analysisStale={analysisStatus === "error"}
          />
        </SectionBoundary>

        {analysisStatus === "error" && summary && (
          <div className="no-data" style={{ padding: "8px 12px", borderRadius: "var(--radius)", fontSize: 12 }}>
            Não foi possível atualizar a análise agora ({analysisError}). Contexto, Score e cartões abaixo são da última análise
            recebida ({fmtTime(summary.generatedAt)}). O painel tenta de novo sozinho.
          </div>
        )}

        <SectionBoundary name="contexto">
          <Level2Context
            poc={summary?.volumeProfile?.poc ?? null}
            vah={summary?.volumeProfile?.vah ?? null}
            val={summary?.volumeProfile?.val ?? null}
            delta={summary?.latestCandle?.delta ?? null}
            volume={summary?.latestCandle?.totalVolume ?? null}
            imbalance={imbalanceLabel}
            marketStructure={summary?.marketStructure?.finalDirection ?? null}
          />
        </SectionBoundary>

        <Level3Detail
          summary={summary}
          botEvents={botEvents}
          botError={botError}
          symbol={symbol}
          bot={bot}
        />

        <footer style={{ fontSize: 11, color: "var(--text-muted)", textAlign: "center", padding: "8px 0" }}>
          Robô Trader IA · dados da Binance Futures (aggTrade) agregados por minuto. Nenhum valor exibido é simulado. Não é recomendação de
          investimento.
          {summary && ` · análise de ${fmtTime(summary.generatedAt)}`}
          {` · versão ${typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "local"}`}
        </footer>
      </main>
    </HelpProvider>
  );
}
