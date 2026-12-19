@echo off
rem Abre MDT-HUD con el medidor de tiempos del FX y la captura DXGI Desktop Duplication en lugar de WGC.
rem Cierra MDT-HUD antes (bandeja incluida): si ya esta abierto, se usa el abierto con la captura normal.
set MDT_FX_TIMING=1
set MDT_FX_CAPTURE=dxgi
start "" "%LOCALAPPDATA%\MDT-HUD\lm-overlay.exe"
