import { describe, expect, it } from "vitest";
import { LIVE_CONFIRM_PHRASE, loadBotConfig, redactConfig } from "../bot/config";
import { canOpenPosition, createRiskState, registerClose, registerOpen, rollDayIfNeeded, type RiskLimits } from "../bot/risk";
import { planOrder } from "../bot/sizing";
import type { SymbolRules } from "../exchange/filters";

describe("config — travas de segurança", () => {
  it("padrão é paper trading, 0,5% de risco, 3x de alavancagem máxima", () => {
    const cfg = loadBotConfig({});
    expect(cfg.mode).toBe("paper");
    expect(cfg.riskPerTradePct).toBe(0.5);
    expect(cfg.maxLeverage).toBe(3);
    expect(cfg.requireEligibility).toBe(true);
  });

  it("recusa modo live sem a frase de confirmação", () => {
    expect(() => loadBotConfig({ TRADING_MODE: "live", BINANCE_API_KEY: "k", BINANCE_API_SECRET: "s" })).toThrow(
      /LIVE_TRADING_CONFIRM/
    );
  });

  it("aceita live com chave e confirmação exata", () => {
    const cfg = loadBotConfig({
      TRADING_MODE: "live",
      BINANCE_API_KEY: "k",
      BINANCE_API_SECRET: "s",
      LIVE_TRADING_CONFIRM: LIVE_CONFIRM_PHRASE,
    });
    expect(cfg.mode).toBe("live");
  });

  it("recusa testnet/live sem chave de API", () => {
    expect(() => loadBotConfig({ TRADING_MODE: "testnet" })).toThrow(/BINANCE_API_KEY/);
  });

  it("recusa modo desconhecido em vez de cair num padrão", () => {
    expect(() => loadBotConfig({ TRADING_MODE: "real" })).toThrow(/inválido/);
  });

  it("recusa risco por operação acima de 2% e alavancagem acima de 10x", () => {
    expect(() => loadBotConfig({ RISK_PER_TRADE_PCT: "5" })).toThrow();
    expect(() => loadBotConfig({ MAX_LEVERAGE: "20" })).toThrow();
    expect(() => loadBotConfig({ MAX_LEVERAGE: "2.5" })).toThrow();
  });

  it("só permite desligar a exigência de backtest em paper", () => {
    expect(loadBotConfig({ REQUIRE_ELIGIBILITY: "false" }).requireEligibility).toBe(false);
    expect(() =>
      loadBotConfig({ TRADING_MODE: "testnet", BINANCE_API_KEY: "k", BINANCE_API_SECRET: "s", REQUIRE_ELIGIBILITY: "false" })
    ).toThrow();
  });

  it("recusa estratégia, símbolo e intervalo desconhecidos", () => {
    expect(() => loadBotConfig({ BOT_STRATEGIES: "ema_magica" })).toThrow();
    expect(() => loadBotConfig({ BOT_SYMBOLS: "btc/usdt" })).toThrow();
    expect(() => loadBotConfig({ BOT_INTERVALS: "7m" })).toThrow();
  });

  it("nunca expõe as chaves na versão para log", () => {
    const red = redactConfig(loadBotConfig({ BINANCE_API_KEY: "SEGREDO1", BINANCE_API_SECRET: "SEGREDO2" }));
    expect(JSON.stringify(red)).not.toContain("SEGREDO");
    expect(red.hasApiKey).toBe(true);
  });
});

describe("risco — travas de entrada", () => {
  const limits: RiskLimits = {
    maxDailyLossPct: 2,
    maxOpenPositions: 1,
    maxTradesPerDay: 3,
    cooldownAfterLossMs: 3_600_000,
    killSwitch: false,
  };
  const t0 = Date.UTC(2026, 9, 5, 12);

  it("permite a primeira entrada", () => {
    expect(canOpenPosition(createRiskState(1000, t0), limits, "BTCUSDT", t0).ok).toBe(true);
  });

  it("bloqueia com kill switch", () => {
    expect(canOpenPosition(createRiskState(1000, t0), { ...limits, killSwitch: true }, "BTCUSDT", t0).ok).toBe(false);
  });

  it("bloqueia ao atingir a perda diária e libera no dia seguinte (UTC)", () => {
    const s = createRiskState(1000, t0);
    registerOpen(s, "BTCUSDT");
    registerClose(s, "BTCUSDT", -20, t0); // 2% de 1000
    const later = t0 + 2 * 3_600_000; // passou o cooldown
    expect(canOpenPosition(s, limits, "BTCUSDT", later)).toMatchObject({ ok: false });
    const nextDay = Date.UTC(2026, 9, 6, 1);
    rollDayIfNeeded(s, nextDay, 980);
    expect(canOpenPosition(s, limits, "BTCUSDT", nextDay).ok).toBe(true);
  });

  it("aplica pausa após perda", () => {
    const s = createRiskState(1000, t0);
    registerOpen(s, "BTCUSDT");
    registerClose(s, "BTCUSDT", -1, t0);
    const r = canOpenPosition(s, limits, "BTCUSDT", t0 + 10 * 60_000);
    expect(r.ok).toBe(false);
  });

  it("limita posições simultâneas e operações por dia", () => {
    const s = createRiskState(1000, t0);
    registerOpen(s, "BTCUSDT");
    expect(canOpenPosition(s, limits, "ETHUSDT", t0).ok).toBe(false);
    registerClose(s, "BTCUSDT", 5, t0);
    registerOpen(s, "BTCUSDT");
    registerClose(s, "BTCUSDT", 5, t0);
    registerOpen(s, "BTCUSDT");
    registerClose(s, "BTCUSDT", 5, t0);
    expect(canOpenPosition(s, limits, "BTCUSDT", t0).ok).toBe(false); // 3 por dia
  });

  it("bloqueia símbolo com posição que o bot não abriu", () => {
    const s = createRiskState(1000, t0);
    s.blockedSymbols.set("BTCUSDT", "posição manual existente");
    expect(canOpenPosition(s, limits, "BTCUSDT", t0).ok).toBe(false);
  });
});

describe("dimensionamento por risco fixo", () => {
  const rules: SymbolRules = {
    symbol: "BTCUSDT",
    status: "TRADING",
    contractType: "PERPETUAL",
    quoteAsset: "USDT",
    tickSize: "0.10",
    marketStepSize: "0.001",
    marketMinQty: "0.001",
    marketMaxQty: "120",
    minNotional: "100",
  };

  it("calcula quantidade para perder ~0,5% do saldo no stop (verificado à mão)", () => {
    // saldo 10000, risco 0,5% = 50 USDT; stop a 1000 de distância + custos
    // reservados (0,19% × 65000 = 123,5 por BTC) → 50 / 1123,5 = 0,0445 → 0,044 BTC
    const r = planOrder({
      direction: "LONG",
      entryPrice: 65000,
      stopLoss: 64000,
      takeProfit: 67000,
      balance: 10000,
      rules,
      riskPerTradePct: 0.5,
      maxLeverage: 3,
      maxPositionNotionalUsdt: 0,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.quantity).toBe("0.044");
    expect(r.plan.riskUsd).toBeCloseTo(44, 6); // 1R sem custos
    // perda no stop COM custos estimados não passa do orçamento de 50
    expect(r.plan.riskUsd + 0.044 * 123.5).toBeLessThanOrEqual(50);
    expect(r.plan.side).toBe("BUY");
    expect(r.plan.closeSide).toBe("SELL");
    expect(r.plan.leverage).toBe(1); // 2925 de nocional cabe em 1x
  });

  it("limita a posição pela alavancagem máxima (risco real fica menor que o pedido)", () => {
    const r = planOrder({
      direction: "LONG",
      entryPrice: 65000,
      stopLoss: 64800, // stop curto → quantidade enorme pelo risco
      takeProfit: 65400,
      balance: 1000,
      rules,
      riskPerTradePct: 1,
      maxLeverage: 3,
      maxPositionNotionalUsdt: 0,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Number(r.plan.notional)).toBeLessThanOrEqual(1000 * 0.9 * 3);
    expect(r.plan.leverage).toBeLessThanOrEqual(3);
    expect(r.plan.riskUsd).toBeLessThan(10);
  });

  it("recusa quando o saldo é pequeno demais para o nocional mínimo da Binance", () => {
    const r = planOrder({
      direction: "LONG",
      entryPrice: 65000,
      stopLoss: 64000,
      takeProfit: 67000,
      balance: 50,
      rules,
      riskPerTradePct: 0.5,
      maxLeverage: 3,
      maxPositionNotionalUsdt: 0,
    });
    expect(r.ok).toBe(false);
  });

  it("propriedade: em qualquer plano aprovado, o stop fica bem antes do preço de liquidação", () => {
    const fine = { ...rules, symbol: "X", tickSize: "0.0001", marketStepSize: "0.001", marketMinQty: "0.001", minNotional: "5" };
    let approved = 0;
    for (const riskPerTradePct of [0.25, 0.5, 1, 2]) {
      for (const maxLeverage of [1, 3, 5, 10]) {
        for (const stopPct of [0.2, 0.5, 1, 2, 4, 8]) {
          for (const direction of ["LONG", "SHORT"] as const) {
            const stop = direction === "LONG" ? 100 * (1 - stopPct / 100) : 100 * (1 + stopPct / 100);
            const target = direction === "LONG" ? 100 * (1 + (2 * stopPct) / 100) : 100 * (1 - (2 * stopPct) / 100);
            const r = planOrder({
              direction,
              entryPrice: 100,
              stopLoss: stop,
              takeProfit: target,
              balance: 1000,
              rules: fine,
              riskPerTradePct,
              maxLeverage,
              maxPositionNotionalUsdt: 0,
            });
            if (!r.ok) continue;
            approved++;
            const liquidationPct = 100 / r.plan.leverage;
            expect(r.plan.riskPct).toBeLessThan(liquidationPct * 0.7);
            expect(r.plan.riskUsd).toBeLessThanOrEqual((1000 * riskPerTradePct) / 100 + 1e-9);
          }
        }
      }
    }
    expect(approved).toBeGreaterThan(100); // a grade realmente exercitou o dimensionamento
  });

  it("ajusta stop ao tickSize de forma conservadora antes de medir o risco", () => {
    const r = planOrder({
      direction: "LONG",
      entryPrice: 65000,
      stopLoss: 64000.03,
      takeProfit: 67000.09,
      balance: 10000,
      rules,
      riskPerTradePct: 0.5,
      maxLeverage: 3,
      maxPositionNotionalUsdt: 0,
    });
    expect(r.ok && r.plan.stopTrigger).toBe("64000.1");
    expect(r.ok && r.plan.targetTrigger).toBe("67000");
  });

  it("recusa símbolo fora de negociação", () => {
    const r = planOrder({
      direction: "LONG",
      entryPrice: 65000,
      stopLoss: 64000,
      takeProfit: 67000,
      balance: 10000,
      rules: { ...rules, status: "SETTLING" },
      riskPerTradePct: 0.5,
      maxLeverage: 3,
      maxPositionNotionalUsdt: 0,
    });
    expect(r.ok).toBe(false);
  });
});

describe("restauração do dia após reinício", () => {
  it("soma o resultado, conta operações encerradas e acha a última perda", async () => {
    const { summarizeIncomeToday } = await import("../bot/risk");
    const rows = [
      { symbol: "BTCUSDT", incomeType: "COMMISSION", income: -1, time: 1_000 },
      { symbol: "BTCUSDT", incomeType: "REALIZED_PNL", income: -30, time: 100_000 },
      { symbol: "BTCUSDT", incomeType: "REALIZED_PNL", income: -20, time: 100_500 }, // mesmo fechamento
      { symbol: "BTCUSDT", incomeType: "COMMISSION", income: -2, time: 100_500 },
      { symbol: "BTCUSDT", incomeType: "REALIZED_PNL", income: 80, time: 900_000 },
      { symbol: "ETHUSDT", incomeType: "REALIZED_PNL", income: -500, time: 950_000 }, // fora da lista
      { symbol: "BTCUSDT", incomeType: "TRANSFER", income: 1000, time: 960_000 }, // não é resultado
    ];
    const s = summarizeIncomeToday(rows, ["BTCUSDT"]);
    expect(s.realizedToday).toBe(27);
    expect(s.closedTrades).toBe(2);
    expect(s.lastLossAt).toBe(100_500);
  });
});
