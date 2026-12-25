import { useEffect, useMemo, useRef, useState } from "react";
import { useLiveCandles, type LiveSource } from "../hooks/useLiveCandles";
import type { BotEvent } from "../hooks/useBotEvents";
import { buildOverlays, CHART_INTERVALS, INTERVAL_MS, type ChartCandle, type ChartInterval } from "../lib/chart-overlays";
import { fmtNum } from "../lib/format";
import { LatencyPanel } from "./LatencyPanel";
import type { BotStatusRow } from "../types/bot-control";

const PAD = { l: 8, r: 100, t: 10, b: 22 };
const VOL_H = 56;

const SOURCE_TEXT: Record<LiveSource, string> = {
  ws: "AO VIVO · Binance · cada negócio",
  poll: "Binance · REST ~4×/s",
  loading: "Carregando…",
  error: "Binance sem resposta",
};

const hhmm = (t: number) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const price = (v: number) => fmtNum(v, v >= 1000 ? 1 : 4, 0);

/**
 * Gráfico de velas REAIS (montadas das barras de 1 minuto) com as entradas e saídas do robô, a posição aberta (entrada,
 * stop e alvo) e — quando existe um sinal recente — a faixa "onde entrar". Nenhuma vela ou marcador é inventado.
 */
export function CandleChart({
  symbol,
  symbols = [symbol],
  onSymbol,
  events,
  bots = [],
  below,
}: {
  symbol: string;
  /** Moedas para trocar o gráfico (as que o robô opera). */
  symbols?: string[];
  onSymbol?: (symbol: string) => void;
  events: BotEvent[] | null;
  bots?: BotStatusRow[];
  /** Conteúdo colado logo abaixo das velas (barra de Comprar/Vender), recebe o tempo gráfico atual. */
  below?: (interval: "5m" | "15m" | "1h") => React.ReactNode;
}) {
  const [interval, setIntervalRaw] = useState<ChartInterval>(() => {
    try {
      const v = localStorage.getItem("tb-chart-interval");
      return (CHART_INTERVALS as readonly string[]).includes(v ?? "") ? (v as ChartInterval) : "15m";
    } catch {
      return "15m";
    }
  });
  const setInterval_ = (i: ChartInterval) => {
    setIntervalRaw(i);
    try {
      localStorage.setItem("tb-chart-interval", i);
    } catch {
      /* sem armazenamento: só não lembra a escolha */
    }
  };
  const [hover, setHover] = useState<number | null>(null);
  const { candles: allCandles, error, updatedAt, source, restPath, stats, book } = useLiveCandles(symbol, interval);
  // Desenho na largura REAL do aparelho (no celular o gráfico fica alto e legível, com menos velas).
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [boxW, setBoxW] = useState(900);
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => setBoxW(Math.max(300, Math.round(entries[0].contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [allCandles !== null && allCandles.length > 0]);
  const W = boxW;
  // No computador a altura acompanha a janela, para Comprar e Vender ficarem à vista sem rolar.
  const H = boxW < 600 ? 320 : Math.min(460, Math.max(220, window.innerHeight - 400));
  const maxBars = Math.max(30, Math.floor((W - PAD.l - PAD.r) / 7));
  const candles = useMemo(() => (allCandles ? allCandles.slice(-maxBars) : null), [allCandles, maxBars]);
  const spreadPct = book ? ((book.ask - book.bid) / ((book.ask + book.bid) / 2)) * 100 : null;
  const ov = useMemo(() => (candles ? buildOverlays(events ?? [], symbol, interval, candles, Date.now()) : null), [events, symbol, interval, candles]);

  const geo = useMemo(() => {
    if (!candles || candles.length === 0) return null;
    let lo = Math.min(...candles.map((c) => c.l));
    let hi = Math.max(...candles.map((c) => c.h));
    const span = hi - lo || hi * 0.01;
    // A faixa de stop/alvo entra na escala só se estiver perto das velas (não achata o gráfico por um alvo distante).
    if (ov?.zone) for (const p of [ov.zone.entry, ov.zone.stop, ov.zone.target]) if (p > lo - span * 1.5 && p < hi + span * 1.5) {
      lo = Math.min(lo, p);
      hi = Math.max(hi, p);
    }
    const pad = (hi - lo) * 0.06;
    lo -= pad;
    hi += pad;
    const ms = INTERVAL_MS[interval];
    const t0 = candles[0].t;
    const slots = Math.round((candles[candles.length - 1].t - t0) / ms) + 1; // velas sem dado deixam buraco (não são inventadas)
    const plotW = W - PAD.l - PAD.r;
    const plotH = H - PAD.t - PAD.b - VOL_H;
    const step = plotW / Math.max(slots, 1);
    const maxV = Math.max(...candles.map((c) => c.v), 1e-9);
    return {
      lo,
      hi,
      step,
      x: (t: number) => PAD.l + ((t - t0) / ms) * step + step / 2,
      xTime: (t: number) => PAD.l + ((t - t0) / ms) * step,
      y: (p: number) => PAD.t + ((hi - p) / (hi - lo)) * plotH,
      plotH,
      vy: (v: number) => H - PAD.b - (v / maxV) * VOL_H,
      t0,
      ms,
    };
  }, [candles, ov, interval, W, H]);

  const head = (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      <strong style={{ fontSize: 13, display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        Gráfico {symbol} · velas de {interval === "5m" ? "5 minutos" : interval === "15m" ? "15 minutos" : "1 hora"}
        <span
          className="badge"
          title={`Velas oficiais da Binance Futures (fapi.binance.com${restPath === "worker" ? ", histórico pela ponte do Worker" : ""}).`}
          style={{ color: source === "ws" ? "var(--bullish)" : source === "error" ? "var(--bearish)" : "var(--text-muted)", border: "1px solid currentColor", borderRadius: 999, padding: "1px 8px" }}
        >
          {source === "ws" ? "● " : ""}
          {source === "poll" && restPath === "worker" ? "Binance · via Worker a cada 5 s" : SOURCE_TEXT[source]}
        </span>
      </strong>
      {symbols.length > 1 && (
        <div role="group" aria-label="Moeda do gráfico" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {symbols.map((s) => (
            <button key={s} type="button" className="chip-toggle" aria-pressed={symbol === s} onClick={() => onSymbol?.(s)}>
              {s.replace(/USDT$/, "")}
            </button>
          ))}
        </div>
      )}
      <div role="group" aria-label="Tempo gráfico" style={{ display: "flex", gap: 6 }}>
        {CHART_INTERVALS.map((i) => (
          <button key={i} type="button" className="chip-toggle" aria-pressed={interval === i} onClick={() => setInterval_(i)}>
            {i}
          </button>
        ))}
      </div>
    </div>
  );

  if (source === "error" && !candles) {
    return (
      <section className="card" aria-label="Gráfico de velas" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
        {head}
        <div className="no-data" style={{ padding: 12, borderRadius: "var(--radius)", fontSize: 12 }}>
          <strong>Binance sem resposta.</strong> Carregando… ({error}). O gráfico mostra só dados reais da Binance, então fica vazio até ela
          responder — nova tentativa automática a cada 10 s.
        </div>
      {below?.(interval)}
      </section>
    );
  }
  if (!candles || !geo) {
    return (
      <section className="card" aria-label="Gráfico de velas" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
        {head}
        <div className="no-data" style={{ padding: 12, borderRadius: "var(--radius)", fontSize: 12 }}>
          Carregando…
        </div>
      {below?.(interval)}
      </section>
    );
  }

  const last = candles[candles.length - 1];
  const up = (c: ChartCandle) => c.c >= c.o;
  const hv = hover !== null ? candles[hover] : null;
  const ticks = Array.from({ length: 5 }, (_, i) => geo.lo + ((geo.hi - geo.lo) * i) / 4);
  const z = ov?.zone ?? null;
  const zoneColor = z ? (z.direction === "LONG" ? "var(--bullish)" : "var(--bearish)") : "";
  // Linhas de referência (entrada/stop/alvo/preço atual). Os rótulos à direita se afastam 11 px entre si para não se sobreporem.
  const refs: Array<{ p: number; color: string; text: string; dash?: string }> = [];
  if (z) {
    refs.push({ p: z.entry, color: "var(--text)", text: z.kind === "signal" ? "ENTRAR" : "entrada", dash: "4 3" });
    refs.push({ p: z.stop, color: "var(--bearish)", text: "stop", dash: "2 3" });
    refs.push({ p: z.target, color: "var(--bullish)", text: "alvo", dash: "2 3" });
  }
  refs.push({ p: last.c, color: "var(--accent)", text: "agora" });
  const labelY = new Map<string, number>();
  let prevY = -Infinity;
  for (const r of [...refs].sort((a, b) => geo.y(a.p) - geo.y(b.p))) {
    const y = Math.max(geo.y(r.p), prevY + 11);
    labelY.set(r.text, y);
    prevY = y;
  }
  const refLines = refs.map((r) => (
    <g key={r.text}>
      <line x1={PAD.l} x2={W - PAD.r} y1={geo.y(r.p)} y2={geo.y(r.p)} style={{ stroke: r.color }} strokeWidth={1} strokeDasharray={r.dash} />
      <text x={W - PAD.r + 4} y={(labelY.get(r.text) ?? geo.y(r.p)) + 3} fontSize={10} style={{ fill: r.color }}>
        {r.text} {price(r.p)}
      </text>
    </g>
  ));

  return (
    <section className="card" aria-label="Gráfico de velas" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
      {head}
      <div style={{ fontSize: 12, minHeight: 18, color: "var(--text-muted)" }} aria-live="off">
        {hv ? (
          <>
            {hhmm(hv.t)} · abertura {price(hv.o)} · máxima {price(hv.h)} · mínima {price(hv.l)} · fechamento {price(hv.c)} · volume {fmtNum(hv.v, 1, 0)}
            {!hv.closed && " · vela em formação"}
          </>
        ) : (
          <>
            Último preço <strong style={{ color: "var(--text)" }}>{price(last.c)}</strong>
            {updatedAt && ` · atualizado às ${new Date(updatedAt).toLocaleTimeString("pt-BR")}.${String(updatedAt % 1000).padStart(3, "0")}`}
            {` · ${stats.perSecond} atualizações/s`}
            {stats.delayMs !== null && ` · atraso ~${Math.max(0, stats.delayMs)} ms`}
            {error && source !== "ws" && ` · (${error}; mostrando o último dado real)`}
            {book && (
              <>
                {" · "}compra <strong style={{ color: "var(--bullish)" }}>{price(book.bid)}</strong> · venda <strong style={{ color: "var(--bearish)" }}>{price(book.ask)}</strong>
              </>
            )}
          </>
        )}
      </div>
      <div ref={boxRef} style={{ width: "100%" }} />
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Gráfico de velas de ${symbol}`} style={{ width: "100%", height: "auto", display: "block" }} onMouseLeave={() => setHover(null)}>
        {ticks.map((p) => (
          <g key={p}>
            <line x1={PAD.l} x2={W - PAD.r} y1={geo.y(p)} y2={geo.y(p)} style={{ stroke: "var(--border)" }} strokeWidth={1} />
            {!refs.some((r) => Math.abs(geo.y(r.p) - geo.y(p)) < 12) && (
              <text x={W - PAD.r + 4} y={geo.y(p) + 3} fontSize={10} style={{ fill: "var(--text-muted)" }}>
                {price(p)}
              </text>
            )}
          </g>
        ))}
        {z && (
          <rect
            x={geo.xTime(Math.max(z.t, geo.t0))}
            y={Math.min(geo.y(z.stop), geo.y(z.target))}
            width={Math.max(0, W - PAD.r - geo.xTime(Math.max(z.t, geo.t0)))}
            height={Math.abs(geo.y(z.stop) - geo.y(z.target))}
            style={{ fill: zoneColor, opacity: 0.1 }}
          />
        )}
        {candles.map((c, i) => {
          const color = up(c) ? "var(--bullish)" : "var(--bearish)";
          const cx = geo.x(c.t);
          const bw = Math.max(1.5, geo.step * 0.64);
          const top = geo.y(Math.max(c.o, c.c));
          const bodyH = Math.max(1, Math.abs(geo.y(c.o) - geo.y(c.c)));
          return (
            <g key={c.t} onMouseEnter={() => setHover(i)} opacity={c.closed ? 1 : 0.65}>
              <rect x={cx - geo.step / 2} y={PAD.t} width={geo.step} height={H - PAD.t - PAD.b} fill="transparent" />
              <line x1={cx} x2={cx} y1={geo.y(c.h)} y2={geo.y(c.l)} style={{ stroke: color }} strokeWidth={1} />
              <rect x={cx - bw / 2} y={top} width={bw} height={bodyH} style={{ fill: color }} />
              <rect x={cx - bw / 2} y={geo.vy(c.v)} width={bw} height={H - PAD.b - geo.vy(c.v)} style={{ fill: color, opacity: 0.35 }} />
            </g>
          );
        })}
        {refLines}
        {ov?.markers.map((m, i) => {
          const cx = geo.x(Math.floor((m.t - geo.t0) / geo.ms) * geo.ms + geo.t0);
          const cy = geo.y(m.price);
          const long = m.direction === "LONG";
          const color = m.kind === "entry" ? (long ? "var(--bullish)" : "var(--bearish)") : m.win ? "var(--bullish)" : "var(--bearish)";
          // Entrada: triângulo (▲ compra, ▼ venda). Saída: losango (cheio = ganhou, vazio = perdeu).
          const shape =
            m.kind === "entry"
              ? long
                ? `${cx},${cy - 7} ${cx - 6},${cy + 5} ${cx + 6},${cy + 5}`
                : `${cx},${cy + 7} ${cx - 6},${cy - 5} ${cx + 6},${cy - 5}`
              : `${cx},${cy - 6} ${cx + 6},${cy} ${cx},${cy + 6} ${cx - 6},${cy}`;
          return (
            <polygon key={i} points={shape} style={{ fill: m.kind === "exit" && !m.win ? "var(--surface)" : color, stroke: color }} strokeWidth={1.5}>
              <title>{`${hhmm(m.t)} · ${m.label}`}</title>
            </polygon>
          );
        })}
        {candles.filter((_, i) => i % Math.ceil(candles.length / Math.max(3, Math.floor(W / 130))) === 0).map((c) => (
          <text key={c.t} x={geo.x(c.t)} y={H - 6} fontSize={10} textAnchor="middle" style={{ fill: "var(--text-muted)" }}>
            {hhmm(c.t)}
          </text>
        ))}
      </svg>
      {below?.(interval)}
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 11, color: "var(--text-muted)" }}>
        <span><b style={{ color: "var(--bullish)" }}>▲</b> entrada comprada</span>
        <span><b style={{ color: "var(--bearish)" }}>▼</b> entrada vendida</span>
        <span><b style={{ color: "var(--bullish)" }}>◆</b> saída no lucro · <b style={{ color: "var(--bearish)" }}>◇</b> saída no prejuízo</span>
        <span>vela esmaecida = ainda em formação</span>
      </div>
      <div style={{ fontSize: 12 }}>
        {z?.kind === "position" ? null : z ? (
          <>
            <strong style={{ color: zoneColor }}>{z.label}</strong>
            {z.kind === "signal" ? " — sinal recente do robô: " : " — "}entrada ≈ {price(z.entry)}, stop {price(z.stop)}, alvo {price(z.target)}.
            {ov?.zoneNote && <div style={{ color: "var(--text-muted)", marginTop: 2 }}>{ov.zoneNote}</div>}
          </>
        ) : (
          <span style={{ color: "var(--text-muted)" }}>Nenhum sinal ativo agora: o robô só marca “onde entrar” quando uma estratégia dispara num candle recém-fechado. Isto não é recomendação.</span>
        )}
      </div>
      <LatencyPanel bots={bots} screenDelayMs={stats.delayMs} spreadPct={spreadPct} />
    </section>
  );
}
