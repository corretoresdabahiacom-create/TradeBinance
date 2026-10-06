# Plataforma de Análise de Mercado (Volume Profile / Order Flow)

Plataforma web de análise de mercado baseada em dados reais da Binance Futures.
Ver documentação completa da arquitetura em `docs/ARCHITECTURE.md`.

## Regras absolutas
- Nenhum `Math.random()` ou dado simulado em produção.
- Sem conexão com a fonte -> exibir `SEM DADOS` / `DESCONECTADO`.
- Todo cálculo deve ser reproduzível a partir de trades reais.
- Taxas históricas só aparecem após backtesting documentado + amostra.

## Estrutura
- `frontend/` — React + TypeScript + Vite (Cloudflare Pages)
- `worker/` — Cloudflare Worker + Durable Objects (gateway, engines)
- `docs/` — arquitetura e decisões técnicas

## Estado atual
Todos os 8 engines estão implementados, testados e **conectados** via
`worker/src/analysis/market-analysis-pipeline.ts` e a rota
`GET /api/analysis/:symbol/summary`. O gateway persiste trades reais em
D1 (com fallback automático em memória se D1 ainda não estiver
configurado). Falta: criar o banco D1 real na sua conta Cloudflare e
validar tudo com tráfego real da Binance — ver
`docs/PRODUCTION_CHECKLIST.md`.
