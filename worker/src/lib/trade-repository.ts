import type { MarketTrade, TradeSide } from "../types/market-data";

/**
 * Abstração de armazenamento de trades. Existem duas implementações:
 *
 *  - `D1TradeStore`: persistência real via Cloudflare D1, sobrevive a
 *    reinícios/deploys. Requer o binding `DB` configurado em
 *    wrangler.toml (ver schema.sql para o setup).
 *  - `InMemoryTradeStore`: fallback usado quando `DB` não está
 *    configurado. Permite testar o pipeline de análise inteiro via
 *    `wrangler dev` ANTES de configurar D1, mas os dados são perdidos
 *    quando o isolate reinicia — nunca use isto como storage real de
 *    produção, é propositalmente só um degrau de desenvolvimento.
 */
export interface TradeStore {
  insertBatch(symbol: string, trades: MarketTrade[]): Promise<void>;
  queryRange(symbol: string, fromMs: number, toMs: number): Promise<MarketTrade[]>;
}

interface TradeRow {
  tradeId: string;
  symbol: string;
  price: number;
  quantity: number;
  side: string;
  timestamp: number;
}

export class D1TradeStore implements TradeStore {
  constructor(private readonly db: D1Database) {}

  async insertBatch(symbol: string, trades: MarketTrade[]): Promise<void> {
    if (trades.length === 0) return;

    // INSERT OR IGNORE: a chave primária é (symbol, trade_id), então um
    // trade já persistido (ex.: reenviado por engano após reconexão) é
    // silenciosamente ignorado em vez de gerar erro de constraint — a
    // deduplicação real já acontece antes, no TradeSequenceTracker; isto
    // é só uma segunda camada de proteção no nível de armazenamento.
    const statements = trades.map((t) =>
      this.db
        .prepare(
          "INSERT OR IGNORE INTO trades (trade_id, symbol, price, quantity, side, timestamp) VALUES (?, ?, ?, ?, ?, ?)"
        )
        .bind(t.tradeId, symbol, t.price, t.quantity, t.side, t.timestamp)
    );
    await this.db.batch(statements);
  }

  async queryRange(symbol: string, fromMs: number, toMs: number): Promise<MarketTrade[]> {
    const { results } = await this.db
      .prepare(
        "SELECT trade_id as tradeId, symbol, price, quantity, side, timestamp FROM trades WHERE symbol = ?1 AND timestamp >= ?2 AND timestamp <= ?3 ORDER BY timestamp ASC"
      )
      .bind(symbol, fromMs, toMs)
      .all<TradeRow>();

    return results.map(rowToTrade);
  }
}

function rowToTrade(row: TradeRow): MarketTrade {
  const side: TradeSide = row.side === "sell" ? "sell" : "buy";
  return {
    tradeId: row.tradeId,
    symbol: row.symbol,
    price: row.price,
    quantity: row.quantity,
    side,
    timestamp: row.timestamp,
  };
}

/**
 * Fallback em memória. Cada instância de `MarketDataGateway` (1 por
 * símbolo) tem a sua própria — não é compartilhado entre isolates, então
 * só funciona enquanto o isolate atual estiver vivo. Suficiente para
 * desenvolvimento local com `wrangler dev`, NUNCA para produção.
 */
export class InMemoryTradeStore implements TradeStore {
  private readonly trades: MarketTrade[] = [];
  private readonly seenIds = new Set<string>();

  async insertBatch(symbol: string, trades: MarketTrade[]): Promise<void> {
    for (const trade of trades) {
      const key = `${symbol}:${trade.tradeId}`;
      if (this.seenIds.has(key)) continue;
      this.seenIds.add(key);
      this.trades.push({ ...trade, symbol });
    }
  }

  async queryRange(symbol: string, fromMs: number, toMs: number): Promise<MarketTrade[]> {
    return this.trades
      .filter((t) => t.symbol === symbol && t.timestamp >= fromMs && t.timestamp <= toMs)
      .sort((a, b) => a.timestamp - b.timestamp);
  }
}
