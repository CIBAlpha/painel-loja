# ============================================================
#  ATUALIZADOR AUTOMATICO DOS ROBOS (roda no PC da loja)
#
#  Todo dia as 4h (Agendador de Tarefas, tarefa "Atualizador Robos"):
#   1. Baixa a versao mais nova do GitHub (CIBAlpha/painel-loja, ramo main).
#   2. Compara com os arquivos dos robos em C:\pc-loja.
#   3. Se nada mudou: nao faz nada.
#   4. Se mudou: confere se os arquivos novos nao tem defeito, guarda copia
#      dos antigos em C:\pc-loja\copias, troca e reinicia o robo de mensagens.
#      Se der errado, volta a versao antiga sozinho.
#
#  NUNCA mexe em: config.env, trigon.env, robo-gestor\painel.js, dados.json, logs.
#  (so mexe nos arquivos da lista $ARQUIVOS abaixo)
#  O que ele fez fica anotado em C:\pc-loja\atualizador-log.txt
#
#  Para conferir sem trocar nada:  atualizar.ps1 -Ensaio
#  (escrito sem acentos de proposito: o PowerShell do Windows le melhor assim)
# ============================================================
param(
  [string]$Pasta = 'C:\pc-loja',
  [switch]$Ensaio,        # so mostra o que mudaria, nao troca nada
  [string]$Fonte = '',    # pasta local no lugar do GitHub (so para teste)
  [switch]$SemReiniciar,  # nao reinicia o robo de mensagens (so para teste)
  [switch]$Relancado      # uso interno: o atualizador acabou de se atualizar
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # deixa o download bem mais rapido

$ENDERECO_ZIP = 'https://codeload.github.com/CIBAlpha/painel-loja/zip/refs/heads/main'
$LOG    = Join-Path $Pasta 'atualizador-log.txt'
$COPIAS = Join-Path $Pasta 'copias'
$GUARDAR_COPIAS = 15   # quantas copias antigas manter

# Lista fechada dos arquivos que o atualizador cuida (mesmo caminho no GitHub e no PC).
# O que nao esta aqui nunca e tocado.
$ARQUIVOS = @(
  'atualizar.ps1', 'rodar-atualizar.vbs',
  'coletar.mjs', 'vigia.mjs', 'package.json',
  'agentes.mjs', 'rodar-agentes.vbs',
  'rodar-oculto.vbs', 'rodar-vigia.vbs', 'testar.bat',
  'trigon.mjs', 'trigon-lib.mjs', 'rodar-trigon.vbs',
  'relatorio-diario.mjs',
  'robo-gestor\robo-gestor.mjs', 'robo-gestor\robo.js', 'robo-gestor\config.js',
  'robo-gestor\aviso.js', 'robo-gestor\iniciar-robo.vbs', 'robo-gestor\LEIA-ME.txt'
)

$NODE = 'C:\Program Files\nodejs\node.exe'
if (-not (Test-Path $NODE)) { $NODE = 'node' }
$NPM = 'C:\Program Files\nodejs\npm.cmd'
if (-not (Test-Path $NPM)) { $NPM = 'npm' }

# ---------------- registro (log) ----------------
function Escrever-Log([string]$msg) {
  $quando = Get-Date -Format 'dd/MM/yyyy HH:mm:ss'
  $marca = ''
  if ($Ensaio) { $marca = '[ENSAIO] ' }
  $linha = "[$quando] $marca$msg"
  Write-Host $linha
  try {
    if ((Test-Path $LOG) -and ((Get-Item $LOG).Length -gt 1MB)) { Move-Item $LOG ($LOG + '.antigo') -Force }
    Add-Content -Path $LOG -Value $linha -Encoding UTF8
  } catch {}
}

# "Impressao digital" do conteudo, ignorando diferenca de fim de linha (Windows x GitHub)
function Obter-Impressao([string]$arquivo) {
  $texto = [IO.File]::ReadAllText($arquivo).Replace("`r", '')
  $sha = [Security.Cryptography.SHA256]::Create()
  return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($texto)))
}

# Roda um programa de fora sem que o aviso dele vire erro do PowerShell
function Invocar-Programa([string]$exe, [string[]]$argumentos) {
  $antes = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $saida = & $exe @argumentos 2>&1 | ForEach-Object {
      if ($_ -is [Management.Automation.ErrorRecord]) { $_.Exception.Message } else { "$_" }
    } | Out-String
  } finally { $ErrorActionPreference = $antes }
  return @{ ok = ($LASTEXITCODE -eq 0); saida = $saida.Trim() }
}

# Confere se o arquivo novo nao esta quebrado (sem rodar ele)
function Testar-Arquivo([string]$nome, [string]$caminho) {
  if ($nome -match '\.(mjs|js)$') {
    $r = Invocar-Programa $NODE @('--check', $caminho)
    if (-not $r.ok) { throw "O arquivo novo $nome esta com defeito: $($r.saida)" }
  } elseif ($nome -match '\.ps1$') {
    $erros = $null
    [void][Management.Automation.Language.Parser]::ParseFile($caminho, [ref]$null, [ref]$erros)
    if ($erros.Count -gt 0) { throw "O arquivo novo $nome esta com defeito: $($erros[0].Message)" }
  } elseif ($nome -match '\.json$') {
    try { [void](Get-Content $caminho -Raw | ConvertFrom-Json) } catch { throw "O arquivo novo $nome esta com defeito: $_" }
  }
}

function Guardar-Copia([string[]]$nomes, [string]$pastaCopia) {
  foreach ($a in $nomes) {
    $atual = Join-Path $Pasta $a
    if (Test-Path $atual) {
      $alvo = Join-Path $pastaCopia $a
      New-Item -ItemType Directory -Force -Path (Split-Path $alvo) | Out-Null
      Copy-Item $atual $alvo -Force
    }
  }
}

function Voltar-Copia([string[]]$nomes, [string]$pastaCopia) {
  foreach ($a in $nomes) {
    $guardado = Join-Path $pastaCopia $a
    $atual = Join-Path $Pasta $a
    try {
      if (Test-Path $guardado) { Copy-Item $guardado $atual -Force }
      elseif (Test-Path $atual) { Remove-Item $atual -Force }   # arquivo era novo: tira
    } catch { Escrever-Log "Nao consegui voltar $a : $_" }
  }
}

function Copiar-Novos([string[]]$nomes, [string]$origem) {
  foreach ($a in $nomes) {
    $destino = Join-Path $Pasta $a
    New-Item -ItemType Directory -Force -Path (Split-Path $destino) | Out-Null
    Copy-Item (Join-Path $origem $a) $destino -Force
  }
}

function Obter-RoboMensagens {
  return @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -like '*robo-gestor.mjs*' })
}

function Reiniciar-RoboMensagens {
  foreach ($p in (Obter-RoboMensagens)) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 3
  Start-Process 'wscript.exe' -ArgumentList ('"' + (Join-Path $Pasta 'robo-gestor\iniciar-robo.vbs') + '"')
  Start-Sleep -Seconds 60   # tempo para ele ligar e se conectar ao Gestor
  return ((Obter-RoboMensagens).Count -gt 0)
}

# ======================== principal ========================
$tmp = Join-Path $env:TEMP ('atualizador-' + (Get-Date -Format 'yyyyMMddHHmmss'))
try {
  # 1. Pega a versao nova
  if ($Fonte) {
    $novo = $Fonte
  } else {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    $arquivoZip = Join-Path $tmp 'main.zip'
    Invoke-WebRequest -UseBasicParsing -Uri $ENDERECO_ZIP -OutFile $arquivoZip -TimeoutSec 120
    Expand-Archive -Path $arquivoZip -DestinationPath $tmp -Force
    $novo = (Get-ChildItem -Path $tmp -Directory | Select-Object -First 1).FullName
  }

  # 2. Compara
  $temGestor = Test-Path (Join-Path $Pasta 'robo-gestor')
  $mudou = @()
  foreach ($a in $ARQUIVOS) {
    if ($a.StartsWith('robo-gestor\') -and -not $temGestor) { continue }
    $origem = Join-Path $novo $a
    if (-not (Test-Path $origem)) { Escrever-Log "Aviso: $a nao existe no GitHub, deixei como esta."; continue }
    $destino = Join-Path $Pasta $a
    if ((Test-Path $destino) -and ((Obter-Impressao $origem) -eq (Obter-Impressao $destino))) { continue }
    $mudou += $a
  }

  if ($mudou.Count -eq 0) { Escrever-Log 'Tudo em dia: nenhum robo mudou no GitHub.'; return }
  Escrever-Log ('Diferente do GitHub: ' + ($mudou -join ', '))

  # 3. Confere se os arquivos novos estao bons
  foreach ($a in $mudou) { Testar-Arquivo $a (Join-Path $novo $a) }
  Escrever-Log 'Arquivos novos conferidos: sem defeito.'

  if ($Ensaio) { Escrever-Log 'Nada foi trocado (so conferencia).'; return }

  $copia = Join-Path $COPIAS (Get-Date -Format 'yyyy-MM-dd_HHmmss')

  # 4. Se o proprio atualizador mudou: troca ele primeiro e roda a versao nova
  if (($mudou -contains 'atualizar.ps1') -and -not $Relancado) {
    Guardar-Copia @('atualizar.ps1') $copia
    Copiar-Novos @('atualizar.ps1') $novo
    Escrever-Log 'O atualizador tem versao nova: troquei e vou rodar a versao nova.'
    $args2 = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $Pasta 'atualizar.ps1'), '-Pasta', $Pasta, '-Relancado')
    if ($Fonte) { $args2 += @('-Fonte', $Fonte) }
    if ($SemReiniciar) { $args2 += '-SemReiniciar' }
    $r = Invocar-Programa 'powershell.exe' $args2
    if (-not $r.ok) {
      Escrever-Log 'A versao nova do atualizador falhou: voltei a antiga.'
      Voltar-Copia @('atualizar.ps1') $copia
    }
    return
  }

  # 5. Guarda copia e troca
  $mensagensAntes = $false
  if (-not $SemReiniciar) { $mensagensAntes = ((Obter-RoboMensagens).Count -gt 0) }
  Guardar-Copia $mudou $copia
  Escrever-Log "Copia dos arquivos antigos guardada em $copia"
  try {
    Copiar-Novos $mudou $novo
    if ($mudou -contains 'package.json') {
      Escrever-Log 'package.json mudou: instalando as pecas do robo (npm install)...'
      Push-Location $Pasta
      try { $r = Invocar-Programa $NPM @('install', '--no-audit', '--no-fund') } finally { Pop-Location }
      if (-not $r.ok) { throw "npm install falhou: $($r.saida)" }
    }
  } catch {
    Voltar-Copia $mudou $copia
    throw "Nao consegui trocar os arquivos, voltei a versao antiga. Motivo: $_"
  }
  Escrever-Log ('Trocado: ' + ($mudou -join ', '))

  # 6. Reinicia o robo de mensagens se algum arquivo dele mudou
  $mudouGestor = @($mudou | Where-Object { $_.StartsWith('robo-gestor\') })
  if ($mudouGestor.Count -gt 0 -and -not $SemReiniciar) {
    Escrever-Log 'Reiniciando o robo de mensagens com a versao nova...'
    if (Reiniciar-RoboMensagens) {
      Escrever-Log 'Robo de mensagens ligado com a versao nova.'
    } elseif ($mensagensAntes) {
      Escrever-Log 'O robo de mensagens NAO ligou com a versao nova: voltando a versao antiga.'
      Voltar-Copia $mudou $copia
      if (Reiniciar-RoboMensagens) { Escrever-Log 'Robo de mensagens ligado de novo com a versao antiga.' }
      else { Escrever-Log 'ATENCAO: o robo de mensagens nao ligou nem com a versao antiga.' }
      exit 1
    } else {
      Escrever-Log 'Aviso: o robo de mensagens ja estava desligado antes e continua desligado.'
    }
  }
  # (o robo do Gcom e o vigia leem os arquivos novos sozinhos na proxima rodada)

  # 7. Apaga copias muito antigas
  if (Test-Path $COPIAS) {
    Get-ChildItem $COPIAS -Directory | Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}_' } |
      Sort-Object Name -Descending | Select-Object -Skip $GUARDAR_COPIAS |
      ForEach-Object { Remove-Item $_.FullName -Recurse -Force }
  }

  Escrever-Log 'Atualizacao concluida.'
} catch {
  Escrever-Log "ERRO: $_"
  exit 1
} finally {
  if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}
