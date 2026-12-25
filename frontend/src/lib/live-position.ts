import type { LivePosition } from "../types/bot-control";

export interface Book {
  bid: number;
  ask: number;
}
/** Taxa a mercado da Binance por lado (%), a mesma do robô. */
const FEE_PCT = 0.05;

/** Quanto sobra se sair AGORA: comprado sai no bid, vendido no ask, já com as taxas de entrada e saída. Funding fica de fora. */
export function exitNow(p: LivePosition, book: Book | undefined): { price: number; usd: number; pct: number; progress: number } | null {
  const long = p.direction === "LONG";
  const price = long ? book?.bid : book?.ask;
  if (!price || !(price > 0)) return null;
  const gross = (long ? price - p.entryPrice : p.entryPrice - price) * p.quantity;
  const usd = gross - ((price + p.entryPrice) * p.quantity * FEE_PCT) / 100;
  const progress = Math.min(1, Math.max(0, (price - p.stop) / (p.target - p.stop)));
  return { price, usd, pct: (usd / (p.entryPrice * p.quantity)) * 100, progress };
}
