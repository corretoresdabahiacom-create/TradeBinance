import type { MinuteBar } from "../engines/bars/minute-bars";

/**
 * Armazenamento das barras de 1 minuto (ver engines/bars/minute-bars-core.ts).
 *
 * Custo no D1 grátis (100 mil linhas gravadas/dia, 5 milhões lidas/dia):
 *  - a tabela é WITHOUT ROWID com chave (symbol, minute): cada gravação
 *    escreve 1 linha (sem índice extra);
 *  - o connector regrava a barra do minuto corrente a cada ~15 s e a barra
 *    fechada uma vez: ~5 mil linhas gravadas/dia por símbolo;
 *  - a análise lê ~60 linhas por minuto: ~90 mil linhas lidas/dia.
 */
export interface BarStore {
  upsert(bars: MinuteBar[]): Promise<number>;
  /** Barras completas (com faixas de preço) entre [fromMinute, toMinute]. */
  range(symbol: string, fromMinute: number, toMinute: number): Promise<MinuteBar[]>;
  /** Só OHLC (sem as faixas) — para backtest, barato de ler. */
  ohlc(symbol: string, fromMinute: number, toMinute: number): Promise<Array<Pick<MinuteBar, "minute" | "open" | "high" | "low" | "close" | "buyVolume" | "sellVolume" | "tradeCount">>>;
  /** Últimas barras (sem as faixas), da mais nova para a mais velha. */
  latest(symbol: string, n: number): Promise<Array<Omit<MinuteBar, "levels"> & { updatedAt: number }>>;
  deleteOlderThan(cutoffMinute: number): Promise<number>;
}

interface BarRow {
  symbol: string;
  minute: number;
  open: number;
  high: number;
  low: number;
  close: number;
  buy_volume: number;
  sell_volume: number;
  trade_count: number;
  first_trade_id: string;
  last_trade_id: string;
  last_trade_ts: number;
  bin_size: number;
  levels_json?: string;
  updated_at: number;
}

function rowToBar(r: BarRow): MinuteBar {
  let levels: MinuteBar["levels"] = [];
  if (r.levels_json) {
    try {
      levels = JSON.parse(r.levels_json) as MinuteBar["levels"];
    } catch {
      levels = []; // linha corrompida: a barra entra sem perfil, nunca derruba a análise
    }
  }
  return {
    symbol: r.symbol,
    minute: r.minute,
    open: r.open,
    high: r.high,
    low: r.low,
    close: r.close,
    buyVolume: r.buy_volume,
    sellVolume: r.sell_volume,
    tradeCount: r.trade_count,
    firstTradeId: r.first_trade_id,
    lastTradeId: r.last_trade_id,
    lastTradeTs: r.last_trade_ts,
    binSize: r.bin_size,
    levels,
  };
}

const LIGHT_COLUMNS =
  "symbol, minute, open, high, low, close, buy_volume, sell_volume, trade_count, first_trade_id, last_trade_id, last_trade_ts, bin_size, updated_at";

export class D1BarStore implements BarStore {
  constructor(private readonly db: D1Database) {}

  async upsert(bars: MinuteBar[]): Promise<number> {
    if (bars.length === 0) return 0;
    const now = Date.now();
    const stmt = this.db.prepare(
      `INSERT INTO minute_bars (symbol, minute, open, high, low, close, buy_volume, sell_volume, trade_count,
         first_trade_id, last_trade_id, last_trade_ts, bin_size, levels_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (symbol, minute) DO UPDATE SET
         open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close,
         buy_volume = excluded.buy_volume, sell_volume = excluded.sell_volume, trade_count = excluded.trade_count,
         first_trade_id = excluded.first_trade_id, last_trade_id = excluded.last_trade_id,
         last_trade_ts = excluded.last_trade_ts, bin_size = excluded.bin_size,
         levels_json = excluded.levels_json, updated_at = excluded.updated_at
       WHERE excluded.trade_count >= minute_bars.trade_count`
    );
    // Nunca troca uma barra por uma versão com MENOS negócios (reenvio atrasado).
    const res = await this.db.batch(
      bars.map((b) =>
        stmt.bind(
          b.symbol,
          b.minute,
          b.open,
          b.high,
          b.low,
          b.close,
          b.buyVolume,
          b.sellVolume,
          b.tradeCount,
          b.firstTradeId,
          b.lastTradeId,
          b.lastTradeTs,
          b.binSize,
          JSON.stringify(b.levels),
          now
        )
      )
    );
    return res.reduce((a, r) => a + Number((r as { meta?: { changes?: number } }).meta?.changes ?? 0), 0);
  }

  async range(symbol: string, fromMinute: number, toMinute: number): Promise<MinuteBar[]> {
    const { results } = await this.db
      .prepare(`SELECT ${LIGHT_COLUMNS}, levels_json FROM minute_bars WHERE symbol = ? AND minute >= ? AND minute <= ? ORDER BY minute ASC`)
      .bind(symbol, fromMinute, toMinute)
      .all<BarRow>();
    return (results ?? []).map(rowToBar);
  }

  async ohlc(symbol: string, fromMinute: number, toMinute: number) {
    const { results } = await this.db
      .prepare(`SELECT ${LIGHT_COLUMNS} FROM minute_bars WHERE symbol = ? AND minute >= ? AND minute <= ? ORDER BY minute ASC`)
      .bind(symbol, fromMinute, toMinute)
      .all<BarRow>();
    return (results ?? []).map((r) => {
      const b = rowToBar(r);
      return { minute: b.minute, open: b.open, high: b.high, low: b.low, close: b.close, buyVolume: b.buyVolume, sellVolume: b.sellVolume, tradeCount: b.tradeCount };
    });
  }

  async latest(symbol: string, n: number) {
    const { results } = await this.db
      .prepare(`SELECT ${LIGHT_COLUMNS} FROM minute_bars WHERE symbol = ? ORDER BY minute DESC LIMIT ?`)
      .bind(symbol, n)
      .all<BarRow>();
    return (results ?? []).map((r) => {
      const { levels: _l, ...rest } = rowToBar(r);
      return { ...rest, updatedAt: r.updated_at };
    });
  }

  async deleteOlderThan(cutoffMinute: number): Promise<number> {
    const r = await this.db.prepare("DELETE FROM minute_bars WHERE minute < ?").bind(cutoffMinute).run();
    return Number(r.meta?.changes ?? 0);
  }
}

/**
 * Fallback em memória — SÓ para desenvolvimento local (wrangler dev sem D1).
 * Em produção o Worker recusa rodar sem D1 (ver index.ts), porque cada
 * instância teria a sua própria memória e o painel veria dados diferentes
 * do connector.
 */
export class InMemoryBarStore implements BarStore {
  private readonly bars = new Map<string, MinuteBar & { updatedAt: number }>();
  private static readonly MAX_BARS = 7 * 1440 * 2;

  async upsert(bars: MinuteBar[]): Promise<number> {
    let n = 0;
    for (const b of bars) {
      const key = `${b.symbol}|${b.minute}`;
      const prev = this.bars.get(key);
      if (prev && prev.tradeCount > b.tradeCount) continue;
      this.bars.set(key, { ...b, levels: b.levels.map((l) => ({ ...l })), updatedAt: Date.now() });
      n++;
    }
    if (this.bars.size > InMemoryBarStore.MAX_BARS) {
      const keys = [...this.bars.entries()].sort((a, b) => a[1].minute - b[1].minute).map(([k]) => k);
      for (const k of keys.slice(0, this.bars.size - InMemoryBarStore.MAX_BARS)) this.bars.delete(k);
    }
    return n;
  }

  private select(symbol: string, from: number, to: number) {
    return [...this.bars.values()].filter((b) => b.symbol === symbol && b.minute >= from && b.minute <= to).sort((a, b) => a.minute - b.minute);
  }

  async range(symbol: string, fromMinute: number, toMinute: number): Promise<MinuteBar[]> {
    return this.select(symbol, fromMinute, toMinute).map(({ updatedAt: _u, ...b }) => ({ ...b, levels: b.levels.map((l) => ({ ...l })) }));
  }

  async ohlc(symbol: string, fromMinute: number, toMinute: number) {
    return this.select(symbol, fromMinute, toMinute).map((b) => ({
      minute: b.minute,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      buyVolume: b.buyVolume,
      sellVolume: b.sellVolume,
      tradeCount: b.tradeCount,
    }));
  }

  async latest(symbol: string, n: number) {
    return this.select(symbol, -Infinity, Infinity)
      .reverse()
      .slice(0, n)
      .map(({ levels: _l, ...rest }) => rest);
  }

  async deleteOlderThan(cutoffMinute: number): Promise<number> {
    let n = 0;
    for (const [k, b] of this.bars) {
      if (b.minute < cutoffMinute) {
        this.bars.delete(k);
        n++;
      }
    }
    return n;
  }
}
