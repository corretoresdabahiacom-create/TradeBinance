import { describe, expect, it } from "vitest";
import { BarAggregator, fitLevels } from "../bars/aggregator";
import { BAR_MS, MAX_LEVELS_PER_BAR, parseMinuteBar } from "../bars/minute-bars-core";
import { isAggTradeMessage, isRestAggTrade, normalizeRestAggTrade } from "../binance-mapper";
import type { MarketTrade } from "../types";

const t0 = Date.UTC(2026, 9, 6, 12, 0, 0);
const trade = (id: number, ms: number, price: number, qty = 0.01, side: "buy" | "sell" = "buy"): MarketTrade => ({
  tradeId: String(id),
  symbol: "BTCUSDT",
  price,
  quantity: qty,
  timestamp: ms,
  side,
});

describe("agregador de barras (connector)", () => {
  it("monta barras que o Worker aceita, com faixa automática de 1 USDT no BTC", () => {
    const agg = new BarAggregator("BTCUSDT");
    agg.add(trade(1, t0 + 1000, 65000.4), t0 + 2000);
    agg.add(trade(2, t0 + 2000, 65003.9, 0.02, "sell"), t0 + 2000);
    agg.add(trade(3, t0 + 3000, 64999.1), t0 + 3000);
    const [bar] = agg.takeDirty();
    expect(agg.currentBinSize).toBe(1);
    expect(bar).toMatchObject({ open: 65000.4, high: 65003.9, low: 64999.1, close: 64999.1, tradeCount: 3 });
    expect(bar.levels.map((l) => l.p)).toEqual([64999, 65000, 65003]);
    expect(parseMinuteBar(bar, "BTCUSDT", t0 + 5000)).not.toBeNull();
  });

  it("negócio fora de ordem (backfill) ajusta abertura/fechamento pelo id, não pela chegada", () => {
    const agg = new BarAggregator("BTCUSDT", 1);
    agg.add(trade(10, t0 + 5000, 100), t0 + 6000);
    agg.add(trade(5, t0 + 1000, 90), t0 + 6000); // chegou depois, mas é mais antigo
    const [bar] = agg.takeDirty();
    expect(bar.open).toBe(90);
    expect(bar.close).toBe(100);
    expect(bar.firstTradeId).toBe("5");
  });

  it("quando o minuto vira, a barra anterior é marcada para o envio FINAL", () => {
    const agg = new BarAggregator("BTCUSDT", 1);
    agg.add(trade(1, t0 + 1000, 100), t0 + 1000);
    expect(agg.takeDirty()).toHaveLength(1); // enviada parcial
    agg.add(trade(2, t0 + BAR_MS + 10, 101), t0 + BAR_MS + 10);
    expect(agg.takeDirty().map((b) => b.minute)).toEqual([t0, t0 + BAR_MS]);
  });

  it("falha de envio devolve as barras; acúmulo tem teto (memória nunca explode)", () => {
    const agg = new BarAggregator("BTCUSDT", 1, 10 * 86_400_000, 5);
    for (let m = 0; m < 9; m++) agg.add(trade(m + 1, t0 + m * BAR_MS, 100), t0 + m * BAR_MS);
    const sent = agg.takeDirty(3);
    agg.markDirty(sent.map((b) => b.minute));
    expect(agg.pendingCount()).toBe(9);
    agg.prune(t0 + 9 * BAR_MS);
    expect(agg.pendingCount()).toBe(5);
    expect(agg.droppedBacklog).toBe(4);
    expect(agg.takeDirty(10)[0].minute).toBe(t0 + 4 * BAR_MS); // as mais antigas saíram
  });

  it("negócio muito atrasado não abre barra (descartado e contado)", () => {
    const agg = new BarAggregator("BTCUSDT", 1, 60 * 60_000);
    agg.add(trade(1, t0, 100), t0 + 2 * 3_600_000);
    expect(agg.pendingCount()).toBe(0);
    expect(agg.droppedLate).toBe(1);
  });
});

describe("minuto extremo (queda/alta de vários %)", () => {
  it("faixas demais são juntadas em larguras maiores; volume e contagem continuam exatos e o Worker aceita", () => {
    const agg = new BarAggregator("BTCUSDT", 1);
    for (let i = 0; i < 4000; i++) agg.add(trade(i + 1, t0 + i * 10, 65000 - i, 0.001, i % 2 ? "buy" : "sell"), t0 + 50_000);
    const [bar] = agg.takeDirty();
    expect(bar.levels.length).toBeLessThanOrEqual(MAX_LEVELS_PER_BAR);
    expect(bar.binSize).toBe(2);
    expect(bar.levels.reduce((a, l) => a + l.bc + l.sc, 0)).toBe(4000);
    expect(parseMinuteBar(bar, "BTCUSDT", t0 + 60_000)).not.toBeNull();
    expect(fitLevels({ ...bar, levels: bar.levels.slice(0, 5) }).binSize).toBe(2); // já cabe: não mexe
  });
});

describe("backfill REST (antes não recuperava nada)", () => {
  it("linha do REST não tem 'e' nem 's': guard próprio e símbolo injetado", () => {
    const row = { a: 26129, p: "65000.10", q: "0.010", f: 27781, l: 27781, T: t0, m: true };
    expect(isAggTradeMessage(row)).toBe(false); // o guard do stream recusa (era o bug)
    expect(isRestAggTrade(row)).toBe(true);
    expect(normalizeRestAggTrade(row, "btcusdt")).toEqual({
      tradeId: "26129",
      symbol: "BTCUSDT",
      price: 65000.1,
      quantity: 0.01,
      timestamp: t0,
      side: "sell",
    });
  });
});
