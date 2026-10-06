# Checklist de Produção — Antes do Deploy Real

Este checklist consolida a auditoria da Etapa 12 e as pendências
acumuladas ao longo de todas as etapas anteriores. Nada aqui foi
verificado em produção real (o ambiente de geração de código não tem
rede para Binance/Cloudflare) — cada item indica exatamente o que ainda
precisa ser confirmado com suas próprias mãos antes de ir ao ar.

## Bloqueadores (impedem o produto de funcionar de ponta a ponta)

- [x] ~~Construir a camada de integração que liga o gateway aos
      engines~~ — feito: `worker/src/analysis/market-analysis-pipeline.ts`
      + rota `GET /api/analysis/:symbol/summary`.
- [x] ~~Conectar a interface aos dados reais~~ — feito: `Level2Context` e
      `Level3Detail` agora consomem o resumo de análise real.
- [x] ~~Depender de Durable Objects (plano pago)~~ — removido. A conexão
      real com a Binance agora roda em `connector/` (Node.js, fora da
      Cloudflare). O Worker é 100% sem estado e funciona no plano Free.
- [ ] **Publicar o connector no Railway** (ver `connector/README.md` para
      o passo a passo) — hoje ele só roda se você deixar o terminal
      aberto manualmente. **Ressalva importante:** o plano gratuito do
      Railway não é garantido para sempre (nem o do Fly.io é) — monitore
      o painel de billing de vez em quando.
- [ ] **Criar o banco D1 de verdade** na sua conta Cloudflare
      (`wrangler d1 create` + `wrangler d1 execute --file=schema.sql` +
      preencher `database_id` em `wrangler.toml`). Até lá, o sistema
      funciona com um fallback em memória que não sobrevive a reinícios.
- [ ] **Manter o connector rodando continuamente** — hoje é um processo
      manual (`npm start`); sem supervisão (systemd/PM2/Docker), ele
      para se o terminal fechar ou o PC reiniciar.
- [ ] Deploy real do Worker (`wrangler deploy`, sem `--dry-run`) — agora
      possível em conta Cloudflare **gratuita**, já que não há mais
      Durable Objects.

## Robô de execução (antes de usar dinheiro real)

- [ ] Rodar `wrangler d1 execute ... --file=./schema.sql` de novo (tabela `bot_events`).
- [ ] `npm run backtest` no connector e ler o relatório (n, PF, E[R]).
- [ ] Alguns dias em `TRADING_MODE=paper` acompanhando o painel.
- [ ] Testnet com chaves da testnet.binancefuture.com: confirmar entrada,
      stop e alvo aparecendo na Binance, e o fechamento registrado.
- [ ] Chave real só com Reading + Futures, **sem Withdrawals**, restrita
      ao IP, de preferência numa subconta.
- [ ] Conta em One-way Mode; Railway na região EU West (Amsterdã).
- [ ] Testar o kill switch (`BOT_KILL_SWITCH=true`) antes de precisar.
- [ ] Configurar os avisos (Telegram/WhatsApp/celular) e rodar `npm run notify:test` no connector: devem chegar um aviso laranja e um vermelho.
- [ ] Antes do modo real: fechar o app por 6 minutos em modo testnet/real e conferir o aviso vermelho de ausência.
- [ ] Testar no painel, em papel: Pausar → Liberar → EMERGÊNCIA → Desconectar → Reconectar, e ver "robô confirmou às …".
- [ ] Rodar o `schema.sql` de novo (tabela `bot_control`; o Worker também a cria sozinho).
- [ ] Rodar o `schema.sql` de novo (tabelas `pattern_occurrences` e `bot_settings`).
- [ ] Criar a senha do painel: `npx wrangler secret put ADMIN_TOKEN` (diferente do INGEST_TOKEN).
- [ ] Antes de ligar "o robô também opera" na memória: conferir a tabela de
      calibração — o acerto REALIZADO (não o prometido) e o E[R] positivos,
      com n ≥ 30, no perfil escolhido.

## Segurança e resiliência (auditados nesta etapa, mas exigem confirmação em produção)

- [ ] Confirmar em produção que a correção da race condition de socket
      obsoleto (Etapa 12) realmente elimina reconexões espúrias sob
      carga real (only testável de fato com tráfego real da Binance).
- [ ] Avaliar se o rate limiter em memória (por isolate) é suficiente ou
      se vale configurar Rate Limiting Rules nativas da Cloudflare para
      um limite verdadeiramente distribuído.
- [ ] Verificar o console do navegador manualmente em produção (não foi
      possível neste ambiente sem navegador disponível).
- [ ] Rodar um teste de carga básico contra `/api/gateway/BTCUSDT/*`
      para validar o comportamento do rate limiter sob tráfego real.

## Qualidade e cobertura (podem esperar, mas não devem ser esquecidos)

- [ ] Adicionar CI (rodar `npm test` e `tsc --noEmit` a cada push).
- [ ] Testes de integração reais do Durable Object (hoje só a lógica
      pura extraída dele é testada).
- [ ] Suporte a ETHUSDT (hoje `ALLOWED_SYMBOLS` só libera BTCUSDT).
- [ ] Seletor de símbolo na interface.
- [ ] Integrar o gráfico de candles (Lightweight Charts) no Nível 3.
- [ ] Revisitar os pesos do Confluence Engine e os thresholds de
      Absorption/Exhaustion depois que o Backtesting Engine (Etapa 10)
      puder rodar contra dados reais — hoje são heurísticas coerentes,
      não validadas estatisticamente.
- [ ] Definir concretamente o que significa "período" e "regime de
      mercado" para o agrupamento do Backtesting Engine
      (`runBacktestGrouped`), hoje genérico mas sem convenção definida.
- [ ] Revisitar a convenção conservadora "stop antes do target no mesmo
      candle" — os trades brutos (tick-by-tick) já estão disponíveis e
      poderiam resolver isso com precisão real, em vez de assumir o pior
      caso.

## Antes de usar dinheiro real (auditoria out/2026)

- [ ] `GET /api/health` do Worker responde `"database": "d1"`.
- [ ] Painel mostra "Ao vivo" com o connector no Railway (EU West).
- [ ] 1–2 semanas em papel sem alertas críticos.
- [ ] Testnet (Demo Trading): conferir na Binance que TODA entrada recebe
      stop e alvo; desligar o connector no meio de uma posição e religar —
      o robô deve reassumir a posição (alerta "recuperada após reinício").
- [ ] Abrir uma posição manual na testnet: o robô deve colocar o stop de
      emergência e bloquear o símbolo até ela fechar.
- [ ] `READ_TOKEN` definido no Worker.
- [ ] Conferir que **Religar tudo** volta PAUSADO (só Liberar opera) e que, 1 min depois de PARAR TUDO, o connector para de consultar o painel; no Paper, conferir o card “Conta demo” (saldo, taxas, funding) e que ele sobrevive a um reinício.
- [ ] Testar **PARAR TUDO** e **Religar tudo** no painel: “robô confirmou às …”, “Trabalhando agora” muda para parado e o log do
      Railway para de mostrar leitura de candles/envio.
- [ ] Testar a troca Paper → Testnet no painel (chaves da testnet no Railway) antes de pensar em Real.
- [ ] Chave real: só Reading + Futures, IP restrito, sub-conta, One-way Mode.

## Regras absolutas do projeto (não negociáveis, válidas para sempre)

- Nunca usar `Math.random()`, mock data ou valores simulados em produção.
- Sem conexão com a fonte → exibir `SEM DADOS`/`DESCONECTADO`
  explicitamente, nunca manter um valor antigo disfarçado de atual.
- Todo cálculo deve ser reproduzível a partir dos trades reais recebidos.
- Nunca usar termos como "100% assertivo", "sinal garantido" ou
  "probabilidade de acerto" fora de um contexto de backtesting com
  amostra documentada.
- Nunca exibir uma taxa histórica sem o tamanho da amostra ao lado.
