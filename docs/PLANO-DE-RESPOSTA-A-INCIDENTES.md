# Plano de resposta a incidentes — rascunho

Responsável: `[PREENCHER]` · Encarregado: `[PREENCHER]`. Validar com advogado antes de adotar.

## 1. Sinais de incidente
Muitos `auth.falha`/`auth.bloqueio` na trilha (`GET /api/admin/audit`); ordens/modos que você não fez; alerta da Binance; chave ou token publicado por engano; acesso suspeito no GitHub/Cloudflare/Railway.

## 2. Gravidade
- **Crítica**: chave Binance/ADMIN_TOKEN vazou ou há operação não autorizada.
- **Alta**: leitura indevida de dados, token de leitura/robô vazado.
- **Média/Baixa**: tentativa bloqueada sem acesso.

## 3. Contenção (primeiros minutos)
1. No painel: PARAR TUDO. 2. Binance: apagar/desativar a chave API. 3. Trocar `ADMIN_TOKEN`, `READ_TOKEN`, `INGEST_TOKEN` (Worker e Railway) com senhas novas (docs/SEGURANCA.md §4). 4. Trocar token do Telegram (BotFather) se exposto. 5. Revisar sessões/2FA do GitHub, Cloudflare, Railway.

## 4. Evidências
Salvar a trilha (`/api/admin/audit?limit=500`), logs do Railway e do Cloudflare (Workers Logs), histórico de commits e horário do evento. Não apagar nada.

## 5. Comunicação
Se houve dado pessoal de terceiros e risco relevante: comunicar a ANPD e os titulares em **3 dias úteis** do conhecimento (Resolução CD/ANPD nº 15/2024), com natureza do incidente, dados afetados, medidas tomadas e contato do encarregado. Nada é enviado automaticamente: decisão do responsável/encarregado, com orientação jurídica. Se só há dados seus (sem terceiros), registrar internamente.

## 6. Registro
Manter registro do incidente (data, causa, impacto, ações, comunicações) por **pelo menos 5 anos**.

## 7. Depois
Causa raiz, correção, teste, atualizar `SEGURANCA.md`. Simulado recomendado a cada 6 meses.
