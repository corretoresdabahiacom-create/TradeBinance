import { describe, expect, it } from "vitest";
import { buildVolumeProfile, roundToPriceBin } from "../engines/volume-profile/volume-profile-engine";
import type { MarketTrade } from "../types/market-data";

let seq = 0;
function trade(price: number, quantity: number, side: "buy" | "sell", timestamp = 1_700_000_000_000): MarketTrade {
  seq += 1;
  return { tradeId: String(seq), symbol: "BTCUSDT", price, quantity, timestamp, side };
}

describe("roundToPriceBin", () => {
  it("arredonda para baixo dentro do bin", () => {
    expect(roundToPriceBin(100.7, 1)).toBe(100);
    expect(roundToPriceBin(100.0, 1)).toBe(100);
    expect(roundToPriceBin(100.999, 1)).toBe(100);
  });

  it("funciona com bins fracionários sem erro de ponto flutuante", () => {
    expect(roundToPriceBin(0.35, 0.1)).toBe(0.3);
    expect(roundToPriceBin(1.29, 0.1)).toBe(1.2);
  });

  it("lança erro para binSize não positivo", () => {
    expect(() => roundToPriceBin(100, 0)).toThrow();
    expect(() => roundToPriceBin(100, -1)).toThrow();
  });
});

describe("buildVolumeProfile — perfil vazio e volume insuficiente", () => {
  it("retorna perfil vazio explícito quando não há trades", () => {
    const result = buildVolumeProfile([], { binSize: 1 });
    expect(result.levels).toEqual([]);
    expect(result.poc).toBeNull();
    expect(result.vah).toBeNull();
    expect(result.val).toBeNull();
    expect(result.insufficientData).toBe(true);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it("marca insufficientData quando volume total fica abaixo do mínimo configurado", () => {
    const trades = [trade(100, 1, "buy")];
    const result = buildVolumeProfile(trades, { binSize: 1, minTotalVolume: 100 });
    expect(result.insufficientData).toBe(true);
    expect(result.warnings.some((w) => w.includes("mínimo configurado"))).toBe(true);
    // Mesmo insuficiente, o perfil ainda é calculado (não é descartado).
    expect(result.levels).toHaveLength(1);
  });
});

describe("buildVolumeProfile — POC, Value Area e agregação (caso verificado à mão)", () => {
  // Dataset conhecido, com bin=1:
  //   preço 100 -> volume 10 (tudo buy)
  //   preço 101 -> volume 30 (tudo buy)
  //   preço 102 -> volume 50 (tudo sell)   <- maior volume = POC
  //   preço 103 -> volume 20 (tudo sell)
  //   preço 104 -> volume 5  (tudo buy)
  // total = 115; alvo Value Area (70%) = 80.5
  // Expansão a partir do POC(102, acumulado=50):
  //   esquerda(101)=30 vs direita(103)=20 -> esquerda maior -> soma 30 = 80 (ainda < 80.5)
  //   esquerda(100)=10 vs direita(103)=20 -> direita maior -> soma 20 = 100 (>= 80.5) para
  //   Resultado esperado: VAL=101, VAH=103, POC=102
  function buildDataset(): MarketTrade[] {
    return [
      trade(100, 10, "buy"),
      trade(101, 30, "buy"),
      trade(102, 50, "sell"),
      trade(103, 20, "sell"),
      trade(104, 5, "buy"),
    ];
  }

  it("agrega volumes, buy/sell e delta corretamente por nível", () => {
    const result = buildVolumeProfile(buildDataset(), { binSize: 1 });
    const level102 = result.levels.find((l) => l.price === 102)!;
    expect(level102.totalVolume).toBe(50);
    expect(level102.sellVolume).toBe(50);
    expect(level102.buyVolume).toBe(0);
    expect(level102.delta).toBe(-50);
    expect(level102.tradeCount).toBe(1);

    expect(result.totalVolume).toBe(115);
    expect(result.tradeCount).toBe(5);
  });

  it("identifica o POC como o nível de maior volume", () => {
    const result = buildVolumeProfile(buildDataset(), { binSize: 1 });
    expect(result.poc).toBe(102);
  });

  it("calcula VAH/VAL determinísticos conforme o algoritmo documentado (70%)", () => {
    const result = buildVolumeProfile(buildDataset(), { binSize: 1 });
    expect(result.val).toBe(101);
    expect(result.vah).toBe(103);
  });

  it("com valueAreaPercent menor, a Value Area fica mais estreita", () => {
    const result = buildVolumeProfile(buildDataset(), { binSize: 1, valueAreaPercent: 0.4 });
    // alvo = 115*0.4 = 46 <= volume do próprio POC (50) -> não expande.
    expect(result.val).toBe(102);
    expect(result.vah).toBe(102);
  });
});

describe("buildVolumeProfile — empate e POC múltiplo (determinismo)", () => {
  it("escolhe o menor preço entre níveis empatados no volume máximo", () => {
    const trades = [
      trade(100, 50, "buy"),
      trade(101, 50, "sell"), // empatado com 100
      trade(102, 10, "buy"),
    ];
    const result = buildVolumeProfile(trades, { binSize: 1 });
    expect(result.poc).toBe(100); // menor preço entre os empatados
    expect(result.warnings.some((w) => w.includes("empatados"))).toBe(true);
  });
});

describe("buildVolumeProfile — HVN/LVN (picos e vales locais)", () => {
  it("classifica picos locais como HVN e vales locais como LVN", () => {
    // volumes por nível: 100:50, 101:10, 102:40, 103:5, 104:45
    const trades = [
      trade(100, 50, "buy"),
      trade(101, 10, "buy"),
      trade(102, 40, "buy"),
      trade(103, 5, "buy"),
      trade(104, 45, "buy"),
    ];
    const result = buildVolumeProfile(trades, { binSize: 1 });
    // 101 é vale entre 100(50) e 102(40) -> LVN
    // 102 é pico entre 101(10) e 103(5) -> HVN
    // 103 é vale entre 102(40) e 104(45) -> LVN
    // bordas (100, 104) nunca são classificadas (faltam os dois vizinhos)
    expect(result.hvnPrices).toEqual([102]);
    expect(result.lvnPrices).toEqual([101, 103]);
  });

  it("não classifica os níveis de borda como HVN/LVN", () => {
    const trades = [trade(100, 100, "buy"), trade(101, 1, "buy")];
    const result = buildVolumeProfile(trades, { binSize: 1 });
    expect(result.hvnPrices).toEqual([]);
    expect(result.lvnPrices).toEqual([]);
  });
});

describe("buildVolumeProfile — mudança de tick size (bin)", () => {
  it("produz perfis totalmente diferentes e independentes para bins diferentes", () => {
    const trades = [trade(100.2, 10, "buy"), trade(100.7, 10, "buy"), trade(101.1, 10, "sell")];

    const withBin1 = buildVolumeProfile(trades, { binSize: 1 });
    // 100.2 e 100.7 caem no mesmo bin (100); 101.1 cai no bin 101.
    expect(withBin1.levels).toHaveLength(2);
    expect(withBin1.levels.find((l) => l.price === 100)?.totalVolume).toBe(20);

    const withBin01 = buildVolumeProfile(trades, { binSize: 0.1 });
    // Com bin menor, cada trade fica em seu próprio nível.
    expect(withBin01.levels).toHaveLength(3);
  });
});
