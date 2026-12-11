@echo off
rem Abre o AccountFarm a partir da pasta onde este arquivo esta (sem caminho fixo).
cd /d "%~dp0"
if exist "dist-out\win-unpacked\AccountFarm.exe" (
  start "" "dist-out\win-unpacked\AccountFarm.exe"
  exit /b
)
if exist "node_modules\.bin\electron.cmd" (
  start "" /min cmd /c "node_modules\.bin\electron.cmd ."
  exit /b
)
echo AccountFarm ainda nao foi instalado nesta pasta.
echo Rode: powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
pause
