import type { BotEvent } from "../hooks/useBotEvents";
import { fmtNum, fmtTime } from "../lib/format";
import type { AiStatus } from "../types/bot-control";

const KEYS = [
  { ai: "Claude", name: "ANTHROPIC_API_KEY", url: "https://platform.claude.com/settings/keys", site: "platform.claude.com", cost: "paga por uso, só desempata" },
  { ai: "ChatGPT", name: "OPENAI_API_KEY", url: "https://platform.openai.com/api-keys", site: "platform.openai.com", cost: "paga por uso" },
  { ai: "Gemini", name: "GEMINI_API_KEY", url: "https://aistudio.google.com/apikey", site: "aistudio.google.com", cost: "tem chave gratuita, com limite por dia" },
];

/** Quais IAs decidem as entradas do robô, a última decisão e onde colocar as chaves (que ficam só no Railway). */
export function AiGate({ ai, events, limit, onLimit }: { ai: AiStatus | null | undefined; events: BotEvent[]; limit: string; onLimit: (v: string) => void }) {
  const last = events.find((e) => e.type === "ai_read" && e.data?.robot === true);
  const analysts = ai?.names ?? [];
  const claude = ai?.claude ?? null;
  const on = claude?.key ? [...analysts, "Claude"] : analysts;
  return (
    <div role="group" aria-label="IAs que decidem as entradas" style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
      <strong style={{ fontSize: 13 }}>IAs que decidem as entradas</strong>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        {KEYS.map((k) => (
          <span key={k.ai} style={{ color: on.includes(k.ai) ? "var(--bullish)" : "var(--text-muted)" }}>
            {on.includes(k.ai) ? "●" : "○"} {k.ai}{on.includes(k.ai) ? "" : ": sem chave"}
          </span>
        ))}
      </div>
      <span style={{ color: "var(--text-muted)" }}>
        {!ai
          ? "O robô ainda não informou as IAs."
          : on.length === 0
            ? "Sem chave, o robô entra só pelas regras, sem análise de IA."
            : analysts.length === 0
              ? "Falta a chave do Gemini ou do ChatGPT. A Claude só desempata, então sozinha ela não analisa e o robô não entra."
              : `Ele só entra se todas que responderem aprovarem. ${ai.used} de ${ai.max} análises hoje.`}
      </span>
      <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span>
          Limite da Claude por mês (US$)
          <span style={{ display: "block", color: "var(--text-muted)" }}>
            Só é consultada na dúvida. {claude?.usd != null ? `Gasto no mês: US$ ${fmtNum(claude.usd, 2)}.` : "0 = nunca consultar."}
          </span>
        </span>
        <input className="field-input" inputMode="decimal" value={limit} onChange={(e) => onLimit(e.target.value)} style={{ width: 72, textAlign: "right" }} />
      </label>
      {ai?.error && <span role="alert" style={{ color: "var(--bearish)" }}>Última consulta falhou: {ai.error}</span>}
      {last && <span style={{ color: "var(--text-muted)" }}>{fmtTime(last.ts)}: {last.message}</span>}
      <details>
        <summary style={{ cursor: "pointer", color: "var(--accent)" }}>Onde colocar as chaves</summary>
        <ol style={{ margin: "6px 0 0", paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 }}>
          <li>
            Crie a chave do Gemini ou do ChatGPT (analisam todo sinal) e, se quiser, a da Claude:
            {KEYS.map((k) => (
              <div key={k.ai}>
                {k.ai}: <a href={k.url} target="_blank" rel="noopener noreferrer">{k.site}</a> ({k.cost})
              </div>
            ))}
          </li>
          <li>No Railway, abra o serviço TradeBinance → Variables → New Variable.</li>
          <li>
            No nome, use {KEYS.map((k, i) => <span key={k.name}>{i > 0 && " ou "}<code>{k.name}</code></span>)}. No valor, cole a chave.
          </li>
          <li>Clique em Deploy. Em 1 a 2 minutos a bolinha da IA fica verde aqui.</li>
        </ol>
        <p style={{ margin: "6px 0 0", color: "var(--text-muted)" }}>Por segurança a chave não é digitada neste painel, que fica aberto na internet.</p>
      </details>
    </div>
  );
}
