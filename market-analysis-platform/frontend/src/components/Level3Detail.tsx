import { AccordionSection } from "./AccordionSection";
import { useBacktestResults } from "../hooks/useBacktestResults";
import type { MarketAnalysisSummary } from "../types/market-analysis";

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
}

export function Level3Detail({ summary }: Level3DetailProps) {
  return (
    <section aria-label="Detalhamento" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {summary && summary.warnings.length > 0 && (
        <div
          className="no-data"
          style={{ padding: "8px 12px", borderRadius: "var(--radius)", fontSize: 12 }}
        >
          {summary.warnings.map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>
      )}

      <AccordionSection title="Volume Profile" defaultOpen>
        {summary?.volumeProfile && summary.volumeProfile.levels.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
              {summary.tradesAnalyzed} trades reais analisados · POC {summary.volumeProfile.poc} · VAH{" "}
              {summary.volumeProfile.vah} · VAL {summary.volumeProfile.val}
              {summary.volumeProfile.insufficientData && " · amostra ainda considerada insuficiente"}
            </div>
            <table style={tableStyle}>
              <thead>
                <tr>
                  <th style={thStyle}>Preço</th>
                  <th style={thStyle}>Volume</th>
                  <th style={thStyle}>Buy</th>
                  <th style={thStyle}>Sell</th>
                </tr>
              </thead>
              <tbody>
                {[...summary.volumeProfile.levels]
                  .sort((a, b) => b.totalVolume - a.totalVolume)
                  .slice(0, 8)
                  .map((level) => (
                    <tr key={level.price}>
                      <td style={tdStyle}>{level.price}</td>
                      <td style={tdStyle}>{level.totalVolume.toFixed(3)}</td>
                      <td style={{ ...tdStyle, color: "var(--bullish)" }}>{level.buyVolume.toFixed(3)}</td>
                      <td style={{ ...tdStyle, color: "var(--bearish)" }}>{level.sellVolume.toFixed(3)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={emptyStateStyle}>
            {summary
              ? `Sem dados — ${summary.tradesAnalyzed} trade(s) real(is) no período selecionado, ainda insuficiente para um perfil.`
              : "Sem dados — aguardando o resumo de análise."}
          </div>
        )}
      </AccordionSection>

      <AccordionSection title="Gráfico / Order Flow">
        {summary && summary.orderFlowCandles.length > 0 ? (
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Horário</th>
                <th style={thStyle}>Close</th>
                <th style={thStyle}>Delta</th>
                <th style={thStyle}>Cum. Delta</th>
              </tr>
            </thead>
            <tbody>
              {summary.orderFlowCandles.slice(-8).map((c) => (
                <tr key={c.windowStart}>
                  <td style={tdStyle}>{new Date(c.windowStart).toLocaleTimeString()}</td>
                  <td style={tdStyle}>{c.close}</td>
                  <td style={{ ...tdStyle, color: c.delta >= 0 ? "var(--bullish)" : "var(--bearish)" }}>
                    {c.delta.toFixed(3)}
                  </td>
                  <td style={tdStyle}>{c.cumulativeDelta.toFixed(3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div style={emptyStateStyle}>
            Sem dados — candles de Order Flow aparecerão aqui assim que houver trades reais
            suficientes no período selecionado. O gráfico visual (Lightweight Charts) ainda não
            foi integrado; esta tabela mostra os mesmos números que ele usaria.
          </div>
        )}
      </AccordionSection>

      <AccordionSection title="Eventos (Imbalance, Absorption, Exhaustion, Estrutura)">
        <EventsList summary={summary} />
      </AccordionSection>

      <AccordionSection title="Backtesting (histórico de sinais reais)">
        <BacktestSection symbol={summary?.symbol ?? "BTCUSDT"} />
      </AccordionSection>

      <AccordionSection title="Como isso é calculado">
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <Explanation
            title="POC / VAH / VAL"
            text="Os trades reais recebidos são agregados por nível de preço. O POC é o nível de maior volume. A Value Area (VAH/VAL) se expande a partir do POC, sempre para o lado adjacente de maior volume, até acumular ~70% do volume total — um algoritmo determinístico, sem aleatoriedade."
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
            text="Combina os fatores acima com pesos explícitos e documentados em um score de -10 a +10. Cada fator que contribuiu aparece listado como razão. Isto NÃO é uma probabilidade de acerto nem uma taxa histórica — essas métricas só existem depois de um backtesting com amostra documentada."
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
        Mede o que realmente aconteceu depois de cada sinal (Confluence Score) já gravado pelo
        sistema. Sem isto, "assertividade" seria só uma palavra — aqui é medida contra dados
        reais, sempre com o tamanho da amostra ao lado.
      </div>
      <button
        type="button"
        onClick={() => fetchResults(24)}
        disabled={status === "loading"}
        style={{
          alignSelf: "flex-start",
          background: "var(--surface-raised)",
          border: "1px solid var(--border)",
          color: "var(--text)",
          borderRadius: "var(--radius)",
          padding: "6px 12px",
          fontSize: 12,
          cursor: status === "loading" ? "default" : "pointer",
        }}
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
            {result.signalsFound} sinal(is) encontrado(s) · {result.setupsEvaluable} avaliável(is)
          </div>
          {result.warnings.map((w, i) => (
            <div key={i} className="no-data" style={{ padding: "6px 10px", borderRadius: "var(--radius)", fontSize: 12 }}>
              {w}
            </div>
          ))}
          {result.horizonResults.length > 0 && (
            <table style={tableStyle}>
              <thead>
                <tr>
                  <th style={thStyle}>Horizonte</th>
                  <th style={thStyle}>Amostra</th>
                  <th style={thStyle}>Win Rate</th>
                  <th style={thStyle}>Retorno médio</th>
                  <th style={thStyle}>Profit Factor</th>
                </tr>
              </thead>
              <tbody>
                {result.horizonResults.map((h) => (
                  <tr key={h.horizon}>
                    <td style={tdStyle}>{h.horizon} candles</td>
                    <td style={tdStyle}>{h.sampleSize}</td>
                    <td style={tdStyle}>
                      {h.winRate !== null ? `${(h.winRate * 100).toFixed(1)}%` : "—"}
                      {h.sampleSize > 0 && (
                        <span style={{ color: "var(--text-muted)" }}> (n={h.sampleSize})</span>
                      )}
                    </td>
                    <td style={tdStyle}>
                      {h.averageReturnPct !== null ? `${h.averageReturnPct.toFixed(3)}%` : "—"}
                    </td>
                    <td style={tdStyle}>
                      {h.profitFactor === null
                        ? "—"
                        : h.profitFactor === Infinity
                          ? "∞"
                          : h.profitFactor.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

function EventsList({ summary }: { summary: MarketAnalysisSummary | null }) {
  if (!summary) {
    return <div style={emptyStateStyle}>Sem dados — aguardando o resumo de análise.</div>;
  }

  type Row = { timestamp: number; label: string; price: number; detail: string; color?: string };

  const rows: Row[] = [
    ...summary.absorptionEvents.map((e) => ({
      timestamp: e.timestamp,
      label: e.type,
      price: e.price,
      detail: e.explanation,
      color: e.type === "POSSIBLE_BUY_ABSORPTION" ? "var(--bullish)" : "var(--bearish)",
    })),
    ...summary.exhaustionEvents.map((e) => ({
      timestamp: e.timestamp,
      label: e.type,
      price: e.price,
      detail: e.explanation,
      color: "var(--accent)",
    })),
    ...(summary.marketStructure?.events.map((e) => ({
      timestamp: e.timestamp,
      label: `${e.type} (${e.label})`,
      price: e.price,
      detail: `${e.previousDirection} → ${e.newDirection}`,
      color: e.type === "CHOCH" ? "var(--accent)" : undefined,
    })) ?? []),
  ].sort((a, b) => b.timestamp - a.timestamp);

  if (rows.length === 0) {
    return (
      <div style={emptyStateStyle}>
        Nenhum evento mensurável detectado no período selecionado ({summary.tradesAnalyzed} trades
        analisados). Isso é uma leitura válida — significa que as condições configuradas nos
        engines não foram atingidas, não que algo falhou.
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
            <span style={{ color: "var(--text-muted)" }}>{new Date(row.timestamp).toLocaleTimeString()}</span>
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            preço {row.price} — {row.detail}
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
