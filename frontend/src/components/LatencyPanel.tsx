import type { BotStatusRow, LatencyStat } from "../types/bot-control";

const ms = (v: number | null) => (v === null ? "—" : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
const pct = (v: number | null) => (v === null ? "—" : `${v.toFixed(3)}%`);

function Row({ label, s, fmt, hint }: { label: string; s: LatencyStat | undefined; fmt: (v: number | null) => string; hint: string }) {
  return (
    <tr title={hint}>
      <td style={{ padding: "2px 8px 2px 0" }}>{label}</td>
      <td style={{ padding: "2px 8px", fontFamily: "var(--font-display)" }}>{s && s.n > 0 ? fmt(s.p50) : "—"}</td>
      <td style={{ padding: "2px 8px", fontFamily: "var(--font-display)" }}>{s && s.n > 0 ? fmt(s.p95) : "—"}</td>
      <td style={{ padding: "2px 0 2px 8px", color: "var(--text-muted)" }}>{s?.n ?? 0}</td>
    </tr>
  );
}

/**
 * TEMPOS REAIS medidos: da vela fechar na Binance até a ordem executar, e da Binance até a sua tela. O robô usa esses
 * números para descontar custos e atrasos de cada entrada (e recusa a entrada quando o lucro esperado não cobre).
 */
export function LatencyPanel({ bots, screenDelayMs, spreadPct }: { bots: BotStatusRow[]; screenDelayMs: number | null; spreadPct: number | null }) {
  const bot = bots.find((b) => b.latency && b.mode !== null) ?? bots.find((b) => b.latency);
  const l = bot?.latency ?? null;
  const live = bot?.mode === "testnet" || bot?.mode === "live";
  return (
    <details style={{ fontSize: 12 }}>
      <summary style={{ cursor: "pointer" }}>
        <strong>Tempos medidos</strong> — Binance → sua tela {screenDelayMs === null ? "—" : `~${Math.max(0, screenDelayMs)} ms`}
        {spreadPct !== null && ` · spread ${spreadPct.toFixed(4)}%`}
        {l?.order && l.order.n > 0 && ` · envio→execução p95 ${ms(l.order.p95)}`}
      </summary>
      {!l ? (
        <p style={{ margin: "6px 0 0", color: "var(--text-muted)" }}>O robô ainda não enviou medidas (connector antigo ou acabou de ligar).</p>
      ) : (
        <table style={{ borderCollapse: "collapse", marginTop: 6 }}>
          <thead>
            <tr style={{ color: "var(--text-muted)", textAlign: "left" }}>
              <th style={{ fontWeight: 500, paddingRight: 8 }}>Etapa</th>
              <th style={{ fontWeight: 500, padding: "0 8px" }}>típico (p50)</th>
              <th style={{ fontWeight: 500, padding: "0 8px" }}>pior caso (p95)</th>
              <th style={{ fontWeight: 500, paddingLeft: 8 }}>medidas</th>
            </tr>
          </thead>
          <tbody>
            <Row label="Vela fecha na Binance → robô decide" s={l.signal} fmt={ms} hint="O robô só vê a vela depois que ela fecha; o ciclo roda ~1,2 s após cada fechamento." />
            <Row label="Negócio na Binance → robô" s={l.stream} fmt={ms} hint="Atraso do stream de negócios (já descontada a diferença de relógio)." />
            {live ? (
              <Row label="Envio da ordem → resposta da Binance" s={l.order} fmt={ms} hint="Ordem a mercado: do envio até a Binance confirmar." />
            ) : (
              <Row label="Consulta à Binance (ida e volta)" s={l.rest} fmt={ms} hint="No Paper a execução simulada usa o livro real lido nesse tempo." />
            )}
            <Row label="Entrada: executado pior que o da decisão" s={l.slippage} fmt={pct} hint="Escorregamento real na entrada (positivo = pior para você)." />
            <Row label="Saída: executado pior que o stop/alvo" s={l.exit} fmt={pct} hint="Comparação do preço de saída com o gatilho (positivo = pior para você)." />
          </tbody>
        </table>
      )}
      <p style={{ margin: "6px 0 0", color: "var(--text-muted)" }}>
        Antes de cada entrada (robô e manual), o robô soma taxa + spread + quanto o preço pode andar durante esses tempos (pior caso) e só entra se o
        alvo pagar isso com folga; quando a saída pode escorregar mais do que o backtest supõe, o alvo é antecipado. Medida não é garantia de lucro.
      </p>
    </details>
  );
}
