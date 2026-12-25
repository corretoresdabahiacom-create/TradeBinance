# Segurança — auditoria de dezembro/2026

Escopo real: Worker Cloudflare + banco D1, robô (connector) no Railway e painel React no Cloudflare Pages.
O app **não tem contas de usuário, e-mails, senhas de clientes, cookies, pagamentos nem analytics**. Existe uma
senha de administrador (`ADMIN_TOKEN`), uma senha opcional de leitura (`READ_TOKEN`) e o token do robô (`INGEST_TOKEN`).
Nada aqui garante segurança absoluta nem imunidade jurídica: são reduções de risco com evidência.

## 1. Diagnóstico original
| # | Achado | Gravidade | Situação |
|---|--------|-----------|----------|
| 1 | Sem bloqueio progressivo de senha errada (só 120 req/min/IP, em memória) | Alta | **Corrigido** |
| 2 | Sem cabeçalhos de segurança (CSP, nosniff, clickjacking, no-store, HSTS) | Alta | **Corrigido** |
| 3 | Leitura aberta quando `READ_TOKEN` não está definido | Alta | **Pendente até criar o segredo**: o `atualizar-tudo.ps1` oferece criar |
| 4 | CORS `*` | Média | **Corrigido** (lista de origens) |
| 5 | Sem trilha de auditoria | Média | **Corrigido** |
| 6 | Endereço de push aceitava qualquer https (SSRF cego pelo robô) | Média | **Corrigido** (lista de provedores, no Worker e no robô) |
| 7 | `ws` 8.22.0 com DoS (alta) | Média | **Corrigido** (8.23.2) |
| 8 | Senha de leitura no `localStorage` | Média | **Corrigido** (`sessionStorage`) |
| 9 | Google Fonts enviava o IP ao Google; `/health` e 404 revelavam configuração/rotas | Baixa | **Corrigido** |
| 10 | Segredos em logs (ex.: token do Telegram na URL) | Baixa | **Corrigido** (redação) |
| 11 | Alertas de `vitest`/`vite`/`wrangler` | Baixa | **Residual**: só rodam no seu computador (testes/deploy), não em produção |

Sem achado: nenhum segredo no repositório (o único valor parecido num teste é o exemplo público da documentação da
Binance), SQL sempre parametrizado, nenhum `innerHTML`/`eval`, comparação de senhas em tempo constante, chave da
testnet nunca usada no Real.

## 2. O que mudou
- **Bloqueio progressivo** (`worker/src/lib/security.ts`): 5 erros → 1 min, 8 → 5 min, 12 → 30 min, 20 → 1 h (teto).
  Gravado no D1 (vale em todos os servidores). Por cliente (HMAC do IP), nunca global: um invasor não bloqueia você.
  Durante o bloqueio até a senha certa é recusada (429). Só conta quem **apresentou** uma senha errada.
  Destravar com a senha certa zera o contador.
- **Auditoria** (`audit_log`): toda escrita de administrador (modo, parada, ordens, configurações, zerar conta, avisos),
  falhas de senha e bloqueios. Só se acrescenta (não há rota para editar/apagar); apagada sozinha após 13 meses.
  Não guarda senha, corpo da requisição nem IP.
- **Cabeçalhos**: API com `nosniff`, `no-store`, `X-Frame-Options: DENY`, CSP `default-src 'none'`, HSTS, `Referrer-Policy`.
  Painel (`frontend/public/_headers`): CSP restritiva (sem script inline), anti-clickjacking, HSTS, COOP.
- **CORS**: só `https://painel-sinais-ba.pages.dev` (e o antigo `tradebinance.pages.dev`), prévias `*.tradebinance.pages.dev` e `localhost`.
- **Privacidade**: fontes servidas pelo próprio site; `/api/health` anônimo mostra só "vivo".

## 3. Como consultar a auditoria (PowerShell)
```powershell
$h = @{ Authorization = "Bearer SUA_SENHA_DE_ADMIN" }
(Invoke-RestMethod "https://trade-binance-worker.corretoresdabahia-com.workers.dev/api/admin/audit?limit=100" -Headers $h).entries |
  Format-Table id, @{n="quando";e={[DateTimeOffset]::FromUnixTimeMilliseconds($_.ts).LocalDateTime}}, actor, action, outcome, detail
```
Muitos `auth.falha`/`auth.bloqueio` seguidos = tentativa de invasão: troque a senha (seção 4) e veja `PLANO-DE-RESPOSTA-A-INCIDENTES.md`.

## 4. Senhas fortes (obrigatório)
O bloqueio protege, mas senha curta continua fraca. Gere senhas aleatórias de 32+ caracteres:
```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
cd C:\Projetos\TradeBinance\worker
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put READ_TOKEN     # recomendado: fecha a leitura do painel
```
`INGEST_TOKEN` (Worker e Railway) também deve ser aleatório e diferente das outras. Troque se achar que vazou.

## 5. Matriz de requisitos
| Requisito | Situação | Evidência | Pendência |
|---|---|---|---|
| RLS | NÃO APLICÁVEL | Banco D1 sem usuários/organizações; o Worker é o único acesso e exige token | Se virar multiusuário: isolamento por usuário na camada do Worker |
| Senhas | PARCIAL | Tokens em segredo do Worker, comparação em tempo constante, bloqueio progressivo (testes `security.test.ts`) | Força da senha depende de você (item 4); sem política automática |
| Sessões | PARCIAL | Admin só em memória da aba, 30 min; leitura em `sessionStorage` | Sem revogação central (trocar o segredo revoga todas) |
| MFA | REPROVADO | Admin é uma senha única | Decisão: Cloudflare Access (gratuito) ou TOTP próprio — ver seção 6 |
| APIs | APROVADO (testado) | Validação no servidor, SQL parametrizado, CORS, headers, limite de corpo/requisições, lista de provedores push | Regra de rate limit da Cloudflare (WAF) é configuração externa |
| LGPD | PARCIAL | `LGPD-MAPEAMENTO-DE-DADOS.md`, rascunhos em `docs/juridico/` | Identificar o controlador e validar com advogado |
| Cookies | APROVADO | Nenhum cookie nem rastreador; só `localStorage` de preferência e `sessionStorage` | Rever se adicionar analytics |
| Exclusão | PARCIAL | Avisos: remover inscrição apaga o registro; trilha expira em 13 meses | Não há contas a excluir |
| Incidentes | PARCIAL | `PLANO-DE-RESPOSTA-A-INCIDENTES.md`; auditoria e alertas de bloqueio | Nomear responsável/encarregado; simulado |
| Backups | REPROVADO | Não testado | `wrangler d1 export` + teste de restauração (seção 7) |
| Auditoria | APROVADO (testado) | `audit_log`, rota `/api/admin/audit` | Painel visual opcional |
| Testes | APROVADO | Suítes do Worker, do robô e do painel; SQL do D1 rodado em SQLite real; CSP em navegador real | Teste de invasão externo não foi feito |

## 6. Decisões que dependem de você
1. **MFA do administrador**: (a) Cloudflare Access na frente do painel (gratuito até 50 usuários, MFA por e-mail/IdP); (b) TOTP próprio
   (sem custo, exige tela de cadastro e códigos de reserva); (c) manter senha forte + bloqueio. Recomendo (a) ou (b).
2. **`READ_TOKEN` obrigatório**: hoje, sem ele, qualquer pessoa com o link vê posições e saldo. Recomendo definir antes de usar Testnet/Real.
3. **Abrir para clientes**: exige contas, MFA, isolamento por usuário, termos e contrato com operadores — outra fase, com custo.
4. **Regra de rate limit na Cloudflare (WAF)**: configuração externa gratuita para o limite distribuído por IP.

## 7. Backup e restauração (a testar)
```powershell
cd C:\Projetos\TradeBinance\worker
npx wrangler d1 export trade-binance-db --remote --output=backup-AAAA-MM-DD.sql
```
Guarde fora do repositório (contém seu histórico). Para testar: `npx wrangler d1 execute trade-binance-db --local --file=backup-....sql`.
Cloudflare também oferece Time Travel do D1 (restaura até 30 dias).

## 8. Auditorias periódicas
Mensal: `npm audit` nas três pastas, revisar `audit_log`, conferir se `ws`/`web-push` têm atualização.
Trimestral: trocar `ADMIN_TOKEN`/`READ_TOKEN`/`INGEST_TOKEN`, testar restauração do backup, revisar esta matriz.
Sempre que mudar o fluxo de dados: atualizar `LGPD-MAPEAMENTO-DE-DADOS.md` e a política de privacidade.

## 9. Testes de invasão
**24/12/2026** — ataques às funções do Worker em memória: 1 falha (corpo sem limite de memória), corrigida. Aquele teste não percebeu as falhas abaixo.

**25/12/2026** — Worker real (workerd + D1 local) atacado pela rede, painel num Chromium com a CSP de produção, robô com servidores hostis:

| Ataque que funcionou | Gravidade | Correção |
|---|---|---|
| Testar senhas pelo `/api/health` ou por leitura aberta: palpites nunca contavam | Alta | Senha desconhecida recebe 401 e conta em qualquer rota |
| Testar senhas depois de estourar o limite: errada = 429, certa = 200, sem contar | Alta | Palpite não passa mais pelo limite; só pelo bloqueio progressivo |
| Banco fora do ar ou sem cota desligava o bloqueio | Média | Contador em memória vale junto |
| Pedido anônimo gravava 1 linha na trilha: esgotava a cota diária do D1 | Alta | Sem senha, nada é gravado |
| Qualquer site fazia o navegador gravar "painel aberto" e calava o aviso de ausência | Média | Escrita com `Origin` desconhecida: 403 |
| Pedidos simultâneos passavam do limite de ordens manuais (precisa da senha de administrador; só conta demo) | Baixa | Limite conferido na própria gravação |
| Redirecionamento levaria a chave da Binance a outro servidor (só se a Binance ou a rede fosse comprometida) | Baixa | Redirecionamento recusado |
| CSP deixava enviar dados a qualquer `*.workers.dev` | Baixa | Só o nosso Worker |
| Sem `READ_TOKEN`: consultas anônimas gastam a cota de leitura do D1 | Alta | **Só fecha com `READ_TOKEN`**; o `atualizar-tudo.ps1` cria |

Resistiram: 1.231 pedidos com entradas hostis no SQLite real (nenhum erro 500), 60 palpites simultâneos, XSS em todos os campos de eventos.
Repetível em `worker/src/__tests__/pentest.test.ts`. Não coberto: produção, contas (GitHub, Cloudflare, Railway, Binance), engenharia social e ataque distribuído de muitos IPs (regra de Rate Limiting da Cloudflare).

Se o Worker mudar de endereço, ajuste `connect-src` em `frontend/public/_headers`.
