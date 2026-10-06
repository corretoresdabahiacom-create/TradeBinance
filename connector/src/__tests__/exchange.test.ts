import { describe, expect, it } from "vitest";
import { ceilToStep, compareDecimal, floorToStep, multiplyDecimal } from "../exchange/decimal";
import { fitMarketQuantity, fitTriggerPrice, parseSymbolRules, type SymbolRules } from "../exchange/filters";
import { buildQuery, signQuery, FuturesClient, BinanceApiError } from "../exchange/futures-client";

describe("decimal — arredondamento exato ao passo (sem erro de float)", () => {
  it("arredonda para baixo ao stepSize", () => {
    expect(floorToStep(0.123456, "0.001")).toBe("0.123");
    expect(floorToStep("1.9999", "0.01")).toBe("1.99");
    expect(floorToStep(5, "0.001")).toBe("5");
  });

  it("não sofre o clássico 0.1*3 = 0.30000000000000004", () => {
    expect(floorToStep(0.1 * 3, "0.1")).toBe("0.3");
  });

  it("arredonda para cima ao passo", () => {
    expect(ceilToStep(0.1231, "0.001")).toBe("0.124");
    expect(ceilToStep("2.000", "0.5")).toBe("2");
  });

  it("funciona com tickSize de preço (BTC 0.10, PEPE 0.0000001)", () => {
    expect(floorToStep(65432.987, "0.10")).toBe("65432.9");
    expect(floorToStep(0.00001234567, "0.0000001")).toBe("0.0000123");
  });

  it("acerta valores grandes que expõem erro binário (bug achado na revisão independente)", () => {
    expect(floorToStep(64000.7, "0.1")).toBe("64000.7");
    expect(floorToStep(8192.372, "0.001")).toBe("8192.372");
    expect(ceilToStep(64000.7, "0.1")).toBe("64000.7");
  });

  it("aceita notação científica sem perder precisão", () => {
    expect(floorToStep(1.5e-7, "0.0000001")).toBe("0.0000001");
    expect(floorToStep("2e3", "1")).toBe("2000");
    expect(floorToStep("1e-7", "0.0000001")).toBe("0.0000001");
  });

  it("propriedade: valor já alinhado ao passo nunca muda (200 mil amostras)", () => {
    let wrong = 0;
    for (let k = 0; k < 200_000; k++) {
      const ticks = (k * 7919) % 10_000_000; // até 1.000.000,0 em passos de 0,1
      const v = Number((ticks / 10).toFixed(1));
      if (floorToStep(v, "0.1") !== String(v)) wrong++;
      if (ceilToStep(v, "0.1") !== String(v)) wrong++;
    }
    expect(wrong).toBe(0);
  });

  it("recusa passo não positivo", () => {
    expect(() => floorToStep(1, "0")).toThrow();
  });

  it("compara e multiplica exatamente", () => {
    expect(compareDecimal("0.10", "0.1")).toBe(0);
    expect(compareDecimal("0.002", "0.01")).toBe(-1);
    expect(multiplyDecimal("0.003", "65432.9")).toBe("196.2987");
  });
});

const exchangeInfo = {
  symbols: [
    {
      symbol: "BTCUSDT",
      status: "TRADING",
      contractType: "PERPETUAL",
      quoteAsset: "USDT",
      filters: [
        { filterType: "PRICE_FILTER", tickSize: "0.10", minPrice: "261.10", maxPrice: "809484" },
        { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" },
        { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "120" },
        { filterType: "MIN_NOTIONAL", notional: "100" },
      ],
    },
  ],
};

describe("filters — leitura do exchangeInfo de Futuros", () => {
  it("usa MARKET_LOT_SIZE para ordem a mercado e a chave `notional` de Futuros", () => {
    const rules = parseSymbolRules(exchangeInfo as never, "BTCUSDT");
    expect(rules.tickSize).toBe("0.10");
    expect(rules.marketMaxQty).toBe("120");
    expect(rules.minNotional).toBe("100");
  });

  it("lança erro para símbolo inexistente (nunca inventa regra)", () => {
    expect(() => parseSymbolRules(exchangeInfo as never, "XYZUSDT")).toThrow();
  });
});

describe("filters — ajuste de quantidade", () => {
  const rules: SymbolRules = parseSymbolRules(exchangeInfo as never, "BTCUSDT");

  it("arredonda para baixo e aprova acima do nocional mínimo", () => {
    const r = fitMarketQuantity(rules, 0.0037, 65000);
    expect(r).toEqual({ ok: true, quantity: "0.003", notional: "195" });
  });

  it("recusa abaixo do nocional mínimo da Binance (100 USDT em BTC)", () => {
    const r = fitMarketQuantity(rules, 0.0012, 65000); // 0.001 * 65000 = 65 < 100
    expect(r.ok).toBe(false);
  });

  it("recusa abaixo da quantidade mínima", () => {
    expect(fitMarketQuantity(rules, 0.0004, 65000).ok).toBe(false);
  });

  it("limita ao maxQty de ordem a mercado", () => {
    const r = fitMarketQuantity(rules, 500, 65000);
    expect(r.ok && r.quantity).toBe("120");
  });
});

describe("filters — preço de disparo conservador", () => {
  const rules = parseSymbolRules(exchangeInfo as never, "BTCUSDT");
  it("stop de LONG arredonda para cima (mais perto da entrada)", () => {
    expect(fitTriggerPrice(rules, 64000.03, "stop", "LONG")).toBe("64000.1");
  });
  it("stop de SHORT arredonda para baixo", () => {
    expect(fitTriggerPrice(rules, 66000.07, "stop", "SHORT")).toBe("66000");
  });
  it("alvo de LONG arredonda para baixo (não promete mais que o sinal)", () => {
    expect(fitTriggerPrice(rules, 67000.09, "target", "LONG")).toBe("67000");
  });
});

describe("futures-client — assinatura", () => {
  it("reproduz o vetor de exemplo da documentação oficial da Binance (HMAC-SHA256)", () => {
    const query =
      "symbol=LTCBTC&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1&recvWindow=5000&timestamp=1499827319559";
    const secret = "NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0j";
    expect(signQuery(query, secret)).toBe("c8db56825ae71d6d79447849e617115f4a920fa2acdcab2b053c4b2838bd6b71");
  });

  it("monta a query omitindo campos undefined", () => {
    expect(buildQuery({ a: 1, b: undefined, c: "x" })).toBe("a=1&c=x");
  });

  it("envia ordem de proteção ao endpoint /fapi/v1/algoOrder com closePosition e MARK_PRICE", async () => {
    const calls: string[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method} ${url}`);
      return new Response(JSON.stringify({ algoId: 7 }), { status: 200 });
    }) as unknown as typeof fetch;
    const client = new FuturesClient({ baseUrl: "https://x", apiKey: "k", apiSecret: "s", fetchImpl: fakeFetch });

    await client.newProtectiveOrder({
      symbol: "BTCUSDT",
      side: "SELL",
      type: "STOP_MARKET",
      triggerPrice: "64000.1",
      clientAlgoId: "tb-1-sl",
    });

    const [call] = calls;
    expect(call.startsWith("POST https://x/fapi/v1/algoOrder?")).toBe(true);
    expect(call).toContain("algoType=CONDITIONAL");
    expect(call).toContain("closePosition=true");
    expect(call).toContain("workingType=MARK_PRICE");
    expect(call).toContain("priceProtect=true");
    expect(call).toContain("triggerPrice=64000.1");
    expect(call).toMatch(/&signature=[0-9a-f]{64}$/);
  });

  it("converte erro da Binance em BinanceApiError com código e explica o HTTP 451", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ code: 0, msg: "Service unavailable from a restricted location" }), {
        status: 451,
      })) as unknown as typeof fetch;
    const client = new FuturesClient({ baseUrl: "https://x", fetchImpl: fakeFetch });
    await expect(client.premiumIndex("BTCUSDT")).rejects.toBeInstanceOf(BinanceApiError);
    await expect(client.premiumIndex("BTCUSDT")).rejects.toThrow(/Amsterdã/);
  });

  it("recusa chamada autenticada sem credenciais", async () => {
    const client = new FuturesClient({ baseUrl: "https://x" });
    await expect(client.availableBalance("USDT")).rejects.toThrow(/Credenciais/);
  });

  it("após HTTP 429 pausa TODAS as chamadas pelo Retry-After (evita o banimento 418)", async () => {
    let n = 0;
    const fakeFetch = (async () => {
      n++;
      return new Response(JSON.stringify({ code: -1003, msg: "Too many requests" }), {
        status: 429,
        headers: { "Retry-After": "30" },
      });
    }) as unknown as typeof fetch;
    const client = new FuturesClient({ baseUrl: "https://x", fetchImpl: fakeFetch });
    await expect(client.premiumIndex("BTCUSDT")).rejects.toMatchObject({ httpStatus: 429, retryAfterSec: 30 });
    await expect(client.premiumIndex("BTCUSDT")).rejects.toThrow(/pausado/);
    expect(n).toBe(1); // a segunda nem saiu para a rede
  });

  it("erro -1021 (relógio): ressincroniza e repete UMA vez", async () => {
    const paths: string[] = [];
    let first = true;
    const fakeFetch = (async (url: string) => {
      const u = new URL(url);
      paths.push(u.pathname);
      if (u.pathname === "/fapi/v1/time") return new Response(JSON.stringify({ serverTime: Date.now() + 3000 }));
      if (first) {
        first = false;
        return new Response(JSON.stringify({ code: -1021, msg: "Timestamp outside recvWindow" }), { status: 400 });
      }
      return new Response(JSON.stringify([{ asset: "USDT", availableBalance: "123.4" }]));
    }) as unknown as typeof fetch;
    const client = new FuturesClient({ baseUrl: "https://x", apiKey: "k", apiSecret: "s", fetchImpl: fakeFetch });
    expect(await client.availableBalance("USDT")).toBe(123.4);
    expect(paths).toEqual(["/fapi/v3/balance", "/fapi/v1/time", "/fapi/v3/balance"]);
  });

  it("positionAmount devolve a quantidade original em texto (sem passar por float)", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify([{ symbol: "BTCUSDT", positionAmt: "-0.123", entryPrice: "65000.1" }]))) as unknown as typeof fetch;
    const client = new FuturesClient({ baseUrl: "https://x", apiKey: "k", apiSecret: "s", fetchImpl: fakeFetch });
    expect(await client.positionAmount("BTCUSDT")).toEqual({ amount: -0.123, amountText: "-0.123", entryPrice: 65000.1 });
  });

  it("anexa explicação em português aos códigos conhecidos (ex.: -4120 da migração para Algo Orders)", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ code: -4120, msg: "Order type not supported for this endpoint." }), { status: 400 })) as unknown as typeof fetch;
    const client = new FuturesClient({ baseUrl: "https://x", apiKey: "k", apiSecret: "s", fetchImpl: fakeFetch });
    await expect(client.availableBalance("USDT")).rejects.toThrow(/algoOrder/);
  });
});
