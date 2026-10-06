# Trade Binance

Painel de análise de fluxo (Volume Profile / Order Flow) e robô de sinais
e execução para **Binance USDⓈ-M Futures**, com dados reais.

> Não é recomendação de investimento. Nenhum resultado é garantido. Comece
> em modo papel, depois testnet, e só use dinheiro que aceita perder.

## Como funciona

```
Binance ──(negócios ao vivo)──▶ connector (Railway, Europa)
                                  │  agrega em barras de 1 minuto
                                  │  robô: sinais, memória de padrões, ordens com stop
                                  ▼
                               Worker (Cloudflare, plano grátis) ──▶ banco D1
                                  │  análise recalculada 1× por minuto
                                  ▼
                               Painel (Cloudflare Pages)
```

- `connector/` — Node.js. Conexão real com a Binance, barras de 1 minuto, robô.
- `worker/` — Cloudflare Worker sem estado + D1. API, análise, histórico.
- `frontend/` — React + Vite. O painel, com a **Central de Ajuda** (botão Ajuda).
- `docs/` — arquitetura, checklist de produção e o relatório da auditoria.

## Controle de emergência e app instalado

O robô roda na nuvem (Railway): o computador não precisa ficar ligado. No painel há **Pausar**, **EMERGÊNCIA**,
**Desconectar conta** e **Liberar** (pedem o `ADMIN_TOKEN`), o cartão **Enquanto você esteve fora** e o botão
**Instalar app** (ícone na área de trabalho e no celular).

## Avisos

Sinal novo de 15 minutos → aviso 🟠 no Telegram, WhatsApp e celular/PC. Robô em conta real com o app fechado → alerta 🔴.
Configuração em `Ajuda → Avisos: Telegram, WhatsApp e notificação no celular`. Teste: `npm run notify:test` (pasta `connector`).

## Regras do projeto
- Nenhum dado simulado em produção. Sem dado real → o painel mostra `Sem dados`.
- Nenhuma posição sem stop: o robô vigia qualquer estado incerto até ter certeza.
- Taxa de acerto sempre com a amostra (n), a taxa ajustada e o mínimo provável.
- Modo, risco, alavancagem e chaves só nas variáveis do connector — o painel não mexe nisso.

## Passo a passo
Está completo dentro do aplicativo (botão **Ajuda → Instalação**) e resumido aqui:

1. Node.js 20+ e Git; contas na Cloudflare, Railway, GitHub e Binance.
2. `npm install` em `connector/`, `worker/` e `frontend/`.
3. Banco: `npx wrangler login` → `npx wrangler d1 create trade-binance-db` →
   cole o `database_id` em `worker/wrangler.toml` →
   `npx wrangler d1 execute trade-binance-db --remote --file=./schema.sql`.
4. Senhas: `npx wrangler secret put INGEST_TOKEN`, `ADMIN_TOKEN` (diferente) e,
   opcional, `READ_TOKEN`.
5. `npx wrangler deploy` (Worker) e Cloudflare Pages com `VITE_WORKER_URL` (painel).
6. Railway, região **EU West (Amsterdam)**, pasta `connector`, `npm start`,
   variáveis do `connector/.env.example` (comece com `TRADING_MODE=paper`) e
   `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30`.

### Teste local
```bash
cd worker && cp .dev.vars.example .dev.vars
npx wrangler d1 execute trade-binance-db --local --file=./schema.sql
npm run dev                         # http://localhost:8787
cd ../connector && cp .env.example .env && npm start
cd ../frontend && npm run dev       # http://localhost:5173
```

## Testes
`npx vitest run` em cada pasta (connector, worker, frontend). Ver
`docs/AUDITORIA-2026-10.md` para o que foi auditado e corrigido.
