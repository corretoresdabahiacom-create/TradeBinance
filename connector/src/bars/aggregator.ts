import { logger } from "../logger";
import type { MarketTrade } from "../types";
import { addTradeToBar, autoBinSize, BAR_MS, MAX_LEVELS_PER_BAR, newBar, priceBin, type BarLevel, type MinuteBar } from "./minute-bars-core";

/**
 * Minuto extremo (ex.: queda de 5% em segundos) pode ter mais faixas que o
 * Worker aceita: junta as faixas em larguras maiores (2×, 4×…) só naquela
 * barra. Totais de volume e de negócios continuam exatos.
 */
export function fitLevels(bar: MinuteBar): MinuteBar {
  let levels = [...bar.levels].sort((a, b) => a.p - b.p).map((l) => ({ ...l }));
  let bin = bar.binSize;
  while (levels.length > MAX_LEVELS_PER_BAR) {
    bin *= 2;
    const merged = new Map<number, BarLevel>();
    for (const l of levels) {
      const p = priceBin(l.p, bin);
      const m = merged.get(p);
      if (m) {
        m.bv += l.bv;
        m.sv += l.sv;
        m.bc += l.bc;
        m.sc += l.sc;
      } else merged.set(p, { ...l, p });
    }
    levels = [...merged.values()].sort((a, b) => a.p - b.p);
  }
  return { ...bar, binSize: bin, levels };
}

interface Slot {
  bar: MinuteBar;
  index: Map<number, BarLevel>;
  dirty: boolean;
}

/**
 * Agrega os negócios reais em barras de 1 minuto e controla o que ainda
 * precisa ir para o Worker. Memória LIMITADA: guarda no máximo ~1 dia de
 * barras pendentes (se o Worker ficar fora do ar mais que isso, as mais
 * antigas são descartadas com aviso — o processo nunca morre por falta de
 * memória e derruba o robô junto).
 */
export class BarAggregator {
  private readonly slots = new Map<number, Slot>();
  private binSize: number | null;
  droppedLate = 0;
  droppedBacklog = 0;

  constructor(
    private readonly symbol: string,
    binSize: number | null = null,
    /** Negócios mais velhos que isto (ex.: backfill tardio) não abrem barra nova. */
    private readonly lateWindowMs = 60 * 60_000,
    private readonly maxPendingBars = 1440
  ) {
    this.binSize = binSize;
  }

  get currentBinSize(): number | null {
    return this.binSize;
  }

  add(t: MarketTrade, nowMs = Date.now()): void {
    const minute = Math.floor(t.timestamp / BAR_MS) * BAR_MS;
    if (minute < nowMs - this.lateWindowMs) {
      this.droppedLate++;
      return;
    }
    if (this.binSize === null) this.binSize = autoBinSize(t.price);
    let slot = this.slots.get(minute);
    if (!slot) {
      // Minuto novo: a barra anterior fechou — marca para o envio FINAL dela.
      const prev = this.slots.get(minute - BAR_MS);
      if (prev) prev.dirty = true;
      slot = { bar: newBar(this.symbol, t, this.binSize), index: new Map(), dirty: true };
      this.slots.set(minute, slot);
    }
    addTradeToBar(slot.bar, t, slot.index);
    slot.dirty = true;
  }

  /** Barras alteradas desde o último envio (mais antigas primeiro), já marcadas como enviadas. */
  takeDirty(max = 30): MinuteBar[] {
    const out: MinuteBar[] = [];
    for (const minute of [...this.slots.keys()].sort((a, b) => a - b)) {
      const slot = this.slots.get(minute)!;
      if (!slot.dirty) continue;
      slot.dirty = false;
      out.push(fitLevels(slot.bar));
      if (out.length >= max) break;
    }
    return out;
  }

  /** Envio falhou: as barras voltam a ficar pendentes. */
  markDirty(minutes: number[]): void {
    for (const m of minutes) {
      const slot = this.slots.get(m);
      if (slot) slot.dirty = true;
    }
  }

  pendingCount(): number {
    let n = 0;
    for (const s of this.slots.values()) if (s.dirty) n++;
    return n;
  }

  /** Remove barras já enviadas e antigas; corta o acúmulo se o Worker ficar fora por muito tempo. */
  prune(nowMs = Date.now()): void {
    for (const [minute, slot] of this.slots) {
      if (!slot.dirty && minute < nowMs - this.lateWindowMs) this.slots.delete(minute);
    }
    const pending = [...this.slots.entries()].filter(([, s]) => s.dirty).sort((a, b) => a[0] - b[0]);
    const excess = pending.length - this.maxPendingBars;
    if (excess > 0) {
      for (const [minute] of pending.slice(0, excess)) this.slots.delete(minute);
      this.droppedBacklog += excess;
      logger.error(`Worker fora do ar há muito tempo: ${excess} barra(s) antiga(s) descartada(s) para não esgotar a memória.`, {
        symbol: this.symbol,
      });
    }
  }
}
