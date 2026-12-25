import type { CatalogRow } from "./signal-catalog";
import type { ChartCandle } from "./chart-overlays";
import { meanPValue } from "./multiple-testing";

/**
 * TESTE EM FRENTE: o que teria acontecido com CADA sinal já registrado pelo robô — operado ou não, aprovado ou barrado.
 * Os sinais foram gravados antes do resultado existir, então ninguém pôde escolher os que deram certo.
 * Mesmas regras do backtest: stop primeiro se stop e alvo cabem na mesma vela, no máximo 48 velas, custos descontados e
 * uma operação por vez em cada estratégia (sinais sobrepostos contariam o mesmo movimento várias vezes).
 */
export const MIN_CONCLUSIVE = 300;
const MAX_HOLD_CANDLES = 48;
/** Taxas + slippage de ida e volta (%), e o extra na saída por stop — iguais aos do backtest do robô. */
const COST_PCT = 0.14;
const EXTRA_STOP_PCT = 0.05;

export interface ForwardGroup {
  strategy: string;
  symbol: string;
  interval: string;
  approved: boolean;
  /** Operações encerradas (sem sobreposição). */
  n: number;
  open: number;
  wins: number;
  avgR: number | null;
  totalR: number;
  /** Chance de um resultado assim (ou melhor) aparecer sem nenhuma vantagem real. */
  pValue: number;
  /** Ganhou das custas com folga estatística, mas só vale como conclusão com `MIN_CONCLUSIVE` operações. */
  verdict: "coletando" | "vantagem" | "sem vantagem";
}

export function forwardTest(rows: CatalogRow[], candlesOf: (symbol: string, interval: string) => ChartCandle[]): ForwardGroup[] {
  const groups = new Map<string, { g: ForwardGroup; rs: number[]; busyUntil: number }>();
  for (const s of [...rows].sort((a, b) => a.ts - b.ts)) {
    if (s.kind === "pre_signal" || s.entry === null || s.stop === null || s.target === null) continue;
    const long = s.direction === "LONG";
    const risk = long ? s.entry - s.stop : s.stop - s.entry;
    if (!(risk > 0)) continue;
    // As IAs acompanham pares que mudam a cada leitura: juntos, um por vez, senão nenhum par chega a uma amostra útil.
    const symbol = s.strategy.startsWith("IA ") ? "todos os pares" : s.symbol;
    const key = `${symbol}|${s.interval}|${s.strategy}|${s.approved}`;
    let st = groups.get(key);
    if (!st) {
      const g: ForwardGroup = { strategy: s.strategy, symbol, interval: s.interval, approved: s.approved, n: 0, open: 0, wins: 0, avgR: null, totalR: 0, pValue: 1, verdict: "coletando" };
      groups.set(key, (st = { g, rs: [], busyUntil: 0 }));
    }
    if (s.ts < st.busyUntil) continue;
    const candles = candlesOf(s.symbol, s.interval);
    // A vela que contém o sinal é a de ENTRADA: o robô sinaliza segundos depois de a anterior fechar.
    let i = candles.length - 1;
    while (i >= 0 && candles[i].t > s.ts) i--;
    if (i < 0) continue; // histórico não alcança este sinal
    let exit: number | null = null;
    let extra = 0;
    let end = i;
    for (; end < candles.length && candles[end].closed; end++) {
      const c = candles[end];
      if (long ? c.l <= s.stop : c.h >= s.stop) {
        exit = s.stop;
        extra = EXTRA_STOP_PCT;
      } else if (long ? c.h >= s.target : c.l <= s.target) exit = s.target;
      else if (end - i + 1 >= MAX_HOLD_CANDLES) exit = c.c;
      if (exit !== null) break;
    }
    if (exit === null) {
      st.g.open++;
      st.busyUntil = Infinity;
      continue;
    }
    const movePct = ((long ? exit - s.entry : s.entry - exit) / s.entry) * 100;
    st.rs.push((movePct - COST_PCT - extra) / ((risk / s.entry) * 100));
    st.busyUntil = candles[end + 1]?.t ?? Infinity;
  }
  return [...groups.values()]
    .map(({ g, rs }) => {
      const n = rs.length;
      const totalR = rs.reduce((a, r) => a + r, 0);
      const avg = n ? totalR / n : 0;
      const sd = n > 1 ? Math.sqrt(rs.reduce((a, r) => a + (r - avg) ** 2, 0) / (n - 1)) : null;
      const pValue = meanPValue(avg, sd, n);
      const verdict: ForwardGroup["verdict"] = n < MIN_CONCLUSIVE ? "coletando" : pValue <= 0.05 ? "vantagem" : "sem vantagem";
      return { ...g, n, wins: rs.filter((r) => r > 0).length, avgR: n ? avg : null, totalR, pValue, verdict };
    })
    .sort((a, b) => b.n - a.n);
}
