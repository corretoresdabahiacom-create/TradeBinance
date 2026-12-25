import { INTERVAL_MS } from "../backtest/data";
import type { FuturesClient } from "../exchange/futures-client";
import { atrSeries, emaSeries, rsiSeries } from "../patterns/features";
import { closedCandlesOnly } from "../signals/indicators";
import { priceLevels } from "../signals/support-resistance";
import type { Candle } from "../signals/types";

/** Taxas + slippage de ida e volta (%), iguais aos do backtest. */
export const COST_PCT = 0.14;
const TOP_CRYPTO = 30;
const TOP_TRADFI = 10;
const MIN_VOLUME_USD = 20_000_000;

export interface ScanRow {
  symbol: string;
  /** "tradfi" = ouro, prata, petróleo, ações etc. listados na Binance Futures. */
  kind: "cripto" | "tradfi";
  price: number;
  volumeUsd: number;
  change24hPct: number;
  /** Tamanho médio da vela, em % do preço. */
  atrPct: number;
  /** Quanto do risco (stop de 1,5 ATR) os custos comem, em %. */
  costSharePct: number;
  trend: "alta" | "baixa" | "lateral";
  rsi: number;
  support: number | null;
  resistance: number | null;
  /** 0 a 100: quão barato e claro é operar. NÃO é chance de acerto. */
  score: number;
}

const r = (v: number, d: number) => Number(v.toFixed(d));

export function analyse(symbol: string, kind: ScanRow["kind"], volumeUsd: number, change24hPct: number, candles: Candle[]): ScanRow | null {
  if (candles.length < 100) return null;
  const last = candles[candles.length - 1];
  const atr = atrSeries(candles)[candles.length - 1];
  if (!(atr > 0) || !(last.close > 0)) return null;
  const closes = candles.map((c) => c.close);
  const e20 = emaSeries(closes, 20)[closes.length - 1];
  const e50 = emaSeries(closes, 50)[closes.length - 1];
  const atrPct = (atr / last.close) * 100;
  const costShare = COST_PCT / (1.5 * atrPct);
  const strength = Math.min(1, Math.abs(e20 - e50) / (1.5 * atr));
  const levels = priceLevels(candles, atr).map((l) => l.price);
  const liquidity = Math.min(1, Math.max(0, Math.log10(volumeUsd / MIN_VOLUME_USD) / 2));
  return {
    symbol,
    kind,
    price: last.close,
    volumeUsd: Math.round(volumeUsd),
    change24hPct: r(change24hPct, 2),
    atrPct: r(atrPct, 3),
    costSharePct: r(costShare * 100, 1),
    trend: e20 > e50 && last.close > e20 ? "alta" : e20 < e50 && last.close < e20 ? "baixa" : "lateral",
    rsi: Math.round(rsiSeries(candles)[candles.length - 1]),
    // Os níveis já vêm do menor para o maior.
    support: levels.filter((p) => p < last.close).pop() ?? null,
    resistance: levels.find((p) => p > last.close) ?? null,
    score: Math.round(50 * Math.max(0, 1 - costShare / 0.5) + 30 * strength + 20 * liquidity),
  };
}

/** Lê o mercado inteiro da Binance Futures (dados públicos) e ordena os mais negociados pela nota de operabilidade. */
export async function scanMarket(client: FuturesClient, interval: string): Promise<ScanRow[]> {
  const [info, tickers] = await Promise.all([client.exchangeInfo(), client.tickers24h()]);
  const kinds = new Map<string, ScanRow["kind"]>();
  for (const s of (info.symbols ?? []) as Array<{ symbol: string; status: string; quoteAsset: string; contractType: string }>) {
    if (s.status !== "TRADING" || s.quoteAsset !== "USDT" || !/^[A-Z0-9]{5,20}$/.test(s.symbol)) continue;
    if (s.contractType === "PERPETUAL") kinds.set(s.symbol, "cripto");
    else if (s.contractType === "TRADIFI_PERPETUAL") kinds.set(s.symbol, "tradfi");
  }
  const liquid = tickers.filter((t) => kinds.has(t.symbol) && t.quoteVolume >= MIN_VOLUME_USD).sort((a, b) => b.quoteVolume - a.quoteVolume);
  const chosen = [
    ...liquid.filter((t) => kinds.get(t.symbol) === "cripto").slice(0, TOP_CRYPTO),
    ...liquid.filter((t) => kinds.get(t.symbol) === "tradfi").slice(0, TOP_TRADFI),
  ];
  const rows: ScanRow[] = [];
  for (const t of chosen) {
    const now = client.serverNow();
    const candles = closedCandlesOnly(await client.klines(t.symbol, interval, 300), now);
    // Mercado fechado (ouro/ações no fim de semana) ou par parado: velas velhas não servem para operar agora.
    if (candles.length === 0 || now - candles[candles.length - 1].closeTime > 2 * INTERVAL_MS[interval]) continue;
    const row = analyse(t.symbol, kinds.get(t.symbol)!, t.quoteVolume, t.changePct, candles);
    if (row) rows.push(row);
  }
  return rows.sort((a, b) => b.score - a.score);
}
