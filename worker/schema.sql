-- Esquema do banco D1 do Trade Binance. Rodar UMA vez no banco real:
--   npx wrangler d1 execute trade-binance-db --remote --file=./schema.sql
-- (É seguro rodar de novo: tudo usa IF NOT EXISTS.)
--
-- Orçamento do plano grátis do D1 (100 mil linhas gravadas e 5 milhões
-- lidas por dia, 500 MB): o desenho abaixo grava ~10 mil linhas/dia e
-- apaga dados antigos automaticamente (retenção no Worker).

-- Barras de 1 minuto com perfil de volume (ver engines/bars/minute-bars-core.ts).
-- Substitui a antiga tabela de negócios individuais, que estourava a cota
-- grátis em ~1 hora. WITHOUT ROWID: cada gravação escreve uma única linha.
CREATE TABLE IF NOT EXISTS minute_bars (
  symbol TEXT NOT NULL,
  minute INTEGER NOT NULL,
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  buy_volume REAL NOT NULL,
  sell_volume REAL NOT NULL,
  trade_count INTEGER NOT NULL,
  first_trade_id TEXT NOT NULL,
  last_trade_id TEXT NOT NULL,
  last_trade_ts INTEGER NOT NULL,
  bin_size REAL NOT NULL,
  levels_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (symbol, minute)
) WITHOUT ROWID;

-- Respostas prontas (análise do minuto, estatística de padrões): uma
-- leitura de 1 linha em vez de recalcular a cada visita ao painel.
CREATE TABLE IF NOT EXISTS response_cache (
  key TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;

-- Histórico de sinais do Confluence Score, gravado UMA vez por minuto
-- pelo próprio Worker (configuração fixa) quando a barra do minuto fecha.
-- Antes era gravado quando alguém abria o painel, com parâmetros escolhidos
-- por quem fazia a requisição — o histórico podia ser distorcido.
CREATE TABLE IF NOT EXISTS signals (
  id INTEGER PRIMARY KEY,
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

-- Eventos do robô (connector/src/bot): sinais, entradas recusadas (e por
-- quê), posições, falhas de proteção, relatórios. Nenhuma chave de API.
CREATE TABLE IF NOT EXISTS bot_events (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('paper', 'testnet', 'live')),
  symbol TEXT NOT NULL,
  type TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  message TEXT NOT NULL,
  data_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_bot_events_ts ON bot_events (ts);
CREATE INDEX IF NOT EXISTS idx_bot_events_type_ts ON bot_events (type, ts);

-- Memória de padrões: cada ocorrência REAL de um padrão de vela ou sinal
-- de estratégia, com o contexto dos indicadores e o desfecho medido.
-- mfe_r = maior excursão a favor (em R) ANTES do stop — permite calcular o
-- resultado de qualquer alvo. A chave única impede duplicar reenvios.
CREATE TABLE IF NOT EXISTS pattern_occurrences (
  id INTEGER PRIMARY KEY,
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('candle', 'strategy')),
  pattern TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('LONG', 'SHORT')),
  signal_time INTEGER NOT NULL,
  trend TEXT NOT NULL,
  rsi TEXT NOT NULL,
  volatility TEXT NOT NULL,
  volume TEXT NOT NULL,
  rangepos TEXT NOT NULL,
  funding TEXT NOT NULL,
  risk_pct REAL NOT NULL,
  mfe_r REAL NOT NULL,
  stopped INTEGER NOT NULL,
  stop_r REAL NOT NULL,
  end_r REAL NOT NULL,
  hold_candles INTEGER NOT NULL,
  UNIQUE (symbol, interval, pattern, direction, signal_time)
);

CREATE INDEX IF NOT EXISTS idx_pattern_occ_combo_time ON pattern_occurrences (symbol, interval, signal_time);

-- Configurações do robô editadas no aplicativo (uma linha só).
-- Só ajustes de SELEÇÃO de sinais: modo, risco e chaves nunca ficam aqui.
CREATE TABLE IF NOT EXISTS bot_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  settings_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Botão de emergência / desconectar conta (uma linha só). O Worker também
-- cria esta tabela sozinho se faltar, mas rodar o schema deixa tudo explícito.
CREATE TABLE IF NOT EXISTS bot_control (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  halt TEXT NOT NULL,
  disconnect INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  stop_all INTEGER NOT NULL DEFAULT 0,
  mode TEXT
);

-- Quem está trabalhando agora: um status por robô/coletor (o connector envia a cada ~30 s).
CREATE TABLE IF NOT EXISTS bot_status (
  bot_id TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Gasto da Claude por mês (UTC), em dólar.
CREATE TABLE IF NOT EXISTS ai_spend (month TEXT PRIMARY KEY, usd REAL NOT NULL);

-- Conta DEMO do modo Paper (uma linha só): saldo virtual, resultado, taxas, funding e posições simuladas.
CREATE TABLE IF NOT EXISTS paper_account (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Entradas manuais na conta demo (Paper): o painel pede, o robô executa e devolve o resultado.
CREATE TABLE IF NOT EXISTS manual_orders (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  direction TEXT NOT NULL,
  value_usd REAL NOT NULL,
  interval TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  message TEXT,
  resolved_at INTEGER,
  ref_price REAL,
  max_slip_pct REAL,
  action TEXT,
  execute_at INTEGER,
  exit_at INTEGER
);

-- Programador de entrada pela seta (modo manual, conta demo): ligado/desligado, tempo, valor e opções.
CREATE TABLE IF NOT EXISTS auto_entry (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Segurança (auditoria 2026-12): tentativas de senha e trilha de auditoria.
-- Não guardam IP nem senha: a chave é um HMAC do IP.
CREATE TABLE IF NOT EXISTS auth_failures (
  key TEXT PRIMARY KEY,
  fails INTEGER NOT NULL,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  ip_hash TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_log_ts ON audit_log (ts);

-- Leitor de mercado com IA: ligado/desligado, tempo e horário do último pedido de leitura.
CREATE TABLE IF NOT EXISTS ai_watch (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL,
  tf TEXT NOT NULL,
  scan_at INTEGER NOT NULL
);
