import { describe, expect, it } from "vitest";
import { runFullAnalysisPipeline, DEFAULT_ANALYSIS_CONFIG } from "../analysis/market-analysis-pipeline";
import type { MarketTrade } from "../types/market-data";

let seq = 0;
function trade(price: number, quantity: number, side: "buy" | "sell", timestamp: number): MarketTrade {
  seq += 1;
  return { tradeId: String(seq), symbol: "BTCUSDT", price, quantity, timestamp, side };
}

/** Gera uma sequência de trades com tendência de alta e agressão compradora dominante. */
function buildBullishTrendDataset(): MarketTrade[] {
  const trades: MarketTrade[] = [];
  let price = 100;
  for (let minute = 0; minute < 15; minute++) {
    const base = minute * 60_000;
    for (let i = 0; i < 10; i++) {
      const ts = base + i * 5_000;
      const side = i % 4 === 0 ? "sell" : "buy"; // predominantemente compra
      const qty = side === "buy" ? 2 : 0.5;
      trades.push(trade(price, qty, side, ts));
      price += 0.1;
    }
  }
  return trades;
}

describe("runFullAnalysisPipeline — trades vazios", () => {
  it("retorna um resumo vazio explícito, sem inventar nada, quando não há trades", () => {
    const result = runFullAnalysisPipeline("BTCUSDT", [], null, 0, 60_000, DEFAULT_ANALYSIS_CONFIG);

    expect(result.tradesAnalyzed).toBe(0);
    expect(result.volumeProfile).toBeNull();
    expect(result.orderFlowCandles).toEqual([]);
    expect(result.confluence).toBeNull();
    expect(result.warnings).toEqual(["Nenhum trade real disponível no período selecionado."]);
  });
});

describe("runFullAnalysisPipeline — cenário de tendência de alta (integração completa)", () => {
  it("produz um resumo coerente combinando todos os engines", () => {
    const trades = buildBullishTrendDataset();
    const currentPrice = trades[trades.length - 1].price;

    const result = runFullAnalysisPipeline(
      "BTCUSDT",
      trades,
      currentPrice,
      trades[0].timestamp,
      trades[trades.length - 1].timestamp,
      DEFAULT_ANALYSIS_CONFIG
    );

    expect(result.tradesAnalyzed).toBe(trades.length);
    expect(result.volumeProfile).not.toBeNull();
    expect(result.volumeProfile!.poc).not.toBeNull();
    expect(result.orderFlowCandles.length).toBeGreaterThan(0);
    expect(result.latestCandle).not.toBeNull();
    expect(result.imbalance).not.toBeNull();
    expect(result.marketStructure).not.toBeNull();
    expect(result.confluence).not.toBeNull();
    // Tendência de alta com agressão compradora dominante -> não deveria ser bearish.
    expect(result.confluence!.direction).not.toBe("bearish");
    // Warnings agora podem conter avisos INFORMATIVOS (volatilidade, HVN/LVN
    // próximos) — o que não deve existir é aviso de FALHA de algum estágio.
    expect(result.warnings.some((w) => w.includes("falhou"))).toBe(false);
    // Achados de auditoria corrigidos: volume relativo calculado de verdade
    // e thresholds adaptativos usados (amostra grande o suficiente aqui).
    expect(result.relativeVolume).not.toBeNull();
    expect(result.thresholdsSource).toBe("adaptive");
    expect(result.volatilityAtrPct).not.toBeNull();
  });

  it("usa o preço do último candle como fallback quando currentPrice não é fornecido", () => {
    const trades = buildBullishTrendDataset();
    const result = runFullAnalysisPipeline(
      "BTCUSDT",
      trades,
      null,
      trades[0].timestamp,
      trades[trades.length - 1].timestamp,
      DEFAULT_ANALYSIS_CONFIG
    );

    // sem preço atual, usa o último negócio (candle em formação, se houver)
    expect(result.currentPrice).toBe((result.formingCandle ?? result.latestCandle)!.close);
    expect(result.confluence).not.toBeNull();
  });
});

describe("runFullAnalysisPipeline — isolamento de falhas por estágio", () => {
  it("um binSize inválido derruba só o Volume Profile (e o Imbalance, que depende dele), não o pipeline inteiro", () => {
    const trades = buildBullishTrendDataset();
    const badConfig = { ...DEFAULT_ANALYSIS_CONFIG, binSize: 0 }; // roundToPriceBin lança erro para binSize<=0

    const result = runFullAnalysisPipeline(
      "BTCUSDT",
      trades,
      100,
      trades[0].timestamp,
      trades[trades.length - 1].timestamp,
      badConfig
    );

    expect(result.volumeProfile).toBeNull();
    expect(result.imbalance).toBeNull();
    expect(result.warnings.some((w) => w.includes("Volume Profile Engine falhou"))).toBe(true);
    // Order Flow e Market Structure não dependem do Volume Profile — continuam funcionando.
    expect(result.orderFlowCandles.length).toBeGreaterThan(0);
    expect(result.marketStructure).not.toBeNull();
    expect(result.confluence).not.toBeNull(); // ainda calculado, só sem os fatores de POC/VAH/VAL/imbalance
  });

  it("registra warning e não calcula Confluence quando não há preço nem candle algum disponível", () => {
    const trades = buildBullishTrendDataset();
    const badConfig = { ...DEFAULT_ANALYSIS_CONFIG, windowMs: 0 }; // buildOrderFlowCandles lança erro para windowMs<=0

    const result = runFullAnalysisPipeline(
      "BTCUSDT",
      trades,
      null, // sem preço atual explícito
      trades[0].timestamp,
      trades[trades.length - 1].timestamp,
      badConfig
    );

    expect(result.orderFlowCandles).toEqual([]);
    expect(result.latestCandle).toBeNull();
    expect(result.currentPrice).toBeNull();
    expect(result.confluence).toBeNull();
    expect(result.warnings.some((w) => w.includes("Order Flow Engine falhou"))).toBe(true);
    expect(result.warnings.some((w) => w.includes("Sem preço atual disponível"))).toBe(true);
  });
});
