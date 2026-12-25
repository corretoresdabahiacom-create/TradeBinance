# Robô Trader IA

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
**Desconectar conta**, **PARAR TUDO** e **Liberar** (pedem o `ADMIN_TOKEN`), o cartão **Enquanto você esteve fora** e o botão
**Instalar app** (ícone na área de trabalho e no celular).

- **PARAR TUDO**: todos os robôs fecham as posições que abriram, largam a conta, param de ler candles e de enviar dados;
  consultam o painel por 1 minuto e depois **param de perguntar** (religar: Religar tudo + reiniciar o serviço no Railway, ou
  `STOP_WAKE_MINUTES`). **Religar tudo** nunca começa a operar: o robô volta **pausado** até você usar **Liberar**.
- **Modo Paper / Testnet / Real** escolhido manualmente, e só com PARAR TUDO ativo (PARAR TUDO → escolher modo → Religar tudo →
  Liberar). O robô nunca troca de modo sozinho; o padrão é **Paper** (`TRADING_MODE` não escolhe mais o modo). Testnet e Real só
  ligam se o connector tiver as chaves (`BINANCE_TESTNET_API_KEY/SECRET`; `BINANCE_API_KEY/SECRET` + `LIVE_TRADING_CONFIRM`).
- **Paper = conta demo**: saldo virtual persistente (no Worker), entradas/saídas pelo livro de ofertas real, taxa 0,05%/lado,
  margem isolada com liquidação aproximada, funding real a cada 8 h, posições restauradas após reinício. Limites: sem fila de
  ordens/latência real, funding com preço do candle. “Zerar conta demo” só com PARAR TUDO.
- **Gráfico de velas** (15 min / 1 h) SEMPRE com dados oficiais da Binance Futures: WebSocket kline + aggTrade (cada negócio, redesenho
  a cada quadro); sem WebSocket, REST da Binance contínuo (~4/s, limite seguro); sem resposta, aviso e nova tentativa a cada 10 s; navegador sem acesso à Binance, ponte do Worker (`/api/binance/:symbol/klines`, só repassa a Binance). Nunca outra fonte com entradas/saídas do robô, posição aberta (entrada, stop,
  alvo) e a faixa “onde entrar” quando há sinal recente. **Entrada manual** na conta demo (Paper): compra/venda, valor em USDT e tempo
  15 min ou 1 h; stop 1,5× ATR, alvo 2× o risco; pedido vale 2 min. **Modo claro** no botão do topo (padrão escuro).
- **Barra de operação colada às velas** (COMPRAR · valor · VENDER, posição aberta com resultado ao vivo e **Fechar posição**). **Robô manual:
  catalogar e agendar** (horários 15m/1h com velas reais, lista copiável, colar e agendar com saída no fechamento da vela).
- **Comprar/Vender com 1 clique** logo abaixo do gráfico (destravar por 30 min; valor começa em 0). **Robô e sinais**: Iniciar/Finalizar,
  valor por operação (0 = só sinaliza), horário (Brasília), catálogo de sinais por período. **Vela em movimento**: pré-sinal aos 5/10 min
  (15m) e 20/40 min (1h); o robô testa no histórico real de 1 min e só entra antes do fechamento em combinações aprovadas e com a opção ligada.
  Todos os cartões começam recolhidos.
- **Tempos e atrasos medidos** (vela→decisão, stream, ordem/consulta, slippage, Binance→tela) em “Tempos medidos”. Antes de cada entrada (robô e
  manual, todos os modos) o robô desconta taxa + spread + deslocamento no pior caso; recusa se os custos comerem mais da metade do alvo e
  antecipa o alvo quando a saída escorrega além do backtest. Ciclo logo após o fechamento da vela; entrada manual com preço do clique e tolerância.
- A linha **Trabalhando agora** mostra cada robô (modo, símbolo, intervalos, estado, posições, “visto há…”).

## Avisos

Sinal novo de 15 minutos → aviso 🟠 no Telegram, WhatsApp e celular/PC. Robô em conta real com o app fechado → alerta 🔴.
Configuração em `Ajuda → Avisos: Telegram, WhatsApp e notificação no celular`. Teste: `npm run notify:test` (pasta `connector`).

## Regras do projeto
- Nenhum dado simulado em produção. Sem dado real → o painel mostra `Sem dados`.
- Nenhuma posição sem stop: o robô vigia qualquer estado incerto até ter certeza.
- Taxa de acerto sempre com a amostra (n), a taxa ajustada e o mínimo provável.
- Só o saldo livre da banca (1×): nunca dinheiro emprestado. O modelo do painel (conservador, moderado, agressivo) nunca passa do teto do Railway.
- Teto de risco e chaves só nas variáveis do connector. O painel escolhe o modo (Paper/Testnet/Real), mas nunca concede acesso a dinheiro: sem chave e sem `LIVE_TRADING_CONFIRM` no connector, o Real não liga.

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

## Seguranca e privacidade
Veja `docs/SEGURANCA.md` (auditoria, matriz de requisitos, senhas, backup), `docs/LGPD-MAPEAMENTO-DE-DADOS.md`, `docs/PLANO-DE-RESPOSTA-A-INCIDENTES.md` e os rascunhos em `docs/juridico/` (validar com advogado antes de publicar). Recomendado: definir `READ_TOKEN`.
