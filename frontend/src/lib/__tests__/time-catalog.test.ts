import { describe, expect, it } from "vitest";
import { brtToMs, buildList, catalogSlots, parseList } from "../time-catalog";
import type { ChartCandle } from "../chart-overlays";

const M15 = 900_000;
const day = 86_400_000;
/** 20 dias: às 14:00 (Brasília) a vela sobe 0,5% em 15 dos 20 dias; às 14:15 cai 0,4% em 16; o resto é ruído pequeno. */
function data(): ChartCandle[] {
  const out: ChartCandle[] = [];
  const start = brtToMs(2026, 9, 1, 0, 0);
  for (let d = 0; d < 20; d++) {
    for (let k = 0; k < 96; k++) {
      const t = start + d * day + k * M15;
      const o = 60_000;
      let c = o * (1 + ((k * 7 + d) % 5 - 2) * 0.0001);
      if (k === 56) c = d < 15 ? o * 1.005 : o * 0.997; // 14:00
      if (k === 57) c = d < 16 ? o * 0.996 : o * 1.002; // 14:15
      out.push({ t, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 1, closed: true });
    }
  }
  return out;
}

describe("catalogador por horário (velas reais)", () => {
  it("aprova só horários com acerto e resultado médio líquidos positivos", () => {
    const s = catalogSlots(data(), { minWinPct: 70, minSamples: 15, costPct: 0.14 });
    const at = (slot: string) => s.find((x) => x.slot === slot)!;
    expect(at("14:00")).toMatchObject({ n: 20, direction: "LONG", winPct: 75 });
    expect(at("14:15")).toMatchObject({ direction: "SHORT", winPct: 80 });
    expect(at("10:00").direction).toBeNull(); // ruído menor que o custo
  });

  it("lista do período e leitura de vários formatos de lista", () => {
    const s = catalogSlots(data(), { minWinPct: 70, minSamples: 15, costPct: 0.14 });
    const list = buildList(s, { date: "2026-10-08", from: "13:00", to: "15:00", interval: "15m", symbol: "BTCUSDT" });
    expect(list).toEqual(["08/10/2026 14:00;BTCUSDT;M15;COMPRA;75% (n=20)", "08/10/2026 14:15;BTCUSDT;M15;VENDA;80% (n=20)"]);
    const now = brtToMs(2026, 10, 7, 12, 0);
    const p = parseList([...list, "M15;BTCUSDT;16:30;PUT", "17:00 CALL H1", "15:07 COMPRA", "sem nada", "08:00 VENDA"].join("\n"), { interval: "15m", symbol: "BTCUSDT" }, now);
    expect(p.ops.map((o) => [o.direction, o.interval])).toEqual([
      ["SHORT", "15m"], // 16:30 de hoje
      ["LONG", "1h"], // 17:00 de hoje
      ["SHORT", "15m"], // 08:00 → amanhã
      ["LONG", "15m"],
      ["SHORT", "15m"],
    ]);
    expect(p.ops[0].executeAt).toBe(brtToMs(2026, 10, 7, 16, 30));
    expect(p.ops[2].executeAt).toBe(brtToMs(2026, 10, 8, 8, 0));
    expect(p.errors.map((e) => e.error)).toEqual([expect.stringMatching(/fora do início/), "sem horário (HH:MM)"]);
  });
});

describe("tempo de 5 minutos", () => {
  it("lista colada aceita M5 e exige minuto múltiplo de 5", async () => {
    const { parseList } = await import("../time-catalog");
    const now = Date.UTC(2026, 9, 8, 12, 0); // 09:00 em Brasília
    const r = parseList("M5;BTCUSDT;10:35;CALL\n10:37 PUT M5\n11:00 COMPRA", { interval: "5m", symbol: "BTCUSDT" }, now);
    expect(r.ops.map((o) => o.interval)).toEqual(["5m", "5m"]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0].error).toMatch(/múltiplos de 5/);
  });
});
