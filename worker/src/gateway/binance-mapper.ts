import type { MarketTrade, RawBinanceAggTrade, TradeSide } from "../types/market-data";

/**
 * Constrói a URL do stream público aggTrade da Binance Futures para um símbolo.
 * Documentação: https://binance-docs.github.io/apidocs/futures/en/#aggregate-trade-streams
 */
export function buildAggTradeStreamUrl(symbol: string): string {
     return `https://fstream.binance.com/ws/${symbol.toLowerCase()}@aggTrade`;
}

/**
 * Endpoint REST usado para backfill de trades perdidos durante uma
 * desconexão (ver gap-detector.ts / market-data-gateway.ts).
 */
export function buildAggTradesRestUrl(
  symbol: string,
  fromId: number,
  limit = 1000
): string {
  const params = new URLSearchParams({
    symbol: symbol.toUpperCase(),
    fromId: String(fromId),
    limit: String(Math.min(limit, 1000)),
  });
  return `https://fapi.binance.com/fapi/v1/aggTrades?${params.toString()}`;
}

/** Type guard simples para descartar mensagens que não são aggTrade. */
export function isAggTradeMessage(raw: unknown): raw is RawBinanceAggTrade {
  return (
    typeof raw === "object" &&
    raw !== null &&
    (raw as Record<string, unknown>).e === "aggTrade" &&
    typeof (raw as Record<string, unknown>).a === "number" &&
    typeof (raw as Record<string, unknown>).p === "string" &&
    typeof (raw as Record<string, unknown>).q === "string" &&
    typeof (raw as Record<string, unknown>).T === "number" &&
    typeof (raw as Record<string, unknown>).m === "boolean"
  );
}

/**
 * Classifica o lado agressor do trade. Ver documentação completa da
 * semântica em types/market-data.ts (campo `side` de MarketTrade).
 */
export function classifySide(isBuyerMaker: boolean): TradeSide {
  return isBuyerMaker ? "sell" : "buy";
}

/**
 * Normaliza um aggTrade bruto da Binance para o formato interno MarketTrade.
 * Função pura — não faz I/O, não gera dado que não veio da fonte.
 */
export function normalizeAggTrade(raw: RawBinanceAggTrade): MarketTrade {
  const price = Number.parseFloat(raw.p);
  const quantity = Number.parseFloat(raw.q);

  if (!Number.isFinite(price) || !Number.isFinite(quantity)) {
    throw new Error(
      `normalizeAggTrade: preço ou quantidade inválidos (p="${raw.p}", q="${raw.q}")`
    );
  }

  return {
    tradeId: String(raw.a),
    symbol: raw.s,
    price,
    quantity,
    timestamp: raw.T,
    side: classifySide(raw.m),
  };
}
