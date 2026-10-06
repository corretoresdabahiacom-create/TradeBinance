export type SignalDirection = "bullish" | "bearish";
export type ConfidenceLevel = "low" | "medium" | "high";
export type MarketStructureDirection = "bullish" | "bearish" | "neutral";

/**
 * Um sinal histórico gravado no momento em que o Confluence Engine
 * produziu um resultado direcional (não-neutro, não-insuficiente). Este
 * é exatamente o formato que, mais tarde, alimenta o Backtesting Engine
 * (Etapa 10) via `BacktestSetup` — a ponte que faltava para medir
 * assertividade real em vez de teorizar sobre ela.
 */
export interface SignalLogEntry {
  symbol: string;
  timestamp: number;
  /** windowMs do Order Flow Engine usado para gerar este sinal — necessário para reconstruir os mesmos candles depois. */
  windowMs: number;
  /** windowStart do candle mais recente no momento do sinal — usado para localizar o candle equivalente na reconstrução. */
  candleWindowStart: number;
  entryPrice: number;
  direction: SignalDirection;
  score: number;
  confidenceLevel: ConfidenceLevel;
  reasons: string[];
  poc: number | null;
  vah: number | null;
  val: number | null;
  delta: number;
  imbalanceSummary: string | null;
  marketStructureDirection: MarketStructureDirection;
}

export interface SignalLogStore {
  insert(entry: SignalLogEntry): Promise<void>;
  /** Timestamp do sinal mais recente já gravado para este símbolo, ou null se nenhum. Usado para debounce. */
  latestTimestamp(symbol: string): Promise<number | null>;
  queryRange(symbol: string, fromMs: number, toMs: number): Promise<SignalLogEntry[]>;
  deleteOlderThan(cutoffMs: number): Promise<void>;
}

interface SignalRow {
  symbol: string;
  timestamp: number;
  windowMs: number;
  candleWindowStart: number;
  entryPrice: number;
  direction: string;
  score: number;
  confidenceLevel: string;
  reasonsJson: string;
  poc: number | null;
  vah: number | null;
  val: number | null;
  delta: number;
  imbalanceSummary: string | null;
  marketStructureDirection: string;
}

function rowToEntry(row: SignalRow): SignalLogEntry {
  return {
    symbol: row.symbol,
    timestamp: row.timestamp,
    windowMs: row.windowMs,
    candleWindowStart: row.candleWindowStart,
    entryPrice: row.entryPrice,
    direction: row.direction === "bearish" ? "bearish" : "bullish",
    score: row.score,
    confidenceLevel: (row.confidenceLevel as ConfidenceLevel) ?? "low",
    reasons: JSON.parse(row.reasonsJson || "[]"),
    poc: row.poc,
    vah: row.vah,
    val: row.val,
    delta: row.delta,
    imbalanceSummary: row.imbalanceSummary,
    marketStructureDirection: (row.marketStructureDirection as MarketStructureDirection) ?? "neutral",
  };
}

export class D1SignalLogStore implements SignalLogStore {
  constructor(private readonly db: D1Database) {}

  async insert(entry: SignalLogEntry): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO signals
          (symbol, timestamp, window_ms, candle_window_start, entry_price, direction, score,
           confidence_level, reasons_json, poc, vah, val, delta, imbalance_summary, market_structure_direction)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .bind(
        entry.symbol,
        entry.timestamp,
        entry.windowMs,
        entry.candleWindowStart,
        entry.entryPrice,
        entry.direction,
        entry.score,
        entry.confidenceLevel,
        JSON.stringify(entry.reasons),
        entry.poc,
        entry.vah,
        entry.val,
        entry.delta,
        entry.imbalanceSummary,
        entry.marketStructureDirection
      )
      .run();
  }

  async latestTimestamp(symbol: string): Promise<number | null> {
    const row = await this.db
      .prepare("SELECT MAX(timestamp) as maxTs FROM signals WHERE symbol = ?1")
      .bind(symbol)
      .first<{ maxTs: number | null }>();
    return row?.maxTs ?? null;
  }

  async queryRange(symbol: string, fromMs: number, toMs: number): Promise<SignalLogEntry[]> {
    const { results } = await this.db
      .prepare(
        `SELECT symbol, timestamp, window_ms as windowMs, candle_window_start as candleWindowStart,
                entry_price as entryPrice, direction, score, confidence_level as confidenceLevel,
                reasons_json as reasonsJson, poc, vah, val, delta,
                imbalance_summary as imbalanceSummary, market_structure_direction as marketStructureDirection
         FROM signals
         WHERE symbol = ?1 AND timestamp >= ?2 AND timestamp <= ?3
         ORDER BY timestamp ASC`
      )
      .bind(symbol, fromMs, toMs)
      .all<SignalRow>();
    return results.map(rowToEntry);
  }

  async deleteOlderThan(cutoffMs: number): Promise<void> {
    await this.db.prepare("DELETE FROM signals WHERE timestamp < ?").bind(cutoffMs).run();
  }
}

/** Fallback em memória — só para desenvolvimento local (ver bar-repository.ts). */
export class InMemorySignalLogStore implements SignalLogStore {
  private readonly entries: SignalLogEntry[] = [];

  async insert(entry: SignalLogEntry): Promise<void> {
    this.entries.push({ ...entry });
  }

  async latestTimestamp(symbol: string): Promise<number | null> {
    const matching = this.entries.filter((e) => e.symbol === symbol);
    if (matching.length === 0) return null;
    return Math.max(...matching.map((e) => e.timestamp));
  }

  async queryRange(symbol: string, fromMs: number, toMs: number): Promise<SignalLogEntry[]> {
    return this.entries
      .filter((e) => e.symbol === symbol && e.timestamp >= fromMs && e.timestamp <= toMs)
      .sort((a, b) => a.timestamp - b.timestamp);
  }

  async deleteOlderThan(cutoffMs: number): Promise<void> {
    for (let i = this.entries.length - 1; i >= 0; i--) if (this.entries[i].timestamp < cutoffMs) this.entries.splice(i, 1);
  }
}
