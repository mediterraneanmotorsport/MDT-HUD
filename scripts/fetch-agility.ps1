# Downloads DirectX 12 Agility SDK + DXC from nuget.org and lays them out for build.rs:
#   src-tauri/vendor/agility/  headers, D3D12Core.dll, d3d12SDKLayers.dll, licenses
#   src-tauri/vendor/dxc/      dxc.exe, dxcompiler.dll, dxil.dll, headers, licenses
#   src-tauri/D3D12/           D3D12Core.dll shipped by the installer next to MDT-HUD.exe
# Usage (from the repo root):  powershell -ExecutionPolicy Bypass -File scripts\fetch-agility.ps1
param(
    [string]$AgilityVersion = "1.621.0",
    [string]$DxcVersion = "1.10.2611.19"
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$root = Split-Path -Parent $PSScriptRoot
$tauri = Join-Path $root "src-tauri"
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("mdt-agility-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force $tmp | Out-Null

function Get-NugetPackage([string]$id, [string]$version) {
    $lid = $id.ToLowerInvariant()
    $url = "https://api.nuget.org/v3-flatcontainer/$lid/$version/$lid.$version.nupkg"
    $zip = Join-Path $tmp "$lid.zip"
    $dir = Join-Path $tmp $lid
    Write-Host "Descargando $id $version"
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip
    Expand-Archive -Force -Path $zip -DestinationPath $dir
    $nuspec = Get-ChildItem $dir -Filter *.nuspec | Select-Object -First 1
    if (-not (Select-String -Path $nuspec.FullName -SimpleMatch "<version>$version</version>" -Quiet)) {
        throw "El paquete $id descargado no es la version $version"
    }
    return $dir
}

function Copy-Clean([string]$src, [string]$dst) {
    if (Test-Path $dst) { Remove-Item -Recurse -Force $dst }
    New-Item -ItemType Directory -Force (Split-Path -Parent $dst) | Out-Null
    Copy-Item -Recurse -Force $src $dst
}

try {
    $ag = Get-NugetPackage "Microsoft.Direct3D.D3D12" $AgilityVersion
    $dx = Get-NugetPackage "Microsoft.Direct3D.DXC" $DxcVersion

    $agOut = Join-Path $tauri "vendor\agility"
    Copy-Clean (Join-Path $ag "build\native\include") (Join-Path $agOut "include")
    New-Item -ItemType Directory -Force (Join-Path $agOut "bin\x64") | Out-Null
    foreach ($f in @("D3D12Core.dll", "d3d12SDKLayers.dll")) {
        Copy-Item -Force (Join-Path $ag "build\native\bin\x64\$f") (Join-Path $agOut "bin\x64\$f")
    }
    foreach ($f in @("LICENSE.txt", "LICENSE-CODE.txt", "distributable files.txt")) {
        Copy-Item -Force (Join-Path $ag $f) (Join-Path $agOut $f)
    }
    Set-Content -Encoding ascii (Join-Path $agOut "VERSION") $AgilityVersion

    $dxOut = Join-Path $tauri "vendor\dxc"
    Copy-Clean (Join-Path $dx "build\native\include") (Join-Path $dxOut "include")
    New-Item -ItemType Directory -Force (Join-Path $dxOut "bin\x64") | Out-Null
    foreach ($f in @("dxc.exe", "dxcompiler.dll", "dxil.dll")) {
        Copy-Item -Force (Join-Path $dx "build\native\bin\x64\$f") (Join-Path $dxOut "bin\x64\$f")
    }
    foreach ($f in @("LICENSE-MS.txt", "LICENSE-LLVM.txt")) {
        Copy-Item -Force (Join-Path $dx $f) (Join-Path $dxOut $f)
    }
    Set-Content -Encoding ascii (Join-Path $dxOut "VERSION") $DxcVersion

    # Redistributable runtime for the installer (only D3D12Core.dll; SDK layers are dev-only).
    $ship = Join-Path $tauri "D3D12"
    New-Item -ItemType Directory -Force $ship | Out-Null
    Copy-Item -Force (Join-Path $agOut "bin\x64\D3D12Core.dll") (Join-Path $ship "D3D12Core.dll")

    Write-Host "Listo: Agility SDK $AgilityVersion y DXC $DxcVersion en src-tauri\vendor"
}
finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
