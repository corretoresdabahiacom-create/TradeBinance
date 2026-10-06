import { useEffect, useState } from "react";
import type { BotEvent } from "../hooks/useBotEvents";
import { AWAY_MIN_MS, fmtDuration, getLastSeen, setLastSeen, summarizeAway } from "../lib/away";
import { fmtDateTime, fmtSigned } from "../lib/format";

/**
 * "Enquanto você esteve fora": o robô roda no servidor, não no seu
 * computador; ao abrir o aplicativo, este cartão conta o que aconteceu
 * desde a última vez que você olhou — só com eventos reais gravados.
 */
export function AwaySummary({ events, loaded }: { events: BotEvent[]; loaded: boolean }) {
  // Guardado uma vez, ao abrir: a "última visita" não pode andar enquanto o cartão está na tela.
  const [since] = useState(() => getLastSeen());
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const beat = () => {
      if (!document.hidden) setLastSeen(Date.now());
    };
    beat();
    const id = setInterval(beat, 60_000);
    document.addEventListener("visibilitychange", beat);
    window.addEventListener("pagehide", beat);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", beat);
      window.removeEventListener("pagehide", beat);
    };
  }, []);

  if (dismissed || !loaded || since === null || Date.now() - since < AWAY_MIN_MS) return null;
  const s = summarizeAway(events, since);
  const quiet = s.signals + s.opened + s.closed + s.restarts + s.controls.length + s.alerts.length === 0;

  return (
    <section aria-label="Resumo do que aconteceu enquanto você esteve fora" className="no-data" style={{ padding: "10px 12px", borderRadius: "var(--radius)", display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
        <strong style={{ color: "var(--text)", fontSize: 13 }}>
          Enquanto você esteve fora ({fmtDuration(Date.now() - since)} · desde {fmtDateTime(since)})
        </strong>
        <button type="button" className="btn" onClick={() => setDismissed(true)}>
          Entendi
        </button>
      </div>
      {quiet ? (
        <span style={{ fontSize: 12 }}>Nada relevante: nenhum sinal, operação ou alerta registrado. O robô seguiu observando o mercado.</span>
      ) : (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: "var(--text)" }}>
          <li>
            {s.signals} sinal(is) detectado(s), {s.rejected} não operado(s) pelas travas.
          </li>
          <li>
            {s.opened} operação(ões) aberta(s), {s.closed} encerrada(s)
            {s.closed > 0 && <> — resultado {fmtSigned(s.resultUsd)} USDT</>}.
          </li>
          {s.restarts > 0 && <li>O robô reiniciou {s.restarts}× (o servidor recarregou; isso é normal em atualizações).</li>}
          {s.controls.map((e) => (
            <li key={`c${e.ts}`}>
              {fmtDateTime(e.ts)} — {e.message}
            </li>
          ))}
          {s.alerts.slice(0, 5).map((e) => (
            <li key={`a${e.ts}${e.message}`} style={{ color: "var(--bearish)" }}>
              {fmtDateTime(e.ts)} — {e.message}
            </li>
          ))}
        </ul>
      )}
      {s.truncated && <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Houve muito movimento: os números acima cobrem só os eventos mais recentes.</span>}
    </section>
  );
}
