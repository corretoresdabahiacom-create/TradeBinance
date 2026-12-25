import { describe, expect, it } from "vitest";
import { bookStreamUrl, marketStreamUrls } from "../binance-live";
import { minEntryValue } from "../min-entry";

const sym = (step: string, notional: string) => ({ symbol: "X", filters: [{ filterType: "MARKET_LOT_SIZE", stepSize: step, minQty: step }, { filterType: "MIN_NOTIONAL", notional }] });

describe("valor mínimo de entrada", () => {
  it("continua aceito depois do arredondamento, mesmo com o preço andando 1,9%", () => {
    for (const [step, min, prices] of [["0.001", "100", [49_389, 49_999, 50_200, 99_000]], ["0.001", "20", [1_610, 3_300]], ["0.01", "5", [73.4, 187]]] as Array<[string, string, number[]]>) {
      for (const price of prices) {
        const v = minEntryValue(sym(step, min), price);
        for (const now of [price * 0.981, price, price * 1.019]) {
          const notional = Math.floor(v / now / Number(step) + 1e-9) * Number(step) * now;
          expect(notional, `${step} ${price} ${now}`).toBeGreaterThanOrEqual(Number(min));
        }
      }
    }
  });
  it("regra incompleta dá erro em vez de inventar valor", () => {
    expect(() => minEntryValue({ symbol: "X", filters: [] }, 100)).toThrow();
    expect(() => minEntryValue(sym("0.001", "100"), NaN)).toThrow();
  });
});

it("velas e negócios pela rota /market, livro pela /public", () => {
  for (const u of marketStreamUrls("BTCUSDT", "15m")) expect(u).toMatch(/^wss:\/\/fstream\.binance\.com\/market\/.*btcusdt@kline_15m/);
  expect(marketStreamUrls("BTCUSDT", "15m")[0]).toContain("@aggTrade");
  expect(bookStreamUrl("BTCUSDT")).toBe("wss://fstream.binance.com/public/ws/btcusdt@bookTicker");
});
