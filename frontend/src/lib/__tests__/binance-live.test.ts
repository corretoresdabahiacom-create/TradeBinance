import { describe, expect, it } from "vitest";
import { applyLiveCandle, klinesToCandles, parseKlineMessage } from "../binance-live";

const M = 900_000;
describe("dados ao vivo da Binance", () => {
  it("converte o REST de klines e marca a vela em formação", () => {
    const rows = [
      [0, "65000", "65100", "64900", "65050", "12.5", M - 1, "x"],
      [M, "65050", "65200", "65000", "65150", "3", 2 * M - 1, "x"],
      ["lixo"],
      [2 * M, "1", "0", "5", "1", "1", 3 * M - 1], // máxima < mínima: descartada
    ];
    const c = klinesToCandles(rows, M + 10);
    expect(c).toHaveLength(2);
    expect(c[0]).toEqual({ t: 0, o: 65000, h: 65100, l: 64900, c: 65050, v: 12.5, closed: true });
    expect(c[1].closed).toBe(false);
  });

  it("lê a mensagem do WebSocket de kline", () => {
    const msg = JSON.stringify({ e: "kline", k: { t: M, o: "1", h: "3", l: "0.5", c: "2", v: "10", x: false } });
    expect(parseKlineMessage(msg)).toEqual({ t: M, o: 1, h: 3, l: 0.5, c: 2, v: 10, closed: false });
    expect(parseKlineMessage("{}")).toBeNull();
    expect(parseKlineMessage("não é json")).toBeNull();
  });

  it("atualiza a vela atual, acrescenta a próxima e respeita o limite", () => {
    const base = [{ t: 0, o: 1, h: 1, l: 1, c: 1, v: 1, closed: true }, { t: M, o: 1, h: 2, l: 1, c: 2, v: 1, closed: false }];
    const upd = applyLiveCandle(base, { t: M, o: 1, h: 3, l: 1, c: 3, v: 2, closed: false }, 10);
    expect(upd).toHaveLength(2);
    expect(upd[1].c).toBe(3);
    const next = applyLiveCandle(upd, { t: 2 * M, o: 3, h: 3, l: 3, c: 3, v: 0, closed: false }, 2);
    expect(next.map((c) => c.t)).toEqual([M, 2 * M]);
    expect(next[0].closed).toBe(true);
  });
});

import { applyTrade, parseStreamMessage } from "../binance-live";

describe("negócios em tempo real (aggTrade)", () => {
  const M = 900_000;
  const base = [{ t: 0, o: 100, h: 101, l: 99, c: 100, v: 5, closed: true }, { t: M, o: 100, h: 102, l: 98, c: 101, v: 3, closed: false }];
  it("lê o formato combinado e o simples", () => {
    const comb = JSON.stringify({ stream: "btcusdt@aggTrade", data: { e: "aggTrade", E: 123, p: "101.5", q: "0.2", T: M + 10 } });
    expect(parseStreamMessage(comb)).toEqual({ kind: "trade", trade: { price: 101.5, qty: 0.2, time: M + 10 }, eventTime: 123 });
    const k = JSON.stringify({ e: "kline", E: 9, k: { t: M, o: "1", h: "2", l: "1", c: "2", v: "1", x: false } });
    expect(parseStreamMessage(k)?.kind).toBe("kline");
    expect(parseStreamMessage(JSON.stringify({ data: { e: "aggTrade", p: "x", q: "1", T: 1 } }))).toBeNull();
    expect(parseStreamMessage("lixo")).toBeNull();
  });
  it("move a vela atual a cada negócio e abre a próxima no horário certo", () => {
    const a = applyTrade(base, { price: 103, qty: 1, time: M + 5 }, M, 10);
    expect(a[1]).toMatchObject({ c: 103, h: 103, l: 98, v: 4 });
    const b = applyTrade(a, { price: 97, qty: 2, time: 2 * M + 1 }, M, 10);
    expect(b).toHaveLength(3);
    expect(b[1].closed).toBe(true);
    expect(b[2]).toMatchObject({ t: 2 * M, o: 97, h: 97, l: 97, c: 97, v: 2, closed: false });
    expect(applyTrade(b, { price: 1, qty: 1, time: 5 }, M, 10)).toBe(b); // atrasado: ignorado
    expect(applyTrade([], { price: 1, qty: 1, time: 5 }, M, 10)).toEqual([]);
  });
});

import { getLivePrice, setLivePrice } from "../live-price";

describe("livro (bookTicker) e preço do clique", () => {
  it("lê melhor compra/venda e recusa livro invertido", () => {
    const m = JSON.stringify({ stream: "btcusdt@bookTicker", data: { e: "bookTicker", E: 5, b: "65000.1", a: "65000.2", T: 4 } });
    expect(parseStreamMessage(m)).toEqual({ kind: "book", book: { bid: 65000.1, ask: 65000.2 }, eventTime: 5 });
    expect(parseStreamMessage(JSON.stringify({ e: "bookTicker", b: "2", a: "1" }))).toBeNull();
  });
  it("preço do clique só vale se for recente e do mesmo símbolo", () => {
    setLivePrice("BTCUSDT", 65000, 1_000);
    expect(getLivePrice("BTCUSDT", 5_000, 3_000)).toBe(65000);
    expect(getLivePrice("BTCUSDT", 5_000, 7_000)).toBeNull();
    expect(getLivePrice("ETHUSDT", 5_000, 3_000)).toBeNull();
  });
});
