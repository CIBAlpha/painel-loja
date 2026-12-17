// ============================================================
//  AGENTES DA LOJA — avisos no grupo "Agentes" do WhatsApp
//
//  node agentes.mjs              -> roda as checagens (Agendador, tarefa "Agentes Loja", a cada 10 min).
//                                   Cada problema vira um aviso na tabela "avisos" do Supabase
//                                   (vai para o sino do Painel e o celular na hora).
//  node agentes.mjs --fila       -> junta os avisos que ainda não foram para o WhatsApp e salva o
//                                   texto em agentes-fila.txt. Se não tiver nada, escreve NADA.
//  node agentes.mjs --enviados   -> anota que os avisos da fila foram enviados no WhatsApp.
//  node agentes.mjs --falhou "motivo"  -> anota que o carteiro não conseguiu mandar (aviso no sino).
//  node agentes.mjs --teste      -> cria um aviso de teste.
//
//  O "carteiro" (tarefa agendada do app Claude, a cada 30 min) roda --fila, cola o texto no
//  grupo "Agentes" do WhatsApp Web e depois roda --enviados.
//
//  Também lê os avisos que os outros robôs já criam (chamados, loja fechada, Gestor fechado,
//  TrigON, relatório das 7h) e manda tudo junto, separado por agente.
//  Lembrança local (para não repetir aviso): agentes-estado.json (fica só no PC).
// ============================================================
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const PASTA = path.dirname(fileURLToPath(import.meta.url));
const ARQ_ESTADO = path.join(PASTA, 'agentes-estado.json');
const ARQ_FILA = path.join(PASTA, 'agentes-fila.txt');
const ARQ_FILA_IDS = path.join(PASTA, 'agentes-fila.json');
const ARQ_LOG = path.join(PASTA, 'agentes-log.txt');
const CIB = '9523911c-6841-469f-9253-a732789b6125'; // China in Box no iFood
const META_MENSAL = 200000;                         // mesma meta do Painel

// ---------- quem é quem (cada tipo de aviso pertence a um agente) ----------
const AGENTES = [
  { nome: '🛵 *Agente iFood*', tipos: ['ifood_chamado', 'ifood_fechada', 'ifood_reaberta', 'preparo_alto', 'avaliacao', 'relatorio', 'ifood_super', 'ifood_atrasos'] },
  { nome: '💬 *Agente Gestor (mensagens)*', tipos: ['robo_parado', 'robo_voltou', 'msgs_falha', 'msgs_ok', 'msgs_paradas', 'robo_modo'] },
  { nome: '📊 *Agente Vendas (Gcom)*', tipos: ['gcom_parado', 'gcom_voltou', 'vendas_ritmo', 'trigon'] },
  { nome: '🖥️ *Agente PC da Loja*', tipos: ['pc_reiniciou', 'pc_disco', 'pc_internet', 'pc_atualizador', 'carteiro_falha'] },
  { nome: '🏷️ *Agente Etiquetas*', tipos: ['etq_manha', 'etq_lista'] },
  { nome: '📅 *Agente Semanal*', tipos: ['semanal'] },
];
// Tipos que NÃO vão para o WhatsApp (continuam só no sino do Painel). Ex.: ['ifood_chamado']
const FORA_DO_WHATSAPP = [];

// ---------- Supabase ----------
const env = Object.fromEntries(
  fs.readFileSync(path.join(PASTA, 'config.env'), 'utf8').split(/\r?\n/)
    .filter((l) => l.includes('=') && !l.trim().startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const U = env.SUPABASE_URL.replace(/\/$/, ''), K = env.SUPABASE_SERVICE_KEY;
const H = { apikey: K, ...(K.startsWith('sb_') ? {} : { Authorization: 'Bearer ' + K }), 'Content-Type': 'application/json' };

async function ler(p) {
  const r = await fetch(U + '/rest/v1/' + p, { headers: H, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Supabase ${r.status} em ${p.split('?')[0]}`);
  return r.json();
}
async function mudar(p, corpo) {
  const r = await fetch(U + '/rest/v1/' + p, { method: 'PATCH', headers: { ...H, Prefer: 'return=minimal' }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Supabase ${r.status} ao mudar ${p.split('?')[0]}: ${await r.text()}`);
}
// guia = quem recebe no sino do celular (admin = só o dono)
async function avisar(tipo, guia, titulo, texto, chave) {
  if (process.env.AGENTES_ENSAIO) { console.log(`\n[ENSAIO] ${tipo} (${guia}) ${titulo}\n${texto}`); return; }
  const r = await fetch(U + '/rest/v1/avisos?on_conflict=chave', {
    method: 'POST', headers: { ...H, Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify({ tipo, guia, titulo: titulo.slice(0, 120), texto, chave }), signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`Supabase ${r.status} ao gravar aviso: ${await r.text()}`);
  log('Aviso:', titulo);
}

// ---------- utilidades ----------
function log(...a) {
  const linha = `[${new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}] ${a.join(' ')}`;
  console.log(linha);
  try {
    if (fs.existsSync(ARQ_LOG) && fs.statSync(ARQ_LOG).size > 512 * 1024) fs.renameSync(ARQ_LOG, ARQ_LOG + '.antigo');
    fs.appendFileSync(ARQ_LOG, linha + '\n');
  } catch {}
}
let estado = {};
try { estado = JSON.parse(fs.readFileSync(ARQ_ESTADO, 'utf8')); } catch {}
const guardar = () => process.env.AGENTES_ENSAIO || fs.writeFileSync(ARQ_ESTADO, JSON.stringify(estado, null, 2));

// horário de Brasília (sem horário de verão)
const br = (d = new Date()) => new Date(d.getTime() - 3 * 3600e3);
// AGENTES_AGORA="2026-12-14T21:10" (hora de Brasília) só para teste
const agora = process.env.AGENTES_AGORA ? new Date(process.env.AGENTES_AGORA + 'Z') : br();
const hojeISO = agora.toISOString().slice(0, 10);
const minDia = agora.getUTCHours() * 60 + agora.getUTCMinutes();
const hm = (h, m = 0) => h * 60 + m;
const dia = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const dm = (iso) => iso.slice(8, 10) + '/' + iso.slice(5, 7);
const hora = (ts) => br(new Date(ts)).toISOString().slice(11, 16);
const inicioDiaUTC = (iso) => new Date(Date.parse(iso + 'T03:00:00Z')).toISOString(); // 00h de Brasília
const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const real = (n) => 'R$ ' + Number(n || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const real0 = (n) => 'R$ ' + Math.round(Number(n || 0)).toLocaleString('pt-BR');
const pct = (a, b) => { if (!b) return ''; const p = Math.round((a - b) / b * 100); return p >= 0 ? `+${p}%` : `−${Math.abs(p)}%`; };

// ============================================================
//  CHECAGENS
// ============================================================

// --- 📊 Robô do Gcom parado (roda das 10h às 2h; tolerância de 45 min) ---
async function gcom() {
  const dentro = minDia >= hm(10, 45) || minDia < hm(1, 45);
  const [s] = await ler('robo_status?select=ultima_execucao,ok,mensagem&id=eq.1');
  if (!s) return;
  const atraso = Math.round((Date.now() - Date.parse(s.ultima_execucao)) / 60000);
  let prob = null;
  if (dentro && atraso > 45) prob = `sem coletar há ${atraso} min (última vez às ${hora(s.ultima_execucao)})`;
  else if (dentro && s.ok === false) prob = `deu erro: ${s.mensagem || 'sem detalhe'}`;
  const antes = estado.gcom || null;
  if (prob && !antes) {
    await avisar('gcom_parado', 'vendas', '⚠️ Robô do Gcom parado', `O robô que puxa as vendas do Gcom ${prob}. O Painel fica com números velhos até ele voltar.`, 'gcom-parado-' + Date.now());
    estado.gcom = { desde: new Date().toISOString() };
  } else if (!prob && antes && dentro) {
    await avisar('gcom_voltou', 'vendas', '✅ Robô do Gcom voltou', `Coletando de novo. Tinha parado às ${hora(antes.desde)}.`, 'gcom-voltou-' + Date.now());
    estado.gcom = null;
  }
}

// --- 📊 Ritmo de vendas (15h e 21h) + meta do mês (21h) ---
// foto das vendas do dia "d" tirada perto da hora de corte (até 30 min antes; dia sem foto nessa hora não entra)
async function snapAte(d, ateUTC) {
  const deUTC = new Date(Date.parse(ateUTC) - 30 * 60000).toISOString();
  const [x] = await ler(`vendas_snapshot?select=vl_fat,tc,coletado_em&dia=eq.${d}&coletado_em=gte.${deUTC}&coletado_em=lte.${ateUTC}&order=coletado_em.desc&limit=1`);
  return x;
}
async function ritmo() {
  for (const h of [15, 21]) {
    if (minDia < hm(h, 5) || minDia > hm(h, 55)) continue;
    const chave = `ritmo-${hojeISO}-${h}`;
    if (estado.ritmo === chave) continue;
    const corte = (d) => new Date(Date.parse(d + 'T00:00:00Z') + (h + 3) * 3600e3 + 5 * 60000).toISOString(); // h:05
    const hoje = await snapAte(hojeISO, corte(hojeISO));
    if (!hoje) { log('Ritmo: sem dado de hoje ainda'); continue; }
    const antes = [];
    for (let i = 1; i <= 4; i++) { const d = dia(hojeISO, -7 * i); const x = await snapAte(d, corte(d)); if (x) antes.push(x); }
    const L = [`Hoje (${DIAS[agora.getUTCDay()]}) até as ${h}h: *${real(hoje.vl_fat)}* · ${Number(hoje.tc)} pedidos.`];
    if (antes.length >= 2) {
      const media = antes.reduce((s, x) => s + Number(x.vl_fat), 0) / antes.length;
      const mediaTc = antes.reduce((s, x) => s + Number(x.tc), 0) / antes.length;
      const p = Math.round((hoje.vl_fat - media) / media * 100);
      L.push(`Média das últimas ${antes.length} ${DIAS[agora.getUTCDay()]}s até as ${h}h: ${real(media)} · ${Math.round(mediaTc)} pedidos.`);
      L.push(p >= 0 ? `🔺 ${p}% acima da média.` : `🔻 ${Math.abs(p)}% abaixo da média.`);
    }
    if (h === 21) {
      const mes = hojeISO.slice(0, 7);
      const linhas = await ler(`vendas_dia?select=dia,vl_fat&dia=gte.${mes}-01&dia=lte.${hojeISO}`);
      const soma = linhas.reduce((s, x) => s + Number(x.vl_fat), 0);
      const ultimo = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth() + 1, 0)).getUTCDate();
      const restam = ultimo - agora.getUTCDate();
      const falta = META_MENSAL - soma;
      L.push('', `🎯 Meta do mês: ${real0(soma)} de ${real0(META_MENSAL)} (${Math.round(soma / META_MENSAL * 100)}%).`);
      if (falta <= 0) L.push('Meta batida! 🎉');
      else if (restam > 0) L.push(`Faltam ${real0(falta)}: dá ${real0(falta / restam)} por dia nos ${restam} dias que sobram.`);
      else L.push(`Faltam ${real0(falta)} e hoje é o último dia.`);
    }
    await avisar('vendas_ritmo', 'admin', `📈 Vendas até as ${h}h`, L.join('\n'), chave);
    estado.ritmo = chave;
  }
}

// --- 🛵 iFood: nível do Super e nota de avaliação (mudou → avisa) ---
async function superIfood() {
  const lojas = await ler('ifood_lojas?select=merchant_id,nome,super&super=not.is.null');
  estado.super = estado.super || {};
  for (const l of lojas) {
    const s = l.super || {};
    const nota = (s.indicadores || []).find((i) => i.id === 'REVIEWS')?.valor || null;
    const atual = { nivel: s.nivel ?? null, nota };
    const ant = estado.super[l.merchant_id];
    estado.super[l.merchant_id] = atual;
    if (!ant) continue; // primeira vez: só guarda
    const L = [];
    if (ant.nivel != null && atual.nivel != null && atual.nivel !== ant.nivel)
      L.push(atual.nivel < ant.nivel ? `🔻 Caiu do nível ${ant.nivel} para o nível ${atual.nivel} do Super.` : `🔺 Subiu do nível ${ant.nivel} para o nível ${atual.nivel} do Super!`);
    if (ant.nota && nota && nota !== ant.nota) {
      const n = (v) => Number(String(v).replace(',', '.'));
      L.push(n(nota) < n(ant.nota) ? `🔻 Nota das avaliações caiu de ${ant.nota} para ${nota}.` : `🔺 Nota das avaliações subiu de ${ant.nota} para ${nota}.`);
    }
    if (L.length) await avisar('ifood_super', 'ifood', `⭐ ${l.nome}: mudança no Super`, L.join('\n') + (s.semana ? `\nÚltima semana: ${s.semana.atraso} chamados de atraso em ${s.semana.pedidos} pedidos.` : ''), `super-${l.merchant_id}-${atual.nivel}-${nota}-${hojeISO}`);
  }
}

// --- 🛵 iFood: muitos chamados de atraso no dia (5 e 10) ---
async function atrasos() {
  const l = await ler(`ifood_chamados?select=id&merchant_id=eq.${CIB}&tipo=eq.atraso&aberto_em=gte.${inicioDiaUTC(hojeISO)}`);
  for (const lim of [10, 5]) {
    if (l.length >= lim) {
      await avisar('ifood_atrasos', 'ifood', `⏰ ${l.length} chamados de atraso hoje (China in Box)`,
        `Já são ${l.length} chamados de atraso no iFood hoje. Atraso pesa no nível do Super: vale aumentar o tempo de entrega no Gestor de Pedidos.`, `atrasos-${hojeISO}-${lim}`);
      break;
    }
  }
}

// --- 💬 Robô de mensagens: falhas no envio, sem mensagens, desligado ou em modo teste ---
async function mensagens() {
  const desde = new Date(Date.now() - 30 * 60000).toISOString();
  const l = await ler(`robo_ifood_msgs?select=ok,erro,enviado_em&enviado_em=gte.${desde}`);
  const falhas = l.filter((x) => x.ok === false);
  if (falhas.length >= 3 && !estado.msgs) {
    const erros = {};
    for (const f of falhas) { const e = (f.erro || 'sem detalhe').slice(0, 80); erros[e] = (erros[e] || 0) + 1; }
    const top = Object.entries(erros).sort((a, b) => b[1] - a[1])[0][0];
    await avisar('msgs_falha', 'ifood', '⚠️ Mensagens do iFood não estão saindo',
      `${falhas.length} de ${l.length} mensagens falharam nos últimos 30 min. Erro mais comum: ${top}`, 'msgs-falha-' + Date.now());
    estado.msgs = { desde: new Date().toISOString() };
  } else if (estado.msgs && falhas.length === 0 && l.some((x) => x.ok)) {
    await avisar('msgs_ok', 'ifood', '✅ Mensagens do iFood voltaram a sair', `Envio normal de novo (tinha começado a falhar às ${hora(estado.msgs.desde)}).`, 'msgs-ok-' + Date.now());
    estado.msgs = null;
  }

  // robô desligado ou em modo teste (das 10h à meia-noite)
  const [e] = await ler('robo_ifood_estado?select=ligado,modo&id=eq.1');
  if (e && minDia >= hm(10)) {
    const prob = !e.ligado ? 'DESLIGADO (pausado no Painel)' : e.modo !== 'real' ? 'em MODO TESTE (não manda de verdade)' : null;
    if (prob && estado.modo !== prob) {
      await avisar('robo_modo', 'ifood', '⚠️ Robô de mensagens não está mandando', `O robô de mensagens do iFood está ${prob}. Os clientes não recebem as mensagens.`, 'robo-modo-' + Date.now());
    }
    estado.modo = prob;
  }

  // loja aberta no horário de pico e nenhuma mensagem há 90 min
  const pico = (minDia >= hm(12, 30) && minDia <= hm(14)) || (minDia >= hm(19, 30) && minDia <= hm(22, 30));
  if (pico && e?.ligado && e?.modo === 'real') {
    const [loja] = await ler(`ifood_lojas?select=disponivel&merchant_id=eq.${CIB}`);
    const ult = await ler('robo_ifood_msgs?select=enviado_em&order=enviado_em.desc&limit=1');
    const parado = ult[0] ? (Date.now() - Date.parse(ult[0].enviado_em)) / 60000 : 999;
    if (loja?.disponivel && parado > 90)
      await avisar('msgs_paradas', 'ifood', '⚠️ Nenhuma mensagem do robô há 90 min',
        `A loja está aberta no iFood, mas o robô não manda mensagem desde ${ult[0] ? hora(ult[0].enviado_em) : 'cedo'}. Confira se o Gestor de Pedidos está aberto e na tela de Pedidos.`, `msgs-paradas-${hojeISO}-${minDia < hm(15) ? 'almoco' : 'jantar'}`);
  }
}

// --- 🖥️ PC da loja: reiniciou, disco cheio, atualizador com erro ---
async function pc() {
  const boot = new Date(Date.now() - os.uptime() * 1000);
  if (estado.boot && Math.abs(boot - Date.parse(estado.boot)) > 5 * 60000) {
    await avisar('pc_reiniciou', 'admin', '🔌 PC da loja reiniciou',
      `O PC ligou de novo às ${hora(boot)} (${dm(br(boot).toISOString().slice(0, 10))}). Pode ter sido queda de energia ou atualização do Windows. Os robôs voltam sozinhos; confira se o Gestor de Pedidos abriu.`, 'boot-' + boot.getTime());
  }
  estado.boot = boot.toISOString();

  try {
    const s = fs.statfsSync('C:\\');
    const livreGB = (s.bavail * s.bsize) / 1e9;
    if (livreGB < 10) await avisar('pc_disco', 'admin', '💾 Disco do PC quase cheio', `Só ${livreGB.toFixed(1)} GB livres no disco C:. Com o disco cheio os robôs param.`, 'disco-' + hojeISO);
  } catch {}

  try {
    const linhas = fs.readFileSync(path.join(PASTA, 'atualizador-log.txt'), 'utf8').split(/\r?\n/);
    const hoje = `[${dm(hojeISO)}/${hojeISO.slice(0, 4)}`;
    const ruins = linhas.filter((x) => x.startsWith(hoje) && !x.includes('[ENSAIO]') && /ERRO:|ATENCAO|NAO ligou|falhou|Nao consegui/.test(x));
    if (ruins.length) await avisar('pc_atualizador', 'admin', '⚠️ Atualização dos robôs deu problema', ruins.slice(-3).map((x) => x.replace(/^\[[^\]]+\]\s*/, '')).join('\n'), 'atualizador-' + hojeISO);
  } catch {}
}

// --- 🏷️ Etiquetas: lista da manhã não impressa / lista de produtos velha ---
async function etiquetas() {
  // Lista da manhã: às 9h manda sempre (impressa ou não). Se às 9h ainda não tinha sido,
  // avisa de novo quando imprimirem (até as 15h).
  if (minDia >= hm(9) && minDia <= hm(15)) {
    const l = await ler(`etq_impressoes?select=impresso_em,qtd&origem=eq.manha&impresso_em=gte.${inicioDiaUTC(hojeISO)}&order=impresso_em.asc`);
    const qtd = l.reduce((s, x) => s + Number(x.qtd || 1), 0);
    const feita = l.length ? `Impressa às ${hora(l[0].impresso_em)} (${qtd} etiqueta${qtd > 1 ? 's' : ''}). Etiquetas do dia trocadas.` : '';
    if (estado.etqManha !== hojeISO && minDia <= hm(9, 55)) {
      if (l.length) await avisar('etq_manha', 'etiquetas', '✅ Lista da manhã impressa', feita, 'etq-manha-' + hojeISO);
      else await avisar('etq_manha', 'etiquetas', '⚠️ Lista da manhã AINDA NÃO impressa', 'São 9h e a lista da manhã ainda não foi impressa hoje. As etiquetas do dia não foram trocadas.', 'etq-manha-' + hojeISO);
      estado.etqManha = hojeISO;
      estado.etqManhaPendente = l.length ? null : hojeISO;
    } else if (estado.etqManhaPendente === hojeISO && l.length) {
      await avisar('etq_manha', 'etiquetas', '✅ Lista da manhã impressa (atrasada)', feita, 'etq-manha-ok-' + hojeISO);
      estado.etqManhaPendente = null;
    }
  }
  // lista de produtos sem atualizar no mês (a partir do dia 5, lembra 1 vez por semana)
  if (agora.getUTCDate() >= 5 && minDia >= hm(10)) {
    const [p] = await ler('etq_produtos?select=nome_revisao,atualizado_em&loja_id=eq.alphaville');
    const mes = hojeISO.slice(0, 7);
    if (p && br(new Date(p.atualizado_em)).toISOString().slice(0, 7) < mes) {
      const ult = estado.etqLista ? Date.parse(estado.etqLista) : 0;
      if (Date.now() - ult > 7 * 864e5) {
        await avisar('etq_lista', 'etiquetas', '🏷️ Lista de produtos das etiquetas está velha',
          `A tela de etiquetas ainda usa "${p.nome_revisao}" (atualizada em ${dm(br(new Date(p.atualizado_em)).toISOString().slice(0, 10))}). Chegou a planilha nova da etiquetadora? Manda para o JARVIS que ele atualiza.`, 'etq-lista-' + hojeISO);
        estado.etqLista = new Date().toISOString();
      }
    }
  }
}

// --- 📅 Resumo da semana (segunda-feira a partir das 9h) ---
function somaProdutos(listas) {
  const m = {};
  for (const l of listas) for (const it of l.itens || []) {
    const k = String(it.nome || it.cd).trim();
    if (/^TAXA|ENTREGA|EMBALAGEM|SACOLA/i.test(k)) continue; // não é prato
    m[k] = m[k] || { qtd: 0, valor: 0 };
    m[k].qtd += Number(it.qtd || 0); m[k].valor += Number(it.valor || 0);
  }
  return m;
}
async function semanal() {
  if (agora.getUTCDay() !== 1 || minDia < hm(9)) return;
  const chave = 'semanal-' + hojeISO;
  if (estado.semanal === chave) return;
  const ini = dia(hojeISO, -7), fim = dia(hojeISO, -1);        // segunda a domingo passados
  const ini2 = dia(hojeISO, -14), fim2 = dia(hojeISO, -8);     // semana anterior
  const vd = await ler(`vendas_dia?select=dia,vl_fat,tc&dia=gte.${ini2}&dia=lte.${fim}`);
  const tot = (a, b) => vd.filter((x) => x.dia >= a && x.dia <= b).reduce((s, x) => ({ v: s.v + Number(x.vl_fat), t: s.t + Number(x.tc) }), { v: 0, t: 0 });
  const s1 = tot(ini, fim), s0 = tot(ini2, fim2);
  const L = [`Semana de ${dm(ini)} a ${dm(fim)} (comparada com ${dm(ini2)} a ${dm(fim2)}):`, ''];
  L.push(`💰 Faturamento: *${real(s1.v)}* (${pct(s1.v, s0.v)})`);
  L.push(`🧾 Pedidos: *${s1.t}* (${pct(s1.t, s0.t)})`);
  if (s1.t && s0.t) L.push(`🎯 Ticket médio: *${real(s1.v / s1.t)}* (${pct(s1.v / s1.t, s0.v / s0.t)})`);

  const refs = (a, b) => { const r = []; for (let d = a; d <= b; d = dia(d, 1)) r.push('dia:' + d); return r.join(','); };
  const p1 = somaProdutos(await ler(`vendas_produtos?select=itens&ref=in.(${refs(ini, fim)})`));
  const p0 = somaProdutos(await ler(`vendas_produtos?select=itens&ref=in.(${refs(ini2, fim2)})`));
  const top = Object.entries(p1).sort((a, b) => b[1].qtd - a[1].qtd).slice(0, 3);
  if (top.length) L.push('', '🥇 Mais vendidos: ' + top.map(([n, x]) => `${n} (${x.qtd})`).join(', '));
  const dif = Object.keys({ ...p1, ...p0 }).map((n) => [n, (p1[n]?.qtd || 0) - (p0[n]?.qtd || 0)]).filter(([, d]) => d !== 0);
  const sobe = dif.filter(([, d]) => d > 0).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const cai = dif.filter(([, d]) => d < 0).sort((a, b) => a[1] - b[1]).slice(0, 3);
  if (sobe.length) L.push('📈 Mais cresceram: ' + sobe.map(([n, d]) => `${n} (+${d})`).join(', '));
  if (cai.length) L.push('📉 Mais caíram: ' + cai.map(([n, d]) => `${n} (${d})`).join(', '));

  const av = await ler(`ifood_avaliacoes?select=nota&merchant_id=eq.${CIB}&avaliada_em=gte.${inicioDiaUTC(ini)}&avaliada_em=lt.${inicioDiaUTC(hojeISO)}`);
  if (av.length) L.push('', `⭐ Avaliações iFood na semana: média ${(av.reduce((s, x) => s + x.nota, 0) / av.length).toFixed(2).replace('.', ',')} em ${av.length} avaliações (meta: 4,9).`);
  const ch = await ler(`ifood_chamados?select=tipo&merchant_id=eq.${CIB}&aberto_em=gte.${inicioDiaUTC(ini)}&aberto_em=lt.${inicioDiaUTC(hojeISO)}`);
  L.push(`⏰ Chamados de atraso: ${ch.filter((x) => x.tipo === 'atraso').length} · outros problemas: ${ch.filter((x) => x.tipo !== 'atraso').length}`);
  const [lj] = await ler(`ifood_lojas?select=super&merchant_id=eq.${CIB}`);
  const nota = lj?.super?.indicadores?.find((i) => i.id === 'REVIEWS')?.valor;
  if (lj?.super) L.push(`🏅 Super: nível ${lj.super.nivel}${nota ? ' · nota oficial ' + nota : ''}`);

  await avisar('semanal', 'admin', `📅 Resumo da semana ${dm(ini)}–${dm(fim)}`, L.join('\n'), chave);
  estado.semanal = chave;
}

// ============================================================
//  FILA DO WHATSAPP (usada pelo carteiro)
// ============================================================
function agenteDe(tipo) { return AGENTES.find((a) => a.tipos.includes(tipo))?.nome || '🤖 *Outros avisos*'; }
function limpar(t) { return String(t || '').replace(/\s*Responda pelo Gestor de Pedidos\.?/g, '').trim(); }

async function fila() {
  const desde = new Date(Date.now() - 6 * 3600e3).toISOString();
  let l = await ler(`avisos?select=id,criado_em,tipo,titulo,texto&whatsapp_em=is.null&criado_em=gte.${desde}&order=id.asc&limit=200`);
  l = l.filter((a) => !FORA_DO_WHATSAPP.includes(a.tipo));
  if (!l.length) { fs.writeFileSync(ARQ_FILA, 'NADA', 'utf8'); fs.writeFileSync(ARQ_FILA_IDS, '[]'); console.log('NADA'); return; }

  const grupos = new Map();
  for (const a of l) { const g = agenteDe(a.tipo); if (!grupos.has(g)) grupos.set(g, []); grupos.get(g).push(a); }
  const L = [`🤖 *Agentes · ${dm(hojeISO)} ${hora(new Date())}*`];
  const usados = [];
  let tamanho = 0, sobrou = 0;
  for (const [g, lista] of grupos) {
    const bloco = ['', g];
    for (const a of lista) {
      const corpo = limpar(a.texto);
      const item = `• *${a.titulo}*` + (corpo ? '\n' + corpo : '');
      if (tamanho + item.length > 3500) { sobrou++; usados.push(a.id); continue; }
      bloco.push(item); tamanho += item.length; usados.push(a.id);
    }
    if (bloco.length > 2) L.push(...bloco);
  }
  if (sobrou) L.push('', `(+${sobrou} aviso(s) que não couberam: veja no sino do Painel)`);
  fs.writeFileSync(ARQ_FILA, L.join('\n'), 'utf8');
  fs.writeFileSync(ARQ_FILA_IDS, JSON.stringify(usados));
  console.log(L.join('\n'));
  console.log(`\n[${usados.length} aviso(s) — texto salvo em ${ARQ_FILA}]`);
}

async function enviados() {
  const ids = JSON.parse(fs.readFileSync(ARQ_FILA_IDS, 'utf8') || '[]');
  if (!ids.length) { console.log('Nada para anotar.'); return; }
  await mudar(`avisos?id=in.(${ids.join(',')})`, { whatsapp_em: new Date().toISOString() });
  fs.writeFileSync(ARQ_FILA_IDS, '[]');
  log(`Carteiro: ${ids.length} aviso(s) enviados no WhatsApp.`);
}

async function falhou(motivo) {
  // um aviso por motivo por dia (vai para o sino do celular)
  await avisar('carteiro_falha', 'admin', '⚠️ Agentes: não consegui mandar no WhatsApp', `${motivo}. Os avisos continuam no sino do Painel.`, `carteiro-${hojeISO}-${motivo.slice(0, 40)}`);
}

// ============================================================
async function main() {
  const modo = process.argv[2] || '';
  if (modo === '--fila') return fila();
  if (modo === '--enviados') return enviados();
  if (modo === '--falhou') return falhou((process.argv[3] || 'motivo não informado').slice(0, 150));
  if (modo === '--teste') return avisar('teste', 'admin', '🧪 Teste dos agentes', 'Se você está lendo isto no grupo Agentes, o carteiro está funcionando.', 'teste-' + Date.now());

  // checagens: sem internet → anota e tenta de novo na próxima
  try { await ler('robo_status?select=id&limit=1'); }
  catch (e) {
    if (!estado.offline) { estado.offline = new Date().toISOString(); guardar(); }
    log('Sem internet/Supabase:', e.message); return;
  }
  if (estado.offline) {
    const min = Math.round((Date.now() - Date.parse(estado.offline)) / 60000);
    if (min >= 20) await avisar('pc_internet', 'admin', '🌐 Internet do PC da loja caiu e voltou', `Ficou sem internet de ${hora(estado.offline)} até ${hora(new Date())} (uns ${min} min). Nesse tempo os robôs não funcionaram.`, 'internet-' + Date.parse(estado.offline));
    estado.offline = null;
  }

  for (const [nome, f] of Object.entries({ gcom, ritmo, superIfood, atrasos, mensagens, pc, etiquetas, semanal })) {
    try { await f(); } catch (e) { log(`Erro na checagem ${nome}:`, e.message); }
    guardar();
  }
}

main().catch((e) => { log('ERRO: ' + e.message); process.exit(1); });
