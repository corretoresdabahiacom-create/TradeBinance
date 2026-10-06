import { describe, expect, it } from "vitest";
import {
  buildAggTradeStreamUrl,
  buildAggTradesRestUrl,
  classifySide,
  isAggTradeMessage,
  normalizeAggTrade,
} from "../binance-mapper";
import type { RawBinanceAggTrade } from "../types";

function makeRawTrade(overrides: Partial<RawBinanceAggTrade> = {}): RawBinanceAggTrade {
  return {
    e: "aggTrade",
    E: 1_700_000_000_500,
    s: "BTCUSDT",
    a: 123456,
    p: "65000.10",
    q: "0.005",
    f: 100,
    l: 100,
    T: 1_700_000_000_123,
    m: false,
    ...overrides,
  };
}

describe("classifySide", () => {
  it("classifica isBuyerMaker=true como agressão vendedora (sell)", () => {
    expect(classifySide(true)).toBe("sell");
  });

  it("classifica isBuyerMaker=false como agressão compradora (buy)", () => {
    expect(classifySide(false)).toBe("buy");
  });
});

describe("normalizeAggTrade", () => {
  it("normaliza um trade real conhecido para MarketTrade com resultado verificável", () => {
    const raw = makeRawTrade({ a: 42, p: "65000.10", q: "0.005", T: 1_700_000_000_123, m: false });
    const trade = normalizeAggTrade(raw);

    expect(trade).toEqual({
      tradeId: "42",
      symbol: "BTCUSDT",
      price: 65000.1,
      quantity: 0.005,
      timestamp: 1_700_000_000_123,
      side: "buy",
    });
  });

  it("propaga side=sell quando m=true", () => {
    const raw = makeRawTrade({ m: true });
    expect(normalizeAggTrade(raw).side).toBe("sell");
  });

  it("lança erro em vez de inventar dado quando o preço não é numérico", () => {
    const raw = makeRawTrade({ p: "not-a-number" });
    expect(() => normalizeAggTrade(raw)).toThrow();
  });

  it("lança erro em vez de inventar dado quando a quantidade não é numérica", () => {
    const raw = makeRawTrade({ q: "" });
    expect(() => normalizeAggTrade(raw)).toThrow();
  });

  it("preserva o tradeId como string mesmo para valores grandes", () => {
    const raw = makeRawTrade({ a: 9_007_199_254_740 });
    expect(normalizeAggTrade(raw).tradeId).toBe("9007199254740");
  });
});

describe("isAggTradeMessage — tratamento de mensagens inválidas", () => {
  it("aceita uma mensagem aggTrade bem formada", () => {
    expect(isAggTradeMessage(makeRawTrade())).toBe(true);
  });

  it("rejeita mensagens de outro tipo de evento (ex: depth update)", () => {
    expect(isAggTradeMessage({ e: "depthUpdate", s: "BTCUSDT" })).toBe(false);
  });

  it("rejeita objetos sem o campo 'a' (tradeId)", () => {
    const { a, ...rest } = makeRawTrade();
    expect(isAggTradeMessage(rest)).toBe(false);
  });

  it("rejeita quando 'p' não é string", () => {
    expect(isAggTradeMessage({ ...makeRawTrade(), p: 123 })).toBe(false);
  });

  it("rejeita quando 'm' está ausente", () => {
    const { m, ...rest } = makeRawTrade();
    expect(isAggTradeMessage(rest)).toBe(false);
  });

  it("rejeita null, undefined, strings e arrays", () => {
    expect(isAggTradeMessage(null)).toBe(false);
    expect(isAggTradeMessage(undefined)).toBe(false);
    expect(isAggTradeMessage("aggTrade")).toBe(false);
    expect(isAggTradeMessage([])).toBe(false);
  });

  it("rejeita JSON malformado/vazio já parseado como objeto genérico", () => {
    expect(isAggTradeMessage({})).toBe(false);
  });
});

describe("buildAggTradeStreamUrl", () => {
  it("gera a URL do stream público em minúsculas, com esquema wss (WebSocket real em Node.js)", () => {
    expect(buildAggTradeStreamUrl("BTCUSDT")).toBe(
      "wss://fstream.binance.com/market/ws/btcusdt@aggTrade"
    );
  });

  it("normaliza símbolo já em minúsculas", () => {
    expect(buildAggTradeStreamUrl("ethusdt")).toBe(
      "wss://fstream.binance.com/market/ws/ethusdt@aggTrade"
    );
  });
});

describe("buildAggTradesRestUrl", () => {
  it("monta a URL de backfill com symbol maiúsculo, fromId e limit corretos", () => {
    const url = buildAggTradesRestUrl("btcusdt", 1000, 5);
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe("https://fapi.binance.com/fapi/v1/aggTrades");
    expect(parsed.searchParams.get("symbol")).toBe("BTCUSDT");
    expect(parsed.searchParams.get("fromId")).toBe("1000");
    expect(parsed.searchParams.get("limit")).toBe("5");
  });

  it("nunca ultrapassa o limite máximo de 1000 aceito pela Binance", () => {
    const url = buildAggTradesRestUrl("BTCUSDT", 1, 5000);
    const parsed = new URL(url);
    expect(parsed.searchParams.get("limit")).toBe("1000");
  });
});
