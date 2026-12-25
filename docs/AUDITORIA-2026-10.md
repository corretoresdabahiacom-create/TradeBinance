# Auditoria completa — Trade Binance (out/2026)

Quatro revisões independentes, uma para cada parte: integração com a
Binance e o robô, Worker e banco, telas, e assertividade/estatística. Cada
achado foi reproduzido (script ou teste) ou conferido na documentação
oficial antes de ser corrigido. Depois das correções, os cenários de falha
reproduzidos viraram testes permanentes.

## Resultado dos testes depois das correções

| Parte | Testes | Outras verificações |
|---|---|---|
| connector | 201 passando | `tsc` limpo; repros do revisor agora terminam com a posição protegida |
| worker | 197 passando | `tsc` limpo; `wrangler deploy --dry-run` (wrangler 4) ok; rodou no `workerd` local com D1 local |
| frontend | 6 passando | `tsc` + `vite build` ok; teste no navegador (1280 px e 360 px) |

## Críticos (corrigidos)

1. **Posição podia ficar aberta sem stop e ninguém tentava de novo.** Se a
   rede caísse no meio da entrada, o robô bloqueava o símbolo e nunca mais
   olhava. → *Vigilância de posições* (`connector/src/bot/executors.ts`,
   `guard`): a cada ciclo lê a posição, garante o stop, fecha se o stop for
   impossível, reassume posições próprias e só libera após 3 leituras
   zeradas. Testes: `guard.test.ts`.
2. **Leitura atrasada da Binance cancelava o stop de uma posição executada.**
   → usa a quantidade executada da resposta da ordem, insiste nas leituras
   com pausa e nunca cancela o stop nesse caminho.
3. **O banco grátis estourava em ~1 hora.** Cada negócio virava 3 linhas
   gravadas no D1 (cota: 100 mil/dia). → barras de 1 minuto agregadas no
   connector (~1 linha/minuto) e retenção automática.
4. **Telas de análise passavam do limite de CPU grátis (10 ms) e da
   memória.** → análise calculada uma vez por minuto (no fechamento da
   barra) e guardada pronta; o painel só lê (~3–4 ms medidos no V8).
5. **Assertividade impossível com o stop curto.** Stop mediano de ~0,4% →
   custos de ~0,36R por operação; o alvo de 0,5R precisava de ~93% de
   acerto só para empatar, e o painel mostrava "73%". → stop mínimo da
   memória = maior entre 1,2 ATR e 0,6% do preço; perfil curto passou para
   0,75R; o empate exibido vem dos stops reais registrados.

## Altos (corrigidos)

- Chamadas à Binance sem tempo limite (até 5 min presas) → 10 s, tratado como "estado desconhecido".
- Desligar/atualizar o connector podia cortar uma entrada entre a ordem e o stop → espera o ciclo terminar.
- Buffer de negócios sem limite e reenvio do acúmulo inteiro → envio em partes, um por vez, teto de 1 dia.
- Recuperação de negócios perdidos nunca recuperava nada (formato REST ≠ stream) → guard próprio + paginação.
- Endereço da testnet desatualizado → `demo-fapi.binance.com` (doc oficial), com opção do antigo.
- "Acerto" que dava prejuízo depois das taxas → acerto exige resultado líquido positivo.
- Taxa exibida inflada por escolher a melhor entre centenas de combinações → taxa ajustada (encolhimento) + Wilson 95%.
- Aprovação do walk-forward passava por sorte com reavaliação a cada hora → aprovação estável (hoje, −7 e −14 dias). Em 40 mercados simulados sem vantagem e sem custos: 0 aprovações (antes ~30%).
- Painel fazia ~37 mil requisições/dia por aba e travava no limite → ~9/minuto, pausa com a aba escondida, espera crescente após erro.
- Requisição presa congelava o preço com status "recente" → tempo limite + idade do dado calculada no aparelho.
- Botão "Salvando…" travava após falha de rede → sempre volta, com mensagem.
- Worker publicado sem D1 usava memória dividida entre servidores → agora se recusa (503) com explicação.
- Exportar constantes no arquivo principal impedia o Worker de iniciar no runtime da Cloudflare (achado no teste com `workerd`) → só o handler é exportado; teste garante.

## Segunda rodada (revisão independente das correções)

Uma nova revisão, sem ter visto as correções sendo feitas, achou e foram corrigidos:

- Com `READ_TOKEN` ligado, o robô não conseguia ler as configurações e
  seguia com o padrão sem avisar → o connector lê com o `INGEST_TOKEN` e
  avisa quando não consegue ler.
- Configuração salva antes de um limite mudar voltava inteira ao padrão
  (religando estratégias desligadas) → os números são ajustados aos limites.
- A vigilância podia fechar a mercado uma posição MANUAL do usuário e não
  reconhecia stop-limite/stop móvel como proteção → posição que o robô não
  abriu nunca é fechada por ele (só recebe stop e alerta); todos os tipos de
  stop contam como proteção; ações do robô geram aviso imediato.
- O editor apagava edições não salvas ao reler as configurações (a cada 5
  min ou ao voltar para a aba) → só recarrega se o servidor mudou, e avisa.
- Token errado fazia descartar alertas críticos → 401/403 continuam na fila.
- Minuto extremo com faixas demais era recusado inteiro → faixas juntadas.
- Lote grande demais (413) travava o envio → divide o lote.
- Minuto fechado podia não disparar a análise com relógios diferentes entre
  Railway e Cloudflare → também conta quando o lote traz o minuto seguinte.
- Pré-visualização de padrões gravava uma linha de cache por combinação
  (abuso da cota) → só a consulta com os parâmetros salvos vai ao cache.
- Resposta da ordem com `executedQty 0` e status não final era tratada como
  "nada executou" → só status final (EXPIRED/CANCELED/REJECTED).
- Resposta perdida + nova tentativa de stop recusada podia fechar uma
  posição já protegida → qualquer stop no lado certo conta.
- Posição invertida no app → alerta crítico, sem alvo do lado errado.
- Resultado de posição vigiada ainda não publicado pela Binance → espera.
- Railway mata o processo na hora ao atualizar (padrão 0 s, conferido na
  documentação) → `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30` no guia.

## Médios e baixos (corrigidos)

Contabilidade de perdas de fechamentos de emergência; alvo não colocado
sem nova tentativa; modo papel mais otimista que o backtest (gap e
slippage de stop); limite de posições ignorando posições sem dono; fila de
eventos que se bloqueava e descartava alertas críticos; configuração
`BOT_KILL_SWITCH=on` lida como `false`; heartbeat do WebSocket; limites de
imbalance e absorção em escala errada; score usando o minuto em formação e
eventos de horas atrás; bordas das faixas de preço; `Math.max(...)` que
estourava a pilha; histórico de sinais gravável por qualquer requisição
pública; backtest sem custos e com sinais sobrepostos; profit factor em %
em vez de R; limitador por IP que travava quem insistia e vazava memória;
leitura pública de posições (agora há `READ_TOKEN` opcional); campos
numéricos que viravam 0 ao apagar; tooltips fora da tela no celular;
números sem formatação brasileira; erro numa seção apagava o painel inteiro;
`lightweight-charts` instalado sem uso; sem favicon.

## Controle de emergência, desconectar conta e app instalável (2026-10-06)

- **Botões no painel** (Pausar, EMERGÊNCIA, Desconectar conta, Liberar): só com `ADMIN_TOKEN`.
  O estado fica no Worker (`bot_control`, criada sozinha se faltar) e o robô lê a cada 10 s,
  então vale com o computador desligado e sobrevive a reinício do robô.
- **Pausa**: sem entradas novas. **Emergência**: sem entradas e fecha a mercado só as posições
  que o próprio robô abriu (as alheias seguem com stop, como em todo o robô).
  **Desconectar**: emergência + o robô deixa de fazer qualquer chamada privada à conta.
  Falha de rede ao ler o controle mantém o ÚLTIMO estado (emergência não se "perde").
- **Resumo "Enquanto você esteve fora"** e **app instalável** (manifesto, ícones, service worker que
  guarda só a casca e nunca dados).
- Corrigido: volume com casas decimais variáveis (`0,5` × `19,308`) → sempre 3 casas;
  cabeçalho do `schema.sql` apontava para o nome antigo do banco.
- Testes novos: connector (pausa, emergência com posição aberta, desconectar/reconectar), Worker
  (rotas, permissões, validador idêntico nas duas cópias), painel (resumo e formatação).
  Verificado também no navegador contra o Worker local com D1.

## Avisos automáticos (2026-10-06)

- **Sinal novo de 15 min → aviso laranja** por Telegram, WhatsApp e notificação no celular/PC (uma vez por
  candle, só sinais validados; `NOTIFY_INTERVALS`, `NOTIFY_UNVALIDATED`).
- **Conta real com o app fechado → alerta vermelho**: o painel avisa o Worker que está aberto (1 gravação/min);
  sem presença por 5 min o robô avisa, repete a cada 6 h e manda cada abertura/fechamento/problema.
  Críticos avisam em qualquer modo. Teto de 40 avisos/hora; falha de um canal nunca afeta os outros nem o robô.
- Ícone: notificação laranja/vermelha, aba do navegador e marca no ícone do app. O ícone da tela inicial
  em si não muda de cor (limitação dos navegadores).
- Inscrição de aparelho exige `ADMIN_TOKEN`; só o connector (INGEST_TOKEN) lista as chaves das inscrições.
- Não verificado aqui: envio real para Telegram/WhatsApp/push (a rede do ambiente de desenvolvimento não
  chega a esses serviços). Os formatos de requisição são testados; use `npm run notify:test` no seu computador.

## O que NÃO foi possível verificar

- Nada foi executado contra a Binance real (a rede do ambiente de
  desenvolvimento bloqueia `fapi.binance.com`). Endpoints e parâmetros
  foram conferidos no SDK oficial e na documentação. A fase de testnet
  existe para isso.
- Se as ordens condicionais (`/fapi/v1/algoOrder`) funcionam no ambiente
  de testes da Binance não está documentado — confirme na testnet antes do real.
- Frequência real de sinais em BTC: as simulações indicam que, com filtros
  honestos, o robô pode passar semanas sem operar.

## Pendências conhecidas (não críticas)

- Ordens com gatilho por preço de marcação (live) × máximas/mínimas do
  último preço (histórico): um pavio pode contar no histórico sem disparar ao vivo.
- Funding não entra no resultado da memória de padrões (≈0,1R em operações longas).
- O limite por IP é por instância do Worker; para um limite global, use as
  regras de rate limiting do painel da Cloudflare.


## PARAR TUDO, escolha de modo e status dos robôs (2026-10-06)

- **PARAR TUDO** (`stopAll`, implica desconectar e emergência): o robô fecha só as posições que abriu, garante stop nas alheias,
  larga a conta e não faz mais nenhuma leitura (candles, conta, mercado); o coletor fecha o stream e para de enviar barras.
  Só continua o GET do controle (~10 s) para saber quando religar; ao religar refaz a memória de padrões com histórico real
  e o buraco da coleta fica sem dados (nada é inventado). Vale para todo connector ligado ao mesmo Worker.
- **Modo pelo painel** (`mode`): o connector troca de robô em ~10 s. Salvaguardas: Testnet/Real só ligam com chaves (e
  `LIVE_TRADING_CONFIRM`) no Railway, senão continuam no modo atual e avisam; a chave da testnet nunca é usada no Real;
  a troca espera se houver posição aberta fora do Paper; o Worker recusa Real sem entrar PAUSADO (troca de modo ou religar
  depois de PARAR TUDO); em Real o connector não sobe sem conseguir ler o controle.
- **Trabalhando agora**: cada connector envia o status a cada ~30 s (`POST /api/ingest/bot-status`, tabela `bot_status`, até 10
  linhas); parado, envia um único “parei”. O painel marca “sem sinal de vida” após 2 min.
- Migração: a tabela `bot_control` ganha `stop_all` e `mode` sozinha (testado a partir da tabela antiga).

## Retificação: religar manual, modo manual e conta demo (2026-10-06)

- **Religar tudo** volta sempre **pausado** (o Worker recusa voltar de PARAR TUDO direto para "liberado"); só Liberar opera.
- **Dormência:** 1 min depois de PARAR TUDO o robô (e o coletor) param de consultar o painel (`STOP_POLL_WINDOW_SECONDS`;
  `STOP_WAKE_MINUTES` opcional). Religar exige Religar tudo + reiniciar o serviço (ou o wake).
- **Modo só manual:** o Worker recusa trocar o modo sem PARAR TUDO; o connector só troca de robô com PARAR TUDO ativo. Padrão Paper.
- **Conta demo (Paper):** `paper_account` no Worker; VWAP do livro real (`/fapi/v1/depth`) + 0,01% de latência, taxa 0,05%/lado,
  margem isolada, liquidação aproximada (manutenção 0,5%), funding real (8 h UTC), restauração após reinício, reset só parado.
  Se o saldo guardado não puder ser lido, o robô recusa iniciar (não recomeça do zero). Limites: sem fila/latência real.

## Gráfico, entrada manual e modo claro (2026-10-06)

- `GET /api/market/:symbol/candles` monta velas de 15m/1h das barras de 1 minuto (buracos não são preenchidos).
- Entrada manual: `POST /api/bot/paper-order` (ADMIN_TOKEN; só Paper, recusa PARAR TUDO/emergência/desconectado) → o robô lê as
  pendentes junto do controle (`orders`), executa uma única vez na conta demo (stop 1,5×ATR, alvo 2R, mesmas saídas do robô) e responde em
  `POST /api/ingest/paper-orders/result` (INGEST_TOKEN). Pedido com mais de 2 min expira sem executar. Tabela `manual_orders` (rode o schema.sql).
- Modo claro: variáveis de cor em `tokens.css`, escolha guardada em `localStorage` (`tb-theme`), padrão escuro.

## Gráfico só com dados oficiais da Binance (2026-10-06)

- O gráfico não usa mais as barras do Worker. Fontes, em ordem: WebSocket público `<symbol>@kline_<tf>` (tempo real); sem WebSocket,
  REST `/fapi/v1/klines` a cada 3 s; navegador sem acesso à Binance, ponte `GET /api/binance/:symbol/klines` (READ_TOKEN, símbolo em
  ALLOWED_SYMBOLS, tempos 1m–4h, até 200 velas) que repassa a resposta da Binance sem alterar. Sem resposta por nenhum caminho: gráfico vazio
  com aviso e nova tentativa a cada 15 s.

## Gráfico: velocidade máxima da Binance (2026-10-06)

- WebSocket combinado `kline_<tf>` + `aggTrade`: cada negócio move a vela; desenho por `requestAnimationFrame`. Reconexão 0/0,5/1/2/5 s
  alternando `/stream` e `/ws`, vigia de 5 s sem mensagem, reconecta em `online`/aba visível, não fecha com a aba escondida.
- Sem WebSocket: REST encadeado com 250 ms mínimos (≈240 de peso/min, ~10% do limite de 2400); 429/418 respeitam Retry-After (evita
  banimento do IP). Pela ponte do Worker: 5 s (cota grátis). Sem resposta: vazio + "Binance sem resposta · Carregando…", nova tentativa em 10 s.
- Limites físicos: a Binance não envia mais rápido que cada negócio; o monitor não mostra mais rápido que ~16 ms; REST a cada 1–5 ms
  seria bloqueado pela Binance (HTTP 429/418) e a ida e volta pela internet já leva dezenas de ms.

## Tempos medidos e compensação de atrasos (2026-10-06)

- `connector/src/bot/latency.ts`: amostras (300) de `signal` (fechamento→decisão), `rest`, `order` (POST /fapi/v1/order), `stream`
  (E→chegada, com offset de relógio) e `slippage` (% pior que a referência). Publicadas no status (`latency`) e no painel.
- Custo por entrada = taxa 0,05% + ½ spread (livro real) + deslocamento p95 = 1,65·σ₁ₘᵢₙ·√(t/60 s), com σ₁ₘᵢₙ = ATR/√(min da vela)/preço;
  slippage p95 medido prevalece se maior. Recusa se custo > 50% do alvo; `planOrder` usa máx(0,19%, custo+0,05%); alvo antecipado em
  máx(0, custo de saída − taxa − 0,02% do backtest). Vale para robô e manual, Paper/Testnet/Real.
- Ciclo do robô: 1,2 s após cada fechamento de vela (antes: até 20 s). Leitura do painel a cada 2 s com o painel aberto (appSeenAt < 3 min).
- Entrada manual: `refPrice` (último preço ao vivo, ≤ 5 s) e `maxSlippagePct` (0,01–5%, padrão 0,15%); recusa se o preço andou contra além
  disso. Colunas novas em `manual_orders` migradas automaticamente.
- Fora do escopo (honesto): entrada no meio da vela não é ligada para operar sem validação no histórico real (o sandbox não acessa a Binance).

## Comprar/Vender, destravar, robô, vela em movimento (2026-10-06)

- `POST /api/admin/check` confere a senha; o painel guarda o token só em memória por 30 min (`lib/admin-session.ts`).
- Configuração `operation` (cópia idêntica Worker/connector): `tradeValueUsd` (0 = só sinaliza; teto do tamanho), `schedule` (Brasília,
  aceita virar a meia-noite) e `earlyEntry`. Configuração antiga sem o campo = padrão. `BOT_DEFAULT_TRADE_VALUE_USDT` só sem painel.
- Vela em movimento: `backtest/intrabar.ts` (parcial com 1 min reais, entrada no minuto seguinte, saída minuto a minuto, stop antes do
  alvo, mesmos custos e critérios). Relatório `early_report` 30 s após ligar e a cada 24 h (`EARLY_BACKTEST_DAYS`, padrão 60). Ao vivo:
  `pre_signal` nos pontos de checagem; entrada antecipada só com combinação aprovada + `earlyEntry`; uma por vela; sinal do fechamento da
  mesma vela não reentra.
- Comparação de preço: entrada recusada se o preço andou > 0,3R a favor ou > 0,5R contra desde o sinal; saída comparada ao gatilho
  (`exit` em Tempos medidos; `exitSlippagePct` no evento).
- Catálogo de sinais: `/api/bot/events?from=&to=` (até 500, 45 dias).

## Saída manual, catalogador e agenda (2026-10-06)

- `manual_orders` ganhou `action` (open/close), `execute_at` e `exit_at` (migração automática). Rotas: `POST /api/bot/paper-orders/batch`
  (lista, tudo ou nada, até 60 pendentes) e `/cancel`. O robô recebe a agendada até 30 s antes, espera o horário exato e sai em `exit_at`
  (motivo `saida_agendada`); `nextOrderAt` no controle faz o robô consultar o painel ~25 s antes mesmo com o painel fechado. Vence 2 min
  depois do horário sem executar.
- Catalogador (`frontend/src/lib/time-catalog.ts`): velas reais da Binance (direto ou ponte do Worker, agora com `startTime` e até 1500),
  por horário de Brasília: entrar na abertura e sair no fechamento com 0,14% de custos; aprova acerto ≥ mínimo, amostra ≥ mínima e média
  líquida > 0. Leitura de listas em formatos comuns (M15;BTCUSDT;14:30;CALL etc.).
- Connector: robô que falha ao iniciar sai de cena e é religado com espera crescente (30 s → 10 min); antes ficava "operando" sem rodar.
- Atraso Binance → tela agora desconta o relógio da Binance (`/fapi/v1/time`).

## Programador de entrada pela seta e tempo de 5 minutos (2026-10-08)

- **Tempo gráfico de 5 min** no gráfico, na entrada manual, no catalogador (lista `M5`) e no agendador. O robô passa a acompanhar
  `5m,15m,1h` por padrão (`BOT_INTERVALS`). Posições em tempos fora de `BOT_INTERVALS` também são acompanhadas (stop/alvo/tempo máximo).
- **Programador de entrada** (modo Paper, abaixo de Comprar/Vender): contagem regressiva em milésimos até o fim da vela. A decisão é do
  robô no Railway, no relógio da Binance, no último instante: dispara `p95(REST) + 40 ms` antes do fechamento (80 ms–1,5 s), lê a vela
  que termina e roda as estratégias. Entra pela seta só se houver seta, sem conflito e — com "Só estratégias aprovadas" (padrão) —
  aprovada no backtest com histórico real. Decisão terminada mais de 2 s após o fechamento é descartada. Entrada na abertura da vela
  seguinte, com comparação do preço da decisão × execução (tolerância), custos/atrasos medidos, stop 1,5×ATR e alvo 2R; saída opcional
  2 s antes do fim da vela. Uma posição por vez. Repete até o usuário desativar.
- Segurança: só Paper; exige senha de administrador; PARAR TUDO, emergência, Desconectar e troca de modo **desativam** o programador no
  Worker (nada religa sozinho); robô pausado conta mas não entra. Cada decisão vira evento `auto_entry` (fora da lista geral para não
  empurrar os outros eventos) e aparece em "Últimas decisões do robô" com o tempo da decisão em relação ao fechamento.
- Testes: Worker 228, connector 265 (inclui o robô decidindo ~80 ms antes do fim de uma vela de 5 min e entrando pela seta), painel 41.
