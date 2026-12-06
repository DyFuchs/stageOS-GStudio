@echo off
chcp 65001 >nul
title STAGE//OS - Instalacao Rapida
cd /d "%~dp0"

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERRO] Node.js nao encontrado. Baixe em https://nodejs.org e execute novamente.
  pause
  exit /b 1
)

if not exist "node_modules\electron\dist\electron.exe" (
  echo [1/3] Instalando dependencias...
  call npm install --no-audit --no-fund
  echo [2/3] Baixando motor Electron...
  node node_modules\electron\install.js
)

echo [3/3] Criando atalho na Area de Trabalho...
powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut([Environment]::GetFolderPath('Desktop') + '\STAGE OS.lnk'); $s.TargetPath = '%~dp0ABRIR_STAGEOS.vbs'; $s.WorkingDirectory = '%~dp0'; $s.Save()"

echo Iniciando STAGE//OS...
start "" "%~dp0ABRIR_STAGEOS.vbs"
