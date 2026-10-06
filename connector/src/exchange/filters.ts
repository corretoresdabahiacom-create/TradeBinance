import { ceilToStep, compareDecimal, floorToStep, multiplyDecimal } from "./decimal";

/**
 * Regras de negociação de UM símbolo, extraídas de GET /fapi/v1/exchangeInfo.
 * Tudo em string decimal exata (ver decimal.ts).
 */
export interface SymbolRules {
  symbol: string;
  status: string;
  contractType: string;
  quoteAsset: string;
  tickSize: string;
  /** Passo de quantidade para ordem MARKET (filtro MARKET_LOT_SIZE quando existir). */
  marketStepSize: string;
  marketMinQty: string;
  marketMaxQty: string;
  /** Valor nocional mínimo (preço × quantidade) aceito, em moeda de cotação. */
  minNotional: string;
}

interface RawFilter {
  filterType: string;
  [key: string]: unknown;
}

interface RawSymbol {
  symbol: string;
  status: string;
  contractType: string;
  quoteAsset: string;
  filters: RawFilter[];
}

function str(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

/**
 * Lê os filtros de um símbolo. Lança erro se algum filtro essencial faltar —
 * preferimos não operar a operar com regra inventada.
 *
 * Nota: em Futuros o filtro MIN_NOTIONAL usa a chave `notional` (no Spot é
 * `minNotional`). Aceitamos as duas para não depender de uma só convenção.
 */
export function parseSymbolRules(exchangeInfo: { symbols?: RawSymbol[] }, symbol: string): SymbolRules {
  const raw = exchangeInfo.symbols?.find((s) => s.symbol === symbol);
  if (!raw) throw new Error(`Símbolo ${symbol} não encontrado no exchangeInfo.`);

  const byType = new Map(raw.filters.map((f) => [f.filterType, f]));
  const price = byType.get("PRICE_FILTER");
  const lot = byType.get("LOT_SIZE");
  const marketLot = byType.get("MARKET_LOT_SIZE") ?? lot;
  const notional = byType.get("MIN_NOTIONAL");

  if (!price || !lot || !marketLot) {
    throw new Error(`Filtros essenciais ausentes para ${symbol} (PRICE_FILTER/LOT_SIZE).`);
  }

  return {
    symbol: raw.symbol,
    status: raw.status,
    contractType: raw.contractType,
    quoteAsset: raw.quoteAsset,
    tickSize: str(price.tickSize, ""),
    marketStepSize: str(marketLot.stepSize, str(lot.stepSize, "")),
    marketMinQty: str(marketLot.minQty, str(lot.minQty, "0")),
    marketMaxQty: str(marketLot.maxQty, str(lot.maxQty, "0")),
    minNotional: str(notional?.notional, str(notional?.minNotional, "0")),
  };
}

export type QuantityCheck =
  | { ok: true; quantity: string; notional: string }
  | { ok: false; reason: string };

/**
 * Ajusta uma quantidade desejada às regras do símbolo para ordem MARKET.
 * Arredonda para BAIXO no stepSize (nunca aumenta o risco), e recusa se
 * ficar abaixo do mínimo de quantidade ou do nocional mínimo.
 */
export function fitMarketQuantity(rules: SymbolRules, desiredQty: number, referencePrice: number): QuantityCheck {
  if (!(desiredQty > 0)) return { ok: false, reason: "Quantidade calculada não é positiva." };

  let qty = floorToStep(desiredQty, rules.marketStepSize);
  if (compareDecimal(rules.marketMaxQty, "0") > 0 && compareDecimal(qty, rules.marketMaxQty) > 0) {
    qty = floorToStep(rules.marketMaxQty, rules.marketStepSize);
  }
  if (compareDecimal(qty, "0") <= 0 || compareDecimal(qty, rules.marketMinQty) < 0) {
    return {
      ok: false,
      reason: `Quantidade ${qty} abaixo do mínimo ${rules.marketMinQty} do símbolo — risco por operação pequeno demais para este ativo.`,
    };
  }

  const notional = multiplyDecimal(qty, floorToStep(referencePrice, rules.tickSize));
  if (compareDecimal(notional, rules.minNotional) < 0) {
    return {
      ok: false,
      reason: `Nocional ${notional} abaixo do mínimo ${rules.minNotional} exigido pela Binance para ${rules.symbol}.`,
    };
  }
  return { ok: true, quantity: qty, notional };
}

/**
 * Ajusta o preço de disparo de um stop/alvo ao tickSize, arredondando
 * para o lado CONSERVADOR:
 *  - stop de LONG (abaixo da entrada): para cima (stop mais perto = perda menor).
 *  - stop de SHORT (acima da entrada): para baixo.
 *  - alvo: para o lado mais perto da entrada (nunca promete mais do que o sinal).
 */
export function fitTriggerPrice(
  rules: SymbolRules,
  price: number,
  kind: "stop" | "target",
  direction: "LONG" | "SHORT"
): string {
  const towardEntryIsUp = (kind === "stop" && direction === "LONG") || (kind === "target" && direction === "SHORT");
  return towardEntryIsUp ? ceilToStep(price, rules.tickSize) : floorToStep(price, rules.tickSize);
}
