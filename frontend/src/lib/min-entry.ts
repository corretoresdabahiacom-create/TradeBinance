import { BINANCE_REST } from "./binance-live";

interface RawSymbol {
  symbol: string;
  filters: Array<{ filterType: string; stepSize?: string; minQty?: string; notional?: string }>;
}

/** Folga para o preço andar entre salvar o valor e o sinal chegar. */
const MARGIN = 1.02;

/**
 * Menor valor (USDT inteiros) que a Binance aceita numa entrada a mercado. A quantidade é arredondada para BAIXO no passo
 * do par, então "mínimo de 100 USDT" não basta: com passo 0,001 e BTC a 49.500, 100 USDT viram 0,002 (99 USDT) e são recusados.
 */
export function minEntryValue(s: RawSymbol, price: number): number {
  const f = (type: string) => s.filters.find((x) => x.filterType === type);
  const lot = f("MARKET_LOT_SIZE") ?? f("LOT_SIZE");
  const step = Number(lot?.stepSize) || Number(f("LOT_SIZE")?.stepSize);
  const minNotional = Number(f("MIN_NOTIONAL")?.notional);
  if (!(step > 0) || !(minNotional > 0) || !(price > 0)) throw new Error(`regras de ${s.symbol} incompletas`);
  const steps = Math.max(Math.ceil((minNotional * MARGIN) / (step * price)), Math.round((Number(lot?.minQty) || 0) / step));
  return Math.ceil(steps * step * price * MARGIN);
}

export async function fetchMinEntries(symbols: string[]): Promise<Array<{ symbol: string; value: number }>> {
  const get = async <T>(path: string): Promise<T> => {
    const r = await fetch(`${BINANCE_REST}${path}`, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return (await r.json()) as T;
  };
  const [info, prices] = await Promise.all([get<{ symbols: RawSymbol[] }>("/fapi/v1/exchangeInfo"), get<Array<{ symbol: string; price: string }>>("/fapi/v1/ticker/price")]);
  return symbols.map((symbol) => {
    const raw = info.symbols.find((s) => s.symbol === symbol);
    if (!raw) throw new Error(`${symbol} não encontrado`);
    return { symbol, value: minEntryValue(raw, Number(prices.find((p) => p.symbol === symbol)?.price)) };
  });
}
