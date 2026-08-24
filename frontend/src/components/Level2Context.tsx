import { StatCard } from "./StatCard";

/**
 * Todos os valores aqui dependem de engines (Volume Profile, Order Flow,
 * Imbalance, Market Structure) que ainda não estão conectados a uma fonte
 * de dados históricos real (ver pendência #3/#4 em docs/ARCHITECTURE.md).
 * Por isso todos os campos são opcionais e, por padrão, renderizam como
 * "Sem dados" — nunca um valor calculado a partir de dado incompleto ou
 * inventado.
 */
export interface Level2ContextProps {
  poc?: number | null;
  vah?: number | null;
  val?: number | null;
  delta?: number | null;
  volume?: number | null;
  imbalance?: "BUY_IMBALANCE" | "SELL_IMBALANCE" | "NEUTRAL" | null;
  marketStructure?: "bullish" | "bearish" | "neutral" | null;
}

export function Level2Context(props: Level2ContextProps) {
  const deltaColor =
    props.delta != null ? (props.delta > 0 ? "var(--bullish)" : props.delta < 0 ? "var(--bearish)" : undefined) : undefined;

  const imbalanceColor =
    props.imbalance === "BUY_IMBALANCE"
      ? "var(--bullish)"
      : props.imbalance === "SELL_IMBALANCE"
        ? "var(--bearish)"
        : undefined;

  const structureColor =
    props.marketStructure === "bullish"
      ? "var(--bullish)"
      : props.marketStructure === "bearish"
        ? "var(--bearish)"
        : undefined;

  return (
    <section
      aria-label="Contexto de mercado"
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
        gap: 8,
      }}
    >
      <StatCard label="POC" glossaryKey="poc" value={props.poc ?? null} />
      <StatCard label="VAH" glossaryKey="vah" value={props.vah ?? null} />
      <StatCard label="VAL" glossaryKey="val" value={props.val ?? null} />
      <StatCard label="Delta" glossaryKey="delta" value={props.delta ?? null} valueColor={deltaColor} />
      <StatCard label="Volume" value={props.volume ?? null} />
      <StatCard
        label="Imbalance"
        glossaryKey="imbalance"
        value={props.imbalance ?? null}
        valueColor={imbalanceColor}
      />
      <StatCard label="Estrutura" value={props.marketStructure ?? null} valueColor={structureColor} />
    </section>
  );
}
