/**
 * PROGRAMADOR DE ENTRADA pela seta — a parte "pura" (sem rede), testável.
 *
 * A cada vela do tempo escolhido o robô conta até o fim da vela. No último instante (o tempo de uma leitura REST antes
 * do fechamento, medido de verdade) ele lê a vela que está terminando e roda as estratégias do aplicativo com o preço
 * daquele momento. A "seta" é a direção que as estratégias apontam:
 *   - nenhuma estratégia aponta → sem seta, não entra;
 *   - apontam para lados opostos → setas em conflito, não entra;
 *   - "só aprovadas" ligado e a estratégia não passou no teste com histórico real → não autorizada, não entra;
 *   - caso contrário → AUTORIZADA: entra na direção da seta na abertura da vela seguinte.
 */

export interface ArrowCandidate {
  strategyId: string;
  strategyName: string;
  direction: "LONG" | "SHORT";
  /** Combinação (símbolo × tempo × estratégia) aprovada no teste com histórico real. */
  approved: boolean;
  reason: string | null;
}

export type ArrowDecision =
  | { authorized: true; direction: "LONG" | "SHORT"; chosen: ArrowCandidate; reason: string }
  | { authorized: false; direction: "LONG" | "SHORT" | null; reason: string };

export function decideArrow(candidates: ArrowCandidate[], requireApproved: boolean): ArrowDecision {
  if (candidates.length === 0) return { authorized: false, direction: null, reason: "Sem seta: nenhuma estratégia apontou entrada nesta vela." };
  const dirs = new Set(candidates.map((c) => c.direction));
  if (dirs.size > 1) return { authorized: false, direction: null, reason: "Setas em conflito (compra e venda ao mesmo tempo): não entra." };
  const direction = candidates[0].direction;
  const usable = requireApproved ? candidates.filter((c) => c.approved) : candidates;
  if (usable.length === 0) {
    const names = candidates.map((c) => c.strategyName).join(", ");
    return {
      authorized: false,
      direction,
      reason: `Seta ${direction === "LONG" ? "▲ COMPRA" : "▼ VENDA"} (${names}), mas a estratégia não foi aprovada no teste com histórico real: não autorizada.`,
    };
  }
  const chosen = usable[0];
  return {
    authorized: true,
    direction,
    chosen,
    reason: `Seta ${direction === "LONG" ? "▲ COMPRA" : "▼ VENDA"} autorizada: ${chosen.strategyName}${chosen.approved ? " (aprovada no histórico real)" : " (ainda não aprovada no histórico — só porque você desligou 'só aprovadas')"}.`,
  };
}

/** Fim da vela em andamento (= abertura da próxima), no relógio da Binance. */
export function nextBoundary(serverNow: number, intervalMs: number): number {
  return Math.floor(serverNow / intervalMs) * intervalMs + intervalMs;
}

/**
 * Antecedência da decisão: o tempo de UMA leitura da Binance (p95 medido) + 40 ms de folga para calcular. Assim a resposta
 * chega no último instante da vela. Entre 80 ms e 1,5 s.
 */
export function decisionLeadMs(restP95Ms: number): number {
  return Math.round(Math.min(1_500, Math.max(80, restP95Ms + 40)));
}

/** Decisão que só terminou depois disso (ms após o fechamento) é descartada: não seria mais "no último instante". */
export const AUTO_LATE_MS = 2_000;
/** Prévia da seta para o painel: 20 s antes do fim (ou 1/3 da vela, o que for menor). */
export function previewLeadMs(intervalMs: number): number {
  return Math.min(20_000, Math.floor(intervalMs / 3));
}
/** A saída "no fim da vela" acontece 2 s antes do fechamento. */
export const EXIT_BEFORE_CLOSE_MS = 2_000;
