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
- [ ] **Criar o banco D1 de verdade** na sua conta Cloudflare
      (`wrangler d1 create` + `wrangler d1 execute --file=schema.sql` +
      preencher `database_id` em `wrangler.toml`). Até lá, o sistema
      funciona com um fallback em memória que não sobrevive a reinícios.
- [ ] **Rodar `wrangler dev` com rede real** para validar a conexão ao
      vivo com a Binance e conferir que o `/api/analysis/BTCUSDT/summary`
      realmente preenche Volume Profile/Order Flow/etc. depois de
      acumular trades reais.
- [ ] Deploy real (`wrangler deploy`, sem `--dry-run`) em uma conta
      Cloudflare de verdade.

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

## Regras absolutas do projeto (não negociáveis, válidas para sempre)

- Nunca usar `Math.random()`, mock data ou valores simulados em produção.
- Sem conexão com a fonte → exibir `SEM DADOS`/`DESCONECTADO`
  explicitamente, nunca manter um valor antigo disfarçado de atual.
- Todo cálculo deve ser reproduzível a partir dos trades reais recebidos.
- Nunca usar termos como "100% assertivo", "sinal garantido" ou
  "probabilidade de acerto" fora de um contexto de backtesting com
  amostra documentada.
- Nunca exibir uma taxa histórica sem o tamanho da amostra ao lado.
