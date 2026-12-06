// TrigON (Trigo) -> Power BI: login, chave do relatório e consulta. Só leitura.
// API NÃO OFICIAL (observada na tela do TrigON); pode mudar sem aviso.
// Nunca registra login, senha nem token.

const BASE = 'https://trigoonline.com.br';
const CLUSTER_PADRAO = 'https://wabi-brazil-south-b-primary-redirect.analysis.windows.net';
const form = (o) => new URLSearchParams(o).toString();
async function jsonDe(r, onde) {
  const t = await r.text();
  try { return JSON.parse(t); } catch (e) { throw new Error(`${onde}: resposta inesperada (http ${r.status})`); }
}

export class SenhaRecusada extends Error {}

// ---------- login ----------
export async function entrar(usuario, senha) {
  const r = await fetch(BASE + '/ashx/auth/starter.ashx', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ method: 'auth', data: JSON.stringify({ USER_LOGIN: usuario, USER_PASSWORD: senha }) }),
  });
  const tok = r.headers.get('x-user-token');
  let j = null; try { j = JSON.parse(await r.text()); } catch (e) {}
  const st = String((j && j.STATUS) || '');
  if (st === 'OK' && tok) {
    return { tok, pessoa: j.PERSON && j.PERSON.PERSON_ID, sistema: String(j.SYSTEM_MAIN && j.SYSTEM_MAIN.SYSTEM_ID) };
  }
  if (/WRONGPASSW|NOUSRFOUND|USERINVALID|USERBLOKED|USERINACTIVED|USERNOK|PASSEXPIRED|CHANGEPASSWORD|NEWPASSWOR/.test(st)) {
    throw new SenhaRecusada(`TrigON recusou o login (${st})`);
  }
  throw new Error(`Login do TrigON falhou (http ${r.status}${st ? ', ' + st : ''})`);
}

// ---------- relatórios ----------
export async function relatorios(s) {
  const r = await fetch(BASE + '/ashx/Intelligence/reports.ashx', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Bearer ' + s.tok, 'X-User-System': s.sistema },
    body: form({ method: 'ListHeaders' }),
  });
  const hs = await jsonDe(r, 'Lista de relatórios');
  const out = {};
  // Primeiro os "Relatórios de Franqueado" (filtram pelo login); outro relatório com o mesmo nome não troca.
  const lista = (Array.isArray(hs) ? hs : []).sort((a, b) => (b.REPORT_HEADER_NAME === 'Relatórios de Franqueado') - (a.REPORT_HEADER_NAME === 'Relatórios de Franqueado'));
  for (const h of lista) for (const x of h.REPORTs || []) if (x.REPORT_TYPE === 'PBI' && !out[x.REPORT_TITLE]) out[x.REPORT_TITLE] = x;
  return out;
}

// Gera a chave do Power BI e lê o modelo. Devolve uma função consultar(query).
export async function abrir(s, rep) {
  const r = await fetch(BASE + '/ashx/Intelligence/reports.ashx', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Bearer ' + s.tok, 'X-User-System': s.sistema },
    body: form({ method: 'genPBI', data: JSON.stringify({ ...rep, REPORT_HEADER: { REPORT_HEADER_CREATEID: s.pessoa } }) }),
  });
  const g = await jsonDe(r, 'Chave do relatório');
  if (!g || !g.embedToken || !g.embedReports) throw new Error('Chave do relatório: TrigON não liberou');
  const et = g.embedToken.token, rid = g.embedReports[0].reportId;
  let cluster = CLUSTER_PADRAO;
  try {
    const c = JSON.parse(Buffer.from(et.split('.')[1], 'base64').toString()).clusterUrl;
    if (/^https:\/\/[\w.-]+\.analysis\.windows\.net\/?$/i.test(c)) cluster = c.replace(/\/$/, '');
  } catch (e) {}
  const H = () => ({ Authorization: 'EmbedToken ' + et, 'Content-Type': 'application/json', ActivityId: crypto.randomUUID(), RequestId: crypto.randomUUID() });
  const me = await jsonDe(await fetch(`${cluster}/explore/reports/${rid}/modelsAndExploration?preferReadOnlySession=true`, { headers: H() }), 'Modelo do Power BI');
  const model = me.models[0];
  return async function consultar({ from, select, where = [] }) {
    const q = { version: '1.0.0', queries: [{ Query: { Commands: [{ SemanticQueryDataShapeCommand: {
      Query: { Version: 2, From: from, Select: select, Where: where },
      Binding: { Primary: { Groupings: [{ Projections: select.map((_, i) => i) }] }, DataReduction: { DataVolume: 4, Primary: { Window: { Count: 30000 } } }, Version: 1 },
    } }] }, QueryId: '', ApplicationContext: { DatasetId: model.dbName, Sources: [{ ReportId: rid }] } }], cancelQueries: [], modelId: model.id };
    const x = await fetch(`${cluster}/explore/querydata?synchronous=true`, { method: 'POST', headers: H(), body: JSON.stringify(q) });
    if (!x.ok) throw new Error(`Power BI http ${x.status}`);
    const linhas = decodificar(await jsonDe(x, 'Consulta do Power BI'));
    if (linhas.erro) throw new Error('Power BI: ' + linhas.erro);
    if (linhas.incompleto) throw new Error('Power BI: resultado incompleto');
    return linhas;
  };
}

// ---------- montar consulta ----------
export const fonte = (nome, entidade) => ({ Name: nome, Entity: entidade, Type: 0 });
const ref = (src, p) => ({ Expression: { SourceRef: { Source: src } }, Property: p });
export const coluna = (src, p) => ({ Column: ref(src, p), Name: `${src}.${p}` });
export const medida = (src, p) => ({ Measure: ref(src, p), Name: `${src}.${p}` });
export const entreDatas = (src, p, de, ate) => ({ Condition: { Between: { Expression: { Column: ref(src, p) },
  LowerBound: { Literal: { Value: `datetime'${de}T00:00:00'` } }, UpperBound: { Literal: { Value: `datetime'${ate}T00:00:00'` } } } } });
export const igual = (src, p, valor) => ({ Condition: { In: { Expressions: [{ Column: ref(src, p) }],
  Values: [[{ Literal: { Value: `'${String(valor).replace(/'/g, "''")}'` } }]] } } });

// ---------- conversões ----------
// Tempo vem "como relógio" num número: 2635 = 00:26:35.
export function relogioParaSeg(v) {
  const n = numero(v); if (n == null) return null;
  const s = Math.sign(n) || 1, a = Math.abs(Math.round(n));
  return s * (Math.floor(a / 10000) * 3600 + (Math.floor(a / 100) % 100) * 60 + (a % 100));
}
export function numero(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = Number(String(v).replace(/[DLM]$/, ''));
  return Number.isFinite(n) ? n : null;
}
export const dataISO = (ms) => (ms == null ? null : new Date(numero(ms)).toISOString().slice(0, 10));

// ---------- decodificador "DSR" do Power BI (função pura) ----------
export function decodificar(resp) {
  const falha = (m) => Object.assign([], { erro: m });
  const data = resp && resp.results && resp.results[0] && resp.results[0].result && resp.results[0].result.data;
  if (!data) return falha('sem dados ' + JSON.stringify(resp && (resp.error || resp)).slice(0, 300));
  const ds = data.dsr && data.dsr.DS && data.dsr.DS[0];
  if (!ds) return falha('sem DS ' + JSON.stringify(data.dsr || {}).slice(0, 300));
  if (ds['odata.error']) return falha(JSON.stringify(ds['odata.error']).slice(0, 400));
  const dicts = ds.ValueDicts || {};
  const rows = (ds.PH && ds.PH[0] && ds.PH[0].DM0) || [];
  const nomes = ((data.descriptor && data.descriptor.Select) || []).map((s) => s.Name);
  let schema = null, prev = [];
  const out = [];
  for (const row of rows) {
    if (row.S) schema = row.S;
    if (!schema) continue;
    const R = row.R || 0, N = row['Ø'] || 0, C = row.C || [];
    const vals = []; let ci = 0;
    for (let i = 0; i < schema.length; i++) {
      if (R & (1 << i)) vals[i] = prev[i];
      else if (N & (1 << i)) vals[i] = null;
      else { let v = C[ci++]; if (schema[i].DN && typeof v === 'number') v = (dicts[schema[i].DN] || [])[v]; vals[i] = v; }
    }
    prev = vals;
    const o = {}; schema.forEach((s, i) => { o[nomes[i] || s.N] = vals[i]; });
    out.push(o);
  }
  out.incompleto = !!ds.RT;
  return out;
}
