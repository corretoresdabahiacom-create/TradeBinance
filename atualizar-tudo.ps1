# Atualiza o Robô Trader IA a partir do zip baixado: confere o conteúdo, copia, envia ao GitHub e publica.
# Uso (PowerShell, na pasta do projeto):  powershell -ExecutionPolicy Bypass -File .\atualizar-tudo.ps1
param(
  [string]$Repo = "C:\Projetos\TradeBinance",
  [string]$Zip = ""
)
$ErrorActionPreference = "Stop"
if (-not $Zip) {
  $z = Get-ChildItem "$env:USERPROFILE\Downloads", "$env:USERPROFILE\OneDrive\Downloads" -Filter "trade-binance*.zip" -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $z) { throw "Não achei trade-binance*.zip em Downloads. Use: -Zip 'C:\caminho\trade-binance.zip'" }
  $Zip = $z.FullName
}
Write-Host "Zip: $Zip ($((Get-Item $Zip).LastWriteTime))" -ForegroundColor Cyan
$tmp = Join-Path $env:TEMP "tb-update"
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
Expand-Archive $Zip -DestinationPath $tmp -Force
$src = Join-Path $tmp "market-analysis-platform"
$must = @("frontend\src\components\ManualEntryForm.tsx", "frontend\src\components\CandleChart.tsx", "frontend\src\hooks\useLiveCandles.ts",
  "frontend\src\components\ThemeToggle.tsx", "frontend\src\components\DemoAccountCard.tsx", "worker\src\lib\manual-orders.ts",
  "worker\src\lib\paper-account.ts", "connector\src\bot\manual-entry.ts", "worker\src\__tests__\binance-proxy.test.ts", "connector\src\bot\latency.ts", "connector\src\backtest\intrabar.ts", "frontend\src\components\RobotOperationPanel.tsx", "frontend\src\components\SignalCatalog.tsx", "frontend\src\components\CatalogScheduler.tsx", "frontend\src\lib\time-catalog.ts", "frontend\src\components\LatencyPanel.tsx", "connector\src\bot\paper-account.ts", "frontend\src\components\AutoEntryPanel.tsx", "worker\src\lib\auto-entry.ts", "connector\src\bot\auto-entry.ts", "worker\src\lib\security.ts", "worker\src\__tests__\security.test.ts", "frontend\public\theme-init.js", "docs\SEGURANCA.md", "connector\src\backtest\multiple-testing.ts", "frontend\src\lib\multiple-testing.ts", "frontend\src\lib\forward-test.ts", "connector\src\ai\watcher.ts", "worker\src\lib\ai-watch.ts", "frontend\src\components\AiReaderPanel.tsx", "frontend\src\components\LivePositions.tsx", "frontend\src\lib\min-entry.ts", "connector\src\ai\desk.ts", "frontend\src\components\AiGate.tsx", "frontend\src\components\SymbolPicker.tsx", "frontend\src\components\NextCandle.tsx", "connector\src\ai\budget.ts", "worker\src\lib\ai-spend.ts")
foreach ($m in $must) { if (-not (Test-Path (Join-Path $src $m))) { throw "Zip antigo ou errado: falta $m" } }
Write-Host "Conteúdo do zip conferido." -ForegroundColor Green

robocopy $src $Repo /E /XD node_modules dist .wrangler .git /XF .dev.vars .env wrangler.toml /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy falhou (código $LASTEXITCODE)" }
Set-Location $Repo
# Remove a cópia antiga (de agosto) que foi parar dentro do repositório por engano.
foreach ($junk in @("market-analysis-platform", "market-analysis-platform.zip")) {
  if (Test-Path $junk) { git rm -r -q --ignore-unmatch $junk | Out-Null; Remove-Item $junk -Recurse -Force -ErrorAction SilentlyContinue }
}
foreach ($m in $must) { if (-not (Test-Path $m)) { throw "Cópia falhou: falta $m no projeto" } }
Write-Host "Arquivos copiados para $Repo." -ForegroundColor Green

Set-Location "$Repo\worker"
npm install
npx wrangler d1 execute trade-binance-db --remote --file=./schema.sql
npx wrangler deploy
if ($LASTEXITCODE -ne 0) { throw "deploy do Worker falhou" }

Set-Location "$Repo\frontend"
npm install
$env:VITE_WORKER_URL = "https://trade-binance-worker.corretoresdabahia-com.workers.dev"
npm run build
npx wrangler pages deploy dist --project-name painel-sinais-ba --branch main
if ($LASTEXITCODE -ne 0) { throw "deploy do painel falhou" }
# O robo (Railway) por ultimo: ele ja encontra o Worker novo, e o antigo grava a conta demo antes de sair.
Set-Location $Repo
git add -A
git commit -m "Sinal da proxima vela na tela e Claude so na duvida com limite de gasto"
git push
if ($LASTEXITCODE -ne 0) { throw "git push falhou" }
Write-Host "GitHub atualizado (o Railway publica o robô sozinho)." -ForegroundColor Green

# READ_TOKEN: sem ele qualquer pessoa ve posicoes e saldo e pode gastar a cota diaria do banco.
# ADMIN_TOKEN: sem ele os botoes do painel (inclusive "Ler o mercado agora") ficam desligados.
Set-Location "$Repo\worker"
$segredos = npx wrangler secret list | Out-String
if ($LASTEXITCODE -eq 0) {
  foreach ($s in @(@("READ_TOKEN", "senha de LEITURA, pedida ao abrir o painel"), @("ADMIN_TOKEN", "senha de ADMINISTRADOR, usada em Destravar"))) {
    $nome = $s[0]; $uso = $s[1]
    if ($segredos -match $nome) { continue }
    $r = Read-Host "Falta $nome ($uso). Criar agora? (S/n)"
    if ($r -match '^\s*n') { continue }
    $b = New-Object byte[] 24
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
    $senha = [Convert]::ToBase64String($b)
    $senha | npx wrangler secret put $nome
    if ($LASTEXITCODE -ne 0) { throw "nao consegui gravar o $nome" }
    Write-Host "$nome ($uso) - guarde agora, nao aparece de novo: $senha" -ForegroundColor Yellow
  }
}
Set-Location $Repo
Write-Host "PRONTO. Abra https://painel-sinais-ba.pages.dev com Ctrl+F5 e confira a 'versão' no rodapé." -ForegroundColor Green
