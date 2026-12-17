// ============================================================
//  Robô de Mensagens iFood — versão para o PROGRAMA Gestor de Pedidos
//  (antes rodava como extensão do Chrome; agora roda aqui e "conversa"
//   com o programa do iFood instalado no PC)
//
//  Como funciona, em poucas palavras:
//   1. O Gestor de Pedidos é aberto com uma "porta de controle" (9222).
//   2. Este programa se liga nessa porta e coloca o robô (robo.js + config.js)
//      dentro do Gestor. Desde a versão 4 o robô trabalha POR TRÁS: lê os
//      pedidos da memória do Gestor e manda as mensagens pela conexão de chat
//      dele, sem clicar, sem abrir pedido e sem digitar na tela.
//   3. Pedido ainda sem chat: daqui se pede ao iFood para criar o chat já com
//      a mensagem (o mesmo que o Gestor faz na 1ª mensagem).
//   4. Manda sinal de vida para o Painel da Loja e obedece o botão
//      Ligar/Desligar e o modo teste/real de lá.
// ============================================================
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import vm from 'node:vm';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const VERSAO = '4.6.2';
// cada vez que este programa liga, ganha uma marca nova; robô na tela com outra marca é de uma rodada anterior
const SESSAO = Math.random().toString(36).slice(2);
const PASTA = path.dirname(fileURLToPath(import.meta.url));
const PORTA = 9222;                 // porta de controle do Gestor
const PORTA_TRAVA = 47333;          // impede dois robôs ao mesmo tempo
const EXE = 'C:\\Program Files (x86)\\Gestor de Pedidos\\Gestor de Pedidos.exe';
const SITE = process.env.ROBO_SITE || 'https://gestordepedidos.ifood.com.br';  // ROBO_SITE só para teste
const ARQ_DADOS = path.join(PASTA, 'dados.json');
const ARQ_LOG = path.join(PASTA, 'log.txt');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- registro (log) ----------------
function log(...a) {
  const linha = `[${new Date().toLocaleString('pt-BR')}] ${a.join(' ')}\n`;
  process.stdout.write(linha);
  try {
    if (fs.existsSync(ARQ_LOG) && fs.statSync(ARQ_LOG).size > 2e6) fs.renameSync(ARQ_LOG, ARQ_LOG + '.antigo');
    fs.appendFileSync(ARQ_LOG, linha);
  } catch {}
}

// ---------------- só um robô por vez ----------------
await new Promise((ok) => {
  const s = net.createServer();
  s.once('error', () => { console.log('O robô já está rodando. Saindo.'); process.exit(0); });
  s.listen(PORTA_TRAVA, '127.0.0.1', ok);
});

// ---------------- arquivos do robô ----------------
const ler = (n) => fs.readFileSync(path.join(PASTA, n), 'utf8');
const ctx = { self: {} };
vm.runInNewContext(ler('aviso.js'), ctx);
vm.runInNewContext(ler('painel.js'), ctx);
const AVISO_PADRAO = ctx.self.AVISO_CONFIG;
const P = ctx.self.PAINEL_CONFIG;

// ---------------- memória (substitui o chrome.storage) ----------------
let dados = {};
try { dados = JSON.parse(fs.readFileSync(ARQ_DADOS, 'utf8')); } catch {}
let gravarTimer = null;
function gravar() {
  clearTimeout(gravarTimer);
  gravarTimer = setTimeout(() => {
    try { fs.writeFileSync(ARQ_DADOS + '.tmp', JSON.stringify(dados)); fs.renameSync(ARQ_DADOS + '.tmp', ARQ_DADOS); } catch (e) { log('Erro ao gravar dados:', e.message); }
  }, 300);
}
function storeGet(k) {
  if (k === null || k === undefined) return { ...dados };
  const ks = Array.isArray(k) ? k : typeof k === 'string' ? [k] : Object.keys(k);
  const r = {};
  for (const x of ks) if (x in dados) r[x] = dados[x];
  return r;
}

// ---------------- conexão com o Gestor (porta de controle) ----------------
let ws = null, seq = 0, pend = new Map(), conectadoEm = null;

async function alvoGestor() {
  const r = await fetch(`http://127.0.0.1:${PORTA}/json/list`, { signal: AbortSignal.timeout(3000) });
  const lista = await r.json();
  return lista.find((t) => t.type === 'page' && t.url.startsWith(SITE)) ||
         lista.find((t) => t.type === 'page' && t.url.startsWith('file:')) || null;
}

function cdp(method, params = {}) {
  return new Promise((ok, erro) => {
    if (!ws || ws.readyState !== 1) return erro(new Error('sem conexão com o Gestor'));
    const id = ++seq;
    pend.set(id, { ok, erro });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pend.has(id)) { pend.delete(id); erro(new Error('o Gestor não respondeu: ' + method)); } }, 20000);
  });
}

async function conectar(alvo) {
  await new Promise((ok, erro) => {
    const w = new WebSocket(alvo.webSocketDebuggerUrl);
    w.onopen = () => { ws = w; ok(); };
    w.onerror = (e) => erro(new Error('não consegui ligar no Gestor'));
    w.onclose = () => {
      if (ws === w) { ws = null; conectadoEm = null; bearer = null; log('Ligação com o Gestor caiu.'); }
      for (const p of pend.values()) p.erro(new Error('ligação caiu'));
      pend.clear();
    };
    w.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pend.has(m.id)) {
        const p = pend.get(m.id); pend.delete(m.id);
        m.error ? p.erro(new Error(m.error.message)) : p.ok(m.result);
      } else if (m.method === 'Runtime.bindingCalled' && m.params.name === '__roboNode') {
        atenderPedido(m.params).catch((e) => log('Erro:', e.message));
      } else if (m.method && m.method.startsWith('Network.')) {
        ouvirRede(m);
      }
    };
  });
  await cdp('Runtime.enable');
  await cdp('Runtime.addBinding', { name: '__roboNode' });
  // escuta (só lê) as respostas que o Gestor já recebe, para saber se as lojas estão abertas
  try { await cdp('Network.enable', { maxTotalBufferSize: 4e6, maxResourceBufferSize: 4e5 }); } catch (e) { log('Aviso: sem escuta da situação das lojas:', e.message); }
  // faz a tela achar que está em foco mesmo com outra janela na frente
  try { await cdp('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch {}
  conectadoEm = Date.now();
  log('Ligado no Gestor de Pedidos.');
}

async function avaliar(expr, contextId) {
  const r = await cdp('Runtime.evaluate', { expression: expr, ...(contextId ? { contextId } : {}), awaitPromise: false, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
}

// ---------------- o que a tela pede para cá ----------------
async function atenderPedido({ payload, executionContextId }) {
  const { id, msg } = JSON.parse(payload);
  let res = null;
  try {
    if (msg.op === 'get') res = storeGet(msg.k);
    else if (msg.op === 'set') { Object.assign(dados, msg.o); gravar(); }
    else if (msg.op === 'remove') { for (const k of [].concat(msg.k)) delete dados[k]; gravar(); }
    else if (msg.op === 'msg') res = await mensagem(msg.msg);
  } catch (e) { res = { ok: false, error: String(e.message || e) }; }
  try { await avaliar(`window.__roboResp && window.__roboResp(${id}, ${JSON.stringify(res ?? null)})`, executionContextId); } catch {}
}

async function mensagem(m) {
  switch (m.type) {
    case 'criarChat':
      return criarChat(m);
    case 'registrar':
      log(`${m.ok === false ? 'FALHA' : 'OK'} #${m.pedido} ${m.tipo} (${m.modo})${m.erro ? ' — ' + m.erro : ''}`);
      await rpc('robo_ifood_registrar', {
        p_chave: P.chave, p_pedido: m.pedido || null, p_loja: m.loja || null, p_tipo: m.tipo,
        p_modo: m.modo || null, p_ok: m.ok !== false, p_erro: m.erro || null,
      }).catch(() => {});
      return { ok: true };
    case 'definirPC':
      await rpc('robo_ifood_definir_pc', { p_chave: P.chave, p_ligado: !!m.ligado, p_modo: m.modo === 'real' ? 'real' : 'teste' }).catch(() => {});
      return { ok: true };
    case 'preparo':
      preparo(m.lojas);
      return { ok: true };
    case 'chamados':
      chamados(m.itens, m.resumos);
      return { ok: true };
    case 'log':
      log(String(m.texto || '').slice(0, 300));
      return { ok: true };
    case 'testeAviso':
      return enviarAviso('✅ Teste: o aviso do Robô de Mensagens iFood está funcionando.');
  }
  return { ok: false, error: 'pedido desconhecido' };
}

// ---------------- situação das lojas no iFood (só escuta) ----------------
// O Gestor pergunta ao iFood, sozinho, se cada loja está aberta. Aqui só lemos essa resposta
// (nenhuma consulta nova ao iFood, nenhum clique) e mandamos ao Painel: na mudança ou a cada 2 min.
const RE_STATUS = /^https:\/\/merchant-api\.ifood\.com\.br\/merchant\/v1\.0\/merchants\/([A-Za-z0-9-]{1,80})\/status\/delivery(?:\?|$)/;
const statusPend = new Map();   // pedido de rede -> loja
const lojasIfood = {};          // loja -> { ultima, enviadoEm }

function ouvirRede(m) {
  const p = m.params || {};
  if (m.method === 'Network.requestWillBeSent') { pegarSessao(p.request); return; }
  if (m.method === 'Network.responseReceived') {
    const r = RE_STATUS.exec(p.response?.url || '');
    if (r && p.response.status === 200) {
      if (statusPend.size > 50) statusPend.clear();
      statusPend.set(p.requestId, r[1]);
    }
  } else if (m.method === 'Network.loadingFinished' && statusPend.has(p.requestId)) {
    const loja = statusPend.get(p.requestId); statusPend.delete(p.requestId);
    cdp('Network.getResponseBody', { requestId: p.requestId })
      .then((b) => situacaoLoja(loja, b.base64Encoded ? Buffer.from(b.body, 'base64').toString('utf8') : b.body))
      .catch(() => {});
  } else if (m.method === 'Network.loadingFailed') statusPend.delete(p.requestId);
}

// Lê a resposta do iFood: aberta?, estado, códigos do que não está OK e o motivo em português
function lerSituacao(texto) {
  let j; try { j = JSON.parse(texto); } catch { return null; }
  const lista = Array.isArray(j) ? j : [j];
  const s = lista.find((o) => o && o.operation === 'delivery' && (!o.salesChannel || o.salesChannel === 'ifood-app')) ||
    lista.find((o) => o && o.operation === 'delivery') || lista[0];
  if (!s || typeof s.available !== 'boolean') return null;
  const ruins = (Array.isArray(s.validations) ? s.validations : []).filter((v) => v && v.state && v.state !== 'OK');
  const titulo = (msg) => [msg?.title, msg?.subtitle].filter(Boolean).join(' — ');
  return {
    disponivel: s.available,
    estado: String(s.state || '').slice(0, 20),
    codigos: ruins.map((v) => String(v.code || v.id || '').slice(0, 80)).filter(Boolean).slice(0, 20),
    motivo: (ruins.map((v) => titulo(v.message)).find(Boolean) || titulo(s.message) || '').slice(0, 200) || null,
  };
}

async function situacaoLoja(loja, texto) {
  const s = lerSituacao(texto);
  if (!s) return;
  const L = lojasIfood[loja] || (lojasIfood[loja] = { ultima: '', enviadoEm: 0 });
  const chave = JSON.stringify(s);
  const mudou = chave !== L.ultima;
  if (!mudou && Date.now() - L.enviadoEm < 2 * 60000) return;
  if (mudou) log(`Loja ${loja.slice(0, 8)} no iFood: ${s.disponivel ? 'ABERTA' : 'FECHADA'}${s.motivo ? ' (' + s.motivo + ')' : ''}`);
  L.ultima = chave; L.enviadoEm = Date.now();
  try {
    await rpc('ifood_loja_situacao', { p_chave: P.chave, p_merchant: loja, p_disponivel: s.disponivel, p_estado: s.estado, p_codigos: s.codigos, p_motivo: s.motivo });
  } catch (e) { L.enviadoEm = 0; L.ultima = ''; log('Painel (situação da loja):', e.message); }
}

// ---------------- pedidos em preparo ----------------
// A página conta, a cada ciclo, quantos pedidos estão "Em preparo" em cada loja (só leitura da memória
// do Gestor) e quais são. Aqui mandamos ao Painel quando a lista muda ou, sem mudança, a cada 1 minuto.
let preparoUltimo = '', preparoEm = 0, preparoEnviando = false;
const RE_ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
function limparPedidos(l) {
  return (Array.isArray(l) ? l : []).slice(0, 60).map((x) => ({
    p: String(x && x.p || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 12),
    c: String(x && x.c || '').replace(/[<>"'`]/g, '').slice(0, 30),
    prazo: RE_ISO.test(x && x.prazo) ? x.prazo : null,
    desde: RE_ISO.test(x && x.desde) ? x.desde : null,
    ag: !!(x && x.ag),
    quem: /^[A-Z_]{1,20}$/.test(x && x.quem) ? x.quem : '',
    v: Number.isFinite(x && x.v) && x.v >= 0 && x.v < 100000 ? Math.round(x.v * 100) / 100 : null, // total de pagamento
  })).filter((x) => x.p);
}
async function preparo(lojas) {
  if (!lojas || typeof lojas !== 'object' || preparoEnviando) return;
  const itens = Object.entries(lojas)
    .filter(([id, v]) => /^[A-Za-z0-9-]{1,80}$/.test(id) && v && Number.isInteger(v.n) && v.n >= 0 && v.n < 1000)
    .slice(0, 20)
    .map(([id, v]) => ({ merchant: id, n: v.n, desde: v.desde > 0 ? new Date(v.desde).toISOString() : null, pedidos: limparPedidos(v.pedidos) }))
    .sort((a, b) => a.merchant.localeCompare(b.merchant));
  const chave = JSON.stringify(itens.map((i) => [i.merchant, i.n, i.pedidos.map((x) => x.p + x.prazo + x.v).sort()]));
  if (chave === preparoUltimo && Date.now() - preparoEm < 60000) return;
  const mudou = chave !== preparoUltimo;
  preparoEnviando = true;
  try {
    await rpc('ifood_preparo_gravar', { p_chave: P.chave, p_itens: itens });
    if (mudou) log('Em preparo:', itens.length ? itens.map((i) => `${i.merchant.slice(0, 8)}=${i.n}`).join(' ') : 'nenhum');
    preparoUltimo = chave; preparoEm = Date.now();
  } catch (e) { log('Painel (em preparo):', e.message); }
  finally { preparoEnviando = false; }
}

// ---------------- chamados dos clientes ----------------
// A página lê, a cada 30 s, os chamados que o Gestor recebeu do iFood e o resumo do dia.
// Aqui mandamos ao Painel quando algo muda ou, sem mudança, a cada 10 min.
let chamadosUltimo = '', chamadosEnviadoEm = 0, chamadosEnviando = false;
const txt = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const isoOuNada = (v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(v) ? v : null);
async function chamados(itens, resumos) {
  if (chamadosEnviando) return;
  const lista = (Array.isArray(itens) ? itens : []).slice(0, 50).map((c) => ({
    id: txt(c && c.id, 80), loja: txt(c && c.loja, 80), pedido: txt(c && c.pedido, 12).replace(/[^0-9A-Za-z-]/g, ''),
    aberto: isoOuNada(c && c.aberto && String(c.aberto).replace(/(\.\d{3})\d+Z$/, '$1Z')),
    prazo: isoOuNada(c && c.prazo && String(c.prazo).replace(/(\.\d{3})\d+Z$/, '$1Z')),
    acao: txt(c && c.acao, 40), tipoHs: txt(c && c.tipoHs, 60), grupo: txt(c && c.grupo, 60),
    tipo: c && c.tipo === 'atraso' ? 'atraso' : 'pedido', msg: txt(c && c.msg, 400),
    resposta: txt(c && c.resposta, 120), situacao: txt(c && c.situacao, 40), resultado: txt(c && c.resultado, 200),
  })).filter((c) => /^[A-Za-z0-9-]{1,80}$/.test(c.id) && /^[A-Za-z0-9-]{1,80}$/.test(c.loja));
  const res = Object.entries(resumos && typeof resumos === 'object' ? resumos : {}).slice(0, 20)
    .filter(([id]) => /^[A-Za-z0-9-]{1,80}$/.test(id))
    .map(([id, v]) => ({ merchant: id, total: +v.handshakeTotal || 0, respondidos: +v.handshakeAnswered || 0, ignorados: +v.handshakeIgnored || 0,
      abertos: +v.handshakeOpen || 0, abertos_atraso: +v.handshakeOpenByDelay || 0 }));
  if (!lista.length && !res.length) return;
  const chave = JSON.stringify([lista, res]);
  if (chave === chamadosUltimo && Date.now() - chamadosEnviadoEm < 10 * 60000) return;
  chamadosEnviando = true;
  try {
    const novos = await rpc('ifood_chamados_gravar', { p_chave: P.chave, p_itens: lista, p_resumos: res });
    if (novos) log(`Chamados: ${novos} novo(s) registrado(s).`);
    chamadosUltimo = chave; chamadosEnviadoEm = Date.now();
  } catch (e) { log('Painel (chamados):', e.message); }
  finally { chamadosEnviando = false; }
}

// ---------------- avaliações dos clientes ----------------
// O Gestor já manda ao iFood, em cada consulta, o "crachá" (Bearer) da sessão logada. O robô usa esse mesmo
// crachá para ler as avaliações. Fica SÓ na memória (nunca gravado, nunca vai ao Painel nem ao registro),
// é descartado quando a ligação cai e não é usado se o Gestor passou 3 minutos sem consultar o iFood.
const IFOOD_API = 'https://merchant-api.ifood.com.br';
const RE_LOJA = /^https:\/\/merchant-api\.ifood\.com\.br\/merchant\/v1\.0\/merchants\/([A-Za-z0-9-]{1,80})\//;
const AVAL_INTERVALO = 2 * 3600e3;   // lê de 2 em 2 horas
let bearer = null, bearerEm = 0;
const lojasVistas = new Set();

function pegarSessao(req) {
  const url = req?.url || '';
  if (!url.startsWith(IFOOD_API + '/')) return;
  const l = RE_LOJA.exec(url); if (l && lojasVistas.size < 20) lojasVistas.add(l[1]);
  const h = req.headers || {}, a = h.Authorization || h.authorization;
  if (typeof a === 'string' && /^bearer [A-Za-z0-9._~+\/=-]{20,16000}$/i.test(a)) { bearer = a; bearerEm = Date.now(); }
}

async function ifoodGet(caminho) {
  const r = await fetch(IFOOD_API + caminho, { headers: { Authorization: bearer, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('iFood respondeu ' + r.status);
  return r.json();
}

async function ifoodPost(caminho, corpo) {
  const r = await fetch(IFOOD_API + caminho, { method: 'POST', headers: { Authorization: bearer, Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(corpo), redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (!r.ok) { const t = (await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120); throw new Error('iFood respondeu ' + r.status + (t ? ': ' + t : '')); }
  return r.text();
}

// Cria o chat de um pedido já com a 1ª mensagem (mesmo pedido que o Gestor faz).
// Só para pedido + cliente com formato válido e texto curto; usa o crachá da sessão do Gestor.
const ORDER_MANAGER = 'https://order-manager-api.ifood.com.br/orderManager/v1.0';
async function criarChat(m) {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(m.pedido || '') || !/^[A-Za-z0-9-]{1,80}$/.test(m.cliente || '')) return { ok: false, error: 'pedido ou cliente inválido' };
  if (typeof m.texto !== 'string' || !m.texto.trim() || m.texto.length > 1000) return { ok: false, error: 'texto inválido' };
  if (!bearer || Date.now() - bearerEm > 3 * 60000) return { ok: false, error: 'sessão do Gestor ainda não vista' };
  try {
    const r = await fetch(`${ORDER_MANAGER}/chat/orders/${m.pedido}`, {
      method: 'POST', headers: { Authorization: bearer, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ customerId: m.cliente, message: m.texto }), redirect: 'error', signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) {
      const t = (await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120);
      if (r.status === 401 || r.status === 403) bearer = null;
      return { ok: false, error: 'iFood respondeu ' + r.status + (t ? ': ' + t : '') };
    }
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 150) }; }
}

// Publica no iFood as respostas que alguém mandou pelo Painel (fila no banco). Antes de publicar,
// relê a avaliação: se já tem resposta ou não aceita mais, não publica.
const normal = (s) => String(s || '').replace(/\s+/g, ' ').trim();
async function enviarRespostas() {
  if (!bearer || Date.now() - bearerEm > 3 * 60000) return;
  const fila = await rpc('ifood_respostas_fila', { p_chave: P.chave });
  for (const f of Array.isArray(fila) ? fila : []) {
    if (!/^[A-Za-z0-9-]{1,80}$/.test(f.id || '') || !/^[A-Za-z0-9-]{1,80}$/.test(f.loja || '')) continue;
    const caminho = `/review/v2.0/merchants/${f.loja}/reviews/${f.id}`;
    let ok = false, erro = null, resp = null, status = null;
    try {
      const antes = await ifoodGet(caminho);
      const d0 = detalheAval(antes); status = String(antes.status || '').slice(0, 30) || null;
      if (d0.resposta) { ok = normal(d0.resposta) === normal(f.texto); resp = d0.resposta; if (!ok) erro = 'Já tinha outra resposta no iFood.'; }
      else if (antes.status !== 'NOT_REPLIED') erro = 'O iFood não aceita mais resposta nesta avaliação.';
      else {
        await ifoodPost(caminho + '/answers', { text: f.texto });
        await sleep(2000);
        const depois = await ifoodGet(caminho), d1 = detalheAval(depois);
        status = String(depois.status || '').slice(0, 30) || status;
        ok = true; resp = d1.resposta || f.texto;
      }
    } catch (e) { erro = e.message.slice(0, 200); }
    log(`Resposta da avaliação ${f.id.slice(0, 8)}: ${ok ? 'PUBLICADA' : 'não publicada (' + erro + ')'}`);
    try { await rpc('ifood_resposta_resultado', { p_chave: P.chave, p_review: f.id, p_ok: ok, p_erro: erro, p_resposta: resp, p_status: status }); } catch (e) { log('Painel (resultado da resposta):', e.message); }
    if (erro && / 40[13]/.test(erro)) { bearer = null; break; }
    await sleep(1500);
  }
}

function detalheAval(d) {
  const resp = (Array.isArray(d.replies) ? d.replies : []).map((x) => x && (x.text || x.message || x.answer || (typeof x.reply === 'string' ? x.reply : x.reply?.text))).filter((x) => typeof x === 'string' && x.trim());
  return {
    comentario: typeof d.comment === 'string' ? d.comment.slice(0, 1500) : '',
    cliente: String(d.customerName || '').trim().split(/\s+/)[0].slice(0, 40),   // só o primeiro nome
    marcacoes: (Array.isArray(d.questions) ? d.questions : []).flatMap((q) => (Array.isArray(q?.answers) ? q.answers : []).map((a) => a?.title))
      .filter((x) => typeof x === 'string' && x.trim()).map((x) => x.slice(0, 80)).slice(0, 20),
    ...(resp.length ? { resposta: resp[resp.length - 1].slice(0, 1500) } : {}),   // sem resposta lida: não mexe na guardada
  };
}

async function lerAvaliacoes() {
  if (new Date().getHours() < 8) return;
  if (!bearer || Date.now() - bearerEm > 3 * 60000 || !lojasVistas.size) return;
  if (Date.now() - (dados.avalLidaEm || 0) < AVAL_INTERVALO) return;
  dados.avalLidaEm = Date.now(); gravar();
  const antes = dados.avalVersoes || {}, depois = {};
  const ate = new Date().toISOString(), de = new Date(Date.now() - 7 * 864e5).toISOString();
  for (const loja of lojasVistas) {
    try {
      const itens = [], vers = {};
      for (let pg = 1; pg <= 10; pg++) {
        const j = await ifoodGet(`/review/v2.0/merchants/${loja}/reviews?page=${pg}&pageSize=50&addCount=true&dateFrom=${encodeURIComponent(de)}&dateTo=${encodeURIComponent(ate)}&sort=DESC&sortBy=CREATED_AT`);
        const revs = Array.isArray(j?.reviews) ? j.reviews : [];
        for (const r of revs) {
          if (!r || typeof r.id !== 'string' || !/^[A-Za-z0-9-]{1,80}$/.test(r.id)) continue;
          const it = { id: r.id, nota: r.score, avaliada_em: r.createdAt, status: String(r.status || '').slice(0, 30), pedido_curto: String(r.order?.shortId || '').slice(0, 20) || null, nota_mudou: !!r.hasScoreChanged, versao: String(r.version || '').slice(0, 40) };
          const ver = `${r.version}|${r.status}|${(r.replies || []).length}`;
          if (antes[r.id] !== ver) {   // nova ou mudou: lê o detalhe (comentário, marcações, resposta)
            try { Object.assign(it, detalheAval(await ifoodGet(`/review/v2.0/merchants/${loja}/reviews/${r.id}`))); vers[r.id] = ver; } catch (e) { if (/ 40[13]/.test(e.message)) throw e; }
            await sleep(400);
          } else vers[r.id] = ver;
          itens.push(it);
        }
        if (revs.length < 50 || pg >= (Number(j?.pageCount) || 1)) break;
        await sleep(800);
      }
      if (itens.length) {
        const n = await rpc('ifood_avaliacoes_gravar', { p_chave: P.chave, p_merchant: loja, p_itens: itens });
        log(`Avaliações da loja ${loja.slice(0, 8)}: ${n} lidas.`);
      }
      Object.assign(depois, vers);
    } catch (e) {
      log(`Avaliações da loja ${loja.slice(0, 8)}:`, e.message);
      for (const k in antes) if (!(k in depois)) depois[k] = antes[k];   // mantém o que já tinha sido lido
      if (/ 40[13]/.test(e.message)) { bearer = null; dados.avalLidaEm = Date.now() - AVAL_INTERVALO + 10 * 60000; break; } // tenta de novo em 10 min
    }
    await sleep(1500);
  }
  dados.avalVersoes = depois; gravar();
}

// ---------------- Programa Super do iFood + chamados do relatório ----------------
// Com o mesmo crachá do Gestor, lê no portal do parceiro (só leitura, sem login):
//  * o nível do Super e os 3 pilares (avaliações, cancelamentos, pedidos com chamado);
//  * chamados de culpa da loja e pedidos de cada mês (os 4 meses fechados + o mês atual até ontem)
//    e dos últimos 7 dias — é o mesmo número que o iFood usa no Super;
//  * a lista de pedidos com chamado dos últimos 30 dias (o iFood só mostra até ontem).
// De 3 em 3 horas. Meses fechados ficam guardados e não são lidos de novo.
const PORTAL_API = 'https://portal-api.ifood.com.br/next-web-bff';
const SUPER_INTERVALO = 3 * 3600e3;
const diaSP = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);
const somaDias = (dia, n) => new Date(Date.parse(dia + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const fimDoMes = (mes) => somaDias(mesAntes(mes, -1) + '-01', -1);
const mesAntes = (mes, n) => { const d = new Date(Date.UTC(+mes.slice(0, 4), +mes.slice(5) - 1 - n, 1)); return d.toISOString().slice(0, 7); };
const num = (v) => (Number.isFinite(+v) ? +v : null);

async function portalGet(caminho) {
  const r = await fetch(PORTAL_API + caminho, { headers: { Authorization: bearer, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('iFood respondeu ' + r.status);
  const txt = await r.text();
  return txt.trim() ? JSON.parse(txt) : null;   // loja sem dados: o iFood responde vazio
}
// chamados de culpa da loja + pedidos num período (dias inclusivos, até ontem no máximo)
async function periodo(loja, de, ate) {
  const q = `period=CUSTOM&platform=IFOOD&startDay=${de}&finalDay=${ate}`;
  const op = await portalGet(`/merchants/${loja}/performance/operation/handshake?${q}`);
  await sleep(500);
  const sm = await portalGet(`/merchants/${loja}/performance/v2/handshake/summary/detail?${q}`);
  let chamados = 0, atraso = 0;
  for (const s of Array.isArray(op?.report) ? op.report : []) chamados += num(s.merchantResponsibility) || 0;
  for (const r of Array.isArray(op?.byReason) ? op.byReason : []) if (r.isMerchantResponsibility && r.group === 'DELAY') atraso += num(r.total) || 0;
  return { de, ate, pedidos: num(sm?.data?.total?.totalOrders) || 0, chamados, atraso };
}

async function lerSuper() {
  if (!bearer || Date.now() - bearerEm > 3 * 60000 || !lojasVistas.size) return;
  if (Date.now() - (dados.superLidoEm || 0) < SUPER_INTERVALO) return;
  dados.superLidoEm = Date.now(); gravar();
  const hoje = diaSP(), ontem = somaDias(hoje, -1), mesAtual = hoje.slice(0, 7);
  const cache = dados.superMeses || {};
  for (const loja of lojasVistas) {
    try {
      const rep = await portalGet(`/merchants/${loja}/reputation?cycleFilter=CURRENT`);
      if (!rep || !Array.isArray(rep.experienceIndicators)) { await sleep(1500); continue; }   // loja fora do Super (fechada/sem dados)
      const mp = rep.merchantPerformance || {};
      const ind = (Array.isArray(rep?.experienceIndicators) ? rep.experienceIndicators : []).slice(0, 5)
        .map((x) => ({ id: String(x.identifier || '').slice(0, 30), valor: String(x.value || '').slice(0, 10), nivel: num(x.status) }));
      // meses fechados (guardados) + mês atual até ontem
      const c = (cache[loja] = cache[loja] || {});
      const meses = [];
      for (let n = 4; n >= 1; n--) {
        const m = mesAntes(mesAtual, n);
        if (!c[m]) { c[m] = await periodo(loja, m + '-01', fimDoMes(m)); await sleep(800); }
        meses.push({ mes: m, ...c[m], parcial: false });
      }
      if (ontem.slice(0, 7) === mesAtual) meses.push({ mes: mesAtual, ...(await periodo(loja, mesAtual + '-01', ontem)), parcial: true });
      else meses.push({ mes: mesAtual, de: null, ate: null, pedidos: 0, chamados: 0, atraso: 0, parcial: true });
      for (const k of Object.keys(c)) if (k < mesAntes(mesAtual, 6)) delete c[k];
      await sleep(800);
      const semana = await periodo(loja, somaDias(hoje, -7), ontem);
      // lista de pedidos com chamado (30 dias, até ontem)
      const lista = [];
      for (const grupo of ['DELAY', 'AFTER_DELIVERY_ALL']) {
        for (let pg = 0; pg < 5; pg++) {
          await sleep(600);
          const j = await portalGet(`/merchants/${loja}/performance/v2/handshake/orders?period=CUSTOM&platform=IFOOD&startDay=${somaDias(hoje, -30)}&finalDay=${ontem}&page=${pg}&size=100&handshakeGroup=${grupo}`);
          for (const d of Array.isArray(j?.content) ? j.content : []) for (const o of Array.isArray(d.orders) ? d.orders : []) {
            if (!/^[A-Za-z0-9-]{1,80}$/.test(o.orderId || '') || !/^\d{4}-\d\d-\d\d$/.test(d.date || '')) continue;
            lista.push({ id: o.orderId, pedido: String(o.shortId || '').replace(/[^0-9A-Za-z-]/g, '').slice(0, 12), dia: d.date,
              hora: /^\d\d:\d\d$/.test(o.orderTime || '') ? o.orderTime : null, tipo: grupo === 'DELAY' ? 'atraso' : 'pedido' });
          }
          if (j?.last !== false) break;
        }
      }
      const sup = {
        nivel: num(mp.status), elegivel: !!mp.eligibleToSuper, indicadores: ind,
        avaliado: { de: mp.evaluationStartedAt || null, ate: mp.evaluationFinishedAt || null, em: mp.updatedAt || null, pedidos: num(mp.concludedOrdersLastCycle) },
        ciclo: { de: mp.currentCycleStartedAt || null, ate: mp.currentCycleFinishesAt || null },
        meses, semana, ate: ontem,
      };
      const novos = await rpc('ifood_super_gravar', { p_chave: P.chave, p_merchant: loja, p_super: sup, p_chamados: lista.slice(0, 500) });
      log(`Super da loja ${loja.slice(0, 8)}: nível ${sup.nivel ?? '?'}; ${lista.length} chamados no relatório (${novos || 0} novos).`);
    } catch (e) {
      log(`Super da loja ${loja.slice(0, 8)}:`, e.message);
      if (/ 401/.test(e.message)) { bearer = null; dados.superLidoEm = Date.now() - SUPER_INTERVALO + 10 * 60000; break; }
    }
    await sleep(1500);
  }
  dados.superMeses = cache; gravar();
}

// ---------------- colocar o robô dentro da tela ----------------
const CALCO = `
(() => {
  if (window.__roboGestor) return;
  window.__roboGestor = true;
  let seq = 0; const pend = {};
  window.__roboResp = (id, res) => { const p = pend[id]; if (p) { delete pend[id]; p(res); } };
  // nunca espera para sempre: se o programa não responder em 30 s, segue com resposta vazia
  const chamar = (msg) => new Promise((r) => { const id = ++seq; pend[id] = r; setTimeout(() => { if (pend[id]) { delete pend[id]; r(null); } }, 30000); try { window.__roboNode(JSON.stringify({ id, msg })); } catch (e) { delete pend[id]; r(null); } });
  const ouvintes = [];
  window.__roboMudou = (m) => ouvintes.forEach((f) => { try { f(m); } catch (e) {} });
  const cb = (f) => (v) => { if (typeof f === 'function') f(v); };
  window.__roboChrome = {
    storage: {
      local: {
        get: (k, f) => chamar({ op: 'get', k: k === undefined ? null : k }).then((v) => { v = v || {}; cb(f)(v); return v; }),
        set: (o, f) => chamar({ op: 'set', o }).then(() => cb(f)()),
        remove: (k, f) => chamar({ op: 'remove', k }).then(() => cb(f)()),
      },
      onChanged: { addListener: (f) => ouvintes.push(f) },
    },
    runtime: {
      id: 'gestor-desktop',
      sendMessage: (msg, f) => { chamar({ op: 'msg', msg }).then((r) => cb(f)(r)); },
      getManifest: () => ({ version: '${VERSAO}' }),
    },
  };
})();`;

let ultimoRecarregar = 0;
async function injetarSePreciso() {
  const estado = await avaliar(`JSON.stringify({ url: location.href, ja: !!window.__roboGestor, versao: window.__roboVersao || null, sessao: window.__roboSessao || null })`);
  const { url, ja, versao, sessao } = JSON.parse(estado);
  if (!url.startsWith(SITE)) return;
  if (ja && versao === VERSAO && sessao === SESSAO) return;
  if (ja) {
    // a tela ainda tem o robô de outra versão ou de uma rodada anterior deste programa
    // (ele pode ter ficado esperando uma resposta perdida): recarrega a página para trocar
    if (Date.now() - ultimoRecarregar < 2 * 60000) return;
    ultimoRecarregar = Date.now();
    log(versao === VERSAO ? 'O robô da tela era de uma rodada anterior: recarregando a página do Gestor.' : `Trocando o robô do Gestor (versão ${versao || 'antiga'} -> ${VERSAO}): recarregando a página.`);
    await cdp('Page.reload', {});
    return;
  }
  const codigo = ler('config.js') + '\n' + CALCO + '\n' +
    `window.__roboVersao = '${VERSAO}'; window.__roboSessao = '${SESSAO}';\n(function (chrome) {\n${ler('robo.js')}\n})(window.__roboChrome);`;
  await avaliar(codigo);
  log('Robô colocado no Gestor (trabalha por trás, sem mexer na tela).');
}

// ---------------- voltar sozinho para a tela de Pedidos ----------------
// Depois que o PC reinicia, o Gestor às vezes abre na tela "Início" e fica lá.
// Nessa tela o robô não enxerga os pedidos. Se o Gestor ficar 5 min seguidos
// na tela "Início", o robô leva ele de volta para a tela de Pedidos.
// Só mexe na tela "Início": outras telas (Cardápio, Financeiro...) ficam como a equipe deixou.
const TELA_INICIO = '#/home/merchant-dashboard';
const TELA_PEDIDOS = '#/home/order-display';
let noInicioDesde = 0;
async function voltarParaPedidos() {
  let tela;
  try { tela = JSON.parse(await avaliar(`JSON.stringify({ url: location.href, hash: location.hash })`)); } catch { return; }
  if (!tela.url.startsWith(SITE) || !tela.hash.startsWith(TELA_INICIO)) { noInicioDesde = 0; return; }
  if (!noInicioDesde) { noInicioDesde = Date.now(); return; }
  if (Date.now() - noInicioDesde < 5 * 60000) return;
  noInicioDesde = 0;
  await avaliar(`location.hash = '${TELA_PEDIDOS}'`);
  log('O Gestor estava parado na tela "Início" há 5 min: voltei para a tela de Pedidos.');
}

// ---------------- abrir o Gestor com a porta de controle ----------------
let ultimaReabertura = 0, falhas = 0;
const inicio = Date.now();
async function portaResponde() {
  try { await fetch(`http://127.0.0.1:${PORTA}/json/version`, { signal: AbortSignal.timeout(3000) }); return true; } catch { return false; }
}
function abrirGestor() {
  log('Abrindo o Gestor de Pedidos com a porta de controle...');
  try { execFileSync('taskkill', ['/f', '/im', 'Gestor de Pedidos.exe'], { stdio: 'ignore' }); } catch {}
  setTimeout(() => {
    const p = spawn(EXE, [`--remote-debugging-port=${PORTA}`], { detached: true, stdio: 'ignore', windowsHide: false });
    p.unref();
  }, 3000);
  ultimaReabertura = Date.now();
}

async function garantirConexao() {
  if (ws && ws.readyState === 1) return true;
  if (!(await portaResponde())) {
    falhas++;
    // logo que o PC liga, espera 1 min e meio o Gestor abrir sozinho
    const esperandoBoot = Date.now() - inicio < 90000;
    if (!esperandoBoot && falhas >= 2 && Date.now() - ultimaReabertura > 10 * 60000) abrirGestor();
    return false;
  }
  falhas = 0;
  const alvo = await alvoGestor().catch(() => null);
  if (!alvo) return false;
  await conectar(alvo);
  return true;
}

// ---------------- Painel da Loja ----------------
async function rpc(nome, corpo) {
  if (process.env.ROBO_SEM_PAINEL) return null; // só para teste
  const r = await fetch(P.url + '/rest/v1/rpc/' + nome, {
    method: 'POST',
    headers: { apikey: P.chavePublica, 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
    signal: AbortSignal.timeout(15000),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(nome + ' respondeu ' + r.status + ': ' + t.slice(0, 150));
  return t ? JSON.parse(t) : null;
}

async function sinalDeVida() {
  try {
    const gestor = !!dados.vivo && Date.now() - dados.vivo < 2 * 60000;
    const real = !!dados.modoReal;
    const info = { gestor, versao: VERSAO + ' (programa)', local: { pausado: !!dados.pausado, real } };
    const r = await rpc('robo_ifood_ping', { p_chave: P.chave, p_info: info });
    if (!r) return;
    if (!r.definido) {
      await rpc('robo_ifood_definir_pc', { p_chave: P.chave, p_ligado: !dados.pausado, p_modo: real ? 'real' : 'teste' });
    } else {
      const pausado = !r.ligado, modoReal = r.modo === 'real';
      const mud = {};
      if (pausado !== !!dados.pausado) mud.pausado = { newValue: pausado };
      if (modoReal !== real) mud.modoReal = { newValue: modoReal };
      if (Object.keys(mud).length) {
        dados.pausado = pausado; dados.modoReal = modoReal; gravar();
        log('Painel mandou:', pausado ? 'PAUSADO' : 'LIGADO', '/', modoReal ? 'modo REAL' : 'modo TESTE');
        try { await avaliar(`window.__roboMudou && window.__roboMudou(${JSON.stringify(mud)})`); } catch {}
      }
    }
  } catch (e) { log('Painel:', e.message); }
}

// ---------------- aviso no celular quando o robô para ----------------
const minutosDoDia = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
function cfgAviso() { return Object.assign({}, AVISO_PADRAO, dados.avisoConfig || {}); }

async function enviarAviso(texto) {
  const A = cfgAviso();
  try {
    if (A.canal === 'whatsapp' && A.whatsappTelefone && A.whatsappApikey) {
      const url = 'https://api.callmebot.com/whatsapp.php?phone=' + encodeURIComponent(A.whatsappTelefone) +
        '&text=' + encodeURIComponent(texto) + '&apikey=' + encodeURIComponent(A.whatsappApikey);
      const r = await fetch(url);
      return { ok: r.ok, error: r.ok ? null : 'WhatsApp respondeu ' + r.status };
    }
    if (A.canal === 'telegram' && A.telegramToken && A.telegramChatId) {
      const r = await fetch('https://api.telegram.org/bot' + A.telegramToken + '/sendMessage', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: A.telegramChatId, text: texto }),
      });
      return { ok: r.ok, error: r.ok ? null : 'Telegram respondeu ' + r.status };
    }
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
  return { ok: false, error: 'aviso não configurado' };
}

async function vigiar() {
  const A = cfgAviso();
  const b = dados.batida || {};
  const agora = new Date();
  const parado = Math.round((agora - (b.ts || 0)) / 60000);
  if (parado < A.minutosParado) {
    if (dados.alertado) { await enviarAviso('✅ O Robô de Mensagens iFood voltou a funcionar.'); dados.alertado = false; gravar(); }
    return;
  }
  const min = agora.getHours() * 60 + agora.getMinutes();
  if (min < minutosDoDia(A.horaInicio) || min >= minutosDoDia(A.horaFim) || dados.alertado) return;
  if (min - minutosDoDia(A.horaInicio) < A.minutosParado) return;
  const motivo = b.pausado ? 'ele está PAUSADO (Painel ou caixinha do robô).' :
    'confira se o programa Gestor de Pedidos está aberto na tela de Pedidos.';
  const tempo = b.ts && parado < 600 ? `há ${parado} min` : 'desde a abertura';
  const r = await enviarAviso(`⚠️ O Robô de Mensagens iFood está parado ${tempo}: ${motivo}`);
  if (r.ok) { dados.alertado = true; gravar(); }
}

// ---------------- laço principal ----------------
log(`Robô de Mensagens (programa) versão ${VERSAO} iniciado.`);
setInterval(sinalDeVida, 30000);
setInterval(() => vigiar().catch(() => {}), 60000);
setInterval(() => lerAvaliacoes().catch((e) => log('Avaliações:', e.message)), 60000);
setInterval(() => lerSuper().catch((e) => log('Super:', e.message)), 60000);
setInterval(() => enviarRespostas().catch((e) => log('Respostas:', e.message)), 45000);
sinalDeVida();

while (true) {
  try {
    if (await garantirConexao()) { await injetarSePreciso(); await voltarParaPedidos(); }
  } catch (e) {
    log('Aviso:', e.message);
    try { ws?.close(); } catch {}
  }
  await sleep(5000);
}
