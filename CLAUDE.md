# Sistema da loja China in Box – Alphaville

Este arquivo é o "manual" para o Claude entender o projeto. Leia antes de mexer em qualquer coisa.

## Quem é o dono e como falar com ele

- Dono da unidade China in Box – Alphaville (Barueri-SP), que vende pelo iFood e tem salão.
- É **leigo em tecnologia**: explique tudo em português, do jeito mais simples possível, passo a passo, sem termos técnicos (ou explicando cada um).
- Prefere que o Claude faça as configurações por ele.
- Mudanças grandes: mostre o plano em poucas linhas e espere ele aprovar antes de mudar o código. Vá uma parte de cada vez.

## O que tem neste projeto

| Parte | Onde fica | O que faz |
|---|---|---|
| **Painel da Loja** | `index.html`, `sw.js`, `manifest.webmanifest`, `icones/` | Site com login, guias e permissões (o dono é admin e libera cada guia). Guias: faturamento/pedidos, Sala iFood, Mercado, Etiqueta, OS, Manutenção, Escritório. Manutenção = chamados de conserto/compra com fotos e conversa, preventiva (aviso 7 dias antes) e prestadores; guias `manutencao` (abre/conversa) e `manutencao_gerir` (decide, vê valores e Pix); tabelas `manut_*` e cofre de fotos `manutencao` em `acessos.sql` (seção 12). Despesas = o que sai direto da loja com foto da nota; guia `despesas`; tabela `despesas`, cofre `despesas`, seção 13 do `acessos.sql`; compra finalizada no Mercado com valor e forma vira despesa sozinha. A foto é lida pela IA Gemini (faixa grátis) na função `supabase/functions/ler-nota` (segredo `GEMINI_API_KEY` no Supabase, nunca no GitHub); o total é decidido por regra em `total.ts`. Prêmio de meta semanal = aba "Prêmio" da OS (seção 14 do `acessos.sql`): semana de segunda a domingo pelas vendas do Gcom (`vendas_dia`), metas em `premio_metas` (dez/2026: R$ 50/55/60 mil → prêmio R$ 50/75/100 por pessoa), o banco confere ao lançar e ao pagar e bloqueia dois prêmios da mesma pessoa na mesma semana; quem não tem a guia Vendas não vê o faturado. Loja fechada no iFood + sino 🔔 (seção 15 do `acessos.sql`): o robô de mensagens só escuta a resposta `status/delivery` que o Gestor já recebe (nenhuma consulta nova ao iFood) e chama `ifood_loja_situacao`; fechada dentro do horário por 10 min cria aviso em `avisos` (e histórico em `ifood_fechamentos`), reabriu cria aviso "reaberta"; o sino no topo mostra os avisos de quem tem a guia iFood e também "robô/Gestor parado" (calculado na tela, 11h–23h); quadro "Lojas no iFood" na Sala iFood (admin dá nome a cada loja). Avaliações dos clientes (seção 19 do `acessos.sql`): o robô de mensagens, de 2 em 2 horas (8h–24h), lê as avaliações dos últimos 7 dias das lojas usando o Bearer que o Gestor já manda ao `merchant-api` (só na memória, nunca gravado; caminho não oficial, pode quebrar) e grava por `ifood_avaliacoes_gravar` (só primeiro nome do cliente); nota 1–2 nova avisa no sino; quadro "Avaliações dos clientes" na Sala iFood. Responder (seção 20): botão Responder → sugestões da IA pela função `supabase/functions/sugerir-resposta` (Gemini grátis; vai só nota, comentário e marcações, nunca o nome do cliente) → `ifood_avaliacao_responder` põe na fila (10–300 letras, proibido pedir contato, regra `ifood_resposta_problema`) → o robô (`enviarRespostas`, a cada 45 s) relê a avaliação, publica em `/reviews/{id}/answers` e confirma por `ifood_resposta_resultado`. Pedidos em preparo (seção 21): o robô de mensagens conta, por loja, os pedidos da coluna "Em preparo" do Gestor (situação CONFIRMED, só leitura da memória) e manda por `ifood_preparo_gravar` quando muda ou a cada 1 min; quadro "Pedidos em preparo agora" no topo da Sala iFood (mais antigo, pico do dia por `ifood_preparo_hist`, alerta vermelho a partir de N, guardado no aparelho). Equipe = guia `equipe` (seção 16 do `acessos.sql`): cadastro dos funcionários (`equipe`, CPF conferido no banco), pasta de documentos (`equipe_docs` + cofre privado `equipe`), salário à parte em `equipe_salario` (só admin); alertas de documento faltando, experiência vencendo em 15 dias e aniversariantes da semana são calculados na tela. Escala = guia `escala` (seção 17 do `acessos.sql`): grade do mês (dia × pessoa) com tipos trabalho/outro horário/extra/folga/férias/atestado/ausência/falta e coluna de freelancers (até 8 vagas por dia); horário padrão de cada pessoa no cadastro da Equipe (`escala_tipo`, `hora_entrada`, `hora_saida`); tudo grava pela função `escala_gravar`, e quem não é admin, ao marcar extra, férias ou freelancer, gera pedido em `escala_pedidos` (aviso no sino do admin; vale o que estava até aprovar em `escala_decidir`); contagem mínima de pessoas no almoço e na janta (`escala_config`), feriados calculados na tela e textos prontos para o WhatsApp (semana e mês). Atestados = guia `atestados` (seção 18 do `acessos.sql`): foto/PDF no cofre privado `atestados`, tabela `atestados` (dias 0–60; 0 = só algumas horas), médico e CID à parte em `atestados_saude` (só admin e quem tem a guia Equipe); grava só pela função `atestado_salvar`, que marca os dias como Atestado na escala na hora e avisa no sino quem tem a guia Equipe; lista de faltas sem atestado por `faltas_sem_atestado`; excluir só admin (`atestado_apagar`). Documentos pessoais NÃO vão para a IA grátis (o Google pode usar o conteúdo da faixa grátis). No ar em https://cibalpha.github.io/painel-loja |
| **Escritório** (pixel art) | `escritorio.js` (usado pelo `index.html`) | Guia "Escritório": escritório visto de cima, cada função é uma sala (SALA IFOOD, SALA ETIQUETA, SALA MERCADO…), bonecos se mexem conforme o movimento real da loja. Estilo inspirado no projeto mini-pixel-office. |
| **Etiqueta Fácil** | `etiquetas/` (`index.html`, `banco.sql`) | Tela de etiquetas de validade. Impressora Brother QL-800 "(Copiar 1)", rolo 62 mm contínuo preto/vermelho. Lista de produtos vem da planilha mensal da etiquetadora. |
| **Robô do Gcom** | `coletar.mjs`, `vigia.mjs`, `rodar-oculto.vbs`, `rodar-vigia.vbs`, `instalar*.bat`, `config.env.exemplo`, `schema.sql`, `acessos.sql` | Entra no Gcom (sistema de gestão) com usuário só de consulta, puxa as vendas e grava no Supabase. Roda no PC da loja a cada 15 min, escondido, pausando das 2h às 10h. O `vigia.mjs` atende o botão "Atualizar agora" do Painel. |
| **Robô de mensagens do iFood** | `robo-gestor/` | Manda mensagens no chat do iFood quando o pedido está quase pronto, sai "Em rota" e quando é "Finalizado" (pedindo avaliação). Vale para todas as lojas do Gestor (China in Box e Gokei Sushi Alphaville). Roda dentro do programa **Gestor de Pedidos** do Windows (porta de controle 9222). Liga/desliga e modo teste/real pela guia Sala iFood do Painel. Detalhes em `robo-gestor/LEIA-ME.txt`. |
| **Atualizador dos robôs** | `atualizar.ps1`, `rodar-atualizar.vbs`, `instalar-atualizador.bat` | Todo dia às 4h o PC da loja baixa o `main` do GitHub, compara os arquivos dos robôs (lista fechada `$ARQUIVOS` dentro do `atualizar.ps1`), confere se os novos não têm defeito, guarda cópia dos antigos em `C:\pc-loja\copias`, troca e reinicia o robô de mensagens. Se der errado, volta a versão antiga. Registro em `C:\pc-loja\atualizador-log.txt`. Conferir sem trocar: `atualizar.ps1 -Ensaio`. |

## Onde cada coisa roda

- **Site (Painel, Escritório, Etiquetas):** GitHub Pages, publicado a partir do ramo `main` deste repositório. Mudou no `main` → em 1–2 minutos o site atualiza.
- **Banco de dados:** Supabase, projeto CIBAlpha (`https://vncwdtbpiwfnzdjpjnjb.supabase.co`).
- **Robôs:** no PC Windows da loja (nome `desktop-lacf4od`, acesso remoto pela Área de Trabalho Remota do Google como "PC Loja Alphaville").
  - Robô do Gcom: pasta `C:\pc-loja` (Agendador de Tarefas).
  - Robô de mensagens: pasta `C:\pc-loja\robo-gestor` (tarefa "Robo Mensagens Gestor", confere a cada 5 min). A antiga extensão do Chrome está desligada em `C:\pc-loja\robo-ifood` (cópia de segurança em `backup-v2.0.2`).
  - O GitHub Actions (`.github/workflows/coletar.yml`) **não funciona** para o Gcom: o Gcom bloqueia IP dos EUA. Por isso o robô roda no PC da loja.
- **Atualização dos robôs:** depois que o `instalar-atualizador.bat` foi rodado uma vez no PC da loja, o que entra no `main` chega sozinho ao PC na madrugada seguinte (tarefa "Atualizador Robos", 4h). Cuidados:
  - Arquivo novo de robô precisa entrar na lista `$ARQUIVOS` do `atualizar.ps1`, senão não é copiado.
  - Os textos das mensagens (`robo-gestor/config.js`) valem os do GitHub: mudança feita direto no PC é trocada (fica cópia em `C:\pc-loja\copias`).
  - Para valer na hora, sem esperar a madrugada: rodar `C:\pc-loja\rodar-atualizar.vbs` no PC da loja.
  - Se o atualizador ainda não foi instalado, copie os arquivos à mão como antes.

## Segredos (muito importante: este repositório é PÚBLICO)

Nunca coloque senha ou chave secreta em arquivo do GitHub.

- `config.env` (senha do Gcom e chave de serviço do Supabase) só existe no PC da loja. Modelo: `config.env.exemplo`.
- `robo-gestor/painel.js` (chave do robô de mensagens) só existe no PC da loja. Modelo: `robo-gestor/painel.exemplo.js`.
- A chave `sb_publishable_...` é pública por natureza (pode ficar no site).
- Esses arquivos já estão no `.gitignore`. Antes de cada envio, confira que nenhuma chave secreta entrou.

## Como trabalhar

1. Explique o que vai fazer em linguagem simples e peça aprovação se for mudança grande.
2. Trabalhe num ramo novo e abra um pull request; junte no `main` quando o dono aprovar (é isso que publica o site).
3. Teste o robô de mensagens sempre em **modo teste** primeiro (digita mas não envia).
4. No fim, diga ao dono em 1–2 frases o que mudou e se ele precisa fazer algo no PC da loja.
5. **O GitHub precisa estar sempre atualizado (pedido do dono).** Mudou qualquer coisa no PC da loja (robôs, Painel, etiquetas)? Mande para o GitHub logo em seguida, sem esperar ele pedir: ramo novo, pull request e juntar no `main` (já autorizado). Motivo: o atualizador das 4h troca os robôs do PC pela versão do GitHub, então mudança que fica só no PC some na madrugada. Para achar mudança do PC que ainda não foi: `powershell -File C:\pc-loja\atualizar.ps1 -Ensaio`.
   - O Claude do app e o JARVIS (Telegram, manual em `C:\pc-loja\CLAUDE.md`, que fica só no PC) rodam no próprio PC da loja; a cópia do projeto lá fica em `C:\Users\USER\Documents\CIB ALPHA\painel-loja`.
