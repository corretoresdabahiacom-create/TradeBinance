# Mapeamento de dados pessoais (LGPD) — rascunho técnico

Hoje o app é de uso próprio (sem contas de clientes). Bases legais abaixo são **sugestões a validar com advogado**.
Controlador / encarregado (DPO): `[PREENCHER]`.

| Dado | Finalidade | Base legal (sugerida) | Onde fica | Retenção | Compartilhado com | Proteção | Exclusão |
|---|---|---|---|---|---|---|---|
| IP do visitante | Bloqueio de senha errada e limite de requisições | Legítimo interesse (segurança) — art. 7º IX | Só como HMAC irreversível (24 hex) no D1 `auth_failures`; IP puro nunca gravado | 24 h | Ninguém (Cloudflare processa o tráfego como operadora) | HMAC com segredo; tabela só no Worker | Automática |
| Endereço de push (navegador) | Enviar avisos de sinais | Consentimento (o usuário ativa a notificação) | D1 (até 20 inscrições) | Até o usuário remover/expirar | Provedor de push do navegador (Google/Mozilla/Apple/Microsoft) | Só hosts oficiais, HTTPS | Botão de desativar; expira no erro 404/410 |
| Chat ID Telegram / telefone WhatsApp | Avisos | Consentimento / execução da finalidade pedida | Variáveis do Railway (não no banco) | Enquanto configurado | Telegram / WhatsApp provider | Segredos do Railway; redação em logs | Apagar a variável |
| Trilha de auditoria | Segurança e prestação de contas | Legítimo interesse / obrigação de segurança | D1 `audit_log` (sem senha, sem IP, sem corpo da requisição) | 400 dias | Ninguém | Só admin lê | Automática |
| Preferências de tela | Funcionamento do painel | Execução / estritamente necessário | `localStorage` do navegador | Até limpar | Ninguém | Local | Usuário limpa |
| Senha de leitura (opcional) | Acesso ao painel | Segurança | `sessionStorage` (fecha com a aba) | Sessão | Ninguém | — | Fecha a aba |
| IP do navegador para a Binance | Preço/gráfico em tempo real | Execução do serviço pedido | Conexão direta navegador→Binance (não passa pelo servidor) | Política da Binance | Binance | — | Fora do nosso controle |

Removido: Google Fonts (enviava o IP ao Google). Não existem: contas, e-mails, cookies, analytics, pagamentos, menores.
Transferência internacional: Cloudflare, Railway e provedores de push operam fora do Brasil — registrar nas cláusulas/contratos.
Direitos do titular (art. 18): como quase nada identifica pessoa, o atendimento é por e-mail do encarregado `[PREENCHER]`; confirmar o que existe e remover endereços de push sob pedido (`DELETE` na inscrição).
