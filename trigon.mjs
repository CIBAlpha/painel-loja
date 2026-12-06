// Robô dos Indicadores do TrigON (só leitura) — roda no PC da loja.
//   node --env-file=config.env --env-file=trigon.env trigon.mjs [rotina|rebusca|manual]
// rotina  (8h):      regrava os últimos 7 dias (60 na primeira vez) e avisa no sino se falhar.
// rebusca (9h–13h):  só busca se o dia de ontem ainda não chegou; não avisa.
// manual:            igual à rotina, sem aviso no sino.
// Só a loja de Alphaville: Osasco (e qualquer outra) é descartada na própria consulta.
// Nunca registra login, senha, token nem nome de cliente.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, statSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as T from './trigon-lib.mjs';

const VERSAO = '1.0.0';
const env = process.env;
for (const k of Object.keys(env)) if (/^(TRIGON_|SUPABASE_)/.test(k) && typeof env[k] === 'string') env[k] = env[k].trim();
const ORIGEM = ['rotina', 'rebusca', 'manual'].includes(process.argv[2]) ? process.argv[2] : 'rotina';
const LOJA = 'alphaville';
const NOME_TRIGON = env.TRIGON_LOJA || 'CHINA IN BOX RUA ALPHAVILLE';
const PASTA = fileURLToPath(new URL('.', import.meta.url));
const ESTADO = PASTA + 'trigon-estado.json';
const TRAVA = PASTA + 'trigon.trava';
const log = (...a) => console.log(new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }), ...a);

for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY']) if (!env[k]) { log(`Falta ${k} no config.env`); process.exit(1); }
const SB = env.SUPABASE_URL.replace(/\/$/, '');

// ---------- datas (Brasília) ----------
const hojeSP = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const somaDias = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// ---------- Supabase (chave de serviço, só no PC) ----------
async function supa(caminho, { method = 'GET', body, prefer } = {}) {
  const r = await fetch(`${SB}/rest/v1/${caminho}`, {
    method,
    headers: {
      apikey: env.SUPABASE_SERVICE_KEY,
      ...(env.SUPABASE_SERVICE_KEY.startsWith('sb_') ? {} : { Authorization: 'Bearer ' + env.SUPABASE_SERVICE_KEY }),
      'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`Banco (${caminho.split('?')[0]}): ${r.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}
const upsert = (tabela, linhas, conflito) => linhas.length
  ? supa(`${tabela}?on_conflict=${conflito}`, { method: 'POST', body: linhas, prefer: 'resolution=merge-duplicates,return=minimal' })
  : null;
async function avisar(titulo, texto, tipo, sempre = false) {
  if (ORIGEM !== 'rotina' && !sempre) return;
  try {
    await supa('avisos?on_conflict=chave', { method: 'POST', prefer: 'resolution=ignore-duplicates,return=minimal',
      body: [{ guia: 'indicadores', tipo: 'trigon', titulo: titulo.slice(0, 120), texto: String(texto || '').slice(0, 400), chave: `trigon-${hojeSP()}-${tipo}` }] });
  } catch (e) { log('Não consegui avisar no sino:', e.message); }
}
async function registrar(ok, motivo, avisos, paineis, de, ate) {
  try {
    await supa('indicadores_busca', { method: 'POST', prefer: 'return=minimal',
      body: [{ loja: LOJA, origem: ORIGEM, ok, motivo: motivo ? String(motivo).slice(0, 300) : null, avisos, paineis_ok: paineis, de, ate }] });
  } catch (e) { log('Não consegui registrar a busca:', e.message); }
}

// ---------- estado local: senha recusada ----------
const lerEstado = () => { try { return JSON.parse(readFileSync(ESTADO, 'utf8')); } catch { return {}; } };
const gravarEstado = (o) => writeFileSync(ESTADO, JSON.stringify(o, null, 2));
const impressao = () => createHash('sha256').update(`${env.TRIGON_USUARIO}\n${env.TRIGON_SENHA}`).digest('hex');

// ---------- leitura dos 3 relatórios ----------
const intOuNull = (v) => { const n = T.numero(v); return n == null ? null : Math.round(n); };
const dec = (v, casas) => { const n = T.numero(v); return n == null ? null : Number(n.toFixed(casas)); };

async function lerTempos(sessao, reps, de, ate) {
  const c = await T.abrir(sessao, reps['Tempos']);
  const M = ['Pedidos', 'TMA', 'TMP', 'TME', 'TMS', 'TEE'];
  const linhas = await c({ from: [T.fonte('c', 'Calendário'), T.fonte('r', 'Restaurante'), T.fonte('m', 'Medidas')],
    select: [T.coluna('c', 'Data'), T.coluna('r', 'Restaurante'), ...M.map((m) => T.medida('m', m))],
    where: [T.entreDatas('c', 'Data', de, ate), T.igual('r', 'Restaurante', NOME_TRIGON)] });
  const agora = new Date().toISOString();
  return linhas.filter((x) => x['r.Restaurante'] === NOME_TRIGON && x['c.Data'] != null).map((x) => ({
    loja: LOJA, data: T.dataISO(x['c.Data']), pedidos: intOuNull(x['m.Pedidos']),
    atendimento_s: T.relogioParaSeg(x['m.TMA']), producao_s: T.relogioParaSeg(x['m.TMP']), expedicao_s: T.relogioParaSeg(x['m.TME']),
    saida_s: T.relogioParaSeg(x['m.TMS']), entrega_s: T.relogioParaSeg(x['m.TEE']), tempos_em: agora,
  }));
}

async function lerNps(sessao, reps, de, ate) {
  const c = await T.abrir(sessao, reps['Avaliações e NPS']);
  const onde = [T.entreDatas('c', 'Date', de, ate), T.igual('r', 'Restaurante', NOME_TRIGON)];
  const dias = await c({ from: [T.fonte('c', 'dCalendario'), T.fonte('r', 'Restaurante'), T.fonte('m', '_Medidas')],
    select: [T.coluna('c', 'Date'), T.coluna('r', 'Restaurante'), ...['Avaliações', 'NPS', 'Promotores', 'Neutros', 'Detratores'].map((x) => T.medida('m', x))],
    where: onde });
  const agora = new Date().toISOString();
  const linhas = dias.filter((x) => x['r.Restaurante'] === NOME_TRIGON && x['c.Date'] != null).map((x) => {
    const av = intOuNull(x['m.Avaliações']) || 0;
    // Dia só com neutros vem com NPS em branco: é NPS 0, não "sem dado".
    return { loja: LOJA, data: T.dataISO(x['c.Date']), avaliacoes: av,
      nps: av ? (dec(x['m.NPS'], 1) ?? 0) : null,
      promotores: av ? (intOuNull(x['m.Promotores']) || 0) : null, neutros: av ? (intOuNull(x['m.Neutros']) || 0) : null,
      detratores: av ? (intOuNull(x['m.Detratores']) || 0) : null, nps_em: agora };
  });
  const brutos = await c({ from: [T.fonte('c', 'dCalendario'), T.fonte('r', 'Restaurante'), T.fonte('a', 'Avaliações'), T.fonte('m', '_Medidas')],
    select: [T.coluna('c', 'Date'), T.coluna('a', 'Tag'), T.coluna('a', 'Observação'), T.medida('m', 'NPS')],
    where: onde });
  const porTexto = new Map();
  for (const x of brutos) {
    const texto = String(x['a.Observação'] || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
    const data = T.dataISO(x['c.Date']);
    if (!texto || !data) continue;
    const k = data + '|' + texto;
    const nps = T.numero(x['m.NPS']);
    const nota = nps == null ? 0 : nps >= 50 ? 100 : nps <= -50 ? -100 : 0; // em branco = neutro
    const o = porTexto.get(k) || { loja: LOJA, data, nota, assuntos: [], texto };
    const tag = String(x['a.Tag'] || '').trim().slice(0, 60);
    if (tag && !o.assuntos.includes(tag)) o.assuntos.push(tag);
    porTexto.set(k, o);
  }
  return { linhas, comentarios: [...porTexto.values()] };
}

async function lerFidelidade(sessao, reps, de, ate) {
  // Este relatório NÃO filtra pelo login (traz a rede toda): o filtro pelo nome da loja é obrigatório.
  const c = await T.abrir(sessao, reps['Fidelidade']);
  const M = ['Clientes', 'Pedidos Identificados', 'Pedidos Identificados (%)', 'Fat. Líquido', 'Fat. Líquido Identificados', 'Clientes com Resgate', 'Frequência', 'Margem/Cliente'];
  const linhas = await c({ from: [T.fonte('c', '[D] Calendário'), T.fonte('r', '[D] Restaurante'), T.fonte('m', 'Medidas')],
    select: [T.coluna('c', 'Data'), T.coluna('r', 'Restaurante'), ...M.map((x) => T.medida('m', x))],
    where: [T.entreDatas('c', 'Data', de, ate), T.igual('r', 'Restaurante', NOME_TRIGON)] });
  const agora = new Date().toISOString();
  return linhas.filter((x) => x['r.Restaurante'] === NOME_TRIGON && x['c.Data'] != null).map((x) => {
    let pct = dec(x['m.Pedidos Identificados (%)'], 4);
    if (pct != null && (pct < 0 || pct > 1)) pct = null;
    return { loja: LOJA, data: T.dataISO(x['c.Data']), clientes: intOuNull(x['m.Clientes']),
      pedidos_identificados: intOuNull(x['m.Pedidos Identificados']), identificados_pct: pct,
      fat_liquido: dec(x['m.Fat. Líquido'], 2), fat_identificado: dec(x['m.Fat. Líquido Identificados'], 2),
      clientes_resgate: intOuNull(x['m.Clientes com Resgate']), frequencia: dec(x['m.Frequência'], 3),
      margem_cliente: dec(x['m.Margem/Cliente'], 2), fidelidade_em: agora };
  });
}

// ---------- principal ----------
async function principal() {
  const ontem = somaDias(hojeSP(), -1);
  if (!env.TRIGON_USUARIO || !env.TRIGON_SENHA) {
    log('Falta o login do TrigON no trigon.env.');
    await avisar('Indicadores: falta o login do TrigON', 'Preencha usuário e senha no arquivo C:\\pc-loja\\trigon.env.', 'sem-login');
    return registrar(false, 'Sem login do TrigON no PC', [], [], null, null);
  }
  const est = lerEstado();
  if (est.recusada && est.recusada === impressao()) {
    log('A senha do TrigON já foi recusada antes. Troque no trigon.env para tentar de novo.');
    return;
  }

  if (ORIGEM === 'rebusca') {
    const r = await supa(`indicadores_dia?select=data&loja=eq.${LOJA}&data=eq.${ontem}&tempos_em=not.is.null`);
    if (r && r.length) { log('Ontem já está gravado; nada a fazer.'); return; }
  }
  const tem = await supa(`indicadores_dia?select=data&loja=eq.${LOJA}&tempos_em=not.is.null&limit=1`);
  const dias = tem && tem.length ? 7 : 60;
  const de = somaDias(ontem, -(dias - 1)), ate = ontem;
  log(`Robô TrigON ${VERSAO} (${ORIGEM}): buscando ${de} a ${ate}.`);

  let sessao;
  try { sessao = await T.entrar(env.TRIGON_USUARIO, env.TRIGON_SENHA); }
  catch (e) {
    if (e instanceof T.SenhaRecusada) {
      gravarEstado({ ...est, recusada: impressao(), recusadaEm: new Date().toISOString() });
      log(e.message, '— não vou tentar de novo até a senha mudar.');
      // senha recusada sempre avisa (uma vez por dia, pela chave do aviso)
      await avisar('Indicadores: TrigON recusou a senha', 'O robô parou de tentar para não bloquear a conta. Atualize a senha no arquivo C:\pc-loja\trigon.env.', 'senha', true);
      return registrar(false, 'TrigON recusou a senha', [], [], de, ate);
    }
    throw e;
  }
  if (est.recusada) { delete est.recusada; delete est.recusadaEm; gravarEstado(est); }

  const reps = await T.relatorios(sessao);
  const ok = [], avisos = [];
  const passo = async (nome, fn) => {
    try { await fn(); ok.push(nome); }
    catch (e) { avisos.push(`${nome}: ${e.message}`.slice(0, 200)); log(`Falhou ${nome}:`, e.message); }
  };
  await passo('tempos', async () => {
    const l = await lerTempos(sessao, reps, de, ate);
    if (!l.length) throw new Error(`nenhum dado da loja "${NOME_TRIGON}" (o nome mudou no TrigON?)`);
    await upsert('indicadores_dia', l, 'loja,data');
    log(`Tempos: ${l.length} dia(s).`);
  });
  await passo('nps', async () => {
    const { linhas, comentarios } = await lerNps(sessao, reps, de, ate);
    await upsert('indicadores_dia', linhas, 'loja,data');
    // comentários do período: troca tudo (só porque o relatório respondeu)
    await supa(`indicadores_comentarios?loja=eq.${LOJA}&data=gte.${de}&data=lte.${ate}`, { method: 'DELETE', prefer: 'return=minimal' });
    if (comentarios.length) await supa('indicadores_comentarios', { method: 'POST', body: comentarios, prefer: 'return=minimal' });
    log(`NPS: ${linhas.length} dia(s), ${comentarios.length} comentário(s).`);
  });
  await passo('fidelidade', async () => {
    const l = await lerFidelidade(sessao, reps, de, ate);
    await upsert('indicadores_dia', l, 'loja,data');
    log(`Fidelidade: ${l.length} dia(s).`);
  });

  // limpeza: mais de 400 dias sai
  const corte = somaDias(ontem, -400);
  await supa(`indicadores_dia?loja=eq.${LOJA}&data=lt.${corte}`, { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {});
  await supa(`indicadores_comentarios?loja=eq.${LOJA}&data=lt.${corte}`, { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {});

  const tudoOk = ok.length === 3;
  await registrar(tudoOk, tudoOk ? null : ok.length ? 'Alguns relatórios falharam' : 'Nenhum relatório respondeu', avisos, ok, de, ate);
  if (!tudoOk && ORIGEM !== 'rebusca') await avisar('Indicadores: falha na busca do TrigON', avisos.join(' · '), 'falha');
  log(tudoOk ? 'Pronto.' : `Terminou com falha em: ${avisos.join(' | ')}`);
}

// uma busca por vez (a trava vence em 15 min)
if (existsSync(TRAVA) && Date.now() - statSync(TRAVA).mtimeMs < 15 * 60000) { log('Já existe uma busca rodando.'); process.exit(0); }
writeFileSync(TRAVA, String(process.pid));
try { await principal(); }
catch (e) {
  log('Erro:', e.message);
  await registrar(false, e.message, [], [], null, null);
  await avisar('Indicadores: falha na busca do TrigON', e.message, 'falha');
  process.exitCode = 1;
} finally { try { unlinkSync(TRAVA); } catch {} }
