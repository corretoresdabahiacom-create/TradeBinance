import { describe, expect, it } from "vitest";
import {
  evaluateEligibility,
  makeFundingLookup,
  runStrategyBacktest,
  summarize,
  type BacktestConfig,
  type BacktestTrade,
} from "../backtest/engine";
import type { Candle, StrategyDefinition, StrategySignal } from "../signals/types";

const H = 3_600_000;
const c = (i: number, o: number, h: number, l: number, cl: number): Candle => ({
  openTime: i * H,
  open: o,
  high: h,
  low: l,
  close: cl,
  volume: 1,
  closeTime: (i + 1) * H - 1,
});

const noCosts: BacktestConfig = {
  roundTripFeePct: 0,
  slippagePctPerSide: 0,
  extraStopSlippagePct: 0,
  maxHoldCandles: 10,
  riskDistance: { minRiskPct: 0.1, maxRiskPct: 20 },
};

/** Estratégia de teste: dispara LONG no candle de índice `atIndex` com stop/alvo fixos. */
function fakeStrategy(fireOnCloseTimes: number[], stop: number, target: number, seen: number[] = []): StrategyDefinition {
  return {
    id: "range_breakout",
    name: "teste",
    lookback: 3,
    description: "",
    detect(window): StrategySignal | null {
      const last = window[window.length - 1];
      seen.push(last.closeTime);
      if (!fireOnCloseTimes.includes(last.closeTime)) return null;
      return {
        strategyId: "range_breakout",
        strategyName: "teste",
        symbol: "X",
        interval: "1h",
        direction: "LONG",
        entryReference: last.close,
        stopLoss: stop,
        takeProfit: target,
        rewardRisk: 2,
        candleCloseTime: last.closeTime,
        reasons: [],
        metrics: {},
      };
    },
  };
}

function series(): Candle[] {
  return [
    c(0, 100, 101, 99, 100),
    c(1, 100, 101, 99, 100),
    c(2, 100, 101, 99, 100), // sinal no fechamento deste
    c(3, 100, 101, 99.5, 100.5), // entrada na abertura = 100
    c(4, 100.5, 104.5, 100, 104), // alvo 104 atingido
    c(5, 104, 105, 103, 104),
    c(6, 104, 105, 103, 104),
  ];
}

describe("backtest — mecânica de entrada e saída", () => {
  it("entra na ABERTURA do candle seguinte ao sinal e sai no alvo", () => {
    const cs = series();
    const trades = runStrategyBacktest(cs, fakeStrategy([cs[2].closeTime], 98, 104), "X", "1h", () => undefined, noCosts);
    expect(trades).toHaveLength(1);
    expect(trades[0].entryPrice).toBe(100);
    expect(trades[0].entryTime).toBe(cs[3].openTime);
    expect(trades[0].exitReason).toBe("target");
    expect(trades[0].netPct).toBeCloseTo(4, 10);
    expect(trades[0].netR).toBeCloseTo(2, 10); // risco 2% → +4% = +2R
  });

  it("quando stop e alvo cabem no mesmo candle, assume o stop (pior caso)", () => {
    const cs = series();
    cs[4] = c(4, 100.5, 104.5, 97.5, 101); // toca 98 E 104
    const trades = runStrategyBacktest(cs, fakeStrategy([cs[2].closeTime], 98, 104), "X", "1h", () => undefined, noCosts);
    expect(trades[0].exitReason).toBe("stop");
    expect(trades[0].netR).toBeCloseTo(-1, 10);
  });

  it("sai na abertura quando o preço abre além do stop (gap), que é pior que o stop", () => {
    const cs = series();
    cs[4] = c(4, 97, 98.5, 96, 97.5);
    const [t] = runStrategyBacktest(cs, fakeStrategy([cs[2].closeTime], 98, 104), "X", "1h", () => undefined, noCosts);
    expect(t.exitReason).toBe("stop");
    expect(t.exitPrice).toBe(97);
    expect(t.netR).toBeLessThan(-1);
  });

  it("encerra por tempo máximo no fechamento", () => {
    const cs = Array.from({ length: 20 }, (_, i) => c(i, 100, 101, 99.5, 100));
    const [t] = runStrategyBacktest(
      cs,
      fakeStrategy([cs[2].closeTime], 98, 110),
      "X",
      "1h",
      () => undefined,
      { ...noCosts, maxHoldCandles: 3 }
    );
    expect(t.exitReason).toBe("timeout");
    expect(t.exitTime).toBe(cs[5].closeTime);
  });

  it("descarta operação ainda aberta no fim dos dados (não conta resultado incompleto)", () => {
    const cs = series().slice(0, 4); // acaba logo após a entrada
    const trades = runStrategyBacktest(cs, fakeStrategy([cs[2].closeTime], 98, 104), "X", "1h", () => undefined, noCosts);
    expect(trades).toHaveLength(0);
  });

  it("aplica a mesma regra de distância de stop que o bot (recusa stop perto demais)", () => {
    const cs = series();
    const trades = runStrategyBacktest(
      cs,
      fakeStrategy([cs[2].closeTime], 99.95, 104),
      "X",
      "1h",
      () => undefined,
      { ...noCosts, riskDistance: { minRiskPct: 0.2, maxRiskPct: 8 } }
    );
    expect(trades).toHaveLength(0);
  });

  it("desconta taxas e slippage contra quem opera", () => {
    const cs = series();
    const [t] = runStrategyBacktest(cs, fakeStrategy([cs[2].closeTime], 98, 104), "X", "1h", () => undefined, {
      ...noCosts,
      roundTripFeePct: 0.1,
      slippagePctPerSide: 0.05,
    });
    expect(t.entryPrice).toBeCloseTo(100.05, 10); // compra mais caro
    expect(t.exitPrice).toBeCloseTo(104 * 0.9995, 10); // vende mais barato
    expect(t.netPct).toBeLessThan(4 - 0.1);
  });

  it("saída por stop sofre slippage extra (stop-market executa pior que o gatilho)", () => {
    const cs = [
      c(0, 100, 101, 99, 100),
      c(1, 100, 101, 99, 100),
      c(2, 100, 101, 99, 100),
      c(3, 100, 100.5, 97, 97.5), // stop 98 atingido
      c(4, 97.5, 98, 97, 97.5),
    ];
    const [t] = runStrategyBacktest(cs, fakeStrategy([cs[2].closeTime], 98, 104), "X", "1h", () => undefined, {
      ...noCosts,
      extraStopSlippagePct: 0.05,
    });
    expect(t.exitReason).toBe("stop");
    expect(t.exitPrice).toBeCloseTo(98 * 0.9995, 10);
  });
});

describe("backtest — sem lookahead e uma posição por vez", () => {
  it("o detector nunca vê um candle posterior ao da decisão", () => {
    const cs = series();
    const seen: number[] = [];
    runStrategyBacktest(cs, fakeStrategy([], 98, 104, seen), "X", "1h", () => undefined, noCosts);
    // Cada chamada termina num candle, e as chamadas avançam em ordem estrita.
    expect(seen).toEqual(cs.slice(2, cs.length - 1).map((k) => k.closeTime));
  });

  it("não abre nova operação enquanto a anterior está aberta", () => {
    const cs = series();
    const fireAll = cs.map((k) => k.closeTime);
    const trades = runStrategyBacktest(cs, fakeStrategy(fireAll, 98, 104), "X", "1h", () => undefined, noCosts);
    // 1ª operação vai do candle 3 ao 4; como o bot ao vivo, a próxima pode ser
    // decidida no fechamento do candle 4 e entra na abertura do 5.
    expect(trades[0].exitTime).toBe(cs[4].closeTime);
    expect(trades.every((t, k) => k === 0 || t.entryTime > trades[k - 1].exitTime)).toBe(true);
  });
});

describe("estatísticas", () => {
  const t = (netPct: number, riskPct = 1): BacktestTrade => ({
    strategyId: "range_breakout",
    direction: "LONG",
    signalCloseTime: 0,
    entryTime: 0,
    entryPrice: 100,
    stopLoss: 99,
    takeProfit: 102,
    exitTime: 0,
    exitPrice: 0,
    exitReason: "target",
    riskPct,
    netPct,
    netR: netPct / riskPct,
  });

  it("calcula acerto, profit factor, expectância e drawdown em R (verificado à mão)", () => {
    const s = summarize([t(2), t(-1), t(-1), t(2)]);
    expect(s.trades).toBe(4);
    expect(s.winRatePct).toBe(50);
    expect(s.profitFactor).toBeCloseTo(2, 10);
    expect(s.expectancyR).toBeCloseTo(0.5, 10);
    expect(s.maxDrawdownR).toBeCloseTo(2, 10); // +2 → +1 → 0
  });

  it("devolve nulos sem operações (nunca inventa taxa)", () => {
    const s = summarize([]);
    expect(s.winRatePct).toBeNull();
    expect(s.profitFactor).toBeNull();
  });
});

describe("elegibilidade", () => {
  const mk = (entryTime: number, netPct: number): BacktestTrade => ({
    strategyId: "range_breakout",
    direction: "LONG",
    signalCloseTime: 0,
    entryTime,
    entryPrice: 100,
    stopLoss: 99,
    takeProfit: 102,
    exitTime: entryTime,
    exitPrice: 0,
    exitReason: "target",
    riskPct: 1,
    netPct,
    netR: netPct,
  });

  it("reprova com amostra de validação pequena, mesmo lucrativa", () => {
    const trades = Array.from({ length: 20 }, (_, i) => mk(i * 10, 2));
    const r = evaluateEligibility(trades, 0, 200);
    expect(r.eligible).toBe(false);
    expect(r.reason).toMatch(/insuficiente/);
  });

  it("aprova quando as duas metades têm expectância positiva e a validação tem amostra e PF", () => {
    // 100 operações espalhadas: padrão ganha 2R, perde 1R, perde 1R, ganha 2R...
    const trades = Array.from({ length: 100 }, (_, i) => mk(i * 10, i % 4 === 1 || i % 4 === 2 ? -1 : 2));
    const r = evaluateEligibility(trades, 0, 1000);
    expect(r.validation.trades).toBeGreaterThanOrEqual(30);
    expect(r.eligible).toBe(true);
  });

  it("reprova média positiva sem confiança estatística (muita dispersão para a amostra)", () => {
    // ganha 5R, perde 1R, perde 1R, perde 1R, perde 1R... média +0,2R mas dp ≈ 2,4R
    const trades = Array.from({ length: 100 }, (_, i) => mk(i * 10, i % 5 === 0 ? 5 : -1.04));
    const r = evaluateEligibility(trades, 0, 1000);
    expect(r.validation.expectancyR!).toBeGreaterThan(0);
    expect(r.validation.profitFactor!).toBeGreaterThan(1.1);
    expect(r.validation.expectancyLowerR!).toBeLessThanOrEqual(0);
    expect(r.eligible).toBe(false);
    expect(r.reason).toMatch(/confiança estatística/);
  });

  it("limite inferior de E[R] confere com a fórmula média − 1,2816·dp/√n", async () => {
    const { summarize } = await import("../backtest/engine");
    const s = summarize([mk(0, 1), mk(1, 3)]); // média 2, dp √2
    expect(s.stdR).toBeCloseTo(Math.SQRT2, 10);
    expect(s.expectancyLowerR).toBeCloseTo(2 - (1.2816 * Math.SQRT2) / Math.SQRT2, 10);
  });

  it("reprova estratégia que só funcionou no período recente", () => {
    const trades = Array.from({ length: 100 }, (_, i) => mk(i * 10, i < 60 ? -1 : 2));
    const r = evaluateEligibility(trades, 0, 1000);
    expect(r.eligible).toBe(false);
    expect(r.reason).toMatch(/instável/);
  });
});

describe("funding vigente", () => {
  it("usa a última taxa liquidada até o instante, nunca a próxima", () => {
    const at = makeFundingLookup([
      { fundingTime: 1000, fundingRate: 0.0001 },
      { fundingTime: 2000, fundingRate: 0.002 },
    ]);
    expect(at(999)).toBeUndefined();
    expect(at(1500)).toBe(0.0001);
    expect(at(2000)).toBe(0.002);
  });
});
