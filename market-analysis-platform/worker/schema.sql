-- Schema do banco D1 usado para armazenar trades reais recebidos da
-- Binance. Rodar com:
--   wrangler d1 create market-analysis-db
--   wrangler d1 execute market-analysis-db --file=./schema.sql
-- Depois preencher database_id em wrangler.toml e descomentar o binding.

CREATE TABLE IF NOT EXISTS trades (
  trade_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  price REAL NOT NULL,
  quantity REAL NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  timestamp INTEGER NOT NULL,
  PRIMARY KEY (symbol, trade_id)
);

-- Índice essencial: todas as consultas dos engines filtram por símbolo e
-- por intervalo de tempo (sessão / últimas X horas / período customizado).
CREATE INDEX IF NOT EXISTS idx_trades_symbol_timestamp ON trades (symbol, timestamp);

-- Registro histórico de sinais (Confluence Score) já calculados em tempo
-- real. Sem isto, "assertividade" nunca poderia ser medida de verdade —
-- o Backtesting Engine (Etapa 10) precisa de setups históricos reais, e
-- não existia nenhum mecanismo gravando o que o sistema já "pensou" no
-- passado. Um sinal só é gravado quando confluence.direction != "neutral"
-- e confluence.insufficientData == false (ver worker/src/index.ts).
CREATE TABLE IF NOT EXISTS signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  window_ms INTEGER NOT NULL,
  candle_window_start INTEGER NOT NULL,
  entry_price REAL NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('bullish', 'bearish')),
  score REAL NOT NULL,
  confidence_level TEXT NOT NULL,
  reasons_json TEXT NOT NULL,
  poc REAL,
  vah REAL,
  val REAL,
  delta REAL NOT NULL,
  imbalance_summary TEXT,
  market_structure_direction TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_signals_symbol_timestamp ON signals (symbol, timestamp);
