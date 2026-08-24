# gateway

Durable Object 'MarketDataGateway'. Único ponto de contato com a Binance
Futures WebSocket. Responsável por: conexão, normalização de trades para
MarketTrade, deduplicação por tradeId, detecção de gaps, backoff de
reconexão, backfill via REST, logs estruturados.

Implementação prevista para a Etapa 2. Vazio propositalmente.
