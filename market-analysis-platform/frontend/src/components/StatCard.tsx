import { Tooltip } from "./Tooltip";
import { glossary, type GlossaryEntry } from "../lib/glossary";

interface StatCardProps {
  label: string;
  /** `null`/`undefined` = sem dado real disponível ainda -> renderiza estado "SEM DADOS". */
  value: React.ReactNode | null | undefined;
  glossaryKey?: keyof typeof glossary;
  /** Cor do valor (ex.: bullish/bearish). Ignorado no estado sem dado. */
  valueColor?: string;
}

/**
 * Card usado no Nível 2 (contexto) e em outros pontos da interface.
 * O estado "sem dado" é tratado como parte central do design, não como
 * um caso de erro escondido — reflete a regra do projeto de nunca
 * inventar ou mascarar a ausência de dado real.
 */
export function StatCard({ label, value, glossaryKey, valueColor }: StatCardProps) {
  const hasData = value !== null && value !== undefined;
  const entry: GlossaryEntry | undefined = glossaryKey ? glossary[glossaryKey] : undefined;

  return (
    <div
      className={hasData ? undefined : "no-data"}
      style={{
        background: hasData ? "var(--surface)" : undefined,
        border: hasData ? "1px solid var(--border)" : undefined,
        borderRadius: "var(--radius)",
        padding: "10px 12px",
        minWidth: 0,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          fontSize: 11,
          color: "var(--text-muted)",
          textTransform: "uppercase",
          letterSpacing: "0.04em",
          marginBottom: 4,
        }}
      >
        <span>{label}</span>
        {entry && <Tooltip label={entry.term}>{entry.definition}</Tooltip>}
      </div>
      {hasData ? (
        <div
          style={{
            fontFamily: "var(--font-display)",
            fontSize: 16,
            color: valueColor ?? "var(--text)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {value}
        </div>
      ) : (
        <div className="no-data-tag" style={{ display: "inline-block" }}>
          Sem dados
        </div>
      )}
    </div>
  );
}
