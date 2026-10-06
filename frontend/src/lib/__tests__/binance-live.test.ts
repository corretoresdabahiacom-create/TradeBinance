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
