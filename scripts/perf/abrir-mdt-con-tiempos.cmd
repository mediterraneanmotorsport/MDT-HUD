@echo off
rem Abre MDT-HUD con el medidor de tiempos del FX (MDT_FX_TIMING=1).
rem Cierra MDT-HUD antes (bandeja incluida): si ya esta abierto, se usa el abierto sin medidor.
set MDT_FX_TIMING=1
start "" "%LOCALAPPDATA%\MDT-HUD\lm-overlay.exe"
