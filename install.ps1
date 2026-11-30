# =============================================================================
# Zelador - Instalador interativo (Windows / PowerShell)
# =============================================================================
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "`n=== Instalador do Zelador (Windows) ===" -ForegroundColor Cyan
Write-Host "`nComo voce deseja executar o Zelador neste PC?" -ForegroundColor White
Write-Host "  1) Preview local sem Docker - interface completa com dados de demonstracao (recomendado para conhecer)"
Write-Host "  2) Producao / Docker Desktop - sobe core + Caddy + socket-proxy via Docker Compose"
$mode = Read-Host "Escolha [1/2] (padrao: 1)"
if ([string]::IsNullOrWhiteSpace($mode)) { $mode = "1" }

if ($mode -eq "1") {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        Write-Host "[erro] Node.js 22+ nao encontrado. Instale em https://nodejs.org/" -ForegroundColor Red
        exit 1
    }
    Write-Host "[info] Instalando dependencias (npm ci)..." -ForegroundColor Cyan
    npm ci --no-audit --no-fund
    Write-Host "[ok] Pronto! Iniciando o preview local em http://127.0.0.1:4810 ..." -ForegroundColor Green
    Write-Host "     (Pressione Ctrl+C para encerrar)" -ForegroundColor Yellow
    npm run dev:local
    exit 0
}

if ($mode -ne "2") {
    Write-Host "[erro] Opcao invalida: $mode (use 1 ou 2)." -ForegroundColor Red
    exit 1
}

# Modo 2: Docker Desktop
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Host "[erro] Docker nao encontrado. Instale o Docker Desktop: https://www.docker.com/products/docker-desktop/" -ForegroundColor Red
    exit 1
}
try {
    docker compose version | Out-Null
    docker info | Out-Null
} catch {
    Write-Host "[erro] Docker Desktop nao esta rodando ou Docker Compose v2 indisponivel." -ForegroundColor Red
    exit 1
}
Write-Host "[ok] Docker e Docker Compose prontos." -ForegroundColor Green

$envPath = Join-Path $PSScriptRoot "deploy\.env"
if (Test-Path $envPath) {
    Write-Host "[aviso] Ja existe um arquivo deploy/.env." -ForegroundColor Yellow
    $overwrite = Read-Host "Deseja reconfigurar (o atual sera salvo em deploy/.env.bak)? [s/N]"
    if ($overwrite -match '^(s|sim)$') {
        Copy-Item $envPath "$envPath.bak" -Force
        Write-Host "[ok] Backup salvo em deploy/.env.bak" -ForegroundColor Green
    } else {
        Write-Host "[info] Mantendo deploy/.env atual e subindo o Zelador..." -ForegroundColor Cyan
        docker compose -f deploy/compose.yaml up -d --build
        Write-Host "[ok] Zelador iniciado!" -ForegroundColor Green
        exit 0
    }
}

$inputPort = Read-Host "Porta HTTPS do painel [9443]"
$httpsPort = if ([string]::IsNullOrWhiteSpace($inputPort)) { "9443" } else { $inputPort.Trim() }

$inputAppsPort = Read-Host "Porta HTTPS dos apps publicados [8443]"
$appsPort = if ([string]::IsNullOrWhiteSpace($inputAppsPort)) { "8443" } else { $inputAppsPort.Trim() }

$stacksDir = (Join-Path $PSScriptRoot "stacks")
$dataDir = (Join-Path $PSScriptRoot "data")
New-Item -ItemType Directory -Force -Path $stacksDir, $dataDir | Out-Null

# Converter caminhos Windows para formato POSIX aceito pelo Compose
$stacksPosix = $stacksDir -replace '\\', '/'
$dataPosix = $dataDir -replace '\\', '/'

$envContent = @"
# Gerado por install.ps1
CAPATAZ_HOST=127.0.0.1
CAPATAZ_BIND=127.0.0.1
CAPATAZ_HTTPS_PORT=$httpsPort
CAPATAZ_APPS_HTTPS_PORT=$appsPort

CAPATAZ_STACKS_DIR=$stacksPosix
CAPATAZ_TAILSCALE_IP=
CAPATAZ_DATA_ROOT=$dataPosix
CAPATAZ_FILE_ROOTS=Stacks=${stacksPosix}:rw,Dados=${dataPosix}:rw
CAPATAZ_PUBLIC_URL=https://127.0.0.1:$httpsPort
CAPATAZ_TIMEZONE=America/Sao_Paulo
"@

[System.IO.File]::WriteAllText($envPath, $envContent, (New-Object System.Text.UTF8Encoding $false))
Write-Host "[ok] Arquivo deploy/.env criado." -ForegroundColor Green

Write-Host "[info] Construindo e subindo os containers do Zelador..." -ForegroundColor Cyan
docker compose -f deploy/compose.yaml up -d --build

Write-Host "`n=== Proximos passos ===" -ForegroundColor Cyan
Write-Host "  * Abra no navegador: https://127.0.0.1:$httpsPort" -ForegroundColor Green
Write-Host "  * Pegue o codigo inicial de configuracao nos logs:"
Write-Host "    docker logs capataz-core-1" -ForegroundColor Cyan
Write-Host "  * Para parar: docker compose -f deploy/compose.yaml down`n"
