# Market Analysis Connector

Processo Node.js de vida longa que mantém a conexão WebSocket real com a
Binance Futures (BTCUSDT, aggTrade stream) e envia os trades recebidos,
em lote, para o Worker salvar no D1.

Existe porque Cloudflare Workers (no plano Free) não suportam Durable
Objects, e só um Durable Object conseguiria manter uma conexão WebSocket
outbound viva 24/7 dentro do próprio Worker. Este processo roda fora da
Cloudflare e faz esse papel — a mesma responsabilidade que o antigo
`MarketDataGateway` (Durable Object) tinha, só que fora do Workers.

## Como rodar localmente

```bash
npm install
cp .env.example .env
# edite o .env com o INGEST_TOKEN combinado com o Worker
npm start
```

Precisa do Worker já rodando (`cd ../worker && npm run dev`) antes de
iniciar o connector, para ter para onde enviar os trades.

## Hospedagem 24/7: Railway (gratuito, com ressalva)

Pesquisei Fly.io e Railway em agosto de 2026. **Nenhum dos dois tem mais
um plano gratuito garantido para sempre** — isso muda com frequência.
Decisão tomada: **Railway**, porque depois do trial de 30 dias (US$5 de
crédito) ele cai para um "Free Plan" contínuo de US$1/mês de crédito,
sem pedir cartão — e este connector é leve o bastante (só mantém uma
conexão WebSocket e manda lotes pequenos a cada 5s) para provavelmente
caber nesse limite. Fly.io não tem mais opção equivalente (só 2h/7 dias
de trial, depois exige cartão).

**Isso não é uma garantia permanente.** Se o Railway mudar de novo a
política (como já fez antes), ou se o uso real ultrapassar US$1/mês em
algum mês mais agitado (muitos backfills, reconexões), pode gerar cobrança
pequena ou suspensão do serviço até você agir. Monitore o painel de
billing do Railway de vez em quando.

### Passo a passo para publicar no Railway

1. Crie uma conta em https://railway.com (pode usar login do GitHub).
2. No dashboard, clique em **New Project** → **Deploy from GitHub repo**
   → selecione o repositório `TradeBinance`.
3. Nas configurações do serviço criado, defina:
   - **Root Directory**: `connector`
   - Railway detecta Node.js automaticamente (via `package.json`) e roda
     `npm install` seguido de `npm start` — nenhuma configuração extra
     de build é necessária.
4. Em **Variables**, adicione:
   ```
   SYMBOL=BTCUSDT
   WORKER_URL=https://<seu-worker>.workers.dev
   INGEST_TOKEN=<o mesmo valor configurado no worker via wrangler secret put>
   ```
   (o `WORKER_URL` só funciona depois que você tiver feito `wrangler deploy`
   do worker — localhost não é alcançável pelo Railway.)
5. Clique em **Deploy**. Acompanhe os logs — devem aparecer as mesmas
   linhas estruturadas que aparecem localmente (`"Conectado ao stream
   real da Binance"`, depois `"Lote de N trades enviado ao Worker"`).
6. Depois de confirmar que está funcionando, o processo fica rodando
   sozinho — não precisa mais do seu PC ligado.

## O que ele garante

- Conexão real, reconexão com backoff exponencial, heartbeat contra
  conexão "morta".
- Deduplicação de trades (`TradeSequenceTracker`).
- Detecção de gaps de sequência e backfill real via REST da Binance.
- Nunca inventa trade: se a Binance não tiver o dado, o gap fica
  registrado no log, não preenchido.
- Envio em lote (a cada 5s) para não sobrecarregar o Worker com um
  request por trade.
- Flush final ao receber SIGINT/SIGTERM (Ctrl+C ou redeploy no Railway),
  para não perder o lote pendente ao encerrar.

## Robô de sinais e execução (opcional, desligado por padrão)

O mesmo processo pode rodar o robô (`BOT_ENABLED=true`). Ordem segura:

1. **Backtest com dados reais** (no seu PC, fora dos EUA):
   `npm run backtest -- --symbols BTCUSDT --intervals 15m,1h --days 90`
   → mostra, para cada estratégia, n de operações, acerto, PF e E[R] na
   validação, e quais são elegíveis. Se nenhuma for elegível, o robô
   **não opera** — isso é o comportamento correto, não um defeito.
   O modo também pode ser trocado **no painel** (barra de controle → Modo); `TRADING_MODE`
   é só o modo inicial. O Real entra pausado e a troca espera posições abertas fecharem.
2. **Modo papel** (`TRADING_MODE=paper`): preços reais, nenhuma ordem.
   Deixe rodar alguns dias e acompanhe no painel "Robô e sinais".
3. **Testnet** (`TRADING_MODE=testnet`): chaves criadas no **Demo Trading**
   de Futuros da Binance (são diferentes das reais) em `BINANCE_TESTNET_API_KEY/SECRET`
   (sem elas vale `BINANCE_API_KEY/SECRET`). O endereço padrão é o
   oficial atual, `https://demo-fapi.binance.com`; chaves antigas do
   testnet.binancefuture.com funcionam com
   `BINANCE_TESTNET_URL=https://testnet.binancefuture.com`.
4. **Real** (`TRADING_MODE=live`): exige
   `LIVE_TRADING_CONFIRM=EU_ENTENDO_QUE_E_DINHEIRO_REAL`.

Configuração da chave de API real:
- Marque **apenas** "Enable Reading" e "Enable Futures".
  **Nunca** "Enable Withdrawals".
- Restrinja a chave ao IP do servidor (Railway → Settings → Networking,
  ou use uma subconta dedicada só com o valor que aceita arriscar).
- Conta de Futuros em **One-way Mode** (o robô recusa Hedge Mode).
- No Railway, a região do serviço precisa ser **EU West (Amsterdã)** —
  a Binance responde HTTP 451 para servidores nos EUA.
- Chaves só nas variáveis do Railway / `.env` (que está no `.gitignore`).
  Elas nunca vão para o Worker nem para o frontend, e nunca são logadas.

Todas as variáveis, padrões e limites rígidos (risco ≤ 2%/operação,
alavancagem ≤ 10x, perda diária ≤ 10%) estão em `.env.example`.

Se aparecer um **alerta crítico** no painel: abra a Binance e confira a
posição e o stop manualmente. O símbolo fica bloqueado até você
resolver e reiniciar o connector.

## Memória de padrões (sinais que aprendem com o histórico)

Com o robô ligado, cada candle fechado é examinado em busca de padrões
de vela (engolfo, martelo, estrela cadente, doji, inside/outside bar,
marubozu, estrela da manhã/tarde, três soldados/corvos) e dos sinais das
estratégias. Cada ocorrência é salva com o contexto dos indicadores
(tendência, RSI, volatilidade, volume, posição no range, funding) e com
o que o preço fez depois. Quando o mesmo padrão volta no mesmo contexto e
o histórico dele passa no filtro, sai um **SINAL DE ENTRADA** no painel.

Filtro (editável no aplicativo, painel "Editar robô"):
- acerto mínimo do padrão (padrão 70%) e amostra mínima (padrão 20);
- o "mínimo provável" do acerto (limite de Wilson 90%) precisa ficar
  acima da taxa de empate do alvo escolhido;
- resultado médio positivo depois de taxas e slippage.

Dois perfis: **Equilibrado** (alvo 1R) e **Alta taxa de acerto** (alvo
0,5R). Ao iniciar, a memória é formada com `PATTERN_HISTORY_DAYS` de
candles reais e um walk-forward mostra, para cada limiar de acerto, quantas
entradas por semana sobram e qual acerto foi REALIZADO fora da amostra.

Operar esses sinais é opcional: desligado por padrão no aplicativo, e em
testnet/real ainda exige `PATTERN_TRADING_ALLOWED=true` no `.env`.


## Vigilância de posições (auditoria de out/2026)

Nenhuma posição pode ficar sem stop. Se uma entrada não puder ser
confirmada (rede caiu, resposta perdida, leitura atrasada da Binance), o
símbolo entra em vigilância: a cada ciclo o robô lê a posição, garante o
stop (o da operação ou, para posição sem dono, um stop de emergência a
`ORPHAN_STOP_PCT`), fecha a mercado se o stop for impossível, reassume
posições próprias após reinício (pelos ids das ordens) e só libera o
símbolo após confirmar 3 vezes que está zerado. Ver
`src/bot/executors.ts` (`guard`) e `src/__tests__/guard.test.ts`.

## Barras de 1 minuto

O connector não envia mais cada negócio ao Worker (isso estourava a cota
grátis do D1 em ~1 hora). `src/bars/aggregator.ts` soma os negócios reais
em barras de 1 minuto com o volume por faixa de preço e envia a cada 15 s,
em partes, um envio por vez, com teto de memória. `src/bars/minute-bars-core.ts`
é idêntico ao do Worker (um teste garante).
