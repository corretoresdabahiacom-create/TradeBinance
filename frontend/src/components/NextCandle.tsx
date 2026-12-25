import { useEffect, useState } from "react";
import type { BotEvent } from "../hooks/useBotEvents";
import { usePolling } from "../hooks/usePolling";
import { apiRequest } from "../lib/api";
import { binanceNow, nextCandleBoundary, syncBinanceClock } from "../lib/binance-clock";
import { BINANCE_REST } from "../lib/binance-live";
import { fmtAge, fmtQuote, fmtTime } from "../lib/format";
import { INTERVAL_MS, lateProblem, nextCandleCalls, type Call } from "../lib/next-candle";
import type { BotStatusRow } from "../types/bot-control";
import { HelpLink } from "../help/HelpContext";

/** O robô dá notícia a cada 30 s; com a aba escondida o navegador consulta só 1 vez por minuto. */
const OFFLINE_MS = 180_000;
const coin = (s: string) => s.replace(/USDT$/, "");
const left = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const verb = (c: Call) => (c.direction === "LONG" ? "▲ COMPRAR" : "▼ VENDER");
const box = (background: string, color: string, border = background): React.CSSProperties => ({ background, color, border: `2px solid ${border}`, borderRadius: "var(--radius)", padding: "10px 14px", display: "flex", gap: "4px 16px", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" });
const big: React.CSSProperties = { fontSize: 22, fontWeight: 800, lineHeight: 1.15 };

/** Comprado paga o ask, vendido recebe o bid: é o preço que você pegaria na Binance agora. */
async function priceFor(c: Call, signal: AbortSignal): Promise<number> {
  const r = await fetch(`${BINANCE_REST}/fapi/v1/ticker/bookTicker?symbol=${encodeURIComponent(c.symbol)}`, { signal, cache: "no-store" });
  if (!r.ok) throw new Error(`Binance HTTP ${r.status}`);
  const b = (await r.json()) as { bidPrice: string; askPrice: string };
  return Number(c.direction === "LONG" ? b.askPrice : b.bidPrice);
}

/**
 * Sinal da próxima vela, sempre à vista, para quem entra à mão no site da Binance. Continua atualizando com a aba escondida e
 * escreve o sinal no título da aba.
 */
export function NextCandle({ bots, onHeadline }: { bots: BotStatusRow[]; onHeadline: (text: string | null) => void }) {
  const [, tick] = useState(0);
  useEffect(() => {
    void syncBinanceClock();
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const feed = usePolling(
    (signal) => apiRequest<{ events: BotEvent[] }>("/api/bot/events", { signal, params: { limit: 60, hours: 3, types: "signal,pre_signal,ai_read" } }).then((b) => b.events),
    5_000,
    [],
    true
  );
  const now = binanceNow();
  const { calls, conflicts } = nextCandleCalls(feed.data ?? [], now);
  const enters = calls.filter((c) => c.state === "enter");
  const key = enters.map((c) => `${c.symbol}${c.direction}`).join();
  const prices = usePolling(async (signal) => new Map(await Promise.all(enters.map(async (c) => [c.symbol, await priceFor(c, signal)] as const))), 2_000, [key], true);

  const robot = bots.find((b) => b.mode !== null);
  const silent = !robot || Date.now() - robot.seenAt > OFFLINE_MS;
  const off = silent || (feed.error !== null && Date.now() - (feed.updatedAt ?? 0) > 30_000);
  const live = off ? [] : enters.map((c) => ({ c, price: prices.error ? null : (prices.data?.get(c.symbol) ?? null) })).map((x) => ({ ...x, late: x.price === null ? null : lateProblem(x.c, x.price) }));
  const headline = live.filter((x) => !x.late).map((x) => `${verb(x.c)} ${coin(x.c.symbol)}`).join(" · ") || null;
  useEffect(() => onHeadline(headline), [headline, onHeadline]);

  if (off) {
    return (
      <section aria-label="Sinal da próxima vela" style={box("transparent", "var(--bearish)", "var(--bearish)")}>
        <strong style={{ fontSize: 16 }}>SEM SINAL: não entre por esta tela</strong>
        <span style={{ fontSize: 12 }}>{robot ? `O robô não dá notícias há ${fmtAge(Date.now() - robot.seenAt)}.` : "O robô não está respondendo."}</span>
      </section>
    );
  }

  const soon = calls.filter((c) => c.state !== "enter");
  return (
    <section aria-label="Sinal da próxima vela" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {live.map(({ c, price, late }) =>
        late ? (
          <div key={c.symbol} style={box("transparent", "var(--text-muted)", "var(--border)")}>
            <strong style={{ fontSize: 16 }}>NÃO ENTRE MAIS em {coin(c.symbol)}</strong>
            <span style={{ fontSize: 12 }}>{late}.</span>
          </div>
        ) : (
          <div key={c.symbol} role="alert" style={box(c.direction === "LONG" ? "var(--signal-buy)" : "var(--signal-sell)", "#fff")}>
            <div>
              <div style={big}>{verb(c)} {coin(c.symbol)} AGORA</div>
              <div style={{ fontSize: 12 }}>Vela de {c.interval} que abriu às {fmtTime(c.until - INTERVAL_MS[c.interval]).slice(0, 5)} · vale por mais {left(c.until - now)} · {c.by}</div>
            </div>
            <div style={{ fontSize: 14, fontWeight: 700, display: "flex", gap: 12, flexWrap: "wrap" }}>
              <span>{price !== null ? `Preço ${fmtQuote(price)}` : prices.error ? `Confira se o preço está perto de ${fmtQuote(c.entry)}` : "Preço…"}</span>
              <span>Stop {fmtQuote(c.stop)}</span>
              <span>Alvo {fmtQuote(c.target)}</span>
              <a href={`https://www.binance.com/pt-BR/futures/${c.symbol}`} target="_blank" rel="noopener noreferrer" style={{ color: "#fff" }}>Abrir na Binance ↗</a>
            </div>
          </div>
        )
      )}
      {soon.map((c) => (
        <div key={c.symbol} role="status" style={box("transparent", "var(--accent)", "var(--accent)")}>
          <strong style={{ fontSize: 16 }}>{c.state === "study" ? `ESPERE: IAs analisando ${verb(c).slice(2)} ${coin(c.symbol)}` : `PREPARE-SE: possível ${verb(c).slice(2)} ${coin(c.symbol)}`}</strong>
          <span style={{ fontSize: 12 }}>{c.state === "study" ? "A resposta sai em até 1 minuto." : `Ainda não entre. A vela de ${c.interval} fecha em ${left(c.until - now)}.`}</span>
        </div>
      ))}
      {conflicts.map((s) => (
        <div key={s} role="status" style={box("transparent", "var(--text-muted)", "var(--border)")}>
          <strong style={{ fontSize: 16 }}>AGUARDE em {coin(s)}</strong>
          <span style={{ fontSize: 12 }}>Há sinal de compra e de venda ao mesmo tempo.</span>
        </div>
      ))}
      {live.length + soon.length + conflicts.length === 0 && (
        <div role="status" style={box("transparent", "var(--text)", "var(--border)")}>
          <strong style={{ fontSize: 16 }}>AGUARDE: nenhuma entrada agora</strong>
          <span style={{ fontSize: 12, color: "var(--text-muted)", display: "inline-flex", gap: 6, alignItems: "center" }}>
            Próxima vela de 15m em {left(nextCandleBoundary(now, 900_000) - now)} <HelpLink section="sinal-proxima-vela" label="Sinal da próxima vela" />
          </span>
        </div>
      )}
      {live.some((x) => !x.late) && <span style={{ fontSize: 11, color: "var(--text-muted)" }}>É uma análise, não garantia de lucro. Na Binance, coloque o stop junto com a entrada.</span>}
    </section>
  );
}
