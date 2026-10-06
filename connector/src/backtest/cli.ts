import { writeFileSync } from "node:fs";
import { FuturesClient, FUTURES_PROD_URL } from "../exchange/futures-client";
import { ALL_STRATEGIES, strategyById } from "../signals/strategies";
import { buildEligibilityReport, formatReport } from "./runner";

/**
 * Uso (dados públicos — não precisa de chave de API):
 *
 *   npm run backtest
 *   npm run backtest -- --symbols BTCUSDT,ETHUSDT --intervals 5m,15m,1h --days 120
 *   npm run backtest -- --strategies range_breakout,liquidity_sweep
 *
 * Gera `eligibility-report.json` com todas as métricas e imprime a tabela.
 */
function arg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

async function main() {
  const symbols = arg("symbols", "BTCUSDT").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const intervals = arg("intervals", "15m,1h").split(",").map((s) => s.trim()).filter(Boolean);
  const days = Number(arg("days", "90"));
  const strategyIds = arg("strategies", ALL_STRATEGIES.map((s) => s.id).join(","));
  const strategies = strategyIds.split(",").map((id) => {
    const s = strategyById(id.trim());
    if (!s) throw new Error(`Estratégia desconhecida: ${id}`);
    return s;
  });

  const client = new FuturesClient({ baseUrl: FUTURES_PROD_URL });
  console.log(`Baixando dados reais: ${symbols.join(", ")} | ${intervals.join(", ")} | ${days} dias...`);
  const report = await buildEligibilityReport(client, { symbols, intervals, days, strategies });

  const out = arg("out", "eligibility-report.json");
  writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(formatReport(report));
  console.log(`\nRelatório completo salvo em ${out}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
