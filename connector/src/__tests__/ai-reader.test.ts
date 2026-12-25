import { describe, expect, it } from "vitest";
import { loadClaude, loadProviders, type AiProvider } from "../ai/providers";
import { scanMarket } from "../ai/market-scan";
import { AiDesk, describe as resumo, parseVerdict } from "../ai/desk";
import { AiWatcher, parseAiWatch } from "../ai/watcher";
import type { FuturesClient } from "../exchange/futures-client";
import { srCandle } from "../signals/strategies";
import { priceLevels, reversalAt } from "../signals/support-resistance";
import type { Candle } from "../signals/types";

const M15 = 900_000;
const END = 1_800_000_000_000 - (1_800_000_000_000 % M15); // última vela fecha aqui

/** Alta em ondas com suporte em ~100 e, na última vela, um martelo tocando esse suporte. */
function series(n = 300, ms = M15): Candle[] {
  const closes = Array.from({ length: n - 1 }, (_, i) => {
    const left = n - 1 - i;
    if (left > 35) return 95 + 5 * (i / n) + 0.8 * Math.sin(i / 3);
    if (left > 1) return 101.5 + 1.5 * Math.cos(((45 - left) / 14.6) * 2 * Math.PI + Math.PI);
    return 100.4;
  });
  const start = END - n * ms;
  const cs = closes.map((c, i) => {
    const o = i ? closes[i - 1] : c;
    return { openTime: start + i * ms, open: o, high: Math.max(o, c) + 0.2, low: Math.min(o, c) - 0.2, close: c, volume: 1000, closeTime: start + (i + 1) * ms - 1 };
  });
  cs.push({ openTime: END - ms, open: 100.4, high: 100.62, low: 99.6, close: 100.6, volume: 3000, closeTime: END - 1 });
  return cs;
}

const bar = (o: number, h: number, l: number, c: number, i = 0): Candle => ({ openTime: i, open: o, high: h, low: l, close: c, volume: 1, closeTime: i + 1 });

function market(over: Record<string, unknown> = {}) {
  let now = END + 5_000;
  let mark = 100.6;
  const client = {
    serverNow: () => now,
    exchangeInfo: async () => ({
      symbols: [
        { symbol: "AAAUSDT", status: "TRADING", quoteAsset: "USDT", contractType: "PERPETUAL" },
        { symbol: "XAUUSDT", status: "TRADING", quoteAsset: "USDT", contractType: "TRADIFI_PERPETUAL" },
        { symbol: "FINAUSDT", status: "TRADING", quoteAsset: "USDT", contractType: "PERPETUAL" },
        { symbol: "OFFUSDT", status: "SETTLING", quoteAsset: "USDT", contractType: "PERPETUAL" },
      ],
    }),
    tickers24h: async () => [
      { symbol: "AAAUSDT", quoteVolume: 9e8, changePct: 1 },
      { symbol: "XAUUSDT", quoteVolume: 9e7, changePct: 0.2 },
      { symbol: "FINAUSDT", quoteVolume: 1e5, changePct: 80 },
      { symbol: "OFFUSDT", quoteVolume: 9e9, changePct: 0 },
    ],
    // XAU com o mercado fechado: a última vela é de um dia atrás.
    klines: async (symbol: string) => (symbol === "XAUUSDT" ? series().map((c) => ({ ...c, openTime: c.openTime - 86_400_000, closeTime: c.closeTime - 86_400_000 })) : series()),
    premiumIndex: async () => ({ markPrice: mark, lastFundingRate: 0.0001 }),
    ...over,
  };
  return { client: client as unknown as FuturesClient, setNow: (t: number) => (now = t), setMark: (p: number) => (mark = p) };
}

const ai = (name: AiProvider["name"], decisao: string | Error, asked: string[] = []): AiProvider => ({
  name,
  model: "teste",
  ask: async (_s, user) => {
    asked.push(user);
    if (user.includes("Escolha os pares")) return { resumo: "ok", escolhas: [{ symbol: "AAAUSDT", motivo: "tendência" }, { symbol: "INVENTADOUSDT", motivo: "x" }] };
    if (decisao instanceof Error) throw decisao;
    return { decisao, certeza: "ALTA", motivo: "porque sim" };
  },
});

type Ev = { symbol: string; type: string; message: string; data?: Record<string, any> };
async function run(providers: AiProvider[], m = market(), max?: number) {
  const evs: Ev[] = [];
  const w = new AiWatcher(m.client, new AiDesk(providers, max));
  const emit = (symbol: string, type: string, _s: string, message: string, data?: Record<string, unknown>) => evs.push({ symbol, type, message, data });
  await w.tick({ interval: "15m", scanAt: 1 }, emit);
  return { w, evs, emit, of: (t: string) => evs.filter((e) => e.type === t) };
}

describe("suporte, resistência e vela no lugar certo", () => {
  it("nível exige 2 toques e topo confirmado por 3 velas seguintes", () => {
    const cs = series();
    const levels = priceLevels(cs.slice(0, -1), 0.6);
    expect(levels.length).toBeGreaterThan(0);
    expect(levels.every((l) => l.touches >= 2)).toBe(true);
    const spike = [...Array(8)].map((_, i) => bar(10, 11, 9, 10, i));
    spike[7] = bar(10, 20, 9, 10, 7); // topo ainda não confirmado
    expect(priceLevels(spike, 1).some((l) => l.price > 15)).toBe(false);
  });

  it("a mesma vela muda de nome e de sentido conforme o lugar", () => {
    const hammer = [bar(103, 103.2, 101.8, 102), bar(102, 102.2, 100.8, 101), bar(100.4, 100.62, 99.6, 100.6)];
    expect(reversalAt("support", hammer, 1)).toBe("Martelo");
    expect(reversalAt("resistance", hammer, 1)).toBe("Enforcado");
    const star = [bar(103, 103.2, 101.8, 102), bar(102, 102.2, 100.2, 101), bar(100.6, 101.4, 100.38, 100.4)];
    expect(reversalAt("resistance", star, 1)).toBe("Estrela cadente");
    expect(reversalAt("support", star, 1)).toBe("Martelo invertido");
  });

  it("martelo no suporte a favor da tendência vira compra com stop abaixo do nível; não olha o futuro", () => {
    const cs = series();
    const s = srCandle.detect(cs.slice(-200), { symbol: "AAAUSDT", interval: "15m" })!;
    expect(s).toMatchObject({ direction: "LONG", strategyId: "sr_candle", rewardRisk: 2 });
    expect(s.stopLoss).toBeLessThan(99.6);
    expect(srCandle.detect(cs.slice(-201, -1), { symbol: "AAAUSDT", interval: "15m" })).toBeNull();
  });
});

describe("leitura do mercado", () => {
  it("fica só com pares ativos, líquidos e com mercado aberto", async () => {
    expect((await scanMarket(market().client, "15m")).map((r) => r.symbol)).toEqual(["AAAUSDT"]);
  });

  it("descarta par que a IA inventou", async () => {
    const { of } = await run([ai("Claude", "AGUARDAR")]);
    expect(of("ai_scan")[0].data!.pairs.map((p: { symbol: string }) => p.symbol)).toEqual(["AAAUSDT"]);
  });
});

describe("sinal só com as IAs de acordo", () => {
  it("as duas concordam: sinal com o preço de agora, nunca aprovado para operar", async () => {
    const m = market();
    m.setMark(100.7);
    const { of } = await run([ai("Claude", "COMPRA"), ai("ChatGPT", "COMPRA")], m);
    expect(of("signal")).toHaveLength(1);
    expect(of("signal")[0].data).toMatchObject({ ai: true, eligible: false, signal: { direction: "LONG", entryReference: 100.7, strategyName: "IA confirmou" } });
  });

  it("uma discorda ou manda aguardar: não há sinal, mas a recusa fica gravada para medir", async () => {
    for (const other of ["AGUARDAR", "VENDA"]) {
      const { of } = await run([ai("Claude", "COMPRA"), ai("ChatGPT", other)]);
      expect(of("signal")).toHaveLength(0);
      expect(of("ai_read")[0].data!.signal.strategyName).toBe("IA recusou");
    }
  });

  it("sem IA, ou com as duas fora do ar, nunca sai sinal", async () => {
    for (const p of [[], [ai("Claude", new Error("HTTP 401"))]]) {
      const { of } = await run(p);
      expect(of("signal")).toHaveLength(0);
      expect(of("ai_read")[0].data!.signal).toBeUndefined();
    }
  });

  it("o preço fugiu enquanto as IAs pensavam: descarta", async () => {
    const m = market();
    m.setMark(102.4);
    const { of } = await run([ai("Claude", "COMPRA")], m);
    expect(of("signal")).toHaveLength(0);
    expect(of("ai_read")[0].message).toContain("o preço andou");
  });

  it("lê cada vela uma vez, respeita o teto diário e para quando desligado", async () => {
    const asked: string[] = [];
    const m = market();
    const { w, emit, of } = await run([ai("Claude", "COMPRA", asked)], m, 1);
    expect(asked).toHaveLength(1); // a leitura do mercado gastou o teto
    expect(of("signal")).toHaveLength(0);
    await w.tick({ interval: "15m", scanAt: 1 }, emit);
    expect(of("ai_candle")).toHaveLength(1);
    m.setNow(END + M15 + 5_000);
    await w.tick(null, emit);
    expect(of("ai_candle")).toHaveLength(1);
  });

  it("falha em um par ou na Binance vira aviso, não derruba", async () => {
    const { of } = await run([ai("Claude", "COMPRA")], market({ tickers24h: async () => Promise.reject(new Error("HTTP 418")) }));
    expect(of("error")[0].message).toContain("HTTP 418");
  });
});

describe("conversa com Claude e ChatGPT", () => {
  it("cada chave só vai para o seu servidor; resposta é lida no formato de cada um", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const body = url.includes("anthropic")
        ? { usage: { input_tokens: 5_000, output_tokens: 1_000 }, content: [{ type: "thinking", thinking: "" }, { type: "text", text: '{"decisao":"COMPRA","motivo":"a"}' }] }
        : { output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: '{"decisao":"AGUARDAR","motivo":"b"}' }] }] };
      return new Response(JSON.stringify(body));
    }) as unknown as typeof fetch;
    const env = { ANTHROPIC_API_KEY: "ka", OPENAI_API_KEY: "ko" };
    const paid = await loadClaude(env, f)!.ask("s", "u", {});
    expect(parseVerdict("Claude", paid.value()).decision).toBe("COMPRA");
    expect(paid.usd).toBeCloseTo(0.02, 6); // 5.000 × US$ 2/M + 1.000 × US$ 10/M
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ model: "claude-sonnet-5-6", max_tokens: 4000, output_config: { effort: "low" } });
    const ps = loadProviders(env, f);
    expect(ps.map((p) => p.name)).toEqual(["ChatGPT"]); // a Claude nunca entra na análise de todo sinal
    expect(parseVerdict("ChatGPT", await ps[0].ask("s", "u", {})).decision).toBe("AGUARDAR");
    expect(JSON.stringify(calls[0])).not.toContain("ko");
    expect(JSON.stringify(calls[1])).not.toContain("ka");
    expect(calls.every((c) => c.init.redirect === "error")).toBe(true);
    expect(loadProviders({}, f)).toEqual([]);
  });

  it("Gemini (chave gratuita) usa o próprio servidor e o formato dele", async () => {
    let call: { url: string; init: RequestInit } | null = null;
    const f = (async (url: string, init: RequestInit) => {
      call = { url, init };
      return new Response(JSON.stringify({ status: "completed", steps: [{ type: "thought" }, { type: "model_output", content: [{ type: "text", text: '{"decisao":"VENDA","motivo":"c"}' }] }] }));
    }) as unknown as typeof fetch;
    const [g] = loadProviders({ GEMINI_API_KEY: "kg" }, f);
    expect(parseVerdict(g.name, await g.ask("sis", "usu", { type: "object" })).decision).toBe("VENDA");
    expect(call!.url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect((call!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("kg");
    expect(JSON.parse(String(call!.init.body))).toMatchObject({ model: "gemini-3.8-flash", response_format: { mime_type: "application/json", schema: { type: "object" } } });
  });

  it("o resumo enviado tem velas, tipo de vela, suporte/resistência e indicadores", () => {
    const r = resumo(series()) as Record<string, any>;
    expect(r.suportes_resistencias.length).toBeGreaterThan(0);
    expect(r.formas_possiveis_da_vela.ultima).toContain("Martelo");
    expect(r.velas_da_mais_antiga_para_a_mais_nova).toHaveLength(40);
    expect(r.volume_da_ultima_vela_vs_media_20).toBe(3);
    for (const k of ["ema20", "ema50", "rsi14", "atr14"]) expect(Number.isFinite(r[k])).toBe(true);
  });

  it("erro explica o motivo; resposta fora do formato é recusada", async () => {
    const f = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    await expect(loadProviders({ OPENAI_API_KEY: "k" }, f)[0].ask("s", "u", {})).rejects.toThrow("chave inválida");
    expect(() => parseVerdict("Claude", { decisao: "TALVEZ" })).toThrow();
    expect(parseAiWatch({ enabled: true, interval: "4h" })).toBeNull();
    expect(parseAiWatch({ enabled: true, interval: "1h", scanAt: 5 })).toEqual({ interval: "1h", scanAt: 5 });
  });
});
