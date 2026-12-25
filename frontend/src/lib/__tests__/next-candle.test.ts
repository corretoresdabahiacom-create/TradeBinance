import { describe, expect, it } from "vitest";
import type { BotEvent } from "../../hooks/useBotEvents";
import { lateProblem, nextCandleCalls } from "../next-candle";

const M = 60_000;
const OPEN = 1_800_000_000_000 - (1_800_000_000_000 % (15 * M)); // vela nova abriu aqui
const sig = (over = {}) => ({ interval: "15m", direction: "LONG", entryReference: 100, stopLoss: 98, takeProfit: 104, candleCloseTime: OPEN - 1, ...over });
const ev = (type: string, data: object, over: Partial<BotEvent> = {}): BotEvent => ({ ts: OPEN + 1_000, mode: "paper", symbol: "ETHUSDT", type, severity: "info", message: "", data: data as Record<string, unknown>, ...over });
const states = (events: BotEvent[], now = OPEN + 20_000) => nextCandleCalls(events, now).calls.map((c) => `${c.state} ${c.symbol} ${c.direction}`);
const read = (approved: boolean | null, s = sig()) => ev("ai_read", { robot: true, approved, entry: s, opinions: [{ ai: "Gemini" }, { ai: "Claude" }] });

describe("sinal da próxima vela", () => {
  it("com IA: espera enquanto estudam; só vira COMPRAR se aprovarem; recusa ou falha some", () => {
    const pending = ev("signal", { signal: sig(), eligible: true, aiPending: true });
    expect(states([pending])).toEqual(["study ETHUSDT LONG"]);
    expect(states([pending], OPEN + 3 * M)).toEqual([]); // a IA não respondeu
    expect(states([read(true), pending])).toEqual(["enter ETHUSDT LONG"]);
    expect(nextCandleCalls([read(true)], OPEN + 1).calls[0].by).toBe("Aprovado por Gemini e Claude");
    for (const no of [false, null]) expect(states([read(no), pending])).toEqual([]);
  });

  it("sem IA vale a regra autorizada; a não autorizada nunca aparece", () => {
    expect(states([ev("signal", { signal: sig(), eligible: true, aiPending: false })])).toEqual(["enter ETHUSDT LONG"]);
    expect(states([ev("signal", { signal: sig(), eligible: false })])).toEqual([]);
  });

  it("vale só durante a vela seguinte", () => {
    expect(states([read(true)], OPEN + 15 * M - 1)).toHaveLength(1);
    expect(states([read(true)], OPEN + 15 * M)).toEqual([]);
  });

  it("prepare-se: some quando a conferência seguinte não repete e quando a vela fecha", () => {
    const pre = (k: number) => ev("pre_signal", { ...sig(), candleOpenTime: OPEN, checkpointMin: k }, { ts: OPEN + k * M });
    expect(states([pre(5)], OPEN + 6 * M)).toEqual(["prepare ETHUSDT LONG"]);
    expect(states([pre(5)], OPEN + 11 * M)).toEqual([]);
    expect(states([pre(10), pre(5)], OPEN + 14 * M)).toEqual(["prepare ETHUSDT LONG"]);
    expect(states([pre(10)], OPEN + 15 * M)).toEqual([]);
  });

  it("compra e venda ao mesmo tempo na mesma moeda: nenhuma das duas", () => {
    const r = nextCandleCalls([read(true), read(true, sig({ direction: "SHORT", interval: "1h" }))], OPEN + 1_000);
    expect(r).toEqual({ calls: [], conflicts: ["ETHUSDT"] });
  });

  it("preço que fugiu bloqueia a entrada, para os dois lados", () => {
    const [buy] = nextCandleCalls([read(true)], OPEN).calls;
    const [sell] = nextCandleCalls([read(true, sig({ direction: "SHORT", stopLoss: 102, takeProfit: 96 }))], OPEN).calls;
    expect([100.5, 99.2].map((p) => lateProblem(buy, p))).toEqual([null, null]);
    expect(lateProblem(buy, 100.7)).toContain("a favor");
    expect(lateProblem(buy, 98.9)).toContain("contra");
    expect(lateProblem(sell, 99.3)).toContain("a favor");
    expect(lateProblem(sell, 101.1)).toContain("contra");
  });
});
