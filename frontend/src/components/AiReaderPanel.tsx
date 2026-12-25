import { useState } from "react";
import { HelpLink } from "../help/HelpContext";
import type { BotEvent } from "../hooks/useBotEvents";
import { usePolling } from "../hooks/usePolling";
import { useAdminSession } from "../lib/admin-session";
import { apiRequest, errorText } from "../lib/api";
import { fmtDateTime, fmtNum, fmtPct, fmtQuote, fmtSigned } from "../lib/format";

interface AiWatchConfig {
  enabled: boolean;
  interval: "15m" | "1h";
  scanAt: number;
}
interface ScanPair {
  symbol: string;
  kind: "cripto" | "tradfi";
  price: number;
  volumeUsd: number;
  change24hPct: number;
  atrPct: number;
  costSharePct: number;
  trend: "alta" | "baixa" | "lateral";
  rsi: number;
  support: number | null;
  resistance: number | null;
  score: number;
  reasons: Array<{ ai: string; reason: string }>;
}
interface ScanData {
  interval: string;
  analysed: number;
  pairs: ScanPair[];
  summaries: Array<{ ai: string; summary: string }>;
  ais: string[];
  errors: string[];
  used: number;
  maxPerDay: number;
}
interface ReadData {
  signal?: { symbol: string; interval: string; direction: "LONG" | "SHORT"; entryReference: number; stopLoss: number; takeProfit: number; setupName: string; reasons: string[]; candleCloseTime: number };
  opinions?: Array<{ ai: string; decision: string; reason: string; analysis?: string[] }>;
}

const INTERVAL_MS = { "15m": 900_000, "1h": 3_600_000 };
const th: React.CSSProperties = { textAlign: "left", color: "var(--text-muted)", fontSize: 11, padding: "4px 6px", borderBottom: "1px solid var(--border)", whiteSpace: "nowrap" };
const td: React.CSSProperties = { padding: "4px 6px", borderBottom: "1px solid var(--border)", fontSize: 12, whiteSpace: "nowrap" };
const muted: React.CSSProperties = { color: "var(--text-muted)" };
const trendColor = { alta: "var(--bullish)", baixa: "var(--bearish)", lateral: "var(--text-muted)" };

const events = (types: string, limit: number, signal: AbortSignal) =>
  apiRequest<{ events: BotEvent[] }>("/api/bot/events", { signal, params: { limit, hours: 72, types } }).then((b) => b.events);

function PairLink({ symbol }: { symbol: string }) {
  return (
    <a href={`https://www.binance.com/pt-BR/futures/${symbol}`} target="_blank" rel="noopener noreferrer" style={{ color: "inherit", fontWeight: 600 }} title="Abrir o gráfico na Binance">
      {symbol} ↗
    </a>
  );
}

/**
 * LEITOR DE MERCADO: pede ao robô (Railway) que leia a Binance Futures, mostra os pares escolhidos e os sinais que as IAs
 * confirmaram. O trabalho acontece no Railway, com esta tela aberta ou fechada; aqui só se liga, desliga e acompanha.
 */
export function AiReaderPanel({ editable, robotOnline }: { editable: boolean; robotOnline: boolean }) {
  const admin = useAdminSession();
  const cfg = usePolling((signal) => apiRequest<{ config: AiWatchConfig }>("/api/bot/ai-watch", { signal }).then((b) => b.config), 15_000, []);
  const on = cfg.data?.enabled === true;
  const scans = usePolling((signal) => events("ai_scan", 1, signal), 10_000, []);
  const candles = usePolling((signal) => events("ai_candle", 1, signal), 15_000, []);
  const reads = usePolling((signal) => events("signal,ai_read", 100, signal), 10_000, []);
  const [picked, setPicked] = useState<"15m" | "1h" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const interval = picked ?? cfg.data?.interval ?? "15m";

  async function save(enabled: boolean) {
    setBusy(true);
    setError(null);
    try {
      await apiRequest("/api/bot/ai-watch", { method: "PUT", token: admin.token ?? "", body: { config: { enabled, interval } } });
      cfg.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const scanEvent = scans.data?.[0];
  const scan = scanEvent?.data as unknown as ScanData | undefined;
  const waiting = on && (scanEvent?.ts ?? 0) < (cfg.data?.scanAt ?? 0);
  const read = (e: BotEvent) => (e.data ?? {}) as ReadData;
  const all = (reads.data ?? []).filter((e) => e.type === "ai_read" || e.data?.ai === true);
  const signals = all.filter((e) => e.type === "signal").slice(0, 5);
  const others = all.filter((e) => e.type === "ai_read" && e.data?.robot !== true).slice(0, 5);
  const decisions = all.filter((e) => e.data?.robot === true).slice(0, 10);
  const lastCandle = candles.data?.[0];
  const why = !editable ? "Controle desligado no Worker: falta criar o ADMIN_TOKEN." : !admin.token ? "Destrave no quadro do robô para usar os botões." : null;

  return (
    <section aria-label="Leitor de mercado com IA" className="card" style={{ border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: 14, display: "flex", flexDirection: "column", gap: 10, fontSize: 13, background: "var(--surface)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <h2 style={{ margin: 0, fontSize: 15, display: "inline-flex", gap: 6, alignItems: "center" }}>
          Leitor de mercado com IA <HelpLink section="leitor-ia" label="Leitor de mercado com IA" />
        </h2>
        <span style={{ fontSize: 12, color: on && robotOnline ? "var(--bullish)" : "var(--text-muted)" }}>{!on ? "Desligado" : robotOnline ? `● Lendo as velas de ${cfg.data?.interval}` : "Ligado, esperando o robô"}</span>
      </div>

      {decisions.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <strong>Decisões das IAs nas entradas do robô</strong>
          {decisions.map((e) => (
            <details key={`${e.ts}-${e.symbol}`}>
              <summary style={{ cursor: "pointer", color: e.data?.approved === true ? "var(--bullish)" : "var(--text)" }}>
                {fmtDateTime(e.ts)} · {e.message}
              </summary>
              {(read(e).opinions ?? []).map((o) => (
                <div key={o.ai} style={{ ...muted, marginTop: 4 }}>
                  <strong>{o.ai}: {o.decision}.</strong> {o.reason}
                  {(o.analysis ?? []).map((a) => (
                    <div key={a}>{a}</div>
                  ))}
                </div>
              ))}
            </details>
          ))}
        </div>
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
          Velas de
          <select className="field-input" value={interval} onChange={(e) => setPicked(e.target.value as "15m" | "1h")}>
            <option value="15m">15 minutos</option>
            <option value="1h">1 hora</option>
          </select>
        </label>
        <button type="button" className="btn btn-primary" disabled={busy || why !== null} onClick={() => void save(true)}>
          {busy ? "Enviando…" : "Ler o mercado agora"}
        </button>
        {on && (
          <button type="button" className="btn" disabled={busy || why !== null} onClick={() => void save(false)}>
            Parar leitor
          </button>
        )}
        {why && <span style={muted}>{why}</span>}
      </div>
      {error && <div role="alert" style={{ color: "var(--bearish)" }}>{error}</div>}
      {cfg.error && <div role="alert" style={{ color: "var(--bearish)" }}>Não consegui falar com o Worker: {cfg.error}</div>}
      {on && !robotOnline && (
        <div role="alert" style={{ color: "var(--bearish)" }}>O robô no Railway não está respondendo. Sem ele ninguém lê o mercado: confira se o serviço está rodando com BOT_ENABLED=true.</div>
      )}
      {waiting && robotOnline && <div style={muted}>Pedido enviado. A leitura leva cerca de 1 minuto.</div>}
      {scan && scan.ais.length === 0 && (
        <div role="alert" className="no-data" style={{ padding: "8px 12px", borderRadius: "var(--radius)" }}>
          Nenhuma IA configurada. A lista abaixo usa só as contas do robô, e nenhum sinal sai sem IA. Veja em “Onde colocar as chaves”, no quadro do robô.
        </div>
      )}
      {scan && scan.errors.length > 0 && <div role="alert" style={{ color: "var(--bearish)" }}>Falha na última leitura: {scan.errors.join(" · ")}</div>}

      {signals.length > 0 && (
        <div aria-live="polite" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <strong>Sinais confirmados pelas IAs</strong>
          {signals.map((e) => {
            const s = read(e).signal;
            if (!s) return null;
            const long = s.direction === "LONG";
            const color = long ? "var(--bullish)" : "var(--bearish)";
            // Vale para a vela seguinte à que fechou; depois disso é histórico.
            const live = Date.now() <= s.candleCloseTime + INTERVAL_MS[s.interval === "1h" ? "1h" : "15m"];
            return (
              <article key={`${e.ts}-${e.symbol}`} style={{ borderLeft: `3px solid ${color}`, paddingLeft: 10, opacity: live ? 1 : 0.6 }}>
                <div>
                  <strong style={{ color }}>{long ? "▲ COMPRA" : "▼ VENDA"}</strong> <PairLink symbol={e.symbol} /> · {s.interval} · {fmtDateTime(e.ts)} · {live ? "vela em andamento" : "vela já passou"}
                </div>
                <div>
                  Entrada {fmtQuote(s.entryReference)} · Stop {fmtQuote(s.stopLoss)} · Alvo {fmtQuote(s.takeProfit)}
                </div>
                <div style={muted}>
                  {s.setupName}: {s.reasons.join(" ")}
                </div>
                {(read(e).opinions ?? []).map((o) => (
                  <div key={o.ai} style={muted}>
                    {o.ai}: {o.reason}
                  </div>
                ))}
              </article>
            );
          })}
        </div>
      )}
      {on && signals.length === 0 && <div style={muted}>Nenhum sinal confirmado nas últimas 72 horas. Aguardar também é uma decisão.</div>}
      {on && lastCandle && (
        <div style={muted}>
          {fmtDateTime(lastCandle.ts)}: {lastCandle.message}
        </div>
      )}

      {scan && scanEvent && scan.pairs.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <strong>
            Melhores condições para operar · {scan.interval} · {fmtDateTime(scanEvent.ts)}
          </strong>
          {scan.summaries.map((s) => (
            <div key={s.ai}>
              <strong>{s.ai}:</strong> {s.summary}
            </div>
          ))}
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={th}>Par</th>
                  <th style={th} title="0 a 100: quão barato e claro é operar. Não é chance de acerto.">Nota</th>
                  <th style={th}>Tendência</th>
                  <th style={th}>24 h</th>
                  <th style={th}>RSI</th>
                  <th style={th} title="Quanto do valor arriscado as taxas consomem">Custo no risco</th>
                  <th style={th}>Suporte</th>
                  <th style={th}>Preço</th>
                  <th style={th}>Resistência</th>
                  <th style={th}>Escolha das IAs</th>
                </tr>
              </thead>
              <tbody>
                {scan.pairs.map((p) => (
                  <tr key={p.symbol}>
                    <td style={td}>
                      <PairLink symbol={p.symbol} />
                      {p.kind === "tradfi" && <span style={muted}> fora de cripto</span>}
                    </td>
                    <td style={td}>{p.score}</td>
                    <td style={{ ...td, color: trendColor[p.trend] }}>{p.trend}</td>
                    <td style={td}>{fmtSigned(p.change24hPct)}%</td>
                    <td style={td}>{fmtNum(p.rsi, 0)}</td>
                    <td style={td}>{fmtPct(p.costSharePct)}</td>
                    <td style={td}>{fmtQuote(p.support)}</td>
                    <td style={td}>{fmtQuote(p.price)}</td>
                    <td style={td}>{fmtQuote(p.resistance)}</td>
                    <td style={{ ...td, whiteSpace: "normal", minWidth: 220 }}>{p.reasons.length ? p.reasons.map((r) => `${r.ai}: ${r.reason}`).join(" · ") : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ ...muted, fontSize: 11 }}>
            {scan.analysed} pares analisados · {scan.ais.join(" e ") || "sem IA"} · {scan.used} de {scan.maxPerDay} análises usadas hoje. A nota mede custo, tendência e liquidez; não é chance de acerto.
          </div>
        </div>
      )}

      {others.length > 0 && (
        <details>
          <summary style={{ cursor: "pointer" }}>Oportunidades que as IAs não confirmaram</summary>
          {others.map((e) => (
            <div key={`${e.ts}-${e.symbol}`} style={{ marginTop: 6 }}>
              {fmtDateTime(e.ts)} · {e.message}
              {(read(e).opinions ?? []).map((o) => (
                <div key={o.ai} style={muted}>
                  {o.ai} ({o.decision}): {o.reason}
                </div>
              ))}
            </div>
          ))}
        </details>
      )}
      <div style={{ ...muted, fontSize: 11 }}>
        O Leitor só avisa, nunca envia ordem. O acerto real aparece na aba Histórico → Sinais catalogados → “Medir o que cada sinal teria dado”, nas linhas “IA confirmou” e “IA recusou”.
      </div>
    </section>
  );
}
