import { StatCard } from "./StatCard";
import { DIRECTION_LABEL, IMBALANCE_LABEL, fmtPrice, fmtSigned, fmtVol } from "../lib/format";

/**
 * Mapa do preço na última hora. Delta e Volume são do ÚLTIMO MINUTO
 * FECHADO (o minuto em formação tem volume parcial e enganaria).
 * Sem dado real, cada cartão mostra "Sem dados" — nunca um valor inventado.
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

const colorOf = (v: number | null | undefined) => (v == null ? undefined : v > 0 ? "var(--bullish)" : v < 0 ? "var(--bearish)" : undefined);

export function Level2Context(props: Level2ContextProps) {
  const imbalanceColor =
    props.imbalance === "BUY_IMBALANCE" ? "var(--bullish)" : props.imbalance === "SELL_IMBALANCE" ? "var(--bearish)" : undefined;
  const structureColor =
    props.marketStructure === "bullish" ? "var(--bullish)" : props.marketStructure === "bearish" ? "var(--bearish)" : undefined;

  return (
    <section
      aria-label="Contexto de mercado"
      style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 8 }}
    >
      <StatCard label="POC" glossaryKey="poc" value={props.poc != null ? fmtPrice(props.poc) : null} />
      <StatCard label="VAH" glossaryKey="vah" value={props.vah != null ? fmtPrice(props.vah) : null} />
      <StatCard label="VAL" glossaryKey="val" value={props.val != null ? fmtPrice(props.val) : null} />
      <StatCard label="Delta (1 min)" glossaryKey="delta" value={props.delta != null ? fmtSigned(props.delta, 3) : null} valueColor={colorOf(props.delta)} />
      <StatCard label="Volume (1 min)" value={props.volume != null ? `${fmtVol(props.volume)} BTC` : null} />
      <StatCard label="Imbalance" glossaryKey="imbalance" value={props.imbalance ? IMBALANCE_LABEL[props.imbalance] : null} valueColor={imbalanceColor} />
      <StatCard label="Estrutura" value={props.marketStructure ? DIRECTION_LABEL[props.marketStructure] : null} valueColor={structureColor} />
    </section>
  );
}
