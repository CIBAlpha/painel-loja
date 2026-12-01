@echo off
chcp 65001 >nul
title Instalar o botao Atualizar agora
set "DEST=C:\pc-loja"
set "RAW=https://raw.githubusercontent.com/CIBAlpha/painel-loja/main"

if not exist "%DEST%\config.env" (
  echo Nao achei o robo do Painel em C:\pc-loja. Este arquivo precisa rodar no PC da loja.
  pause & exit /b 1
)

echo [1/2] Baixando o vigia do botao...
curl -fsSL -o "%DEST%\vigia.mjs" "%RAW%/vigia.mjs" || (echo ERRO ao baixar. Confira a internet. & pause & exit /b 1)
curl -fsSL -o "%DEST%\rodar-vigia.vbs" "%RAW%/rodar-vigia.vbs" || (echo ERRO ao baixar. Confira a internet. & pause & exit /b 1)

echo [2/2] Agendando o vigia: a cada 1 minuto, sem abrir janela...
schtasks /create /f /tn "Vigia Painel Loja" /sc minute /mo 1 /tr "wscript.exe \"C:\pc-loja\rodar-vigia.vbs\"" || (echo ERRO ao agendar. & pause & exit /b 1)

echo.
echo ===== PRONTO! =====
echo O botao "Atualizar agora" do Painel ja funciona.
echo A rotina de 15 em 15 minutos continua igual.
pause
