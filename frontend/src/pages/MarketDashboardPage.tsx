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
import { NextCandle } from "../components/NextCandle";
import { ManualEntryForm } from "../components/ManualEntryForm";
import { CatalogScheduler } from "../components/CatalogScheduler";
import { DemoAccountCard } from "../components/DemoAccountCard";
import { AwaySummary } from "../components/AwaySummary";
import { ThemeToggle } from "../components/ThemeToggle";
import { InstallButton } from "../components/InstallButton";
import { LivePositions } from "../components/LivePositions";
import { RobotOperationPanel } from "../components/RobotOperationPanel";
import { useBotSettings } from "../hooks/usePatternData";
import { AiReaderPanel } from "../components/AiReaderPanel";
import { AlertsPanel } from "../components/AlertsPanel";
import { usePresence } from "../hooks/usePresence";
import { useAlertIcon } from "../hooks/useAlertIcon";
import { HelpButton, HelpProvider } from "../help/HelpContext";
import { getReadToken, setReadToken, WORKER_URL_ERROR } from "../lib/api";
import { fmtTime } from "../lib/format";

interface MarketDashboardPageProps {
  symbol?: string;
}

type Tab = "operar" | "ia" | "mercado" | "historico" | "agendar" | "ajustes";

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
 *
 * No computador tudo cabe numa tela: robô à esquerda e operações à direita, sempre à vista; no meio, as abas.
 */
export function MarketDashboardPage({ symbol = "BTCUSDT" }: MarketDashboardPageProps) {
  const diag = useGatewayDiagnostics(symbol);
  const { summary, status: analysisStatus, error: analysisError } = useMarketAnalysis(symbol);
  const { events: botEvents, error: botError } = useBotEvents();
  const botControl = useBotControl();
  const bot = useBotSettings();
  const [tab, setTab] = useState<Tab>("operar");
  const [picked, setPicked] = useState(symbol);
  const coins = botControl.bots.find((b) => b.mode !== null && b.symbols.length > 0)?.symbols ?? [symbol];
  /** Moeda do gráfico e da entrada manual: só as que o robô acompanha. */
  const coin = coins.includes(picked) ? picked : coins[0];
  usePresence();
  const [headline, setHeadline] = useState<string | null>(null);
  useAlertIcon(botEvents ?? [], headline);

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

  const now = Date.now();
  const freshAi = (botEvents ?? []).filter((e) => e.type === "signal" && e.data?.ai === true && now - e.ts < 15 * 60_000).length;
  const tabs: Array<{ id: Tab; label: string; body: React.ReactNode }> = [
    {
      id: "operar",
      label: "Operar",
      body: (
        <CandleChart
          symbol={coin}
          symbols={coins}
          onSymbol={setPicked}
          events={botEvents}
          bots={botControl.bots}
          below={(interval) => <ManualEntryForm symbol={coin} interval={interval} control={botControl.control} editable={botControl.editable} events={botEvents ?? []} />}
        />
      ),
    },
    { id: "ia", label: freshAi ? `Sinais com IA (${freshAi})` : "Sinais com IA", body: <AiReaderPanel editable={botControl.editable} robotOnline={botControl.bots.length > 0} /> },
    {
      id: "mercado",
      label: "Mercado",
      body: (
        <>
          <Level1Summary
            symbol={symbol}
            diagnostics={diag.diagnostics}
            diagnosticsUpdatedAt={diag.updatedAt}
            diagnosticsError={diag.error}
            confluenceScore={confluenceScore}
            direction={direction}
            analysisStale={analysisStatus === "error"}
          />
          {analysisStatus === "error" && summary && (
            <div className="no-data" style={{ padding: "8px 12px", borderRadius: "var(--radius)", fontSize: 12 }}>
              Não foi possível atualizar a análise agora ({analysisError}). Contexto, Score e cartões abaixo são da última análise recebida (
              {fmtTime(summary.generatedAt)}). O painel tenta de novo sozinho.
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
          <Level3Detail view="mercado" summary={summary} botEvents={botEvents} botError={botError} symbol={symbol} bot={bot} />
        </>
      ),
    },
    { id: "historico", label: "Histórico", body: <Level3Detail view="historico" summary={summary} botEvents={botEvents} botError={botError} symbol={symbol} bot={bot} /> },
    { id: "agendar", label: "Agendar", body: <CatalogScheduler symbol={coin} control={botControl.control} editable={botControl.editable} /> },
    {
      id: "ajustes",
      label: "Ajustes",
      body: (
        <>
          <EmergencyBar
            control={botControl.control}
            bots={botControl.bots}
            updatedAt={botControl.updatedAt}
            editable={botControl.editable}
            loadError={botControl.error}
            events={botEvents ?? []}
            save={botControl.save}
          />
          <AlertsPanel />
          <Level3Detail view="ajustes" summary={summary} botEvents={botEvents} botError={botError} symbol={symbol} bot={bot} />
        </>
      ),
    },
  ];

  return (
    <HelpProvider>
      <main className="app">
        <header className="app-header">
          <h1 className="app-title">
            Robô Trader <span>IA</span>
          </h1>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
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
        <SectionBoundary name="alertas do robô">
          <BotCriticalBanner events={botEvents} />
        </SectionBoundary>

        <div className="app-signal">
          <SectionBoundary name="sinal da próxima vela">
            <NextCandle bots={botControl.bots} onHeadline={setHeadline} />
          </SectionBoundary>
        </div>

        <div className="app-grid">
          <div className="app-col">
            <SectionBoundary name="controle do robô">
              <RobotOperationPanel
                settings={bot.settings}
                saveSettings={bot.save}
                control={botControl.control}
                saveControl={botControl.save}
                bots={botControl.bots}
                loadError={botControl.error}
                editable={bot.editable && botControl.editable}
                events={botEvents ?? []}
              />
            </SectionBoundary>
          </div>

          <div className="app-col app-col--live">
            <SectionBoundary name="operações ao vivo">
              <LivePositions bots={botControl.bots} editable={botControl.editable} />
            </SectionBoundary>
            {(botControl.control?.mode ?? "paper") === "paper" && (
              <SectionBoundary name="conta demo">
                <DemoAccountCard control={botControl.control} editable={botControl.editable} />
              </SectionBoundary>
            )}
            <SectionBoundary name="resumo do que aconteceu fora">
              <AwaySummary events={botEvents ?? []} loaded={botEvents !== null} />
            </SectionBoundary>
          </div>

          <div className="app-main">
            <div role="tablist" aria-label="Telas" className="app-tabs">
              {tabs.map((t) => (
                <button key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`tela-${t.id}`} onClick={() => setTab(t.id)}>
                  {t.label}
                </button>
              ))}
            </div>
            {/* Escondidas, mas montadas: trocar de aba não apaga o que foi digitado nem derruba o gráfico. */}
            {tabs.map((t) => (
              <div key={t.id} role="tabpanel" id={`tela-${t.id}`} aria-labelledby={`tab-${t.id}`} hidden={tab !== t.id} className="app-screen">
                <SectionBoundary name={t.label}>{t.body}</SectionBoundary>
              </div>
            ))}
            <footer>
              Dados reais da Binance Futures; nenhum valor é simulado. Não é recomendação de investimento.
              {` Versão ${typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "local"}`}
            </footer>
          </div>
        </div>
      </main>
    </HelpProvider>
  );
}
