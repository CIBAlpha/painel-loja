@echo off
chcp 65001 >nul
title Passando o robo de mensagens para o programa Gestor de Pedidos
cd /d C:\pc-loja\robo-gestor

echo [1/4] Desligando a extensao antiga do Chrome (guardando copia)...
if not exist "C:\pc-loja\robo-ifood\backup-v2.0.2" mkdir "C:\pc-loja\robo-ifood\backup-v2.0.2"
copy /y "C:\pc-loja\robo-ifood\*.js" "C:\pc-loja\robo-ifood\backup-v2.0.2\" >nul
copy /y "C:\pc-loja\robo-ifood\manifest.json" "C:\pc-loja\robo-ifood\backup-v2.0.2\" >nul
copy /y "desligar-extensao\background.js" "C:\pc-loja\robo-ifood\background.js" >nul
copy /y "desligar-extensao\manifest.json" "C:\pc-loja\robo-ifood\manifest.json" >nul

echo [2/4] Agendando o robo novo (a cada 5 min confere se esta rodando)...
schtasks /create /f /tn "Robo Mensagens Gestor" /sc minute /mo 5 /tr "wscript.exe \"C:\pc-loja\robo-gestor\iniciar-robo.vbs\"" > agendamento.txt 2>&1
type agendamento.txt

echo [3/4] Reabrindo o Gestor de Pedidos do jeito que o robo precisa...
taskkill /f /im "Gestor de Pedidos.exe" >nul 2>&1
timeout /t 3 /nobreak >nul
start "" "C:\Program Files (x86)\Gestor de Pedidos\Gestor de Pedidos.exe" --remote-debugging-port=9222

echo [4/4] Ligando o robo...
timeout /t 5 /nobreak >nul
wscript.exe "C:\pc-loja\robo-gestor\iniciar-robo.vbs"

echo.
echo ===== PRONTO! =====
echo Quando o Gestor abrir na tela de Pedidos, a caixinha do robo aparece no canto de baixo.
echo Pode fechar esta janela e tambem a aba do Gestor no Chrome.
timeout /t 20
