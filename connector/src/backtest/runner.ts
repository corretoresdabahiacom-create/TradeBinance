import type { FuturesClient } from "../exchange/futures-client";
import { ALL_STRATEGIES } from "../signals/strategies";
import type { StrategyDefinition, StrategyId } from "../signals/types";
import { loadClosedCandles, loadFundingHistory } from "./data";
import {
  DEFAULT_BACKTEST_CONFIG,
  ELIGIBILITY_RULES,
  evaluateEligibility,
  makeFundingLookup,
  rejectLuckyResults,
  runStrategyBacktest,
  type BacktestConfig,
  type EligibilityResult,
} from "./engine";

export interface ComboResult extends EligibilityResult {
  symbol: string;
  interval: string;
  strategyId: StrategyId;
  strategyName: string;
}

export interface EligibilityReport {
  generatedAt: string;
  source: "binance-usdm-futures-klines";
  days: number;
  config: BacktestConfig;
  rules: typeof ELIGIBILITY_RULES;
  dataRanges: Array<{ symbol: string; interval: string; candles: number; from: number | null; to: number | null }>;
  results: ComboResult[];
  /**
   * Combinações avaliadas. Mesmo sem nenhuma vantagem real, cerca de
   * 10% delas passariam SÓ no teste de confiança individual; a correção
   * de rejectLuckyResults desconta isso.
   */
  combosTested: number;
}

export const comboKey = (symbol: string, interval: string, strategyId: string) => `${symbol}|${interval}|${strategyId}`;

/**
 * Roda o backtest de todas as combinações pedidas com dados REAIS da
 * Binance e devolve o relatório de elegibilidade. Usado pelo CLI e pelo
 * bot (que recalcula ao iniciar e a cada 24h).
 */
export async function buildEligibilityReport(
  client: FuturesClient,
  params: {
    symbols: string[];
    intervals: string[];
    days: number;
    strategies?: StrategyDefinition[];
    config?: BacktestConfig;
  }
): Promise<EligibilityReport> {
  const strategies = params.strategies ?? ALL_STRATEGIES;
  const config = params.config ?? DEFAULT_BACKTEST_CONFIG;
  const results: ComboResult[] = [];
  const dataRanges: EligibilityReport["dataRanges"] = [];

  for (const symbol of params.symbols) {
    const funding = await loadFundingHistory(client, symbol, params.days);
    const fundingAt = makeFundingLookup(funding);

    for (const interval of params.intervals) {
      const candles = await loadClosedCandles(client, symbol, interval, params.days);
      const from = candles[0]?.openTime ?? null;
      const to = candles[candles.length - 1]?.closeTime ?? null;
      dataRanges.push({ symbol, interval, candles: candles.length, from, to });

      for (const strategy of strategies) {
        const trades = runStrategyBacktest(candles, strategy, symbol, interval, fundingAt, config);
        const evaluation =
          from !== null && to !== null
            ? evaluateEligibility(trades, from, to)
            : evaluateEligibility([], 0, 0);
        results.push({ symbol, interval, strategyId: strategy.id, strategyName: strategy.name, ...evaluation });
      }
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    source: "binance-usdm-futures-klines",
    days: params.days,
    config,
    rules: ELIGIBILITY_RULES,
    dataRanges,
    results: rejectLuckyResults(results),
    combosTested: results.length,
  };
}

/** Tabela legível para o terminal. Sempre mostra o tamanho da amostra junto da taxa. */
export function formatReport(report: EligibilityReport): string {
  const fmt = (v: number | null, d = 2) => (v === null ? "—" : v === Infinity ? "∞" : v.toFixed(d));
  const lines = [
    `Backtest com dados reais da Binance Futures — ${report.days} dias — gerado em ${report.generatedAt}`,
    `Custos: taxa ida+volta ${report.config.roundTripFeePct}% + slippage ${report.config.slippagePctPerSide}%/lado. Funding não descontado.`,
    "",
    `Combinações testadas: ${report.combosTested}. A aprovação já desconta as "vencedoras" por acaso (Benjamini-Hochberg, 10%).`,
    "",
    "SÍMBOLO   TF   ESTRATÉGIA                 | VALIDAÇÃO: n   acerto   PF    E[R]  E[R]mín90 | DESENV: n   E[R]  | ELEGÍVEL",
  ];
  for (const r of report.results) {
    lines.push(
      [
        r.symbol.padEnd(9),
        r.interval.padEnd(4),
        r.strategyName.padEnd(26),
        "|",
        String(r.validation.trades).padStart(12),
        `${fmt(r.validation.winRatePct, 1)}%`.padStart(8),
        fmt(r.validation.profitFactor).padStart(5),
        fmt(r.validation.expectancyR).padStart(6),
        fmt(r.validation.expectancyLowerR).padStart(9),
        " |",
        String(r.development.trades).padStart(9),
        fmt(r.development.expectancyR).padStart(6),
        " |",
        r.eligible ? "SIM" : `não — ${r.reason}`,
      ].join(" ")
    );
  }
  return lines.join("\n");
}
