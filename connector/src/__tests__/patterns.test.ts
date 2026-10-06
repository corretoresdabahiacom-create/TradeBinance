import { describe, expect, it } from "vitest";
import { detectCandlePatterns } from "../signals/candle-patterns";
import { computeFeatures, WARMUP_CANDLES } from "../patterns/features";
import {
  breakevenWinRate,
  buildStats,
  evaluateGate,
  extendOccurrence,
  openOccurrence,
  outcomeFor,
  SignatureStats,
  signatureOf,
  walkForward,
  wilsonLower,
  type PatternOccurrence,
} from "../patterns/memory";
import { buildOccurrencesFromHistory, decisionToSignal, PatternEngine } from "../patterns/engine";
import { DEFAULT_SETTINGS, validateSettings } from "../patterns/settings";
import { ALL_STRATEGIES } from "../signals/strategies";
import type { Candle } from "../signals/types";

const H = 3_600_000;
const k = (i: number, o: number, h: number, l: number, c: number, v = 100): Candle => ({
  openTime: i * H,
  open: o,
  high: h,
  low: l,
  close: c,
  volume: v,
  closeTime: (i + 1) * H - 1,
});

/** Série determinística (sem aleatoriedade): ondas + ruído de um gerador congruencial fixo. */
function syntheticSeries(n: number, seed = 7): Candle[] {
  let x = seed;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out: Candle[] = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    const drift = Math.sin(i / 37) * 0.4 + Math.sin(i / 11) * 0.25;
    const open = price;
    const close = Math.max(1, open + drift + (rnd() - 0.5) * 1.6);
    const high = Math.max(open, close) + rnd() * 0.9;
    const low = Math.min(open, close) - rnd() * 0.9;
    out.push(k(i, open, high, low, close, 50 + rnd() * 150));
    price = close;
  }
  return out;
}

describe("padrões de vela — regras determinísticas", () => {
  const base = [k(0, 100, 101, 99, 100), k(1, 100, 101, 99, 100)];
  it("engolfo de alta", () => {
    const m = detectCandlePatterns([...base.slice(0, 1), k(1, 101, 101.2, 99.8, 100), k(2, 99.9, 102, 99.7, 101.5)], 1);
    expect(m).toContainEqual({ pattern: "bullish_engulfing", direction: "LONG", span: 2 });
  });
  it("martelo (pavio inferior ≥ 2× corpo, quase sem pavio superior)", () => {
    const m = detectCandlePatterns([...base, k(2, 100, 100.7, 98.5, 100.6)], 1);
    expect(m.map((x) => x.pattern)).toContain("hammer");
  });
  it("doji vira ocorrência nas duas direções (a memória descobre qual funciona)", () => {
    const m = detectCandlePatterns([...base, k(2, 100, 101, 99, 100.05)], 1);
    expect(m.filter((x) => x.pattern === "doji").map((x) => x.direction).sort()).toEqual(["LONG", "SHORT"]);
  });
  it("candle minúsculo (< 30% do ATR) não é padrão — é ruído", () => {
    expect(detectCandlePatterns([...base, k(2, 100, 100.05, 99.95, 100.0)], 1)).toEqual([]);
  });
  it("prefere o padrão mais específico (3 candles) e não conta a mesma vela duas vezes", () => {
    const m = detectCandlePatterns([k(0, 105, 105.2, 99.8, 100), k(1, 99.9, 100.3, 99.4, 99.8), k(2, 100, 104, 99.9, 103.8)], 1);
    const longs = m.filter((x) => x.direction === "LONG");
    expect(longs).toHaveLength(1);
    expect(longs[0].pattern).toBe("morning_star");
  });
});

describe("contexto dos indicadores — sem olhar o futuro", () => {
  it("truncar a série num índice não muda nenhum valor até ele", () => {
    const series = syntheticSeries(400);
    const full = computeFeatures(series, () => 0.0001);
    const cut = computeFeatures(series.slice(0, 300), () => 0.0001);
    for (let i = 0; i < 300; i++) {
      expect(cut.atr[i]).toBeCloseTo(full.atr[i], 12);
      expect(cut.buckets[i]).toEqual(full.buckets[i]);
    }
  });
  it("antes do aquecimento não há contexto (não se inventa faixa)", () => {
    const f = computeFeatures(syntheticSeries(200), () => undefined);
    expect(f.buckets[WARMUP_CANDLES - 1]).toBeNull();
    expect(f.buckets[WARMUP_CANDLES]?.funding).toBe("sem_dado");
  });
});

const buckets = { trend: "alta", rsi: "neutro", volatility: "normal", volume: "alto", rangepos: "meio", funding: "normal" };
function occ(direction: "LONG" | "SHORT", path: Candle[], stop: number, signalTime = 0): PatternOccurrence {
  const o = openOccurrence(
    { symbol: "X", interval: "1h", source: "candle", pattern: "hammer", direction, signalTime, buckets, stop },
    path[0]
  )!;
  for (const c of path.slice(1)) extendOccurrence(o, c);
  return o;
}

describe("memória — desfecho real de cada ocorrência", () => {
  it("guarda a excursão antes do stop e responde a QUALQUER alvo", () => {
    // entrada 100, stop 99 (1R = 1). Sobe até 101,6 (1,6R) e depois cai no stop.
    const o = occ("LONG", [k(1, 100, 100.8, 99.5, 100.5), k(2, 100.5, 101.6, 100.2, 101), k(3, 101, 101.1, 98.5, 98.7)], 99);
    const noCost = { roundTripPct: 0, extraStopPct: 0 };
    expect(outcomeFor(o, 1, noCost)).toMatchObject({ status: "win", netR: 1 });
    expect(outcomeFor(o, 1.5, noCost)).toMatchObject({ status: "win", netR: 1.5 });
    expect(outcomeFor(o, 2, noCost)).toMatchObject({ status: "loss", netR: -1 });
  });

  it("no candle do stop, o lado favorável não conta (pior caso)", () => {
    const o = occ("LONG", [k(1, 100, 103, 98.9, 102)], 99); // mesmo candle tocou 3R e o stop
    expect(outcomeFor(o, 1, { roundTripPct: 0, extraStopPct: 0 }).status).toBe("loss");
  });

  it("stop com gap sai na abertura, que é pior que −1R", () => {
    const o = occ("LONG", [k(1, 100, 100.5, 99.5, 100.2), k(2, 98, 98.5, 97.5, 98)], 99);
    expect(outcomeFor(o, 1, { roundTripPct: 0, extraStopPct: 0 }).netR).toBeCloseTo(-2, 10);
  });

  it("desconta custos em R conforme a distância do stop", () => {
    const o = occ("SHORT", [k(1, 100, 100.2, 98.9, 99), k(2, 99, 99.1, 97.5, 97.8)], 101); // stop 1% → risco 1%
    const out = outcomeFor(o, 2, { roundTripPct: 0.14, extraStopPct: 0.05 });
    expect(out.status).toBe("win");
    expect(out.netR).toBeCloseTo(2 - 0.14, 10);
  });

  it("recusa ocorrência que o robô recusaria (stop longe demais)", () => {
    expect(
      openOccurrence(
        { symbol: "X", interval: "1h", source: "candle", pattern: "hammer", direction: "LONG", signalTime: 0, buckets, stop: 80 },
        k(1, 100, 101, 99, 100)
      )
    ).toBeNull();
  });
});

describe("estatística e filtro de entrada", () => {
  it("limite de Wilson (95%): 7 de 10 = 70% observado, mas ~44% de mínimo provável", () => {
    expect(wilsonLower(7, 10)).toBeCloseTo(0.4417, 3);
    expect(wilsonLower(7, 10, 1.2816)).toBeCloseTo(0.4973, 3); // nível antigo (90%)
    expect(wilsonLower(70, 100)).toBeGreaterThan(0.61);
  });

  const statsOf = (wins: number, n: number, winR: number, lossR: number) => {
    const s = new SignatureStats();
    for (let i = 0; i < n; i++) s.add({ status: i < wins ? "win" : "loss", netR: i < wins ? winR : lossR, exitTime: 0 });
    return s;
  };

  it("aprova acerto alto com amostra e resultado positivo", () => {
    const g = evaluateGate(statsOf(32, 40, 0.9, -1.15), { targetR: 1, minWinRatePct: 70, minSamples: 20 });
    expect(g.pass).toBe(true);
  });

  it("REPROVA 80% de acerto com alvo curto que dá prejuízo após custos", () => {
    // alvo 0,25R: ganha 0,15R líquido, perde 1,1R → 80% de acerto ainda perde dinheiro
    const s = statsOf(80, 100, 0.15, -1.1);
    expect(s.winRate).toBe(0.8);
    const g = evaluateGate(s, { targetR: 0.25, minWinRatePct: 70, minSamples: 20 });
    expect(g.pass).toBe(false);
    expect(breakevenWinRate(s, 0.25)).toBeGreaterThan(0.8);
  });

  it("reprova amostra pequena mesmo com 100% de acerto", () => {
    expect(evaluateGate(statsOf(8, 8, 1, -1), { targetR: 1, minWinRatePct: 70, minSamples: 20 }).reason).toMatch(/amostra/);
  });

  it("a mesma vela em contextos diferentes gera assinaturas diferentes", () => {
    const a = signatureOf({ pattern: "hammer", direction: "LONG", buckets }, ["trend", "rsi"]);
    const b = signatureOf({ pattern: "hammer", direction: "LONG", buckets: { ...buckets, trend: "baixa" } }, ["trend", "rsi"]);
    expect(a).not.toBe(b);
    expect(signatureOf({ pattern: "hammer", direction: "LONG", buckets }, [])).toBe("hammer|LONG");
  });
});

describe("walk-forward — sem olhar o futuro", () => {
  // Ocorrências sintéticas: cada uma dura 1 candle; vence se índice par.
  const mk = (i: number, win: boolean): PatternOccurrence => {
    const t = i * 10 * H;
    const o = openOccurrence(
      { symbol: "X", interval: "1h", source: "candle", pattern: "hammer", direction: "LONG", signalTime: t, buckets, stop: 99 },
      { openTime: t + 1, closeTime: t + H, open: 100, high: win ? 102.5 : 100.2, low: win ? 99.5 : 98.5, close: 100, volume: 1 }
    )!;
    return o;
  };

  it("a decisão de cada momento só usa ocorrências que já tinham terminado", () => {
    const occs = Array.from({ length: 60 }, (_, i) => mk(i, true));
    const stats = buildStats(occs, [], 1, occs[10].signalTime);
    expect(stats.get("hammer|LONG")!.n).toBe(10); // as 10 anteriores terminaram; a própria ainda não
  });

  it("só começa a 'operar' depois de juntar a amostra mínima", () => {
    const occs = Array.from({ length: 60 }, (_, i) => mk(i, true));
    const { trades } = walkForward(occs, [], { targetR: 1, minWinRatePct: 70, minSamples: 20 });
    expect(trades[0].signalTime).toBe(occs[20].signalTime);
    expect(trades).toHaveLength(40);
  });

  it("padrão de 50% de acerto nunca passa num filtro de 70%", () => {
    const occs = Array.from({ length: 200 }, (_, i) => mk(i, i % 2 === 0));
    expect(walkForward(occs, [], { targetR: 1, minWinRatePct: 70, minSamples: 20 }).trades).toHaveLength(0);
  });
});

describe("motor da memória", () => {
  const series = syntheticSeries(900);

  it("histórico de uma vez = histórico + candles chegando um a um (o robô aprende igual)", () => {
    const fundingAt = () => 0.0001;
    const batch = buildOccurrencesFromHistory("X", "1h", series, fundingAt, ALL_STRATEGIES);
    const eng = new PatternEngine(() => ALL_STRATEGIES, 10_000);
    eng.load("X", "1h", H, series.slice(0, 600), fundingAt);
    for (let i = 600; i < series.length; i++) expect(eng.append("X", "1h", [series[i]], fundingAt)).not.toBe("gap");
    const live = eng.occurrences("X", "1h");
    const key = (o: PatternOccurrence) => `${o.pattern}|${o.direction}|${o.signalTime}|${o.stop.toFixed(6)}|${o.done}|${o.stopR.toFixed(6)}`;
    expect(live.map(key).sort()).toEqual(batch.map(key).sort());
    expect(batch.length).toBeGreaterThan(50);
  });

  it("buraco na série é detectado (o chamador recarrega; nunca se inventa candle)", () => {
    const eng = new PatternEngine(() => [], 10_000);
    eng.load("X", "1h", H, series.slice(0, 300), () => undefined);
    expect(eng.append("X", "1h", [series[302]], () => undefined)).toBe("gap");
  });

  it("decisão aprovada vira sinal com alvo no múltiplo de risco do perfil e estatística nas razões", () => {
    const sig = decisionToSignal({
      base: {
        symbol: "X",
        interval: "1h",
        source: "candle",
        pattern: "hammer",
        direction: "LONG",
        signalTime: 1,
        buckets,
        stop: 99,
        label: "Martelo",
        reasons: [],
        referencePrice: 100,
      },
      signature: "hammer|LONG",
      gate: { pass: true, reason: "", n: 40, winRatePct: 75, adjustedWinRatePct: 72, wilsonLowerPct: 64, breakevenPct: 55, expectancyR: 0.3 },
      profile: "equilibrado",
      targetR: 1,
    });
    expect(sig.strategyId).toBe("pattern_memory");
    expect(sig.takeProfit).toBe(101);
    expect(sig.reasons.join(" ")).toMatch(/40 vezes/);
  });

  it("relatório traz walk-forward dos dois perfis e a calibração por limiar", () => {
    const eng = new PatternEngine(() => ALL_STRATEGIES, 10_000);
    eng.load("X", "1h", H, series, () => 0.0001);
    const [r] = eng.report(DEFAULT_SETTINGS, Date.now());
    expect(Object.keys(r.profiles).sort()).toEqual(["alta_assertividade", "equilibrado"]);
    expect(r.profiles.equilibrado.calibration.map((c) => c.minWinRatePct)).toEqual([50, 60, 70, 80, 90]);
    // limiar mais alto nunca gera MAIS entradas que um mais baixo
    const counts = r.profiles.equilibrado.calibration.map((c) => c.summary.trades);
    for (let i = 1; i < counts.length; i++) expect(counts[i]).toBeLessThanOrEqual(counts[i - 1]);
  });
});

describe("memória sobre RUÍDO puro — prova de que o filtro não se engana", () => {
  // Gerador pseudoaleatório de boa qualidade (mulberry32), com semente fixa.
  function mulberry32(a: number) {
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  it("em passeio aleatório nenhum perfil é liberado para operar (180 dias de 1h, 4 sementes)", () => {
    for (const seed of [1, 2, 6, 8]) {
      const rnd = mulberry32(seed);
      const c: Candle[] = [];
      let p = 100;
      for (let i = 0; i < 4320; i++) {
        const o = p;
        const cl = Math.max(1, o + (rnd() - 0.5) * 1.4);
        c.push(k(i, o, Math.max(o, cl) + rnd() * 0.8, Math.min(o, cl) - rnd() * 0.8, cl, 50 + rnd() * 150));
        p = cl;
      }
      const eng = new PatternEngine(() => ALL_STRATEGIES, 20_000);
      eng.load("X", "1h", H, c, () => 0.0001);
      const [r] = eng.report(DEFAULT_SETTINGS, Date.now());
      expect(r.profiles.equilibrado.eligible).toBe(false);
      expect(r.profiles.alta_assertividade.eligible).toBe(false);
    }
  });
});

describe("memória sobre ruído REALISTA e SEM custos — o filtro estatístico sozinho", () => {
  // Auditoria (out/2026): o teste acima gera pavios independentes do
  // caminho do preço e é decidido mais pelas taxas do que pela estatística.
  // Aqui: máxima/mínima saem do PRÓPRIO caminho (12 passos por candle),
  // volatilidade em regimes, custo ZERO. Sem vantagem real, a aprovação
  // precisa ser rara mesmo assim.
  function mulberry32(a: number) {
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function pathSeries(seed: number, n: number): Candle[] {
    const rnd = mulberry32(seed);
    const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
    const out: Candle[] = [];
    let p = 100;
    let vol = 0.004;
    for (let i = 0; i < n; i++) {
      if (i % 200 === 0) vol = 0.002 + rnd() * 0.006; // regimes de volatilidade
      const o = p;
      let hi = o;
      let lo = o;
      for (let s = 0; s < 12; s++) {
        p *= 1 + gauss() * vol / Math.sqrt(12);
        hi = Math.max(hi, p);
        lo = Math.min(lo, p);
      }
      out.push(k(i, o, hi, lo, p, 50 + rnd() * 150));
    }
    return out;
  }

  it("passeio aleatório com custo zero: no máximo 2 de 16 sementes aprovadas (esperado ≤ ~10%)", () => {
    let approved = 0;
    for (let seed = 101; seed <= 116; seed++) {
      const eng = new PatternEngine(() => ALL_STRATEGIES, 20_000, { roundTripPct: 0, extraStopPct: 0 });
      eng.load("X", "1h", H, pathSeries(seed, 4320), () => 0.0001);
      const [r] = eng.report(DEFAULT_SETTINGS, Date.now());
      if (r.profiles.equilibrado.eligible || r.profiles.alta_assertividade.eligible) approved++;
    }
    expect(approved).toBeLessThanOrEqual(2);
  }, 120_000);
});

describe("configurações editáveis", () => {
  it("aceita o padrão", () => {
    expect(validateSettings(DEFAULT_SETTINGS).ok).toBe(true);
  });
  it("recusa valores fora dos limites e nunca aplica pela metade", () => {
    const bad = structuredClone(DEFAULT_SETTINGS) as unknown as Record<string, any>;
    bad.profiles.equilibrado.minWinRatePct = 120;
    bad.patternMemory.indicators = ["trend", "rsi", "volume", "volatility", "funding"];
    const r = validateSettings(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.length).toBe(2);
  });
  it("campos de risco/modo enviados pelo painel são simplesmente ignorados", () => {
    const r = validateSettings({ ...DEFAULT_SETTINGS, mode: "live", riskPerTradePct: 50 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.settings).not.toHaveProperty("mode");
  });
});
