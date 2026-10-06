import { AccordionSection } from "./AccordionSection";
import { useBacktestResults } from "../hooks/useBacktestResults";
import { BotPanel } from "./BotPanel";
import { PatternPanel } from "./PatternPanel";
import { BotSettingsEditor } from "./BotSettingsEditor";
import { RobotOperationPanel } from "./RobotOperationPanel";
import { SignalCatalog } from "./SignalCatalog";
import { EarlyReportPanel } from "./EarlyReportPanel";
import type { ControlState } from "../types/bot-control";
import type { ControlSaveResult } from "../hooks/useBotControl";
import { useBotSettings } from "../hooks/usePatternData";
import type { BotEvent } from "../hooks/useBotEvents";
import type { MarketAnalysisSummary } from "../types/market-analysis";
import { EVENT_LABEL, fmtNum, fmtPct, fmtPrice, fmtSigned, fmtTime, fmtVol } from "../lib/format";

const emptyStateStyle: React.CSSProperties = {
  color: "var(--text-muted)",
  fontSize: 13,
  border: "1px dashed var(--border)",
  borderRadius: "var(--radius)",
  padding: "16px",
  textAlign: "center",
};

const tableStyle: React.CSSProperties = {
  width: "100%",
  borderCollapse: "collapse",
  fontFamily: "var(--font-display)",
  fontSize: 12,
};

const thStyle: React.CSSProperties = {
  textAlign: "left",
  color: "var(--text-muted)",
  fontFamily: "var(--font-body)",
  fontSize: 11,
  textTransform: "uppercase",
  letterSpacing: "0.03em",
  padding: "4px 8px",
  borderBottom: "1px solid var(--border)",
};

const tdStyle: React.CSSProperties = {
  padding: "4px 8px",
  borderBottom: "1px solid var(--border)",
};

interface Level3DetailProps {
  summary: MarketAnalysisSummary | null;
  botEvents: BotEvent[] | null;
  botError: string | null;
  symbol?: string;
  control?: ControlState | null;
  saveControl?: (next: ControlState, token: string) => Promise<ControlSaveResult>;
  controlEditable?: boolean;
}

export function Level3Detail({ summary, botEvents, botError, symbol = "BTCUSDT", control = null, saveControl, controlEditable = false }: Level3DetailProps) {
  const bot = useBotSettings();
  return (
    <section aria-label="Detalhamento" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {summary && (summary.warnings ?? []).length > 0 && (
        <div
          className="no-data"
          style={{ padding: "8px 12px", borderRadius: "var(--radius)", fontSize: 12 }}
        >
          {(summary.warnings ?? []).map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>
      )}

      <AccordionSection title="Padrões de vela e sinais de entrada" helpId="padroes">
        <PatternPanel settings={bot.settings} symbol={symbol} />
      </AccordionSection>

      <AccordionSection title="Editar robô (perfis, acerto mínimo, indicadores)" helpId="editor">
        <BotSettingsEditor
          settings={bot.settings}
          editable={bot.editable}
          updatedAt={bot.updatedAt}
          loadError={bot.error}
          symbol={symbol}
          save={bot.save}
          onRetry={bot.reload}
        />
      </AccordionSection>

      <AccordionSection title="Robô e sinais" helpId="robo-sinais">
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {saveControl && (
            <RobotOperationPanel settings={bot.settings} saveSettings={bot.save} control={control} saveControl={saveControl} editable={bot.editable && controlEditable} />
          )}
          <SignalCatalog />
          <EarlyReportPanel events={botEvents} />
          <BotPanel events={botEvents} error={botError} />
        </div>
      </AccordionSection>

      <AccordionSection title="Volume Profile" helpId="volume-profile">
        {summary?.volumeProfile && (summary.volumeProfile.levels ?? []).length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
              {fmtNum(summary.tradesAnalyzed, 0)} negócios reais na última hora · POC {fmtPrice(summary.volumeProfile.poc)} · VAH{" "}
              {fmtPrice(summary.volumeProfile.vah)} · VAL {fmtPrice(summary.volumeProfile.val)}
              {summary.volumeProfile.insufficientData && " · amostra ainda considerada insuficiente"}
            </div>
            <table style={tableStyle}>
              <thead>
                <tr>
                  <th style={thStyle}>Preço</th>
                  <th style={thStyle}>Volume</th>
                  <th style={thStyle}>Compra</th>
                  <th style={thStyle}>Venda</th>
                </tr>
              </thead>
              <tbody>
                {[...summary.volumeProfile.levels]
                  .sort((a, b) => b.totalVolume - a.totalVolume)
                  .slice(0, 8)
                  .map((level) => (
                    <tr key={level.price}>
                      <td style={tdStyle}>{fmtPrice(level.price)}</td>
                      <td style={tdStyle}>{fmtVol(level.totalVolume)}</td>
                      <td style={{ ...tdStyle, color: "var(--bullish)" }}>{fmtVol(level.buyVolume)}</td>
                      <td style={{ ...tdStyle, color: "var(--bearish)" }}>{fmtVol(level.sellVolume)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={emptyStateStyle}>
            {summary
              ? `Sem dados — ${summary.tradesAnalyzed} negócio(s) real(is) na última hora, ainda insuficiente para um perfil.`
              : "Sem dados — aguardando o resumo de análise."}
          </div>
        )}
      </AccordionSection>

      <AccordionSection title="Order Flow (minuto a minuto)" helpId="volume-profile">
        {summary && (summary.orderFlowCandles ?? []).length > 0 ? (
          <div style={{ overflowX: "auto" }}>
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Minuto</th>
                <th style={thStyle}>Fechamento</th>
                <th style={thStyle}>Delta</th>
                <th style={thStyle}>Delta acumulado</th>
              </tr>
            </thead>
            <tbody>
              {summary.orderFlowCandles.slice(-8).reverse().map((c) => (
                <tr key={c.windowStart}>
                  <td style={tdStyle}>{fmtTime(c.windowStart)}</td>
                  <td style={tdStyle}>{fmtPrice(c.close)}</td>
                  <td style={{ ...tdStyle, color: c.delta >= 0 ? "var(--bullish)" : "var(--bearish)" }}>{fmtSigned(c.delta, 3)}</td>
                  <td style={tdStyle}>{fmtSigned(c.cumulativeDelta, 3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>Últimos 8 minutos FECHADOS, do mais novo para o mais antigo.</div>
          </div>
        ) : (
          <div style={emptyStateStyle}>
            Sem dados — os minutos de Order Flow aparecem aqui assim que o connector enviar negócios reais.
          </div>
        )}
      </AccordionSection>

      <AccordionSection title="Eventos (Imbalance, Absorption, Exhaustion, Estrutura)" helpId="volume-profile">
        <EventsList summary={summary} />
      </AccordionSection>

      <AccordionSection title="Backtesting (histórico de sinais reais)" helpId="backtest">
        <BacktestSection symbol={summary?.symbol ?? "BTCUSDT"} />
      </AccordionSection>

      <AccordionSection title="Como isso é calculado" helpId="glossario">
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <Explanation
            title="POC / VAH / VAL"
            text="Os negócios reais são somados por faixa de preço (no BTC, faixas de 1 USDT) a cada minuto pelo connector, e o painel soma a última hora. O POC é a faixa de maior volume. A Value Area (VAH/VAL) se expande a partir do POC, sempre para o lado vizinho de maior volume, até acumular ~70% do volume. POC/VAH/VAL indicam a borda inferior da faixa."
          />
          <Explanation
            title="Delta e Cumulative Delta"
            text="Delta = volume comprador agressivo − volume vendedor agressivo, por candle. O lado agressor é definido pelo campo isBuyerMaker da Binance. Cumulative Delta é a soma contínua do Delta, com reset configurável por sessão ou dia."
          />
          <Explanation
            title="Imbalance"
            text="Compara o volume comprador e vendedor de cada nível de preço. Se um lado for pelo menos N vezes maior que o outro (N configurável), o nível é marcado como desequilibrado. Isso não é, por si, um sinal de compra ou venda."
          />
          <Explanation
            title="Absorption e Exhaustion"
            text="São hipóteses, não certezas. Absorption: agressão elevada de um lado sem deslocamento de preço correspondente, repetida na mesma região. Exhaustion: um movimento com volume/delta extremo cujo deslocamento por candle está encolhendo — possível perda de momentum."
          />
          <Explanation
            title="Estrutura de mercado"
            text="Pivôs de máxima e mínima local são comparados aos pivôs anteriores do mesmo tipo para classificar HH, HL, LH ou LL. Apenas novas máximas/mínimas (HH/LL) podem confirmar (BOS) ou romper (CHOCH) a direção vigente."
          />
          <Explanation
            title="Confluence Score"
            text="Combina os fatores acima com pesos explícitos em um score de −10 a +10, usando só o último minuto FECHADO e eventos dos últimos 15 minutos; cada grupo de eventos tem um teto, para vários eventos parecidos não se somarem sem limite. Cada fator aparece listado como razão. Isto NÃO é probabilidade de acerto — essa só existe depois de backtesting com amostra documentada."
          />
        </div>
      </AccordionSection>
    </section>
  );
}

function BacktestSection({ symbol }: { symbol: string }) {
  const { result, status, error, fetchResults } = useBacktestResults(symbol);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
        Mede o que o preço fez depois de cada sinal do Confluence Score gravado nas últimas 24 h (o Worker grava no fechamento de
        cada minuto, com configuração fixa). Retornos já descontam taxas; sinais sobrepostos não contam duas vezes.
      </div>
      <button
        type="button"
        onClick={() => fetchResults(24)}
        disabled={status === "loading"}
        className="btn"
        style={{ alignSelf: "flex-start", fontSize: 13 }}
      >
        {status === "loading" ? "Calculando…" : "Calcular backtest (últimas 24h de sinais)"}
      </button>

      {status === "error" && (
        <div className="no-data" style={{ padding: "8px 12px", borderRadius: "var(--radius)", fontSize: 12 }}>
          Falha ao calcular: {error}
        </div>
      )}

      {result && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            {result.signalsFound} sinal(is) gravado(s) · {result.setupsEvaluable} independente(s) e avaliável(is)
          </div>
          {result.warnings.map((w, i) => (
            <div key={i} className="no-data" style={{ padding: "6px 10px", borderRadius: "var(--radius)", fontSize: 12 }}>
              {w}
            </div>
          ))}
          {result.horizonResults.length > 0 && (
            <div style={{ overflowX: "auto" }}>
            <table style={tableStyle}>
              <thead>
                <tr>
                  <th style={thStyle}>Horizonte</th>
                  <th style={thStyle}>Amostra</th>
                  <th style={thStyle}>Win Rate</th>
                  <th style={thStyle}>Retorno médio (líquido)</th>
                  <th style={thStyle}>Profit Factor</th>
                </tr>
              </thead>
              <tbody>
                {result.horizonResults.map((h) => (
                  <tr key={h.horizon}>
                    <td style={tdStyle}>{h.horizon} min</td>
                    <td style={tdStyle}>{h.sampleSize}</td>
                    <td style={tdStyle}>
                      {h.winRate !== null ? fmtPct(h.winRate * 100, 1) : "—"}
                      {h.sampleSize > 0 && (
                        <span style={{ color: "var(--text-muted)" }}> (n={h.sampleSize})</span>
                      )}
                    </td>
                    <td style={tdStyle}>
                      {h.averageReturnPct !== null ? `${fmtSigned(h.averageReturnPct, 3)}%` : "—"}
                    </td>
                    <td style={tdStyle}>
                      {h.profitFactor === null ? "—" : h.profitFactor === Infinity ? "∞ (sem perdas)" : fmtNum(h.profitFactor, 2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const DIR: Record<string, string> = { bullish: "alta", bearish: "baixa", neutral: "neutro" };

function EventsList({ summary }: { summary: MarketAnalysisSummary | null }) {
  if (!summary) {
    return <div style={emptyStateStyle}>Sem dados — aguardando o resumo de análise.</div>;
  }

  type Row = { timestamp: number; label: string; price: number; detail: string; color?: string };

  const rows: Row[] = [
    ...(summary.absorptionEvents ?? []).map((e) => ({
      timestamp: e.timestamp,
      label: EVENT_LABEL[e.type] ?? e.type,
      price: e.price,
      detail: e.explanation,
      color: e.type === "POSSIBLE_BUY_ABSORPTION" ? "var(--bullish)" : "var(--bearish)",
    })),
    ...(summary.exhaustionEvents ?? []).map((e) => ({
      timestamp: e.timestamp,
      label: EVENT_LABEL[e.type] ?? e.type,
      price: e.price,
      detail: e.explanation,
      color: "var(--accent)",
    })),
    ...(summary.marketStructure?.events.map((e) => ({
      timestamp: e.timestamp,
      label: e.label && e.label !== e.type ? `${EVENT_LABEL[e.type] ?? e.type} · ${e.label}` : EVENT_LABEL[e.type] ?? e.type,
      price: e.price,
      detail: `${DIR[e.previousDirection] ?? e.previousDirection} → ${DIR[e.newDirection] ?? e.newDirection}`,
      color: e.type === "CHOCH" ? "var(--accent)" : undefined,
    })) ?? []),
  ].sort((a, b) => b.timestamp - a.timestamp);

  if (rows.length === 0) {
    return (
      <div style={emptyStateStyle}>
        Nenhum evento mensurável na última hora ({fmtNum(summary.tradesAnalyzed, 0)} negócios analisados). Isso é uma leitura
        válida — as condições dos engines não foram atingidas, não que algo falhou.
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {rows.slice(0, 15).map((row, i) => (
        <div key={i} style={{ borderLeft: `2px solid ${row.color ?? "var(--border)"}`, paddingLeft: 8 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
            <span style={{ fontFamily: "var(--font-display)", color: row.color ?? "var(--text)" }}>
              {row.label}
            </span>
            <span style={{ color: "var(--text-muted)" }}>{fmtTime(row.timestamp)}</span>
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            preço {fmtPrice(row.price)} — {row.detail}
          </div>
        </div>
      ))}
    </div>
  );
}

function Explanation({ title, text }: { title: string; text: string }) {
  return (
    <div>
      <div style={{ fontWeight: 600, marginBottom: 2 }}>{title}</div>
      <div style={{ color: "var(--text-muted)" }}>{text}</div>
    </div>
  );
}
