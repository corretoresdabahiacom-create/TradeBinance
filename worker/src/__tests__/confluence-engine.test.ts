import { describe, expect, it } from "vitest";
import { computeConfluence, type ConfluenceConfig, type ConfluenceInput } from "../engines/confluence/confluence-engine";

const config: ConfluenceConfig = {
  proximityToLevel: 1,
  minReasonsForHighConfidence: 4,
  minReasonsForMediumConfidence: 2,
  minAbsScoreForHighConfidence: 4,
};

function baseInput(overrides: Partial<ConfluenceInput> = {}): ConfluenceInput {
  return {
    currentPrice: 100,
    poc: null,
    vah: null,
    val: null,
    volumeProfileInsufficientData: false,
    delta: 0,
    cumulativeDelta: 0,
    relativeVolume: null,
    imbalanceZones: [],
    absorptionEvents: [],
    exhaustionEvents: [],
    marketStructureDirection: "neutral",
    lastStructuralEventType: null,
    ...overrides,
  };
}

const FORBIDDEN_TERMS = [
  "100% assertivo",
  "sinal garantido",
  "probabilidade de acerto",
  "assertividade histórica",
  "reversão garantida",
  "sinal certo",
];

function expectNoForbiddenLanguage(result: { reasons: string[]; warnings: string[] }) {
  const allText = [...result.reasons, ...result.warnings].join(" ").toLowerCase();
  for (const term of FORBIDDEN_TERMS) {
    expect(allText).not.toContain(term.toLowerCase());
  }
}

describe("computeConfluence — dados insuficientes", () => {
  it("marca insufficientData e confidenceLevel=low quando não há nenhuma razão disponível", () => {
    const result = computeConfluence(baseInput(), config);
    expect(result.insufficientData).toBe(true);
    expect(result.confidenceLevel).toBe("low");
    expect(result.direction).toBe("neutral");
    expect(result.reasons).toEqual([]);
  });

  it("marca insufficientData quando o Volume Profile está insuficiente, mesmo com outras razões presentes", () => {
    const result = computeConfluence(
      baseInput({ delta: 10, volumeProfileInsufficientData: true }),
      config
    );
    expect(result.insufficientData).toBe(true);
    expect(result.confidenceLevel).toBe("low");
    expect(result.warnings.some((w) => w.includes("dados insuficientes"))).toBe(true);
  });
});

describe("computeConfluence — confluência bullish forte (cenário do exemplo do prompt mestre)", () => {
  it("combina estrutura bullish + BOS + preço acima do POC + delta e cumulative delta positivos em score/direção/confiança consistentes", () => {
    const input = baseInput({
      currentPrice: 105,
      poc: 100,
      marketStructureDirection: "bullish",
      lastStructuralEventType: "BOS",
      delta: 10,
      cumulativeDelta: 50,
    });
    const result = computeConfluence(input, config);

    // score esperado: +3 (estrutura) +1 (BOS é reason mas sem peso extra) +1 (acima do POC) +1 (delta) +1 (cumulative delta) = 6
    expect(result.score).toBe(6);
    expect(result.direction).toBe("bullish");
    expect(result.reasons.length).toBeGreaterThanOrEqual(4);
    expect(result.confidenceLevel).toBe("high");
    expect(result.insufficientData).toBe(false);
  });
});

describe("computeConfluence — confluência bearish forte (caso simétrico)", () => {
  it("combina estrutura bearish + preço abaixo do POC + delta e cumulative delta negativos", () => {
    const input = baseInput({
      currentPrice: 95,
      poc: 100,
      marketStructureDirection: "bearish",
      delta: -10,
      cumulativeDelta: -50,
    });
    const result = computeConfluence(input, config);

    expect(result.score).toBe(-6);
    expect(result.direction).toBe("bearish");
    expect(result.confidenceLevel).toBe("high");
  });
});

describe("computeConfluence — VAH/VAL: rompimento vs proximidade (aviso, não pontuação)", () => {
  it("pontua ao romper acima da VAH", () => {
    const result = computeConfluence(baseInput({ currentPrice: 111, vah: 110 }), config);
    expect(result.reasons.some((r) => r.includes("rompeu acima da Value Area"))).toBe(true);
  });

  it("apenas avisa (sem pontuar) quando está próximo da VAH mas ainda não rompeu — reproduz o exemplo do prompt mestre", () => {
    const result = computeConfluence(baseInput({ currentPrice: 109.5, vah: 110 }), config);
    expect(result.warnings.some((w) => w.includes("Aproximando-se da resistência da VAH"))).toBe(true);
    expect(result.reasons.some((r) => r.includes("Value Area"))).toBe(false);
  });

  it("pontua negativamente ao romper abaixo da VAL e avisa quando próximo sem romper", () => {
    const broke = computeConfluence(baseInput({ currentPrice: 89, val: 90 }), config);
    expect(broke.reasons.some((r) => r.includes("rompeu abaixo da Value Area"))).toBe(true);

    const near = computeConfluence(baseInput({ currentPrice: 90.5, val: 90 }), config);
    expect(near.warnings.some((w) => w.includes("Aproximando-se do suporte da VAL"))).toBe(true);
  });
});

describe("computeConfluence — Imbalance zones próximas ao preço", () => {
  it("soma o peso de uma zona de buy imbalance próxima", () => {
    const result = computeConfluence(
      baseInput({
        currentPrice: 100,
        imbalanceZones: [{ classification: "BUY_IMBALANCE", fromPrice: 99, toPrice: 101, levelCount: 3 }],
      }),
      config
    );
    expect(result.reasons.some((r) => r.includes("buy imbalance"))).toBe(true);
    expect(result.score).toBeGreaterThan(0);
  });

  it("ignora zonas fora do raio de proximidade configurado", () => {
    const result = computeConfluence(
      baseInput({
        currentPrice: 100,
        imbalanceZones: [{ classification: "BUY_IMBALANCE", fromPrice: 200, toPrice: 210, levelCount: 3 }],
      }),
      config
    );
    expect(result.reasons).toEqual([]);
    expect(result.score).toBe(0);
  });
});

describe("computeConfluence — Exhaustion contrapõe o score da própria direção", () => {
  it("reduz o score bullish e adiciona warning quando há POSSIBLE_BULLISH_EXHAUSTION próxima", () => {
    const withoutExhaustion = computeConfluence(baseInput({ currentPrice: 100, delta: 10 }), config);
    const withExhaustion = computeConfluence(
      baseInput({
        currentPrice: 100,
        delta: 10,
        exhaustionEvents: [
          {
            type: "POSSIBLE_BULLISH_EXHAUSTION",
            timestamp: 0,
            price: 100,
            metrics: { volume: 1, delta: 1, displacement: 1, consecutiveShrinks: 3 },
            thresholds: { minAbsDelta: 1, minVolume: 1, displacementShrinkRatio: 0.5, minConsecutiveShrinks: 3 },
            explanation: "irrelevante para este teste",
          },
        ],
      }),
      config
    );

    expect(withExhaustion.score).toBeLessThan(withoutExhaustion.score);
    expect(withExhaustion.warnings.some((w) => w.includes("exaustão do movimento de alta"))).toBe(true);
  });
});

describe("computeConfluence — nível de confiança escalona com quantidade e magnitude de razões", () => {
  it("confidenceLevel=low com apenas uma razão fraca", () => {
    const result = computeConfluence(baseInput({ delta: 5 }), config);
    expect(result.reasons).toHaveLength(1);
    expect(result.confidenceLevel).toBe("low");
  });

  it("confidenceLevel=medium com duas razões mas score abaixo do limiar de alta confiança", () => {
    const result = computeConfluence(baseInput({ delta: 5, cumulativeDelta: 5 }), config);
    expect(result.reasons).toHaveLength(2);
    expect(result.score).toBe(2);
    expect(result.confidenceLevel).toBe("medium");
  });

  it("confidenceLevel=high com 4+ razões e score acima do limiar configurado", () => {
    const result = computeConfluence(
      baseInput({
        currentPrice: 105,
        poc: 100,
        marketStructureDirection: "bullish",
        delta: 5,
        cumulativeDelta: 5,
      }),
      config
    );
    expect(result.reasons.length).toBeGreaterThanOrEqual(4);
    expect(Math.abs(result.score)).toBeGreaterThanOrEqual(4);
    expect(result.confidenceLevel).toBe("high");
  });
});

describe("computeConfluence — zona neutra (deadzone) evita direção com score quase zero", () => {
  it("direction=neutral quando fatores bullish e bearish quase se cancelam", () => {
    const result = computeConfluence(
      baseInput({
        currentPrice: 100,
        poc: 100.1, // -1 (levemente abaixo do POC)
        marketStructureDirection: "bullish", // +3
        delta: -1, // -1
        cumulativeDelta: -1, // -1 (total: +3-1-1-1 = 0)
      }),
      config
    );
    expect(result.score).toBe(0);
    expect(result.direction).toBe("neutral");
  });
});

describe("computeConfluence — CHOCH gera aviso de transição", () => {
  it("adiciona warning de mudança de caráter sem impedir o cálculo do score", () => {
    const result = computeConfluence(
      baseInput({ marketStructureDirection: "bullish", lastStructuralEventType: "CHOCH" }),
      config
    );
    expect(result.warnings.some((w) => w.includes("Mudança de caráter (CHOCH)"))).toBe(true);
    expect(result.direction).toBe("bullish");
  });
});

describe("computeConfluence — nunca usa linguagem proibida de certeza/promessa", () => {
  it("nenhum reason/warning contém termos proibidos, em múltiplos cenários combinados", () => {
    const scenarios: ConfluenceInput[] = [
      baseInput({
        currentPrice: 111,
        poc: 100,
        vah: 110,
        val: 90,
        marketStructureDirection: "bullish",
        lastStructuralEventType: "BOS",
        delta: 20,
        cumulativeDelta: 40,
        relativeVolume: 2,
        imbalanceZones: [{ classification: "BUY_IMBALANCE", fromPrice: 109, toPrice: 111, levelCount: 3 }],
        absorptionEvents: [
          {
            type: "POSSIBLE_BUY_ABSORPTION",
            timestamp: 0,
            price: 111,
            metrics: { buyVolume: 1, sellVolume: 1, delta: 1, priceDisplacement: 1, repetitionCount: 3 },
            thresholds: { minAggressiveVolume: 1, maxPriceDisplacement: 1, minRepetition: 3, priceBinSize: 1 },
            explanation: "irrelevante",
          },
        ],
      }),
      baseInput({
        currentPrice: 89,
        poc: 100,
        vah: 110,
        val: 90,
        marketStructureDirection: "bearish",
        lastStructuralEventType: "CHOCH",
        delta: -20,
        cumulativeDelta: -40,
        relativeVolume: 0.3,
      }),
      baseInput(), // cenário vazio/insuficiente
    ];

    for (const scenario of scenarios) {
      const result = computeConfluence(scenario, config);
      expectNoForbiddenLanguage(result);
    }
  });
});
