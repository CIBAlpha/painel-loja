@echo off
chcp 65001 >nul
title Instalar o atualizador automatico dos robos
set "DEST=C:\pc-loja"
set "RAW=https://raw.githubusercontent.com/CIBAlpha/painel-loja/main"

if not exist "%DEST%\config.env" (
  echo Nao achei os robos em C:\pc-loja. Este arquivo precisa rodar no PC da loja.
  pause & exit /b 1
)

echo [1/4] Baixando o atualizador...
curl -fsSL -o "%DEST%\atualizar.ps1" "%RAW%/atualizar.ps1" || (echo ERRO ao baixar. Confira a internet. & pause & exit /b 1)
curl -fsSL -o "%DEST%\rodar-atualizar.vbs" "%RAW%/rodar-atualizar.vbs" || (echo ERRO ao baixar. Confira a internet. & pause & exit /b 1)

echo [2/4] Guardando uma copia de seguranca dos robos como estao hoje...
if not exist "%DEST%\copias\antes-do-atualizador" robocopy "%DEST%" "%DEST%\copias\antes-do-atualizador" /e /xd node_modules copias /njh /njs /nfl /ndl >nul
echo     Copia em %DEST%\copias\antes-do-atualizador

echo [3/4] Agendando: todo dia as 4h da manha, sem abrir janela...
schtasks /create /f /tn "Atualizador Robos" /sc daily /st 04:00 /tr "wscript.exe \"C:\pc-loja\rodar-atualizar.vbs\"" || (echo ERRO ao agendar. & pause & exit /b 1)

echo [4/4] Conferindo o que vai mudar na primeira atualizacao (agora NAO troca nada)...
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%DEST%\atualizar.ps1" -Ensaio
echo.
echo ===== PRONTO! =====
echo Todo dia as 4h o PC confere o GitHub e atualiza os robos sozinho.
echo O que ele fez fica anotado em C:\pc-loja\atualizador-log.txt
pause
