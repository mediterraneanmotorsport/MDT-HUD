@echo off
rem MDT-HUD - medicion de rendimiento. Pide administrador (PresentMon lo necesita para leer los FPS de LMU).
net session >nul 2>&1
if %errorlevel% neq 0 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0medir-rendimiento.ps1" %*
echo.
pause
