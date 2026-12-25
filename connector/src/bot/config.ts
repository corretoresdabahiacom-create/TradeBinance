import { ALL_STRATEGIES, strategyById } from "../signals/strategies";
import { INTERVAL_MS } from "../backtest/data";
import type { StrategyId } from "../signals/types";
import { FUTURES_TESTNET_URL } from "../exchange/futures-client";

export type TradingMode = "paper" | "testnet" | "live";

/** Frase exata exigida em LIVE_TRADING_CONFIRM para operar com dinheiro real. */
export const LIVE_CONFIRM_PHRASE = "EU_ENTENDO_QUE_E_DINHEIRO_REAL";

export interface BotConfig {
  mode: TradingMode;
  apiKey?: string;
  apiSecret?: string;
  symbols: string[];
  intervals: string[];
  /** Estratégias que o bot PODE usar. Ainda assim, só opera as elegíveis no backtest. */
  strategies: StrategyId[];
  requireEligibility: boolean;
  backtestDays: number;
  /** Dias de velas de 1 min reais para o teste da vela em movimento (0 = desligado). */
  earlyBacktestDays: number;
  riskPerTradePct: number;
  maxLeverage: number;
  maxPositionNotionalUsdt: number;
  /** Valor por operação usado SÓ enquanto o painel não respondeu (padrão 0 = só sinaliza). */
  defaultTradeValueUsd: number;
  maxDailyLossPct: number;
  maxOpenPositions: number;
  maxTradesPerDay: number;
  cooldownAfterLossMs: number;
  killSwitch: boolean;
  paperStartBalance: number;
  quoteAsset: string;
  /** Dias de candles reais usados para formar a memória de padrões. */
  patternHistoryDays: number;
  /**
   * Se o robô pode OPERAR sinais da memória de padrões (além de exibi-los).
   * Em papel é liberado por padrão; em testnet/real só com
   * PATTERN_TRADING_ALLOWED=true no .env — o botão do aplicativo sozinho
   * nunca basta para operar com dinheiro.
   */
  patternTradingAllowed: boolean;
  /** Endereço REST do ambiente de teste (padrão: demo-fapi.binance.com). */
  testnetUrl: string;
  /**
   * Distância (% do preço de entrada) do stop de EMERGÊNCIA colocado numa
   * posição encontrada sem stop que o bot não sabe de onde veio.
   */
  orphanStopPct: number;
}

/** Limites rígidos: valores acima disso são recusados, não apenas avisados. */
export const HARD_LIMITS = { riskPerTradePct: 2, maxLeverage: 10, maxDailyLossPct: 10 };

type Env = Record<string, string | undefined>;

function num(env: Env, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return fallback;
  const v = Number(raw);
  if (!Number.isFinite(v)) throw new Error(`${key} inválido: "${raw}"`);
  return v;
}

const TRUE_WORDS = ["1", "true", "sim", "s", "yes", "y", "on", "ligado"];
const FALSE_WORDS = ["0", "false", "nao", "não", "n", "no", "off", "desligado"];

/** Booleano estrito: valor desconhecido é ERRO (nunca vira "false" em silêncio — ex.: BOT_KILL_SWITCH=on). */
function bool(env: Env, key: string, fallback: boolean): boolean {
  const raw = env[key]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (TRUE_WORDS.includes(raw)) return true;
  if (FALSE_WORDS.includes(raw)) return false;
  throw new Error(`${key} inválido: "${env[key]}". Use true ou false.`);
}

function list(env: Env, key: string, fallback: string[]): string[] {
  const raw = env[key];
  if (!raw || raw.trim() === "") return fallback;
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * Lê e VALIDA a configuração do bot. Qualquer coisa inconsistente lança
 * erro e o bot não inicia — nunca cai silenciosamente num modo mais
 * arriscado por causa de um valor mal digitado.
 */
export function loadBotConfig(env: Env = process.env, modeOverride?: TradingMode | null): BotConfig {
  const modeRaw = (modeOverride ?? env.TRADING_MODE ?? "paper").trim().toLowerCase();
  if (!["paper", "testnet", "live"].includes(modeRaw)) {
    throw new Error(`TRADING_MODE inválido: "${modeRaw}". Use paper, testnet ou live.`);
  }
  const mode = modeRaw as TradingMode;

  // A testnet tem chaves próprias (diferentes das da conta real). BINANCE_TESTNET_API_KEY/SECRET têm
  // prioridade na testnet; sem elas, vale o par BINANCE_API_KEY/SECRET (comportamento antigo).
  // No modo REAL só vale BINANCE_API_KEY/SECRET — nunca a chave da testnet.
  const testnetKey = mode === "testnet" ? env.BINANCE_TESTNET_API_KEY?.trim() || undefined : undefined;
  const testnetSecret = mode === "testnet" ? env.BINANCE_TESTNET_API_SECRET?.trim() || undefined : undefined;
  if (mode === "testnet" && Boolean(testnetKey) !== Boolean(testnetSecret)) {
    throw new Error("Testnet: defina BINANCE_TESTNET_API_KEY e BINANCE_TESTNET_API_SECRET juntas.");
  }
  const apiKey = testnetKey ?? (env.BINANCE_API_KEY?.trim() || undefined);
  const apiSecret = testnetSecret ?? (env.BINANCE_API_SECRET?.trim() || undefined);

  if (mode !== "paper" && (!apiKey || !apiSecret)) {
    throw new Error(
      mode === "testnet"
        ? "Modo testnet exige BINANCE_TESTNET_API_KEY e BINANCE_TESTNET_API_SECRET (ou BINANCE_API_KEY/SECRET)."
        : `Modo ${mode} exige BINANCE_API_KEY e BINANCE_API_SECRET.`
    );
  }
  if (mode === "live" && env.LIVE_TRADING_CONFIRM !== LIVE_CONFIRM_PHRASE) {
    throw new Error(
      `Modo REAL exige LIVE_TRADING_CONFIRM=${LIVE_CONFIRM_PHRASE} no connector (Railway). ` +
        "Sem isso o bot não envia ordem com dinheiro real."
    );
  }

  const symbols = list(env, "BOT_SYMBOLS", ["BTCUSDT"]).map((s) => s.toUpperCase());
  for (const s of symbols) {
    if (!/^[A-Z0-9]{5,20}$/.test(s)) throw new Error(`Símbolo inválido em BOT_SYMBOLS: ${s}`);
  }

  const intervals = list(env, "BOT_INTERVALS", ["5m", "15m", "1h"]);
  for (const i of intervals) {
    if (!INTERVAL_MS[i]) throw new Error(`Intervalo não suportado em BOT_INTERVALS: ${i}`);
  }

  const strategies = list(env, "BOT_STRATEGIES", ALL_STRATEGIES.map((s) => s.id)).map((id) => {
    const s = strategyById(id);
    if (!s) throw new Error(`Estratégia desconhecida em BOT_STRATEGIES: ${id}`);
    return s.id;
  });

  const cfg: BotConfig = {
    mode,
    apiKey,
    apiSecret,
    symbols,
    intervals,
    strategies,
    requireEligibility: bool(env, "REQUIRE_ELIGIBILITY", true),
    backtestDays: num(env, "BACKTEST_DAYS", 90),
    earlyBacktestDays: num(env, "EARLY_BACKTEST_DAYS", 60),
    riskPerTradePct: num(env, "RISK_PER_TRADE_PCT", 0.5),
    maxLeverage: num(env, "MAX_LEVERAGE", 3),
    maxPositionNotionalUsdt: num(env, "MAX_POSITION_NOTIONAL_USDT", 0),
    defaultTradeValueUsd: num(env, "BOT_DEFAULT_TRADE_VALUE_USDT", 0),
    maxDailyLossPct: num(env, "MAX_DAILY_LOSS_PCT", 2),
    maxOpenPositions: num(env, "MAX_OPEN_POSITIONS", 1),
    maxTradesPerDay: num(env, "MAX_TRADES_PER_DAY", 6),
    cooldownAfterLossMs: num(env, "COOLDOWN_AFTER_LOSS_MINUTES", 60) * 60_000,
    killSwitch: bool(env, "BOT_KILL_SWITCH", false),
    paperStartBalance: num(env, "PAPER_START_BALANCE", 1000),
    quoteAsset: (env.BOT_QUOTE_ASSET ?? "USDT").toUpperCase(),
    patternHistoryDays: num(env, "PATTERN_HISTORY_DAYS", 180),
    patternTradingAllowed: bool(env, "PATTERN_TRADING_ALLOWED", mode === "paper"),
    testnetUrl: (env.BINANCE_TESTNET_URL?.trim() || FUTURES_TESTNET_URL).replace(/\/+$/, ""),
    orphanStopPct: num(env, "ORPHAN_STOP_PCT", 2),
  };

  if (!(cfg.riskPerTradePct > 0) || cfg.riskPerTradePct > HARD_LIMITS.riskPerTradePct) {
    throw new Error(`RISK_PER_TRADE_PCT deve estar entre 0 e ${HARD_LIMITS.riskPerTradePct}.`);
  }
  if (!(cfg.maxLeverage >= 1) || cfg.maxLeverage > HARD_LIMITS.maxLeverage || !Number.isInteger(cfg.maxLeverage)) {
    throw new Error(`MAX_LEVERAGE deve ser inteiro entre 1 e ${HARD_LIMITS.maxLeverage}.`);
  }
  if (!(cfg.maxDailyLossPct > 0) || cfg.maxDailyLossPct > HARD_LIMITS.maxDailyLossPct) {
    throw new Error(`MAX_DAILY_LOSS_PCT deve estar entre 0 e ${HARD_LIMITS.maxDailyLossPct}.`);
  }
  if (!Number.isInteger(cfg.maxOpenPositions) || cfg.maxOpenPositions < 1 || cfg.maxOpenPositions > 10) {
    throw new Error("MAX_OPEN_POSITIONS deve ser inteiro entre 1 e 10.");
  }
  if (!Number.isInteger(cfg.maxTradesPerDay) || cfg.maxTradesPerDay < 1 || cfg.maxTradesPerDay > 50) {
    throw new Error("MAX_TRADES_PER_DAY deve ser inteiro entre 1 e 50.");
  }
  if (!(cfg.defaultTradeValueUsd >= 0)) throw new Error("BOT_DEFAULT_TRADE_VALUE_USDT não pode ser negativo (0 = só sinaliza).");
  if (cfg.maxPositionNotionalUsdt < 0) throw new Error("MAX_POSITION_NOTIONAL_USDT não pode ser negativo (0 = sem teto extra).");
  if (cfg.cooldownAfterLossMs < 0) throw new Error("COOLDOWN_AFTER_LOSS_MINUTES não pode ser negativo.");
  if (!(cfg.paperStartBalance > 0)) throw new Error("PAPER_START_BALANCE deve ser maior que zero.");
  if (!(cfg.orphanStopPct >= 0.5 && cfg.orphanStopPct <= 10)) throw new Error("ORPHAN_STOP_PCT deve ficar entre 0.5 e 10.");
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(cfg.testnetUrl)) throw new Error(`BINANCE_TESTNET_URL inválido: "${cfg.testnetUrl}".`);
  if (cfg.earlyBacktestDays !== 0 && (cfg.earlyBacktestDays < 14 || cfg.earlyBacktestDays > 120)) {
    throw new Error("EARLY_BACKTEST_DAYS deve ficar entre 14 e 120 (ou 0 para desligar o teste da vela em movimento).");
  }
  if (cfg.backtestDays < 30) throw new Error("BACKTEST_DAYS deve ser ≥ 30 (amostra mínima).");
  if (!(cfg.patternHistoryDays >= 30 && cfg.patternHistoryDays <= 365)) {
    throw new Error("PATTERN_HISTORY_DAYS deve ficar entre 30 e 365.");
  }
  if (mode !== "paper" && !cfg.requireEligibility) {
    throw new Error("REQUIRE_ELIGIBILITY=false só é permitido em TRADING_MODE=paper.");
  }
  return cfg;
}

/** Versão da config segura para log/eventos (sem segredos). */
export function redactConfig(cfg: BotConfig): Omit<BotConfig, "apiKey" | "apiSecret"> & { hasApiKey: boolean } {
  const { apiKey, apiSecret, ...rest } = cfg;
  return { ...rest, hasApiKey: Boolean(apiKey && apiSecret) };
}
