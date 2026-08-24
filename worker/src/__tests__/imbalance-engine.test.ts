import { describe, expect, it } from "vitest";
import {
  classifyLevelImbalance,
  detectImbalance,
  type ImbalanceConfig,
} from "../engines/imbalance/imbalance-engine";
import type { PriceLevel } from "../engines/volume-profile/volume-profile-engine";

function level(
  price: number,
  buyVolume: number,
  sellVolume: number,
  tradeCount = 10
): PriceLevel {
  return {
    price,
    totalVolume: buyVolume + sellVolume,
    buyVolume,
    sellVolume,
    delta: buyVolume - sellVolume,
    tradeCount,
  };
}

const baseConfig: ImbalanceConfig = {
  ratio: 3,
  minVolume: 5,
  minTradeCount: 3,
  minConsecutiveLevels: 2,
};

describe("classifyLevelImbalance — casos exigidos pela Etapa 6", () => {
  it("volume zero (buy=0, sell=0) -> INSUFFICIENT_DATA, sem dividir por zero de forma inválida", () => {
    const result = classifyLevelImbalance(level(100, 0, 0), baseConfig);
    expect(result.classification).toBe("INSUFFICIENT_DATA");
    expect(result.ratio).toBeNull();
  });

  it("buy dominante (>= ratio configurado) -> BUY_IMBALANCE", () => {
    const result = classifyLevelImbalance(level(100, 30, 5), baseConfig); // 30/5 = 6 >= 3
    expect(result.classification).toBe("BUY_IMBALANCE");
    expect(result.ratio).toBe(6);
  });

  it("sell dominante (>= ratio configurado) -> SELL_IMBALANCE", () => {
    const result = classifyLevelImbalance(level(100, 5, 30), baseConfig); // 5/30 = 0.166 <= 1/3
    expect(result.classification).toBe("SELL_IMBALANCE");
    expect(result.ratio).toBeCloseTo(5 / 30, 10);
  });

  it("volume insuficiente (abaixo de minVolume) -> INSUFFICIENT_DATA mesmo com lado aparentemente dominante", () => {
    const result = classifyLevelImbalance(level(100, 3, 0.5), baseConfig); // total=3.5 < minVolume=5
    expect(result.classification).toBe("INSUFFICIENT_DATA");
  });

  it("dados incompletos (tradeCount abaixo do mínimo) -> INSUFFICIENT_DATA", () => {
    const result = classifyLevelImbalance(level(100, 30, 5, 1), baseConfig); // tradeCount=1 < minTradeCount=3
    expect(result.classification).toBe("INSUFFICIENT_DATA");
  });

  it("sellVolume=0 com buyVolume>0 não lança erro e é BUY_IMBALANCE com ratio Infinity", () => {
    const result = classifyLevelImbalance(level(100, 20, 0), baseConfig);
    expect(() => result).not.toThrow();
    expect(result.classification).toBe("BUY_IMBALANCE");
    expect(result.ratio).toBe(Infinity);
  });

  it("buyVolume=0 com sellVolume>0 não lança erro e é SELL_IMBALANCE com ratio 0", () => {
    const result = classifyLevelImbalance(level(100, 0, 20), baseConfig);
    expect(() => result).not.toThrow();
    expect(result.classification).toBe("SELL_IMBALANCE");
    expect(result.ratio).toBe(0);
  });

  it("dentro da faixa entre os dois limiares -> NEUTRAL", () => {
    const result = classifyLevelImbalance(level(100, 12, 10), baseConfig); // ratio 1.2, entre 1/3 e 3
    expect(result.classification).toBe("NEUTRAL");
  });

  it("no limiar exato do ratio (>=) é classificado como imbalance (fronteira inclusiva)", () => {
    const result = classifyLevelImbalance(level(100, 9, 3), baseConfig); // ratio exatamente 3
    expect(result.classification).toBe("BUY_IMBALANCE");
  });
});

describe("detectImbalance — agrupamento em zonas de níveis consecutivos", () => {
  it("agrupa uma sequência de BUY_IMBALANCE consecutivos em uma única zona", () => {
    const levels = [
      level(100, 30, 5), // BUY_IMBALANCE
      level(101, 25, 5), // BUY_IMBALANCE
      level(102, 20, 5), // BUY_IMBALANCE
      level(103, 10, 10), // NEUTRAL (ratio 1)
    ];
    const result = detectImbalance(levels, baseConfig);

    expect(result.zones).toEqual([
      { classification: "BUY_IMBALANCE", fromPrice: 100, toPrice: 102, levelCount: 3 },
    ]);
  });

  it("não reporta zona quando o número de níveis consecutivos é menor que o mínimo configurado", () => {
    const levels = [
      level(100, 30, 5), // BUY_IMBALANCE isolado (levelCount=1 < minConsecutiveLevels=2)
      level(101, 10, 10), // NEUTRAL, quebra o run
      level(102, 5, 30), // SELL_IMBALANCE isolado
    ];
    const result = detectImbalance(levels, baseConfig);
    expect(result.zones).toEqual([]);
  });

  it("NEUTRAL e INSUFFICIENT_DATA sempre quebram um run em andamento", () => {
    const levels = [
      level(100, 30, 5), // BUY_IMBALANCE
      level(101, 0, 0), // INSUFFICIENT_DATA - quebra o run
      level(102, 25, 5), // BUY_IMBALANCE (novo run, tamanho 1)
    ];
    const result = detectImbalance(levels, baseConfig);
    expect(result.zones).toEqual([]); // nenhum run atinge minConsecutiveLevels=2
  });

  it("detecta múltiplas zonas independentes no mesmo perfil", () => {
    const levels = [
      level(100, 30, 5), // BUY_IMBALANCE
      level(101, 25, 5), // BUY_IMBALANCE  -> zona 1 (2 níveis)
      level(102, 10, 10), // NEUTRAL
      level(103, 5, 30), // SELL_IMBALANCE
      level(104, 5, 25), // SELL_IMBALANCE -> zona 2 (2 níveis)
    ];
    const result = detectImbalance(levels, baseConfig);

    expect(result.zones).toEqual([
      { classification: "BUY_IMBALANCE", fromPrice: 100, toPrice: 101, levelCount: 2 },
      { classification: "SELL_IMBALANCE", fromPrice: 103, toPrice: 104, levelCount: 2 },
    ]);
  });

  it("retorna listas vazias para um perfil sem níveis (dados incompletos)", () => {
    const result = detectImbalance([], baseConfig);
    expect(result.levels).toEqual([]);
    expect(result.zones).toEqual([]);
  });
});
