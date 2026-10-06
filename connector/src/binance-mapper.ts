import type { MarketTrade, RawBinanceAggTrade, TradeSide } from "./types";

/**
 * Base dos streams de MERCADO da Binance USDⓈ-M Futures.
 *
 * IMPORTANTE (mudança da Binance, prazo final 2026-04-23): as URLs
 * legadas `wss://fstream.binance.com/ws/...` continuam ACEITANDO a
 * conexão, mas só entregam dados da rota `/public` (livro de ofertas).
 * Streams de mercado — aggTrade, kline, markPrice, ticker — passaram para
 * `/market`. Com a URL antiga a conexão abre e nenhum trade chega
 * ("CONNECTED com 0 trades"). Fonte: "Important WebSocket Change Notice"
 * em developers.binance.com e os testes do python-binance
 * (`wss://fstream.binance.com/market/stream?streams=btcusdt@aggTrade`).
 */
export const FUTURES_MARKET_WS_BASE = "wss://fstream.binance.com/market/ws";

/**
 * Constrói a URL do stream aggTrade da Binance Futures para um símbolo.
 * Documentação: developers.binance.com → USDⓈ-M Futures → WebSocket Market Streams
 *
 * Usa esquema `wss://` — correto aqui porque o connector roda em Node.js
 * real, conectando com a biblioteca `ws` (WebSocket client de verdade),
 * diferente da versão anterior deste projeto que rodava dentro de um
 * Cloudflare Worker e precisava do truque de `fetch()` com header
 * `Upgrade` (que só aceita esquema https). Isso não existe mais — o
 * Worker não fala mais com a Binance, só o connector fala.
 */
export function buildAggTradeStreamUrl(symbol: string, base: string = FUTURES_MARKET_WS_BASE): string {
  return `${base.replace(/\/+$/, "")}/${symbol.toLowerCase()}@aggTrade`;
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

/**
 * Linha do REST GET /fapi/v1/aggTrades. Formato DIFERENTE do stream:
 * só `a,p,q,f,l,T,m` (sem `e` nem `s`) — conferido no tipo oficial do
 * SDK da Binance. Antes o backfill testava a linha com o guard do stream
 * (que exige `e: "aggTrade"`) e nunca recuperava nada.
 */
export interface RawRestAggTrade {
  a: number;
  p: string;
  q: string;
  T: number;
  m: boolean;
}

export function isRestAggTrade(raw: unknown): raw is RawRestAggTrade {
  if (typeof raw !== "object" || raw === null) return false;
  const o = raw as Record<string, unknown>;
  return typeof o.a === "number" && typeof o.p === "string" && typeof o.q === "string" && typeof o.T === "number" && typeof o.m === "boolean";
}

export function normalizeRestAggTrade(raw: RawRestAggTrade, symbol: string): MarketTrade {
  const price = Number.parseFloat(raw.p);
  const quantity = Number.parseFloat(raw.q);
  if (!Number.isFinite(price) || !Number.isFinite(quantity) || price <= 0 || quantity <= 0) {
    throw new Error(`normalizeRestAggTrade: preço ou quantidade inválidos (p="${raw.p}", q="${raw.q}")`);
  }
  return { tradeId: String(raw.a), symbol: symbol.toUpperCase(), price, quantity, timestamp: raw.T, side: classifySide(raw.m) };
}
