# AccountFarm - instalador automatico (Windows)
# Uso:  powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
# Opcoes: -NoLaunch (nao abre o app no final)
# Funciona no Windows PowerShell 5.1 e no PowerShell 7+.

param([switch]$NoLaunch)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # deixa o download bem mais rapido
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Write-Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Write-Ok($msg)   { Write-Host "    OK: $msg" -ForegroundColor Green }

function Update-SessionPath {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
              [Environment]::GetEnvironmentVariable('Path', 'User')
}

function Get-NodeMajor {
  try { $v = (& node --version) 2>$null } catch { return 0 }
  if ($v -match '^v(\d+)') { return [int]$Matches[1] }
  return 0
}

# ---------------------------------------------------------------- 1. Node.js
Write-Step 'Verificando Node.js (precisa da versao 20 ou mais nova)'
if ((Get-NodeMajor) -lt 20) {
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    Write-Host '    Node.js nao encontrado. Instalando via winget...'
    winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements --silent
    Update-SessionPath
  }
  if ((Get-NodeMajor) -lt 20) {
    throw 'Node.js 20+ nao encontrado. Instale em https://nodejs.org (versao LTS), feche e abra o terminal e rode este script de novo.'
  }
}
Write-Ok ("Node.js " + (& node --version))

# ---------------------------------------------------------------- 2. Dependencias
Write-Step 'Instalando dependencias (npm ci) - pode levar alguns minutos'
& npm.cmd ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'Falha no npm ci.' }
# Versoes novas do npm podem pular scripts de instalacao: garante o binario do Electron.
if (-not (Test-Path (Join-Path $Root 'node_modules\electron\dist\electron.exe'))) {
  Write-Host '    baixando binario do Electron...'
  & node (Join-Path $Root 'node_modules\electron\install.js')
  if (-not (Test-Path (Join-Path $Root 'node_modules\electron\dist\electron.exe'))) { throw 'Electron nao foi instalado.' }
}
Write-Ok 'dependencias instaladas'

# ---------------------------------------------------------------- 3. Ferramentas do celular
$ToolsDir  = Join-Path $Root 'resources\tools'
$AdbDir    = Join-Path $ToolsDir 'adb'
$ScrcpyDir = Join-Path $ToolsDir 'scrcpy'
$Tmp       = Join-Path ([IO.Path]::GetTempPath()) ('accountfarm-setup-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $Tmp | Out-Null

function Expand-Download($url, $name) {
  $zip = Join-Path $Tmp "$name.zip"
  $out = Join-Path $Tmp $name
  Write-Host "    baixando $url"
  Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -Headers @{ 'User-Agent' = 'accountfarm-setup' }
  Expand-Archive -Path $zip -DestinationPath $out -Force
  return $out
}

try {
  Write-Step 'Preparando ADB (oficial Google - Android platform-tools)'
  if (Test-Path (Join-Path $AdbDir 'adb.exe')) {
    Write-Ok 'ja existe, pulando'
  } else {
    $src = Expand-Download 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' 'platform-tools'
    $src = Join-Path $src 'platform-tools'
    New-Item -ItemType Directory -Force -Path $AdbDir | Out-Null
    foreach ($f in 'adb.exe', 'AdbWinApi.dll', 'AdbWinUsbApi.dll', 'libwinpthread-1.dll', 'NOTICE.txt') {
      $p = Join-Path $src $f
      if (Test-Path $p) { Copy-Item $p $AdbDir -Force }
    }
    if (-not (Test-Path (Join-Path $AdbDir 'adb.exe'))) { throw 'adb.exe nao foi encontrado no pacote baixado.' }
    Write-Ok "ADB em $AdbDir"
  }

  Write-Step 'Preparando scrcpy (oficial GitHub - Genymobile/scrcpy)'
  if (Test-Path (Join-Path $ScrcpyDir 'scrcpy.exe')) {
    Write-Ok 'ja existe, pulando'
  } else {
    $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/Genymobile/scrcpy/releases/latest' -Headers @{ 'User-Agent' = 'accountfarm-setup' }
    $asset = $rel.assets | Where-Object { $_.name -match '^scrcpy-win64-.*\.zip$' } | Select-Object -First 1
    if (-not $asset) { throw 'Nao achei o pacote win64 do scrcpy na ultima release.' }
    $src = Expand-Download $asset.browser_download_url 'scrcpy'
    $exe = Get-ChildItem $src -Recurse -Filter 'scrcpy.exe' | Select-Object -First 1
    if (-not $exe) { throw 'scrcpy.exe nao foi encontrado no pacote baixado.' }
    New-Item -ItemType Directory -Force -Path $ScrcpyDir | Out-Null
    Get-ChildItem $exe.DirectoryName -File | Where-Object {
      $_.Name -eq 'scrcpy.exe' -or $_.Name -eq 'scrcpy-server' -or $_.Extension -in '.dll', '.png'
    } | Copy-Item -Destination $ScrcpyDir -Force
    Write-Ok "scrcpy $($rel.tag_name) em $ScrcpyDir"
  }
} finally {
  Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
}

# ---------------------------------------------------------------- 4. Build
Write-Step 'Compilando o app'
& npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Falha no build.' }
Write-Ok 'build concluido'

# ---------------------------------------------------------------- 5. Abrir
Write-Host "`nInstalacao concluida." -ForegroundColor Green
Write-Host 'Para abrir depois: de dois cliques em ABRIR-ACCOUNTFARM.bat (ou rode "npm start").'
Write-Host 'Primeiro uso: abra Configuracoes no app e informe SEU login do Portal Pequi.'

if (-not $NoLaunch) {
  Write-Step 'Abrindo AccountFarm'
  Start-Process -FilePath (Join-Path $Root 'node_modules\.bin\electron.cmd') -ArgumentList '.' -WorkingDirectory $Root -WindowStyle Hidden
}
