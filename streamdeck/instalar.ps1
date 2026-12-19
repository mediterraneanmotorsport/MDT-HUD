# Instala (o actualiza) el plugin MDT HUD en Stream Deck: copia la carpeta del plugin a la de
# plugins de Stream Deck y reinicia Stream Deck para que lo cargue.
# Uso: clic derecho → «Ejecutar con PowerShell», o: powershell -ExecutionPolicy Bypass -File streamdeck\instalar.ps1

$ErrorActionPreference = "Stop"
$origen = Join-Path $PSScriptRoot "com.mdt.hud.sdPlugin"
$plugins = Join-Path $env:APPDATA "Elgato\StreamDeck\Plugins"
$destino = Join-Path $plugins "com.mdt.hud.sdPlugin"
$exe = Join-Path $env:ProgramFiles "Elgato\StreamDeck\StreamDeck.exe"

if (-not (Test-Path $plugins)) {
    Write-Host "No encuentro Stream Deck instalado ($plugins)." -ForegroundColor Red
    exit 1
}

Write-Host "Cerrando Stream Deck..."
Get-Process StreamDeck -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2

if (Test-Path $destino) { Remove-Item $destino -Recurse -Force }
Copy-Item $origen $destino -Recurse
Write-Host "Plugin copiado en $destino"

if (Test-Path $exe) {
    Start-Process $exe
    Write-Host "Stream Deck abierto de nuevo. Busca la categoría «MDT HUD» en la lista de acciones." -ForegroundColor Green
} else {
    Write-Host "Abre Stream Deck a mano: no lo encuentro en $exe" -ForegroundColor Yellow
}
