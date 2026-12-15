# Repositórios integrados

Código trazido de outros repositórios da conta, **sem alterar** o projeto principal (`connector/`, `worker/`, `frontend/`, `docs/`).
Cada pasta é independente: tem o próprio `package.json` e roda sozinha (`cd integrados/<pasta> && npm install`).

| Pasta | Origem | Commit | O que faz |
|---|---|---|---|
| `binary/` | Binary | 1effa9d | **Deriv**: monitor de mercado (forex, Rise/Fall), probabilidade CALL/PUT, backtest com correção para múltiplos testes, catalogador em segundo plano, alertas. Tem código de ordens (`engine.placeTrade`), desligado por padrão (`TRADING_ENABLED=0`). |
| `signalmaster-ai/` | signalmaster-ai | 89fac8f | **Catalogador Binance Spot**: score de confluência técnica, WebSocket em tempo real, position sizing, backtest. App do Google AI Studio (React + Vite). |
| `catalogador-de-sinais-trader/` | catalogador-de-sinais-trader | 0e15c8b | **Catalogador para IQ Option**: tabela de sinais por horário/par/direção, análise com Gemini via `server.ts`. App do Google AI Studio. |

## Mapa de capacidades (estado atual, antes de unificar)

| Capacidade | Onde está hoje |
|---|---|
| Operar na Binance (Futures: paper, testnet, real) | projeto principal (`connector/`, `worker/`) |
| Operar na Deriv / opções binárias | `binary/` (ordens desligadas por padrão) |
| Catalogar sinais Binance | projeto principal (robô manual/catálogo) e `signalmaster-ai/` |
| Catalogar sinais Deriv | `binary/` (catalogador em segundo plano) |
| Catalogar IQ Option / outros mercados | `catalogador-de-sinais-trader/` |

Unificar de verdade (um painel, um conector por corretora, um catálogo comum) é a próxima etapa e ainda **não foi feita**: aqui os projetos só foram reunidos.

## Observações
- `integrados/` não entra no build nem no deploy do projeto principal (Worker, connector e painel).
- Nada aqui executa ordens sozinho. `binary/` precisa de `TRADING_ENABLED=1` e de token da Deriv; peça confirmação extra para conta real (já existe no código).
- Chaves e tokens nunca devem ir para o repositório: use `.env`/secrets (os `.env.example` mostram os nomes).
