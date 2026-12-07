# Training environment for the own upscaler (Windows, AMD RX 9000 / gfx1201, ROCm PyTorch).
# Verified 2026-12-04: torch 2.12.0+rocm7.14.1 trains on an RX 9070 XT (fp32 + fp16 autocast).
# Usage (repo root):  powershell -ExecutionPolicy Bypass -File training\setup.ps1
$ErrorActionPreference = "Stop"
$py = "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe"
if (-not (Test-Path $py)) {
    winget install --id Python.Python.3.12 --scope user --accept-package-agreements --accept-source-agreements --silent
}
$venv = Join-Path $PSScriptRoot ".venv"
if (-not (Test-Path $venv)) { & $py -m venv $venv }
$vpy = Join-Path $venv "Scripts\python.exe"
& $vpy -m pip install --upgrade pip
# ROCm PyTorch comes from AMD's index; everything else from PyPI. Versions pinned in requirements.txt.
& $vpy -m pip install --index-url https://repo.amd.com/rocm/whl-multi-arch/ --extra-index-url https://pypi.org/simple -r (Join-Path $PSScriptRoot "requirements.txt")
& $vpy -c "import torch; print(torch.__version__, torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else '-')"
