# Arquitetura — Plataforma de Análise de Mercado (Volume Profile / Order Flow)

## Status: Etapa 1 concluída — Auditoria e definição de arquitetura
Nenhum código funcional foi implementado ainda. Este documento registra as decisões
tomadas antes de qualquer implementação, conforme a regra do projeto.

---

## 1. Comparação de opções

| Critério | A: Cloudflare (Pages+Workers+D1/KV/R2+Durable Objects) | B: Firebase | C: HTML/JS simples + Cloudflare |
|---|---|---|---|
| Latência global | Edge-first, ~200+ PoPs | Regiões fixas, cold starts | Igual à A no backend |
| WebSocket persistente | Durable Objects (nativo) | Requer Cloud Run, fora do ecossistema | Mesma limitação |
| Processamento contínuo de trades | DO com estado em memória por símbolo | Firestore não é feito para stream de alta frequência | Igual à A |
| Armazenamento histórico | D1 (SQL) + R2 (objeto) + KV (snapshot) | Firestore, caro em escrita intensiva | Igual à A |
| Custo | Previsível, free tier generoso | Escrita trade-a-trade cara | Igual à A |
| Escalabilidade | Automática por região | Boa para CRUD, ruim para stream | Igual à A |
| Manutenção não-técnica | Exige entender Workers/DO | Console mais amigável | Igual à A |

**Decisão: Opção A**, com Durable Objects como peça central para a conexão
persistente com a Binance (não um Worker stateless comum).

---

## 2. Fluxo de dados

```
Binance Futures WebSocket (wss://fstream.binance.com)
        |
        v
Durable Object "MarketDataGateway" (1 instância por símbolo)
   - conexão WS persistente
   - normalização de trades -> MarketTrade
   - deduplicação por tradeId
   - detecção de gaps de sequência
   - buffer em memória (janela recente)
        |
        +--> R2  (dump bruto append-only, para replay/auditoria)
        +--> D1  (candles agregados, price levels, resultados de backtest)
        +--> KV  (snapshot leve do estado atual, leitura rápida)
        |
        v
Workers stateless — Engines (funções puras sobre dados já normalizados)
   Volume Profile -> Order Flow -> Imbalance -> Absorption/Exhaustion
   -> Market Structure -> Confluence -> Backtesting
        |
        v
Frontend (React + TypeScript + Vite, servido via Cloudflare Pages)
   - WebSocket/SSE para dados ao vivo
   - REST para históricos e backtests
```

## 3. Responsabilidade de cada módulo

- **worker/src/gateway** — Durable Object único ponto de contato com a Binance.
  Nenhum outro módulo do sistema fala diretamente com a Binance.
- **R2** — armazenamento bruto imutável dos trades (append-only), permite
  reconstrução/replay caso a lógica de um engine mude no futuro.
- **D1** — dados estruturados: candles, price levels, metadados de sessão
  (fonte, símbolo, período, horário do cálculo), resultados de backtest.
- **KV** — cache de leitura rápida do estado "agora" (status da conexão,
  último preço real) para a página de diagnóstico.
- **worker/src/engines/*** — cada engine é stateless e determinístico; recebe
  trades/candles normalizados e retorna estruturas explicáveis. Nenhum acesso
  de rede dentro de um engine.
- **frontend/** — apenas exibição e interação. Nenhum cálculo de score ou
  agregação acontece no cliente.

## 4. Estratégia de reconexão WebSocket

- Backoff exponencial: 1s, 2s, 4s, 8s... até teto de 30s.
- Estados expostos: `CONNECTING`, `CONNECTED`, `RECONNECTING`, `DISCONNECTED`.
- Heartbeat/ping para detectar conexões mortas antes do timeout do servidor.

## 5. Estratégia contra perda e duplicação de trades

- Cada trade carrega `tradeId` sequencial por símbolo (dado pela Binance).
- O gateway mantém o último `tradeId` processado.
- Ao reconectar, compara o próximo `tradeId` recebido: se houver salto,
  marca um **gap** explícito — nunca preenchido com dado inventado.
- Trades com `tradeId` já visto são descartados (deduplicação).

## 6. Estratégia de backfill após reconexão

- Usa `GET /fapi/v1/aggTrades` (REST da Binance Futures) para tentar
  recuperar trades do intervalo do gap.
- Se o intervalo não estiver mais disponível na API, o gap permanece
  registrado como **dados ausentes** — a interface deve exibir isso
  claramente, nunca simular o preenchimento.

## 7. Estratégia de armazenamento histórico

- Trades brutos → R2 (barato, imutável, formato append-only).
- Agregações (candles, price levels, eventos) → D1 (consultável via SQL,
  necessário para o Backtesting Engine na Etapa 10).

## 8. Estratégia de testes automatizados

- **Unitários (Vitest):** engines são funções puras — testados com inputs
  conhecidos e outputs matematicamente verificáveis.
- **Integração:** sequências de mensagens WebSocket (de protocolo, não dados
  de mercado falsos) para validar dedup, reconexão e detecção de gap.
- Nenhum teste deve depender de `Math.random()` ou dados de mercado inventados.

## 9. Regras absolutas do projeto (não negociáveis)

- Proibido `Math.random()`, mock data ou valores simulados em produção.
- Sem conexão com a fonte → exibir `SEM DADOS` ou `DESCONECTADO` explicitamente.
- Todo cálculo deve ser reproduzível a partir dos trades reais recebidos.
- Todo sinal/score deve listar os fatores que contribuíram para ele.
- Proibido usar termos como "100% assertivo" ou "sinal garantido".
- Taxa histórica de acerto só pode ser exibida após backtesting documentado,
  sempre junto do tamanho da amostra.
- Registrar sempre: fonte dos dados, símbolo, período e horário dos cálculos.

## 10. Etapa 2 — concluída

Implementado o Market Data Gateway (Durable Object `MarketDataGateway`):

- `worker/src/gateway/binance-mapper.ts` — normalização de aggTrade bruto
  para `MarketTrade`, com a semântica de `side` documentada (baseada no
  campo `m`/isBuyerMaker da Binance).
- `worker/src/gateway/market-data-gateway.ts` — conexão real com
  `wss://fstream.binance.com/ws/<symbol>@aggTrade`, deduplicação por
  `tradeId`, detecção de gaps de sequência, backfill via
  `GET /fapi/v1/aggTrades`, reconexão com backoff exponencial (teto 30s),
  heartbeat por ausência de mensagens (20s), logs estruturados, fanout para
  clientes conectados.
- `worker/src/gateway/backoff.ts` — cálculo determinístico do backoff.
- `worker/src/lib/logger.ts` — logs estruturados em JSON.
- `worker/src/index.ts` — roteamento HTTP/WebSocket por símbolo
  (`/api/gateway/:symbol/diagnostics|connect|ws`).
- `frontend/src/pages/DiagnosticsPage.tsx` + `useGatewayDiagnostics.ts` —
  página de diagnóstico que exibe status, símbolo, último preço real,
  timestamp do último trade, trades recebidos, trades/segundo, latência
  aproximada, reconexões e gaps. Mostra "SEM DADOS" explicitamente quando o
  canal não está aberto — nunca mantém um valor antigo disfarçado de atual.

Símbolo suportado nesta etapa: `BTCUSDT` (ETHUSDT entra depois, conforme
o prompt mestre).

### Como testar

1. `cd worker && npm install`
2. `npm run dev` (roda `wrangler dev`, sobe o Worker localmente em
   `http://localhost:8787`, incluindo o Durable Object)
3. Em outro terminal: `cd frontend && npm install && npm run dev`
4. Abrir a página do Vite (geralmente `http://localhost:5173`) — a página
   de diagnóstico deve mostrar `status: CONNECTED` em poucos segundos e o
   `lastPrice`/`lastTradeId` devem mudar continuamente com preços reais de
   BTCUSDT.
5. Validação manual de que os dados são reais: comparar `lastPrice` exibido
   com o preço de BTCUSDT em https://www.binance.com/en/futures/BTCUSDT no
   mesmo instante — devem coincidir (ou ficar extremamente próximos, dado
   o delay de rede).
6. Testar reconexão: com o Worker rodando, cortar a internet por alguns
   segundos ou usar as devtools do navegador para simular offline no nível
   de rede do Worker (mais realista testando em produção); o `status` deve
   passar por `RECONNECTING` e voltar a `CONNECTED`, e `reconnectCount`
   deve incrementar.
7. Endpoint cru para inspeção manual:
   `curl http://localhost:8787/api/gateway/BTCUSDT/diagnostics`

### Limitação conhecida deste ambiente de desenvolvimento

Este sandbox de geração de código não tem acesso de rede a
`fstream.binance.com`/`fapi.binance.com` (a lista de domínios liberados
aqui não inclui a Binance), então a conexão real só pode ser validada
rodando `wrangler dev` ou fazendo deploy em um ambiente com rede irrestrita
— o que o código foi escrito para fazer. O type-check (`tsc --noEmit`) do
worker e do frontend foi executado aqui e passou sem erros.

## 11. Próximos passos (Etapa 3)

Auditoria do Market Data Gateway: validar se os preços recebidos batem com
a Binance, se `tradeId` não duplica, se a sequência temporal está correta,
se a classificação buy/sell está certa, e criar testes automatizados
(normalização, deduplicação, ordenação, reconexão, mensagens inválidas)
antes de avançar para o Volume Profile Engine.

## 12. Etapa 3 — concluída (auditoria + testes automatizados)

### Achados da auditoria de código (estática)

1. **Lógica de dedup/gap embutida na classe do Durable Object** — não dava
   para testar isoladamente sem simular todo o ambiente do Workers.
   *Correção:* extraída para `worker/src/gateway/trade-sequence-tracker.ts`,
   um módulo puro (`TradeSequenceTracker`) sem I/O, totalmente testável.
2. **Estado de deduplicação só existia em memória** — se o Durable Object
   fosse reciclado pelo runtime (evicção por inatividade, deploy), o
   `lastTradeId` se perdia, comprometendo a garantia de "reconexão não
   causa duplicação/perda silenciosa". *Correção:* `lastTradeId` agora é
   restaurado no `constructor` via `state.storage.get` (dentro de
   `blockConcurrencyWhile`) e persistido periodicamente a cada ciclo do
   health check (a cada 5s, só quando muda) em `persistSequenceStateIfChanged()`.
3. **Bug real no backfill:** a checagem de quais trades recuperados via
   REST deveriam ser retransmitidos usava `this.lastGap` (campo global da
   classe) em vez dos parâmetros `fromId`/`toId` da chamada específica, e
   só validava o limite superior. Se dois gaps ocorressem em sequência
   rápida, o backfill do primeiro podia usar os limites do segundo.
   *Correção:* a filtragem agora usa exclusivamente `fromId`/`toId`
   recebidos como parâmetro, com limites inferior e superior (`row.a >=
   fromId && row.a < toId`).

### Resultado da checklist pedida na Etapa 3

| Item | Status |
|---|---|
| Preços recebidos correspondem à Binance | Não verificável neste ambiente (sem rede para a Binance); depende de teste em `wrangler dev`/produção — instruções abaixo |
| `tradeId` não duplica | Garantido por `TradeSequenceTracker` e coberto por teste |
| Sequência temporal correta | Garantido — tradeId menor/igual ao último é rejeitado |
| Gaps detectados | Sim, com `missingCount` calculado e coberto por teste |
| Classificação buy/sell correta | Documentada (campo `m`/isBuyerMaker) e coberta por teste |
| Reconexão pode causar perda/duplicação | Mitigado: estado agora persiste entre reciclagens do DO; dedup independe de quantas vezes reconectou |
| Interface mostra só dados do stream real | Sim — `DiagnosticsPage` exibe "SEM DADOS" quando o canal não está aberto, nunca reaproveita valor antigo |

### Testes automatizados criados

- `worker/src/__tests__/binance-mapper.test.ts` (18 testes) — normalização,
  classificação buy/sell, e rejeição de mensagens inválidas (JSON de outro
  tipo de evento, campos ausentes, tipos errados, `null`/`undefined`/array).
- `worker/src/__tests__/trade-sequence-tracker.test.ts` (10 testes) —
  deduplicação, ordenação, detecção de gap com `missingCount` verificável,
  restauração de estado (`restore`), reset, e uma simulação de sequência
  real com duplicados por retry de rede intercalados com um gap.
- `worker/src/__tests__/backoff.test.ts` (5 testes) — crescimento
  exponencial determinístico e teto de 30s da estratégia de reconexão.

**Resultado:** 33/33 testes passando (`npm test` dentro de `worker/`).
Type-check (`tsc --noEmit`) sem erros após a refatoração.

### Como rodar os testes

```bash
cd worker
npm install
npm test
```

### Limitação desta auditoria

A verificação "preços recebidos correspondem à Binance" exige uma conexão
real, que este ambiente de geração de código não tem (sem rede liberada
para `fstream.binance.com`). Essa validação específica só pode ser feita
rodando `wrangler dev` (ou em produção) e comparando o `lastPrice` exibido
na página de diagnóstico com o preço ao vivo em
https://www.binance.com/en/futures/BTCUSDT, como já descrito nas
instruções de teste da Etapa 2.

## 13. Próximos passos (Etapa 4)

Volume Profile Engine: agregação de trades reais por nível de preço,
cálculo de POC/VAH/VAL/HVN/LVN com algoritmo de Value Area determinístico,
e testes unitários com dados de entrada conhecidos.

## 14. Etapa 4 — concluída (Volume Profile Engine)

### O que foi implementado

- `worker/src/engines/volume-profile/volume-profile-engine.ts` —
  `buildVolumeProfile(trades, config)`, função pura que agrega trades reais
  em `PriceLevel[]` e calcula POC, VAH, VAL, HVN e LVN. Nenhuma distribuição
  artificial de volume de candle — a agregação usa exclusivamente os trades
  individuais recebidos.
- `roundToPriceBin()` — arredondamento determinístico para o nível de
  preço (price bin), com correção de imprecisão de ponto flutuante.
- `worker/src/engines/volume-profile/config.ts` — price bin padrão por
  símbolo (US$ 1 para BTCUSDT), documentando que isso é diferente do tick
  size de ordem da própria Binance.
- `worker/src/engines/volume-profile/time-window.ts` —
  `filterTradesByWindow()`, filtro puro por sessão, últimas X horas ou
  período customizado (suporta o requisito de seleção de período da
  interface).

### Algoritmo de Value Area (determinístico, conforme especificado)

1. Localiza o POC (nível de maior volume).
2. Acumula o volume a partir do POC.
3. Compara os níveis adjacentes (imediatamente acima e abaixo da janela
   atual) e expande para o lado de maior volume.
4. Em caso de empate entre os dois lados, expande primeiro para o lado de
   menor preço (convenção documentada no código).
5. Repete até acumular ≈70% do volume total (percentual configurável).

### Casos especiais documentados e testados

| Caso | Comportamento |
|---|---|
| Perfil vazio (sem trades) | `levels: []`, `poc/vah/val: null`, `insufficientData: true` |
| Volume insuficiente | Perfil ainda é calculado, mas `insufficientData: true` + aviso |
| Empate entre níveis / POC múltiplo | Desempate determinístico: menor preço entre os empatados, com aviso explicando a escolha |
| HVN/LVN | Picos/vales locais de volume (comparação com os 2 vizinhos); bordas do perfil nunca são classificadas, pois faltam os dois vizinhos |
| Mudança de tick size (bin) | Cada chamada é independente; perfis de bins diferentes não podem ser mesclados — recálculo completo é sempre exigido |

### Testes automatizados criados

- `worker/src/__tests__/volume-profile-engine.test.ts` (13 testes) —
  inclui um dataset de 5 níveis calculado à mão (POC=102, VAL=101, VAH=103
  com Value Area de 70%), verificado passo a passo no comentário do teste;
  casos de empate, perfil vazio, volume insuficiente, HVN/LVN e mudança de
  bin size.
- `worker/src/__tests__/time-window.test.ts` (5 testes) — sessão, últimas
  X horas (com clock injetado para determinismo) e período customizado.

**Resultado:** 51/51 testes passando no total do projeto (`npm test`).
Type-check sem erros.

### Como testar

```bash
cd worker
npm install
npm test
```

Para inspecionar manualmente: importe `buildVolumeProfile` num script ou
REPL com um array de `MarketTrade` conhecido e confira POC/VAH/VAL contra
o cálculo manual (o teste principal já documenta esse cálculo passo a
passo como referência).

### O que NÃO foi feito nesta etapa (pendência para integração futura)

O engine está pronto e testado, mas ainda **não está conectado a uma fonte
de trades históricos ao vivo**: não existe ainda armazenamento (R2/D1) nem
endpoint no Worker que alimente `buildVolumeProfile` com trades reais
buffados pelo gateway, nem um seletor de período na interface. Isso é
necessário antes do Volume Profile aparecer de fato na tela. Ver lista de
pendências ao final da conversa.

## 15. Próximos passos (Etapa 5)

Order Flow Engine: Buy Volume, Sell Volume, Delta e Cumulative Delta a
partir dos trades reais normalizados, com reset configurável por
sessão/dia/período e testes matemáticos (Buy+Sell=Total, Delta=Buy-Sell).

## 16. Etapa 5 — concluída (Order Flow Engine)

### O que foi implementado

- `worker/src/engines/order-flow/order-flow-engine.ts` —
  `buildOrderFlowCandles(trades, config)`: agrupa trades reais em janelas
  de tempo configuráveis (`windowMs`) e calcula, por janela: OHLC (a
  partir da sequência real de preços, ordenada por timestamp), Total
  Volume, Buy Volume, Sell Volume, Delta e Cumulative Delta.
- `worker/src/engines/order-flow/cumulative-reset.ts` —
  `CumulativeDeltaAccumulator`, classe pura que aplica o reset do
  Cumulative Delta em 3 modos: `never` (acumula por todo o array recebido
  — o "período selecionado" é simplesmente o que foi passado, já filtrado
  na Etapa 4), `daily` (reset ao cruzar meia-noite UTC, com offset
  configurável) e `session` (reset ao cruzar qualquer fronteira de tempo
  de uma lista configurável).

### Regra de gaps (reforçada nesta etapa)

Se uma janela de tempo não teve nenhum trade real, ela **não aparece** no
array de candles retornado — não há forward-fill do candle anterior nem
preço "parado" inventado. Testado explicitamente
(`order-flow-engine.test.ts`, "gaps nunca são preenchidos artificialmente").

### Testes automatizados (identidades matemáticas obrigatórias)

- `worker/src/__tests__/order-flow-engine.test.ts` (11 testes) — valida em
  TODA janela gerada que `buyVolume + sellVolume === totalVolume` e
  `delta === buyVolume - sellVolume`; OHLC verificado à mão com trades
  fora de ordem de chegada; ausência de candle em janela vazia; cumulative
  delta com os 3 modos de reset.
- `worker/src/__tests__/cumulative-reset.test.ts` (7 testes) — `dayKey`
  isolado, e os 3 modos do acumulador testados separadamente do engine de
  candles (inclusive o caso de não resetar quando nenhuma fronteira de
  sessão é cruzada entre duas janelas).

**Resultado:** 69/69 testes passando no total do projeto. Type-check sem erros.

### Como testar

```bash
cd worker
npm install
npm test
```

### Pendência desta etapa

Assim como o Volume Profile, o Order Flow Engine está pronto e testado
isoladamente, mas **ainda não está conectado a uma fonte real de trades
ao vivo/históricos** (mesma pendência de storage já registrada na Etapa
4) — ver lista consolidada de pendências.

## 17. Próximos passos (Etapa 6)

Imbalance Engine: detecção de desequilíbrio comprador/vendedor por nível
de preço, com parâmetros configuráveis (ratio, volume mínimo, trades
mínimos, níveis consecutivos), classificando BUY_IMBALANCE / SELL_IMBALANCE
/ NEUTRAL / INSUFFICIENT_DATA — sem virar sinal de compra/venda ainda.

## 18. Etapa 6 — concluída (Imbalance Engine)

### O que foi implementado

- `worker/src/engines/imbalance/imbalance-engine.ts`:
  - `classifyLevelImbalance(level, config)` — classifica UM nível de
    `PriceLevel` (produzido pelo Volume Profile Engine) em
    `BUY_IMBALANCE` / `SELL_IMBALANCE` / `NEUTRAL` / `INSUFFICIENT_DATA`,
    usando um único cálculo (`buyVolume / sellVolume`) comparado contra
    `ratio` e `1/ratio`, evitando qualquer divisão indefinida (0/0).
  - `detectImbalance(levels, config)` — aplica a classificação a todos os
    níveis de um perfil e agrupa runs de níveis consecutivos com a mesma
    classificação de imbalance em `zones`, respeitando
    `minConsecutiveLevels`.
- Parâmetros configuráveis conforme pedido: `ratio`, `minVolume`,
  `minTradeCount`, `minConsecutiveLevels`.
- **Sem geração de sinal de compra/venda** — a saída é só a classificação
  e o agrupamento, documentado explicitamente no código como insumo para
  o Confluence Engine (Etapa 9).

### Tratamento de divisão por zero (exigido explicitamente na Etapa 6)

- `buyVolume = sellVolume = 0` → `INSUFFICIENT_DATA` (0/0 nunca é
  calculado).
- `sellVolume = 0` e `buyVolume > 0` → `buyVolume/sellVolume` resulta em
  `Infinity` em JavaScript (não lança exceção) → correta e
  intencionalmente classificado como `BUY_IMBALANCE`. Caso simétrico para
  `SELL_IMBALANCE`.

### Casos testados

| Caso pedido na Etapa 6 | Coberto por teste |
|---|---|
| Volume zero | Sim — `INSUFFICIENT_DATA`, sem erro |
| Buy dominante | Sim — `BUY_IMBALANCE` |
| Sell dominante | Sim — `SELL_IMBALANCE` |
| Volume insuficiente | Sim — abaixo de `minVolume` |
| Dados incompletos | Sim — abaixo de `minTradeCount`, e perfil vazio |
| Fronteira exata do ratio | Sim — inclusiva (`>=`) |
| Divisão por zero em ambos os sentidos | Sim — `Infinity` e `0`, sem exceção |
| Agrupamento em zonas | Sim — respeita `minConsecutiveLevels`, múltiplas zonas independentes, `NEUTRAL`/`INSUFFICIENT_DATA` sempre quebram um run |

**Limitação documentada no código:** "consecutivo" significa adjacente no
array de níveis retornado pelo Volume Profile Engine, não necessariamente
adjacente em preço (se um bin não teve nenhum trade, ele não aparece no
array, e isso não quebra a contagem de níveis consecutivos).

**Resultado:** 83/83 testes passando no total do projeto. Type-check sem erros.

### Como testar

```bash
cd worker
npm install
npm test
```

## 19. Próximos passos (Etapa 7)

Módulos experimentais de Absorption e Exhaustion: classificados como
hipóteses baseadas em condições mensuráveis (nunca certezas), com
thresholds configuráveis e explicação obrigatória por evento.

## 20. Etapa 7 — concluída (Absorption e Exhaustion, módulos experimentais)

### O que foi implementado

- `worker/src/engines/absorption-exhaustion/absorption-engine.ts` —
  `detectAbsorptionEvents(candles, config)`: identifica agressão elevada de
  um lado (buy ou sell) combinada com deslocamento de preço limitado,
  repetida um número mínimo de vezes na mesma região de preço. Gera
  `POSSIBLE_SELL_ABSORPTION` (agressão compradora possivelmente absorvida
  por vendedores) ou `POSSIBLE_BUY_ABSORPTION` (caso simétrico).
- `worker/src/engines/absorption-exhaustion/exhaustion-engine.ts` —
  `detectExhaustionEvents(candles, config)`: identifica um movimento
  direcional com volume/delta extremo cujo deslocamento de preço por
  candle está encolhendo por N candles consecutivos (follow-through
  reduzido). Gera `POSSIBLE_BULLISH_EXHAUSTION` ou
  `POSSIBLE_BEARISH_EXHAUSTION`.
- Ambos os módulos operam sobre `OrderFlowCandle[]` (saída da Etapa 5),
  reaproveitando os dados já calculados sem recalcular nada a partir de
  trades brutos.

### Regras de linguagem (aplicadas e testadas)

Cada evento gerado carrega **timestamp, preço, métricas usadas,
thresholds e uma explicação textual** — nunca apenas um rótulo. As
explicações são construídas em linguagem de hipótese
("Hipótese mensurável: possível... — não é confirmação de reversão nem
garantia de resultado") e há um teste automatizado
(`expectNoCertaintyLanguage`) que verifica que nenhuma explicação gerada
contém termos como "garantid", "certeza", "100%", "sinal certo" ou
"confirmad" — em ambos os engines.

### Casos testados

| Absorption | Exhaustion |
|---|---|
| Emite ao atingir `minRepetition` na mesma região | Emite ao atingir `minConsecutiveShrinks` na mesma direção |
| Não emite antes do mínimo | Não emite se volume/delta não é extremo |
| Reseta contagem quando deslocamento deixa de ser limitado | Não emite se o deslocamento não está encolhendo |
| Emite só uma vez, mesmo com repetição além do mínimo | Quebra o streak quando a direção do delta se inverte |
| Caso simétrico (BUY vs SELL absorption) | Caso simétrico (bullish vs bearish exhaustion) |
| Lista vazia de candles -> `[]` | Lista vazia de candles -> `[]` |
| Explicação sem linguagem de certeza | Explicação sem linguagem de certeza |

**Resultado:** 97/97 testes passando no total do projeto. Type-check sem erros.

### Como testar

```bash
cd worker
npm install
npm test
```

## 21. Próximos passos (Etapa 8)

Market Structure Engine: detecção determinística de Higher High, Higher
Low, Lower High, Lower Low, BOS e CHOCH a partir de pivôs configuráveis
(pivot length, confirmação, timeframe). Ainda sem geração de sinal de trade.

## 22. Etapa 8 — concluída (Market Structure Engine)

### O que foi implementado

- `worker/src/engines/market-structure/market-structure-engine.ts`:
  - `findPivots(candles, pivotLength)` — detecta pivôs de máxima/mínima
    local (candle com `high`/`low` estritamente mais extremo que todos os
    `pivotLength` vizinhos de cada lado). Empate invalida o pivô.
  - `classifyStructure(pivots)` — máquina de estados pura que recebe uma
    sequência cronológica de pivôs e classifica cada um em HH/HL/LH/LL,
    derivando BOS (continuação) ou CHOCH (mudança de caráter) quando o
    pivô confirma ou rompe a direção vigente.
  - `analyzeMarketStructure(candles, config)` — combina as duas funções
    acima para uso direto a partir de `OrderFlowCandle[]` (Etapa 5).

### Parâmetros configuráveis (conforme pedido na Etapa 8)

- **pivot length** — `config.pivotLength`.
- **confirmação** — implementada como o próprio atraso de `pivotLength`
  candles necessário para confirmar um pivô; não há um parâmetro de
  confirmação separado, decisão documentada no código para manter o
  algoritmo simples e determinístico.
- **timeframe** — implícito no `windowMs` dos `OrderFlowCandle` recebidos;
  mudar de timeframe significa gerar novos candles (Etapa 5) e rodar o
  engine de novo, sem reamostragem interna.

### Regras determinísticas documentadas

1. O primeiro pivô de cada tipo não gera evento (falta base de comparação).
2. Apenas HH e LL podem mudar a direção da estrutura; LH e HL são só
   informativos.
3. Empate de preço entre pivôs do mesmo tipo é tratado como "não é uma
   nova extremidade" (empate de máximas -> LH; empate de mínimas -> HL).
4. A partir de `neutral`, a primeira confirmação (HH ou LL) é BOS, não
   CHOCH — não há caráter anterior para mudar.
5. HH com direção já bullish -> BOS de continuação; HH com direção
   bearish -> CHOCH. Regra simétrica para LL/bearish.

Cada `StructuralEvent` grava: `type`, `label`, `timestamp`, `price`,
`relatedPivot`, `previousDirection` e `newDirection` — nenhum sinal de
trade é gerado, apenas a classificação estrutural.

### Testes automatizados

- `market-structure-pivots.test.ts` (8 testes) — detecção de pivôs,
  candle como pivô duplo (spike), empate, `pivotLength` maior, listas
  vazias/insuficientes, validação de `pivotLength` positivo.
- `market-structure-classify.test.ts` (13 testes) — toda a máquina de
  estados testada com pivôs construídos manualmente: primeiro pivô sem
  evento, BOS inicial a partir de neutral, LH/HL informativos, BOS de
  continuação, CHOCH nos dois sentidos, empates, e verificação de que
  cada evento carrega todos os campos obrigatórios.
- `market-structure-integration.test.ts` (2 testes) — cenário ponta a
  ponta a partir de candles reais, reproduzindo exatamente a sequência
  HH→BOS, LH, HH→BOS comentada no código-fonte.

**Resultado:** 120/120 testes passando no total do projeto. Type-check sem erros.

### Como testar

```bash
cd worker
npm install
npm test
```

## 23. Próximos passos (Etapa 9)

Confluence Engine: combinação de eventos mensuráveis (POC, VAH/VAL,
Delta, Imbalance, Absorption, Exhaustion, Market Structure, volume
relativo, volatilidade, liquidez) em um `AnalysisResult` explicável —
score, direção, nível de confiança, razões e avisos — sem chamar o score
de "probabilidade de acerto" ou "assertividade histórica".

## 24. Etapa 9 — concluída (Confluence Engine)

### O que foi implementado

- `worker/src/engines/confluence/confluence-engine.ts` —
  `computeConfluence(input, config)`: combina, com pesos documentados e
  nomeados (`WEIGHTS`), as saídas de todos os engines anteriores em um
  único `AnalysisResult { score, direction, confidenceLevel, reasons,
  warnings, insufficientData }`.

### Entradas combinadas (das listadas no prompt mestre)

| Entrada | Status |
|---|---|
| Posição relativa ao POC | Implementado |
| Posição relativa a VAH/VAL | Implementado (rompimento pontua; proximidade sem rompimento só gera warning) |
| Delta / Cumulative Delta | Implementado |
| Imbalance (zonas próximas) | Implementado |
| Absorption | Implementado, com peso menor (1.5) que confirmações diretas, por ser hipótese |
| Exhaustion | Implementado — contrapõe o score na direção do movimento que pode estar se exaurindo |
| Market Structure (direção + BOS/CHOCH) | Implementado — CHOCH vira warning de transição, não penalidade de score |
| Volume relativo | Implementado de forma simplificada (proporção informada pelo chamador) — **não existe um engine dedicado ainda**, ver pendência |
| HVN/LVN | **Não incorporado ainda** — pendência |
| Volatilidade | **Não incorporado** — nenhum engine calcula isso ainda, pendência |
| Liquidez | **Não incorporado** — exigiria dados de order book (profundidade), que este projeto não coleta (só trades executados), pendência estrutural a discutir |

### Regras de linguagem (aplicadas e testadas)

O score nunca é chamado de "probabilidade de acerto" ou "assertividade
histórica" em nenhum texto gerado. Um teste automatizado
(`expectNoForbiddenLanguage`) varre `reasons` e `warnings` de múltiplos
cenários combinados em busca de termos proibidos ("100% assertivo",
"sinal garantido", "probabilidade de acerto", "assertividade histórica",
"reversão garantida", "sinal certo").

### Regras de score/direção/confiança (deterministas)

- Rompimento de VAH/VAL pontua; proximidade sem rompimento apenas avisa
  (reproduz literalmente o exemplo "Approaching VAH resistance" do
  prompt mestre).
- Direção tem uma "zona morta" (`|score| <= 0.5` -> `neutral`) para não
  oscilar com scores próximos de zero.
- `insufficientData` é `true` se o Volume Profile estiver marcado como
  insuficiente OU se nenhuma razão pôde ser computada.
- `confidenceLevel` escalona com quantidade de razões E magnitude do
  score — não basta ter muitas razões fracas, nem um score alto isolado.

### Testes automatizados (16 testes)

Cobrem: dados insuficientes, confluência bullish/bearish forte (com
verificação numérica exata do score), rompimento vs. proximidade de
VAH/VAL, zonas de imbalance dentro/fora do raio de proximidade,
Exhaustion reduzindo o score da própria direção, os três níveis de
confiança atingidos deliberadamente por cenários controlados, a zona
neutra por cancelamento de fatores, o aviso de CHOCH, e a varredura de
linguagem proibida em múltiplos cenários combinados.

**Resultado:** 136/136 testes passando no total do projeto. Type-check sem erros.

### Como testar

```bash
cd worker
npm install
npm test
```

## 25. Próximos passos (Etapa 10)

Backtesting Engine: reconstrução de sinais históricos com dados reais,
medição do comportamento após N candles, cálculo de win rate/average
return/MAE/MFE/profit factor por score/ativo/período/regime, sempre
exibindo o tamanho da amostra junto de qualquer taxa histórica, evitando
lookahead bias.

## 26. Etapa 10 — concluída (Backtesting Engine)

### O que foi implementado

- `worker/src/engines/backtesting/backtest-engine.ts`:
  - `evaluateSetupAtHorizon(setup, candles, horizon, exitRule)` — avalia
    UM setup em UM horizonte, em dois modos: `excursionOnly` (retorno no
    fechamento do horizonte + MFE/MAE) e `stopTarget` (stop/target em
    distância de preço + múltiplo de R, andando candle a candle pelo
    caminho futuro).
  - `aggregateOutcomes(outcomes, horizon)` — agrega uma lista de
    resultados em win rate, retorno médio, MFE/MAE médios e profit factor.
  - `runBacktest(setups, candles, config)` — roda todos os horizontes
    configurados sobre todos os setups.
  - `runBacktestGrouped(setups, candles, config, keyFn)` — versão genérica
    para "resultados por score/ativo/período/regime": o agrupamento é
    definido por uma função fornecida pelo chamador, não por lógica
    hardcoded por dimensão.
  - `splitDevelopmentValidation(setups, developmentRatio)` — separa
    setups cronologicamente (nunca aleatoriamente) em desenvolvimento
    (mais antigo, para calibrar parâmetros) e validação (mais recente,
    só para confirmar).

### Prevenção de lookahead bias (exigida explicitamente na Etapa 10)

`evaluateSetupAtHorizon` só usa candles com índice estritamente maior que
`setup.candleIndex`. Se não houver `horizon` candles disponíveis à
frente, o setup é **excluído** da amostra daquele horizonte — nunca
truncado ou extrapolado. Testado explicitamente, inclusive com um teste
que usa valores absurdos no próprio candle de sinal para provar que eles
nunca entram no cálculo de MFE/MAE/retorno.

### Survivorship bias

Documentado como nota de atenção para quando múltiplos símbolos forem
suportados (hoje só BTCUSDT): `runBacktestGrouped` nunca deve receber uma
lista de setups já filtrada para excluir ativos que "não performaram
bem" — isso seria responsabilidade indevida do backtest, não dele.

### Split desenvolvimento/validação

`splitDevelopmentValidation` corta cronologicamente (desenvolvimento =
período mais antigo), nunca embaralha aleatoriamente — evita que dados
futuros vazem para o conjunto usado para calibrar parâmetros. Testado
explicitamente, incluindo a garantia de que nenhum item de
desenvolvimento é mais recente que o item mais antigo da validação.

### Convenções documentadas (necessárias por causa das limitações de dados OHLC)

- **Stop e target no mesmo candle:** assume-se que o stop foi atingido
  primeiro (convenção conservadora — dados OHLC não revelam a ordem
  intrabar real). Testado explicitamente.
- **`undetermined`** (nem stop nem target atingidos no horizonte) conta
  no `sampleSize` e nas médias, mas fica de fora do denominador do
  `winRate`.
- **`profitFactor`** é `Infinity` quando só há ganhos (sem dividir por
  zero) e `null` quando não há dado algum ou todos os retornos são
  exatamente zero.

### Regra de exibição (para a Etapa 11)

`sampleSize` deve sempre acompanhar `winRate` na interface — nunca
mostrar uma taxa histórica sem o tamanho da amostra, documentado
diretamente no código como lembrete para a próxima etapa.

### Testes automatizados (22 testes)

- `backtest-evaluate.test.ts` (10) — lookahead bias, excursionOnly
  verificado à mão (bullish e bearish), stopTarget com win/loss/ambos no
  mesmo candle/nenhum atingido, casos simétricos bearish.
- `backtest-aggregate.test.ts` (12) — agregação com amostra vazia,
  winRate/retorno médio/profit factor calculados à mão, profit factor
  `Infinity`/`null`, exclusão por horizonte insuficiente, agrupamento
  genérico por símbolo e por bucket de score, e o split
  desenvolvimento/validação com verificação de ordem cronológica.

**Resultado:** 158/158 testes passando no total do projeto. Type-check sem erros.

### Como testar

```bash
cd worker
npm install
npm test
```

### Pendência desta etapa

O Backtesting Engine está pronto e testado, mas **ainda não há nenhuma
camada que monte `BacktestSetup[]` a partir de dados reais** — isso
exigiria rodar o Confluence Engine sobre histórico real de candles (que,
por sua vez, depende do storage de trades históricos ainda não
implementado — pendência raiz #3/#4). Ver lista consolidada.

## 27. Próximos passos (Etapa 11)

Interface final: reorganizar a tela em 3 níveis (visão imediata, contexto,
detalhamento), com tooltips explicando POC/VAH/VAL/Delta/Imbalance/
Absorption/HVN/LVN, responsiva para desktop e mobile.

## 28. Etapa 11 — concluída (Interface em 3 níveis)

### Identidade visual (grounded no domínio, não em template genérico)

Fundo carvão `#0b0e11` / superfície `#12161c` / borda `#232932` / texto
`#e6e9ed` / acento informativo âmbar `#d8a657` (referência a ticker tape,
deliberadamente distinto do terracota padrão de IA). **Verde (`#3fb37f`)
e vermelho (`#e0605a`) são reservados exclusivamente para direção
bullish/bearish** — nunca usados como decoração. Tipografia: IBM Plex
Mono para números (alinhamento tabular importa em preço) + IBM Plex Sans
para labels e texto corrido.

### Estrutura em 3 níveis (`frontend/src/components/` e `pages/MarketDashboardPage.tsx`)

- **Nível 1 — `Level1Summary.tsx`**: ativo, indicador de conexão, fonte
  dos dados, preço real (via `useGatewayDiagnostics`, Etapa 2), contexto
  bullish/bearish/neutral e Confluence Score.
- **Nível 2 — `Level2Context.tsx`**: grade responsiva (`auto-fit`) de
  cards para POC, VAH, VAL, Delta, Volume, Imbalance e Estrutura de
  Mercado, via o componente reutilizável `StatCard.tsx`.
- **Nível 3 — `Level3Detail.tsx`**: acordeão (`AccordionSection.tsx`) com
  Volume Profile, Gráfico/Order Flow, Eventos, e uma seção "Como isso é
  calculado" com **explicação real e completa** de cada engine (POC/VAH/
  VAL, Delta, Imbalance, Absorption/Exhaustion, Estrutura, Confluence
  Score) — conteúdo estático que não depende de dados ao vivo, então foi
  escrito por completo nesta etapa.

### Tooltips (`Tooltip.tsx` + `lib/glossary.ts`)

Ativados por **clique/toque**, não só hover — hover sozinho não funciona
em tela touch, e a Etapa 11 exige funcionar bem em desktop e celular.
Cobrem POC, VAH, VAL, Delta, Cumulative Delta, Imbalance, Absorption,
Exhaustion, HVN, LVN, BOS, CHOCH e Confluence Score. Fecham com Escape ou
clique fora (acessível via teclado, `aria-describedby`/`role="tooltip"`).

### Estado "SEM DADOS" como elemento de design de primeira classe

Em vez de esconder campos sem dado real ou preencher com um placeholder
que pareça um valor, `StatCard` e `Level1Summary` renderizam um estado
visual consistente (borda tracejada + tag "Sem dados") em qualquer lugar
da interface onde o dado ainda não vem de uma fonte real — hoje isso
inclui **todo o Nível 2 e a maior parte do Nível 3**, porque os engines
de Volume Profile/Order Flow/Imbalance/Market Structure/Confluence ainda
não estão conectados a um histórico real (pendência #3/#4). Isso é
proposital: reflete a regra do projeto de nunca inventar dado, em vez de
mascarar a limitação atual.

### Verificação feita nesta etapa

- `tsc --noEmit` do frontend sem erros.
- `vite build` de produção concluído com sucesso (bundle gerado sem
  erros de import/CSS/JSX).
- Não foi possível capturar screenshot/renderização visual real neste
  ambiente (sem navegador disponível) — a verificação ficou limitada a
  compilação e build bem-sucedidos, não a inspeção visual.

### Como testar

```bash
cd frontend
npm install
npm run dev
```

Abrir a URL do Vite (geralmente `http://localhost:5173`) com o Worker
(Etapa 2) rodando em paralelo (`cd worker && npm run dev`) para ver o
Nível 1 com dados reais de preço; redimensionar a janela ou abrir no
celular para conferir a responsividade da grade do Nível 2 e do
acordeão do Nível 3.

### Pendências desta etapa

- **Sem verificação visual real** (screenshot) — só compilação e build.
- **Nível 2 e a maior parte do Nível 3 permanecem "Sem dados"** até a
  pendência raiz de storage/endpoint (#3/#4) ser resolvida.
- **Sem seletor de símbolo** na interface (BTCUSDT continua fixo,
  pendência já registrada anteriormente).
- **Gráfico de candles (Lightweight Charts) ainda não foi integrado** —
  o espaço existe no Nível 3, mas está vazio.

## 29. Próximos passos (Etapa 12)

Revisão final de segurança e produção: auditoria completa antes do
deploy — nenhum `Math.random`/dado simulado, reconexão sem duplicação,
erros de WebSocket tratados, sem chaves privadas no frontend, variáveis
sensíveis em secrets, tratamento de dados inválidos/API indisponível,
console limpo, e um checklist de produção final.

## 30. Etapa 12 — concluída (Auditoria final de produção)

### Bugs reais encontrados e corrigidos nesta etapa

1. **Race condition no gateway (real, não hipotética):** quando o
   heartbeat (`alarm()`) detecta uma conexão parada e fecha o WebSocket
   manualmente para reconectar, o evento `close` assíncrono do socket
   antigo podia chegar DEPOIS que uma nova conexão já tivesse sido
   estabelecida — e como os handlers não verificavam de qual socket o
   evento vinha, esse `close` tardio sobrescrevia `this.ws` e agendava
   uma reconexão espúria por cima da conexão nova e saudável.
   **Correção:** cada handler (`message`/`close`/`error`) agora fecha
   sobre a instância específica do `ws` e verifica `this.ws === ws`
   antes de agir — eventos de um socket que não é mais o ativo são
   ignorados. Arquivo: `worker/src/gateway/market-data-gateway.ts`.
2. **Ausência de rate limiting** (item explícito do checklist da Etapa
   12): as rotas `/diagnostics`, `/connect` e `/ws` não tinham nenhuma
   proteção contra excesso de requisições. **Correção:** adicionado
   `worker/src/lib/rate-limiter.ts` (janela deslizante, por IP via
   header `CF-Connecting-IP`), aplicado a todas as rotas em
   `worker/src/index.ts`, retornando HTTP 429 quando excedido.
   **Limitação documentada no próprio código:** por viver na memória de
   um único isolate, não é um limite global distribuído — recomendação
   explícita no comentário para usar as Rate Limiting Rules nativas da
   Cloudflare ou um contador em KV/Durable Object para proteção
   definitiva em produção.
3. **Falha de UI não tratada:** um erro de renderização em qualquer
   componente React derrubava a árvore inteira para uma tela branca,
   sem nenhuma explicação visível ao usuário (só no console).
   **Correção:** `frontend/src/components/ErrorBoundary.tsx`, envolvendo
   o `<App />` em `main.tsx`, com mensagem no tom da interface (explica o
   que aconteceu, não pede desculpas, orienta a próxima ação).
4. **Non-null assertions arriscadas** em `Level1Summary.tsx`: embora
   seguras na lógica atual (por causa de curto-circuito), o padrão
   `diagnostics!.lastPrice!` é frágil a mudanças futuras. Substituído por
   uma variável intermediária com checagem explícita de `null`.

### Checklist de produção (verificado item a item)

| Item | Status | Evidência |
|---|---|---|
| Nenhum `Math.random`/dado simulado em produção | ✅ | `grep -r "Math.random"` sem ocorrências em `worker/src` e `frontend/src` |
| Nenhum preço inventado quando a conexão falha | ✅ | `DiagnosticsPage`/`Level1Summary` mostram "Sem dados" explicitamente; gateway nunca inventa trade |
| Reconexão não gera duplicação de trades | ✅ | `TradeSequenceTracker` + persistência em `state.storage` (Etapa 3), mais a correção da race condition desta etapa |
| Gaps são detectados | ✅ | `TradeSequenceTracker`, testado (Etapa 3) |
| Erros de WebSocket são tratados | ✅ | `onError`/`onClose` no gateway; agora com verificação de socket ativo |
| Frontend não possui chaves privadas | ✅ | `grep -rniE "api.?key\|secret\|private.?key\|password"` sem ocorrências |
| Variáveis sensíveis em secrets | ✅ (N/A) | A Binance pública não exige chave de API; nenhum segredo a gerenciar ainda. `wrangler.toml` não contém nenhum valor sensível |
| Limites contra excesso de requisições | ✅ (com ressalva) | `SlidingWindowRateLimiter` adicionado nesta etapa — ver limitação de escopo por isolate documentada no código |
| Interface não bloqueia durante processamento | ✅ | Nenhum cálculo pesado roda no frontend; todos os 8 engines rodam no Worker |
| Cálculos pesados movidos para Workers/servidor | ✅ | Todos os engines vivem em `worker/src/engines`, nunca no frontend |
| Tratamento para dados inválidos | ✅ | `isAggTradeMessage`/`normalizeAggTrade` com try/catch (Etapa 2/3) |
| Tratamento para API indisponível | ✅ | Backfill com retry e falha registrada (Etapa 2); `connect()` com catch + reconexão |
| Build de produção sem erros | ✅ | `tsc --noEmit` (worker e frontend) e `vite build` limpos; `wrangler deploy --dry-run` empacotou o Worker (19.39 KiB) sem erros |
| Console do navegador limpo | ⚠️ Parcial | Sem navegador real neste ambiente para inspecionar; código revisado não tem `console.*` fora do logger estruturado, e o `ErrorBoundary` evita falhas silenciosas — mas a verificação visual real fica pendente |

### Sobre o erro específico mencionado no prompt mestre

> "A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received"

Esse erro é característico de **extensões de navegador** que usam
`chrome.runtime.onMessage.addListener` retornando `true` sem chamar
`sendResponse` a tempo. Busquei no projeto inteiro por
`chrome.runtime`, `sendResponse` e `onMessage.addListener`: **nenhuma
ocorrência**. Esta aplicação não registra nenhum listener desse tipo, não
usa Service Worker próprio, e não faz mensageria via `postMessage`/
`chrome.runtime`. Se esse erro aparecer no console de alguém rodando esta
aplicação, a causa é uma extensão instalada no navegador da pessoa (ex.:
bloqueador de anúncios, gerenciador de senhas) — não o código deste
projeto. Não há o que corrigir aqui além de deixar isso documentado, para
não ser confundido com um bug da aplicação durante um debug futuro.

Sobre "erros de widgets aguardando snapshots de cotação inexistentes":
revisei todos os componentes que leem `diagnostics` (`StatCard`,
`Level1Summary`, `useGatewayDiagnostics`) e todos tratam `null`/`undefined`
explicitamente antes de renderizar — nenhum acessa uma propriedade
assumindo que o dado já chegou.

### Testes automatizados desta etapa

`worker/src/__tests__/rate-limiter.test.ts` (5 testes): limite respeitado
dentro da janela, bloqueio ao exceder, liberação após a janela deslizar,
contadores independentes por chave, e `prune()` removendo entradas
expiradas sem afetar as ativas.

**Resultado:** 163/163 testes passando no total do projeto. Type-check
limpo em worker e frontend. Build de produção limpo em ambos (incluindo
`wrangler deploy --dry-run` do Worker).

### Como verificar

```bash
cd worker && npm install && npm test && npx tsc --noEmit
cd ../frontend && npm install && npx tsc --noEmit && npm run build
```

## 31. Integração de dados reais (ligando tudo à Binance)

Esta etapa não estava numerada no roteiro original — foi pedida depois
da Etapa 12 para eliminar a pendência raiz (#3/#4) que aparecia em todas
as etapas anteriores: os 8 engines existiam prontos e testados, mas
isolados dos dados reais. Agora estão conectados de ponta a ponta.

### O que foi implementado

- **`worker/schema.sql`** — schema D1 para a tabela `trades`, com índice
  em `(symbol, timestamp)` (todas as consultas dos engines filtram por
  isso).
- **`worker/src/lib/trade-repository.ts`** — `TradeStore` com duas
  implementações: `D1TradeStore` (persistência real) e
  `InMemoryTradeStore` (fallback automático quando `env.DB` não está
  configurado — permite testar o pipeline inteiro via `wrangler dev`
  ANTES de rodar `wrangler d1 create`, mas os dados somem a cada
  reinício do isolate).
- **`worker/src/gateway/market-data-gateway.ts`** — agora bufferiza
  trades aceitos (tempo real e backfill) e os grava em lote no
  `TradeStore` a cada ciclo do health check (5s), em vez de um insert
  por trade. Nova rota `/trades?from=&to=` para consulta por intervalo.
  Novo campo `tradesPersisted` no diagnóstico.
- **`worker/src/analysis/market-analysis-pipeline.ts`** —
  `runFullAnalysisPipeline()`: função pura que recebe trades reais e o
  preço atual, e roda os 8 engines em sequência (Volume Profile → Order
  Flow → Imbalance/Absorption/Exhaustion/Market Structure → Confluence),
  com **isolamento de falhas por estágio** (um engine falhando não
  derruba os outros nem o pipeline inteiro — vira um warning explícito).
- **`worker/src/index.ts`** — nova rota
  `GET /api/analysis/:symbol/summary?hours=&binSize=&windowMs=&pivotLength=`:
  busca trades reais do período na DO, busca o preço atual, roda o
  pipeline, devolve tudo em um JSON único. Parâmetros com limites
  defensivos (ex.: máximo 24h de histórico por chamada).
- **Frontend**: `useMarketAnalysis()` (poll REST a cada 15s) conectado a
  `Level2Context` (POC/VAH/VAL/Delta/Volume/Imbalance/Estrutura reais) e
  `Level3Detail` (tabela de níveis do Volume Profile, candles de Order
  Flow, lista cronológica de eventos de Imbalance/Absorption/Exhaustion/
  Estrutura). `Level1Summary` agora recebe `confluenceScore`/`direction`
  reais do resumo.

### Por que D1 (e não só R2, como a arquitetura original sugeria)

A arquitetura da Etapa 1 previa R2 para trades brutos e D1 só para
agregações. Na prática, os engines precisam de consultas por intervalo
de tempo arbitrário (sessão / últimas X horas / período customizado) —
exatamente o que SQL faz bem e R2 (armazenamento de objetos) não. Por
isso D1 virou o armazenamento primário de trades, com índice em
`(symbol, timestamp)`. R2 continua sendo uma opção futura para arquivo
de longuíssimo prazo se a tabela D1 crescer demais — decisão registrada
aqui como um ajuste consciente de arquitetura, não um desvio silencioso.

### Testes automatizados desta integração

- `trade-repository.test.ts` (5) — dedup, range query, ordenação,
  isolamento entre símbolos, usando `InMemoryTradeStore` (totalmente
  testável sem D1 real).
- `market-analysis-pipeline.test.ts` (5) — trades vazios, um cenário de
  tendência de alta com integração completa dos 8 engines, fallback de
  preço, e dois testes de isolamento de falha (um engine com parâmetro
  inválido não derruba os demais).

**Resultado:** 173 testes totais no projeto (o pipeline reaproveita os
engines já testados individualmente, então os novos testes cobrem a
integração — dedup do storage e orquestração —, não repetem a
matemática de cada engine, que já tinha sua própria suíte). Type-check
limpo em worker e frontend. `wrangler deploy --dry-run` empacotou o
Worker com a nova rota sem erros (53.72 KiB).

### ⚠️ O que NÃO pude verificar neste ambiente

Este sandbox de geração de código **não tem rede liberada para
`fstream.binance.com`, `fapi.binance.com` nem para a API da
Cloudflare**. Isso significa que:

- Não testei a conexão real com a Binance (isso já era uma limitação
  desde a Etapa 2).
- **Não criei um banco D1 de verdade** — não tenho acesso à sua conta
  Cloudflare. O binding em `wrangler.toml` continua comentado, com
  instruções passo a passo de como habilitá-lo.
- Não rodei `wrangler dev` de ponta a ponta com tráfego real — só validei
  que o código compila, os testes passam com dados sintéticos, e o
  bundle final empacota sem erros (`wrangler deploy --dry-run`).

### Como colocar para rodar de verdade

```bash
# 1. Banco de dados real (opcional no início — sem isso, cai no fallback em memória)
cd worker
npx wrangler d1 create market-analysis-db
npx wrangler d1 execute market-analysis-db --file=./schema.sql
# copiar o database_id retornado para wrangler.toml e descomentar o bloco [[d1_databases]]

# 2. Subir o Worker localmente (funciona com ou sem D1 configurado)
npm install
npm run dev

# 3. Em outro terminal, o frontend
cd ../frontend
npm install
npm run dev
```

Abrir a página do Vite: o Nível 1 deve mostrar preço real em segundos.
Os Níveis 2 e 3 vão mostrar "Sem dados"/listas vazias até que trades
suficientes tenham se acumulado no período selecionado (por padrão,
última 1 hora) — isso é esperado logo após ligar o gateway pela primeira
vez, não é um bug.

## 33. Auditoria de "qualidade da evidência" (não de "assertividade artificial")

Esta seção existe porque o pedido que originou este trabalho foi
literalmente "melhorar a assertividade". Isso é tratado explicitamente
pela regra do próprio prompt mestre do projeto: **não se aumenta
assertividade mexendo em pesos de score para ele "parecer" mais
confiável — isso seria inventar certeza. O caminho legítimo é aumentar a
qualidade da evidência e construir a infraestrutura que um dia permite
medir assertividade real via backtesting.** Foi isso que esta auditoria
fez.

### Achados confirmados por grep antes de qualquer mudança

1. `relativeVolume` era **sempre `null`** no pipeline — o Confluence
   Engine já sabia usá-lo (Etapa 9), mas nunca recebia o dado.
2. `hvnPrices`/`lvnPrices`, calculados pelo Volume Profile Engine desde a
   Etapa 4, **nunca chegavam a lugar nenhum** — trabalho computado e
   descartado.
3. Os thresholds fixos de Imbalance/Absorption/Exhaustion (`minVolume:
   1`, `minAggressiveVolume: 1`, `minAbsDelta: 1`) eram constantes
   arbitrárias sem relação com a escala real de volume de BTCUSDT —
   provavelmente erradas por ordens de grandeza, fazendo os engines
   nunca disparar ou disparar sem significado.
4. **O Backtesting Engine (Etapa 10) nunca era chamado por nenhuma
   rota.** Não existia nenhum registro histórico dos sinais gerados em
   tempo real — o que torna "medir assertividade" literalmente
   impossível, mesmo depois de meses em produção.

### O que foi implementado para cada achado

**1. Relative Volume Engine** (`worker/src/engines/relative-volume/`) —
volume do candle atual dividido pela média dos `lookback` candles
anteriores. Tratamento explícito de divisão por zero e histórico
insuficiente. Conectado ao pipeline e ao Confluence Engine de verdade.

**2. HVN/LVN incorporados como avisos informativos** (não como fator de
score) — decisão deliberada: a direção do efeito de um HVN/LVN depende
do contexto de aproximação, que não rastreamos com confiança suficiente
para pontuar sem inventar uma regra não validada. Em vez disso, a
proximidade a um HVN/LVN vira um aviso explícito no resumo, dando
contexto real ao usuário sem fingir uma certeza que não existe. Pelo
mesmo motivo, foi adicionado também um **Volatility Engine** (ATR%
simplificado) — sempre informativo, nunca um fator de score.

**3. Thresholds adaptativos** (`worker/src/analysis/adaptive-thresholds.ts`)
— em vez de constantes fixas, os thresholds de escala (volume "elevado",
"extremo", deslocamento "limitado") agora são derivados por percentil
(50º/75º/90º) da distribuição real observada nos próprios candles do
período analisado. Com menos de 5 candles, cai para um fallback
conservador documentado em vez de um percentil instável. Isso corrige a
ESCALA dos parâmetros para a realidade dos dados, sem tocar a lógica de
nenhum engine já auditado (Etapas 6 e 7). Pode ser desligado via
`?fixedThresholds=1` na rota de análise, para quem quiser calibrar
manualmente.

**4. Signal Log + Backtesting conectado** — a mudança mais importante:
  - `worker/schema.sql` ganhou a tabela `signals`.
  - `worker/src/lib/signal-log-repository.ts` — `SignalLogStore` com
    implementação D1 real e fallback em memória, mesmo padrão do
    `TradeStore`.
  - `worker/src/index.ts` — toda vez que `/api/analysis/:symbol/summary`
    roda e o Confluence Engine produz uma direção definida (não-neutro,
    não-insuficiente), o sinal é gravado no histórico (com debounce de
    60s para não encher a tabela de duplicatas do mesmo contexto).
  - **Nova rota `GET /api/backtest/:symbol/results?hours=24&horizons=1,3,5,10`**
    — reconstrói os candles do período, localiza o candle correspondente
    a cada sinal gravado, e chama `runBacktest()` (Etapa 10, já pronto e
    testado desde antes, só nunca conectado). O resultado sempre inclui
    `sampleSize` ao lado de qualquer `winRate` — nunca uma taxa sem
    amostra, e um aviso explícito quando a amostra é pequena (<30
    setups), para não deixar ninguém tirar conclusão precipitada.
  - Frontend: `useBacktestResults.ts` + seção "Backtesting" no Nível 3,
    com botão sob demanda (não fica recalculando a cada 15s) e uma tabela
    que sempre mostra `n=` do lado do win rate.

### Por que isto é a resposta certa para "assertividade"

Antes desta auditoria, mesmo rodando em produção por meses, seria
impossível responder "esse Confluence Score de 7.2 historicamente
acertou quantas vezes?" — a pergunta não tinha como ser respondida
porque nada era gravado. Agora existe: a cada análise, um sinal com
direção definida entra no histórico; a rota de backtest mede o que
realmente aconteceu depois. **A taxa de acerto que vai aparecer ali daqui
a algumas semanas será real, com amostra real — não um número inflado
por ajuste de peso.**

### Testes automatizados desta auditoria

- `relative-volume-engine.test.ts` (5) — razão calculada à mão, respeito
  ao lookback, divisão por zero, histórico insuficiente.
- `volatility-engine.test.ts` (4) — ATR% calculado à mão, respeito ao
  lookback, lista vazia.
- `adaptive-thresholds.test.ts` (6) — função de percentil isolada,
  fallback com amostra pequena, derivação completa verificada à mão.
- `signal-log-repository.test.ts` (5) — inserção, range query, dedup por
  símbolo, preservação de todos os campos.

**Resultado: 193 testes passando no total do projeto.** Type-check limpo
em worker e frontend. Build de produção limpo em ambos. `wrangler deploy
--dry-run` empacotou o Worker com as novas rotas sem erros (72.75 KiB).

### O que NÃO pude verificar neste ambiente

Como em toda etapa anterior: sem rede para Binance/Cloudflare aqui, não
testei a gravação real de sinais nem rodei o backtest contra tráfego
real. A lógica de agregação/percentil/backtest é a mesma já auditada nas
Etapas 6, 7 e 10 — só a fonte dos números mudou (de fixa para adaptativa,
de nunca-gravada para gravada).

## 34. Pendências que continuam em aberto

- **D1 real ainda não foi criado** — depende da sua conta Cloudflare.
- **Nenhum teste com tráfego real da Binance** foi possível neste ambiente.
- **ETHUSDT ainda não suportado**, seletor de símbolo ainda não existe.
- **Gráfico de candles (Lightweight Charts)** ainda não integrado —
  Nível 3 mostra os mesmos dados em tabela.
- **Retenção/limpeza de dados antigos em D1** não implementada — tanto a
  tabela `trades` quanto `signals` crescem indefinidamente; definir uma
  política de expiração ou arquivamento em R2 é trabalho futuro.
- **O backtest usa sempre `exitRule: excursionOnly`** — não expõe ainda
  stop/target/R configuráveis via query param na rota
  `/api/backtest/:symbol/results`, embora o engine já suporte isso desde
  a Etapa 10.
- **Nenhuma amostra real ainda existe** — o histórico de sinais só começa
  a se acumular a partir do momento em que o sistema rodar de verdade;
  os números do backtest só ficam estatisticamente interessantes depois
  de dias/semanas de operação contínua.
- **Pesos do Confluence Engine continuam heurísticos** — agora, pela
  primeira vez, existe uma forma real de validá-los ou refutá-los via
  backtest, mas ninguém rodou essa validação ainda (é exatamente o que
  a rota nova permite fazer, a partir de agora).

## 35. Remoção do Durable Object (arquitetura sem estado)

Motivo: Durable Objects exigem o plano **Workers Paid** ($5/mês) da
Cloudflare, mesmo só para testar em `wrangler dev --remote` ou fazer
deploy. O usuário optou por não pagar por isso. Esta seção documenta a
reestruturação completa.

### Nova arquitetura

```
connector/ (Node.js, roda fora da Cloudflare — seu PC, um VPS grátis, etc.)
   WebSocket real com a Binance (wss://)
   -> normalização, dedup, gap detection, backfill (lógica já existente, só movida)
   -> POST /api/ingest/:symbol/trades (autenticado por token) a cada 5s em lote
        |
        v
worker/ (Cloudflare Worker, 100% sem estado, plano Free)
   -> grava no D1 (ou fallback em memória para teste rápido)
   -> /api/gateway/:symbol/diagnostics   (derivado do D1, status INFERIDO pela frescura do dado)
   -> /api/analysis/:symbol/summary      (roda os 8 engines sobre trades reais em D1)
   -> /api/backtest/:symbol/results      (avalia sinais já gravados)
```

### O que mudou

- `worker/src/gateway/` (Durable Object, binance-mapper, trade-sequence-tracker,
  backoff) foi **removido do worker** e **movido para `connector/`** —
  são módulos puros, sem nenhuma dependência de Cloudflare Workers,
  então migraram quase sem alteração.
- **Correção importante durante a migração:** a URL da Binance precisou
  voltar a usar `wss://` no connector (Node.js real, biblioteca `ws`).
  O `https://` era um workaround específico da API `fetch()` do
  Cloudflare Workers (que não aceita esquema `wss://`) — não existe mais
  esse workaround porque o Worker não fala mais com a Binance.
- `worker/src/lib/trade-repository.ts` ganhou dois métodos novos
  (`countRange`, `latestTrade`) que sustentam o diagnóstico derivado
  do D1, sem precisar buscar todo o histórico para contar linhas.
- Novo endpoint **`POST /api/ingest/:symbol/trades`** — autenticado por
  `Authorization: Bearer <INGEST_TOKEN>` (segredo compartilhado entre
  connector e worker). Sem isso, qualquer um na internet poderia gravar
  trades falsos no D1, violando a regra central do projeto.
- `/api/gateway/:symbol/diagnostics` deixou de ser um estado reportado
  ativamente por um processo vivo e virou algo **inferido** a partir da
  frescura do dado mais recente em D1: `CONNECTED` (trade com menos de
  15s), `STALE` (há dado, mas antigo) ou `DISCONNECTED` (nenhum dado).
  **Limitação real e documentada:** o Worker não sabe mais se o
  connector está "tentando reconectar" ou "totalmente parado" — só sabe
  há quanto tempo veio o último trade. É uma perda de granularidade de
  diagnóstico em troca de não precisar de Durable Objects.
- `/api/analysis/:symbol/summary` e `/api/backtest/:symbol/results`
  simplificaram — antes proxyavam pela Durable Object para buscar
  trades, agora consultam o `TradeStore` (D1) diretamente.
- Frontend: `useGatewayDiagnostics` deixou de abrir WebSocket e virou
  poll REST a cada 5s (mesmo padrão já usado por `useMarketAnalysis`).
  **Perda real de granularidade:** antes o preço podia atualizar a cada
  trade individual (via push); agora atualiza a cada 5s. O dado
  continua 100% real, só a cadência de atualização da TELA mudou.
- `wrangler.toml` perdeu o binding de Durable Object e o bloco de
  `migrations`. Ganhou instruções para `INGEST_TOKEN` (via
  `wrangler secret put` em produção, ou `worker/.dev.vars` localmente).

### Vantagem inesperada: desenvolvimento local ficou mais simples

Sem Durable Object, `wrangler dev` (modo local, sem `--remote`) funciona
para tudo — não há mais nenhuma dependência de conta paga da Cloudflare,
nem para desenvolvimento nem para deploy final (`wrangler deploy`
funciona em conta gratuita agora). O bug do modo local que motivou a
tentativa de `--remote` na conversa anterior deixou de ser relevante,
porque o Worker nunca mais tenta abrir um WebSocket outbound sozinho —
isso agora é 100% responsabilidade do connector, rodando em Node.js de
verdade.

### Testes

Os 33 testes de `binance-mapper`/`trade-sequence-tracker`/`backoff`
migraram junto para `connector/src/__tests__/`, com a asserção de URL
corrigida para `wss://`. O worker perdeu esses 33 testes (não fazem mais
sentido nele) e ganhou 3 novos para `countRange`/`latestTrade`. Total:
**163 testes no worker + 33 no connector = 196 testes**. Type-check
limpo nos três projetos (worker, connector, frontend). Build de
produção do frontend limpo. `wrangler deploy --dry-run` do worker
empacotou sem erros e **sem nenhum binding de Durable Object listado**
(confirmação de que a remoção foi completa).

### Pendência nova desta migração

- **O connector precisa ficar rodando manualmente** (`npm start` em
  `connector/`) — ele não é gerenciado pela Cloudflare, então cair
  (fechar o terminal, reiniciar o PC) para a coleta de dados até alguém
  rodar de novo. Para produção de verdade, isso precisaria virar um
  serviço com restart automático (systemd, PM2, Docker com
  `restart: always`, ou hospedado em algo como Fly.io/Railway com
  supervisão nativa) — não implementado aqui, fica como próximo passo
  explícito.
- **Autenticação do ingest é só um token compartilhado simples** — sem
  rotação, sem rate limiting dedicado além do limite geral por IP.
  Suficiente para uso pessoal, não para múltiplos operadores.

## 36. Hospedagem 24/7 do connector: Railway

Pesquisado em agosto de 2026: **Fly.io e Railway não têm mais planos
gratuitos garantidos para sempre** — ambos mudaram a política nos
últimos anos. Decisão: **Railway**, porque depois do trial de 30 dias
ele cai para um "Free Plan" contínuo de US$1/mês de crédito sem exigir
cartão, e o connector é leve o suficiente para provavelmente caber
nisso. Fly.io só oferece 2h/7 dias de trial para contas novas, depois
exige cartão incondicionalmente — descartado.

**Isso é uma aposta calculada, não uma garantia.** Documentado
explicitamente em `connector/README.md`, com passo a passo de deploy.
Se a política do Railway mudar de novo, ou se o uso ultrapassar o
crédito gratuito em algum mês, o usuário precisa monitorar o painel de
billing — não há como este projeto garantir uma política de terceiros
que já mudou várias vezes em poucos anos.

`tsx` foi movido de `devDependencies` para `dependencies` no
`connector/package.json` para garantir que o Railway (que via de regra
só instala dependências de produção no ambiente de execução) consiga
rodar o TypeScript diretamente sem um passo de build separado — evita
também a armadilha comum de ESM exigir extensão `.js` explícita em
imports relativos quando se compila com `tsc` e roda com `node` puro.


## 37. Sinais operáveis + robô de execução (Binance USDⓈ-M Futures)

### Repositórios de referência — o que foi aproveitado e o que foi descartado

| Repositório | Veredito | Uso |
|---|---|---|
| binance/binance-connector-js (v38, `derivatives-trading-usds-futures`) | Fonte oficial | Endpoints, assinatura HMAC, enums. Confirmou que STOP_MARKET/TAKE_PROFIT_MARKET agora vão para `POST /fapi/v1/algoOrder` (`algoType=CONDITIONAL`, `triggerPrice`), e não mais para `/fapi/v1/order`. |
| binance-exchange/binance-official-api-docs | Oficial, mas **arquivado** (só Spot) | Vetor de teste da assinatura HMAC usado nos testes. |
| binance/binance-connector-python, sammchardy/python-binance, ccxt/binance-python | Bibliotecas | Conferência cruzada de parâmetros e códigos de erro (-2021, -1021, -4046). |
| binance/binance-web3-connector-js, binance-exchange/binacpp | Fora do escopo | Web3 / C++ antigo de Spot — nada aplicável a Futuros. |
| chrisleekr/binance-trading-bot | Bot Spot maduro | Ideia de arredondar quantidade sempre para BAIXO (implementado do zero com BigInt). |
| yasinkuyu/binance-trader | Bot antigo | Bug clássico de precisão por float (-1111) — motivou `decimal.ts`. |
| ccxt/binance-trade-bot | Bot de rotação Spot | Estratégia não aplicável a Futuros. |
| Drakkar-Software/OctoBot | Framework grande (GPL-3) | Só referência conceitual (modos papel/real); nenhum código copiado. |
| Ueliton32/robo-trade | **Sem licença** | Ideias das estratégias e dos circuit breakers, **reescritas do zero** (nenhum código copiado). A estratégia "EMA20 pullback" foi omitida porque o próprio autor documentou expectância negativa. |
| V2525/VIP-LOBO, V2525/LOBO-INFINITY-AI-PRO | **Descartados — suspeitos** | Prometem ganho garantido e pedem chaves de API/credenciais; padrão típico de golpe. Nada foi usado. **Não rode esses projetos com suas chaves.** |

### Desenho

- `connector/src/signals/` — 5 detectores (rompimento de range, varredura
  de liquidez, funding extremo, reversão por capitulação, compressão de
  volatilidade). Decidem só em candle FECHADO; alvo é sempre múltiplo do
  risco real (2R; capitulação 1,5R).
- `connector/src/backtest/` — backtest com dados reais da Binance,
  entrada na abertura do candle seguinte, stop antes do alvo no mesmo
  candle, taxas + slippage (com slippage extra em saída por stop),
  divisão cronológica 60/40. **Elegibilidade**: ≥ 30 operações na
  validação, PF ≥ 1,10 e expectância positiva nas duas metades.
  `npm run backtest` no connector gera `eligibility-report.json`.
- `connector/src/bot/` — robô com modos `paper` (preços reais, sem
  ordens), `testnet` e `live`. Só opera combinações elegíveis.
  Dimensionamento por risco fixo (padrão 0,5% do saldo, já reservando
  ~0,14% de custos), alavancagem como consequência (máx. 10x, padrão 3x),
  margem isolada, One-way Mode obrigatório.
- Travas: perda diária, operações/dia, pausa após perda, 1 posição por
  vez, kill switch — restauradas da própria Binance após reinício.
- Eventos → `POST /api/ingest/bot-events` (token) → D1 `bot_events` →
  `GET /api/bot/events` → painel "Robô e sinais" + banner de alerta
  crítico no frontend.

### Execução protegida (revisada por uma revisão independente)

1. Antes de entrar: símbolo zerado e sem ordens condicionais órfãs
   (uma `closePosition` antiga fecharia a posição nova).
2. Entrada a mercado com `newClientOrderId` determinístico; erro de rede,
   5xx ou 408 = estado desconhecido → **nunca reenvia**.
3. Stop `closePosition` (MARK_PRICE, priceProtect) **imediatamente**,
   antes até de confirmar a posição.
4. Posição real lida com novas tentativas; a decisão vem sempre da
   posição, nunca do status da ordem.
5. Sem stop → fechamento a mercado na hora (reduceOnly, quantidade em
   texto exato). Posição ilegível → alerta crítico e símbolo bloqueado.
6. Alvo que já foi ultrapassado (-2021) → realiza a mercado na hora.
7. A cada ciclo: stop desta operação conferido pelo prefixo do
   `clientAlgoId`; recolocado se sumiu; posições que o bot não abriu
   bloqueiam o símbolo (alerta crítico).
8. Resultado vem de `/fapi/v1/income`; se a Binance ainda não publicou,
   usa estimativa conservadora (perda no stop + taxas) marcada como
   ESTIMADA.
9. Relógio: offset do servidor, ressincronização a cada 30 min e uma
   nova tentativa em -1021; 429/418 pausam todas as chamadas pelo
   `Retry-After`.

### Bugs encontrados pela revisão independente e corrigidos

- Arredondamento: `toFixed(12)` fazia `floorToStep(64000.7, "0.1")`
  virar `64000.6` (um tick a menos). Corrigido com a representação
  decimal mais curta + expansão de notação científica; teste de
  propriedade com 200 mil valores.
- Erro de rede após a entrada deixava a posição sem stop e fora do
  controle do bot. Corrigido pela nova ordem acima.
- Ordens condicionais órfãs, 408 tratado como recusa, ausência de
  isolamento de erro por par, travas zeradas no reinício, custos fora do
  orçamento de risco, saída por stop otimista no backtest — corrigidos.

### Limitações honestas

- **Nada foi executado contra a Binance real a partir deste ambiente**
  (sem rede para a Binance aqui). Testes usam uma Binance falsa que
  reproduz o contrato oficial. Comece em `paper`, depois `testnet`.
- Elegibilidade no backtest **não garante resultado futuro**. Testar
  muitas combinações e escolher as aprovadas tem viés de seleção; a
  divisão 60/40 reduz, mas não elimina, esse viés.
- Em `testnet`, os candles vêm da testnet, mas a elegibilidade é medida
  com dados reais de produção — os preços da testnet podem divergir.
- Funding não é descontado no backtest (operações curtas; subestima o
  custo das mais longas).

## 38. Revisão com fontes externas (out/2026)

### Bug crítico encontrado: URL do WebSocket legada

A Binance dividiu os WebSockets de Futuros em três rotas — `/public`
(livro de ofertas), `/market` (aggTrade, kline, markPrice, ticker) e
`/private` (dados da conta). As URLs antigas (`wss://fstream.binance.com/ws/...`)
foram desativadas para dados de mercado em **2026-04-23**: a conexão
ainda abre, mas **nenhum trade chega**. Era exatamente o sintoma
"CONNECTED com 0 trades" visto nos testes locais.

- Corrigido para `wss://fstream.binance.com/market/ws/<símbolo>@aggTrade`
  (`FUTURES_MARKET_WS_BASE` em `connector/src/binance-mapper.ts`),
  conferido no aviso oficial e nos testes do python-binance.
- `BINANCE_WS_BASE` permite trocar a base sem mexer no código.
- O connector agora registra um ERRO explícito se 3 conexões seguidas
  abrirem sem entregar nenhum trade, e o backoff só zera depois do
  primeiro trade real (não mais ao abrir a conexão).

### Elegibilidade mais exigente (qualidade da evidência)

Novo critério: o limite inferior do intervalo de confiança unilateral
de 90% da expectância na validação precisa ser > 0
(média − 1,2816·dp/√n). Barra estratégias cuja média positiva é
pequena demais para a dispersão e o tamanho da amostra. O relatório e o
painel mostram "E[R] mín. 90%" e o número de combinações testadas
(viés de múltiplos testes — Bailey & López de Prado, "The Probability
of Backtest Overfitting").

### Mensagens de erro da Binance explicadas

-1021, -1111, -2019, -2021, -4045 (limite de 10 ordens condicionais por
símbolo), -4046 e -4120 (ordem condicional enviada ao endpoint antigo —
a migração de 2025-12-09 que quebrou freqtrade, nautilus_trader e
outros) ganharam explicação em português na própria mensagem.

### Conferido e mantido

- `closePosition=true` continua aceito em `POST /fapi/v1/algoOrder`
  (documentação oficial). Um guia de terceiros afirma o contrário — a
  documentação oficial prevalece.
- `algoOrder` conta no limite de ORDENS (10 s / 1 min), peso de IP 0.
  O robô coloca no máximo 2 por entrada.

### Próximos passos possíveis (não implementados)

- User Data Stream (`/private`, eventos `ORDER_TRADE_UPDATE` e
  `ALGO_UPDATE`) para detectar fechamento em tempo real em vez de
  consultar a cada 20 s. Hoje o stop já fica na Binance; o ganho seria
  registrar o resultado mais rápido.
- Open interest / long-short ratio como filtros: a Binance só guarda
  cerca de 30 dias desses históricos, curto demais para o backtest de
  90 dias exigido pela elegibilidade — por isso ficaram de fora.

## 39. Memória de padrões de vela + editor do robô

### Pedido e decisão honesta

Pedido: acerto acima de 90% sem tornar as entradas impossíveis. A taxa de
acerto depende do alvo (com stop de 1R e custo ~0,1R, empatar exige ~55%
com alvo 1R, ~73% com 0,5R, ~88% com 0,25R). Então o sistema deixa o
usuário escolher a taxa mínima e o perfil, mas só emite sinal quando o
padrão também (a) tem amostra, (b) tem mínimo provável acima do empate e
(c) tem resultado médio positivo após custos. Nunca "acerto alto com
prejuízo".

### Peças

- `connector/src/signals/candle-patterns.ts` — 13 padrões com regras
  determinísticas; um por direção por candle (o mais específico).
- `connector/src/patterns/features.ts` — contexto em faixas (tendência,
  RSI, volatilidade, volume, posição no range, funding), causal (teste
  de truncamento).
- `connector/src/patterns/memory.ts` — ocorrências com a maior excursão
  a favor ANTES do stop (pior caso no candle do stop, gap na abertura),
  resultado para qualquer alvo, Wilson, empate, filtro, walk-forward e
  elegibilidade (≥ 30 operações, PF ≥ 1,1, limite inferior de E[R] > 0).
- `connector/src/patterns/engine.ts` — memória viva: histórico real ao
  iniciar, candle a candle depois; buraco na série → recarrega. Teste
  prova: histórico inteiro de uma vez = candles chegando um a um.
- Worker: `pattern_occurrences` (salva tudo, chave única), `bot_settings`,
  `GET /api/patterns/stats` (agregação em SQL, testada em SQLite real),
  `GET/PUT /api/bot/settings` (PUT com `ADMIN_TOKEN`, diferente do
  `INGEST_TOKEN`). Requisições autenticadas do connector não entram no
  limite de requisições por IP.
- Frontend: painel "Padrões de vela e sinais de entrada" (sinais, padrões
  vistos, calibração por limiar com acerto prometido × realizado, tabela
  de padrões salvos) e "Editar robô".

### Fronteira de segurança

O painel muda só a SELEÇÃO de sinais. Modo, risco, alavancagem, perda
diária e chaves continuam no `.env`. Operar sinais da memória em
testnet/real exige `PATTERN_TRADING_ALLOWED=true` no `.env` além do botão.

### Prova contra autoengano

Teste com passeio aleatório (gerador mulberry32, 4 sementes, 180 dias de
1h): a memória "encontra" padrões que prometem ~72% de acerto, mas fora
da amostra entregam bem menos — e nenhum perfil é liberado. Uma série
com estrutura de verdade é liberada. É o comportamento desejado: o filtro
separa padrão de sorte.

### Limites

- O contexto é discreto; mais indicadores = assinaturas mais raras.
- Escolher o limiar olhando a tabela de calibração é uma forma leve de
  otimização — por isso o painel mostra prometido × realizado.
- Primeira carga grava ~15–20 mil ocorrências por par no D1 (cabe no
  plano grátis; reenvios são ignorados pela chave única).
- Nada disso foi executado contra a Binance real daqui.

## 40. Auditoria de out/2026 — mudanças de arquitetura

Relatório completo em `docs/AUDITORIA-2026-10.md`. Mudanças estruturais:

1. **Barras de 1 minuto em vez de negócios no D1.** O connector agrega
   (`connector/src/bars/aggregator.ts`) e envia para
   `POST /api/ingest/:symbol/bars`. A tabela `minute_bars` é `WITHOUT ROWID`
   (1 linha por gravação). `minute-bars-core.ts` existe idêntico nas duas
   pontas (teste de igualdade). A rota antiga de negócios responde 410.
2. **Análise pronta.** No fechamento de cada minuto o Worker roda os
   engines sobre os últimos 60 minutos, guarda o resumo em `response_cache`
   e grava o sinal do Confluence Score (configuração fixa). O GET só lê.
   Parâmetros personalizados continuam disponíveis (até 6 h), sem gravar sinal.
3. **Só candles fechados no score.** `latestCandle` = último minuto fechado;
   `formingCandle` = minuto em andamento (informativo). Eventos de
   absorção/exaustão só dos últimos 15 minutos; teto por grupo de fatores.
4. **Sem D1 em produção = 503.** Memória só em `localhost` ou com
   `ALLOW_MEMORY_STORE=true` (testes).
5. **Vigilância de posições** no robô (`GuardTicket`/`guard`), aprovação
   estável da memória (0/−7/−14 dias), encolhimento + Wilson 95%, stop
   mínimo da memória (1,2 ATR / 0,6%), acerto = líquido positivo.
6. **Painel**: cliente HTTP único (`frontend/src/lib/api.ts`) com tempo
   limite, `Retry-After`, pausa com aba escondida e `READ_TOKEN` opcional;
   `usePolling`; formatação pt-BR (`lib/format.ts`); proteção de erro por seção.
7. Retenção automática (no fechamento do minuto 0 de cada hora): barras 8
   dias, sinais 120, eventos 45, ocorrências 400, cache 1 dia.
