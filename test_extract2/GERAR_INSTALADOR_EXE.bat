@echo off
chcp 65001 >nul
title STAGE//OS - Gerar Instalador .EXE
cd /d "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" (
  call npm install --no-audit --no-fund
  node node_modules\electron\install.js
)
echo Gerando instalador .EXE e versao portatil em dist\ ...
call npm run build:win
echo.
echo Concluido! Os arquivos .exe estao na pasta dist\
explorer dist
pause
