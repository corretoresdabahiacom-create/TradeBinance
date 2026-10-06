import type { PriceLevel } from "../volume-profile/volume-profile-engine";
import type { OrderFlowCandle } from "../order-flow/order-flow-engine";
import { CumulativeDeltaAccumulator, type CumulativeResetMode } from "../order-flow/cumulative-reset";
import { BAR_MS, type MinuteBar } from "./minute-bars-core";

export * from "./minute-bars-core";

/** Níveis de preço (formato do Volume Profile Engine) somando as faixas de várias barras. */
export function levelsFromBars(bars: MinuteBar[]): PriceLevel[] {
  const out: PriceLevel[] = [];
  for (const b of bars) {
    for (const l of b.levels) {
      out.push({
        price: l.p,
        totalVolume: l.bv + l.sv,
        buyVolume: l.bv,
        sellVolume: l.sv,
        delta: l.bv - l.sv,
        tradeCount: l.bc + l.sc,
      });
    }
  }
  return out;
}

/**
 * Candles de Order Flow a partir de barras de 1 minuto. `windowMs` precisa
 * ser múltiplo de 1 minuto (a menor unidade guardada). Minutos sem barra
 * não aparecem — igual ao cálculo a partir de negócios (nada é inventado).
 */
export function candlesFromBars(bars: MinuteBar[], windowMs: number, resetMode: CumulativeResetMode = { kind: "never" }): OrderFlowCandle[] {
  if (!(windowMs >= BAR_MS) || windowMs % BAR_MS !== 0) {
    throw new Error(`windowMs precisa ser múltiplo de ${BAR_MS} ms quando os dados são barras de 1 minuto (recebido ${windowMs}).`);
  }
  const sorted = [...bars].sort((a, b) => a.minute - b.minute);
  const groups = new Map<number, MinuteBar[]>();
  for (const b of sorted) {
    const start = Math.floor(b.minute / windowMs) * windowMs;
    const g = groups.get(start);
    if (g) g.push(b);
    else groups.set(start, [b]);
  }
  const acc = new CumulativeDeltaAccumulator(resetMode);
  return [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([windowStart, g]) => {
      let high = -Infinity;
      let low = Infinity;
      let buy = 0;
      let sell = 0;
      let count = 0;
      for (const b of g) {
        if (b.high > high) high = b.high;
        if (b.low < low) low = b.low;
        buy += b.buyVolume;
        sell += b.sellVolume;
        count += b.tradeCount;
      }
      const delta = buy - sell;
      return {
        windowStart,
        windowEnd: windowStart + windowMs,
        open: g[0].open,
        high,
        low,
        close: g[g.length - 1].close,
        totalVolume: buy + sell,
        buyVolume: buy,
        sellVolume: sell,
        delta,
        cumulativeDelta: acc.add(windowStart, delta),
        tradeCount: count,
      };
    });
}
