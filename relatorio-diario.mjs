// ============================================================
//  Relatório diário da loja (dia anterior) para o WhatsApp
//
//  node relatorio-diario.mjs                -> monta o texto de ONTEM, mostra na tela
//                                              e salva em C:\pc-loja\relatorio-hoje.txt
//  node relatorio-diario.mjs --enviado      -> anota que o relatório de hoje foi enviado
//  node relatorio-diario.mjs --falhou "motivo"
//                                           -> anota a falha e manda aviso no celular
//                                              (sino do Painel) com o resumo do relatório
//
//  Lê do Supabase: vendas_dia (Gcom), ifood_chamados (robô do iFood) e
//  indicadores_dia (TrigON). Grava em relatorio_envios e avisos (seção 27 do acessos.sql).
//  Usa a chave de serviço do config.env (só existe no PC da loja).
// ============================================================
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const PASTA = path.dirname(fileURLToPath(import.meta.url));
const ARQ_TEXTO = path.join(PASTA, 'relatorio-hoje.txt');
const CIB = '9523911c-6841-469f-9253-a732789b6125'; // China in Box no iFood

const env = Object.fromEntries(
  fs.readFileSync(path.join(PASTA, 'config.env'), 'utf8').split(/\r?\n/)
    .filter((l) => l.includes('=') && !l.trim().startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const U = env.SUPABASE_URL, K = env.SUPABASE_SERVICE_KEY;
const H = { apikey: K, Authorization: 'Bearer ' + K, 'Content-Type': 'application/json' };

async function ler(p) {
  const r = await fetch(U + '/rest/v1/' + p, { headers: H });
  if (!r.ok) throw new Error(`Supabase ${r.status} em ${p.split('?')[0]}`);
  return r.json();
}
async function gravar(tabela, linha, upsert) {
  const r = await fetch(U + '/rest/v1/' + tabela + (upsert ? '?on_conflict=' + upsert : ''), {
    method: 'POST',
    headers: { ...H, Prefer: (upsert ? 'resolution=merge-duplicates,' : 'resolution=ignore-duplicates,') + 'return=minimal' },
    body: JSON.stringify(linha),
  });
  if (!r.ok) throw new Error(`Supabase ${r.status} ao gravar ${tabela}: ${await r.text()}`);
}

// ---------- datas no horário de Brasília ----------
const agoraBR = new Date(Date.now() - 3 * 3600e3);
const hoje = new Date(Date.UTC(agoraBR.getUTCFullYear(), agoraBR.getUTCMonth(), agoraBR.getUTCDate()));
const dia = (d, n) => new Date(d.getTime() + n * 864e5);
const iso = (d) => d.toISOString().slice(0, 10);
const dm = (d) => iso(d).slice(8, 10) + '/' + iso(d).slice(5, 7);
const ontem = dia(hoje, -1), semana = dia(hoje, -8);
const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const real = (n) => Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (a, b) => {
  if (!b) return '';
  const p = Math.round((a - b) / b * 100);
  return p >= 0 ? `🔺 +${p}%` : `🔻 −${Math.abs(p)}%`;
};

async function chamados(d) {
  const de = new Date(d.getTime() + 3 * 3600e3).toISOString(), ate = new Date(d.getTime() + 27 * 3600e3).toISOString();
  const l = await ler(`ifood_chamados?select=tipo,merchant_id&aberto_em=gte.${de}&aberto_em=lt.${ate}`);
  return {
    atraso: l.filter((c) => c.merchant_id === CIB && c.tipo === 'atraso').length,
    problema: l.filter((c) => c.merchant_id === CIB && c.tipo !== 'atraso').length,
    outras: l.filter((c) => c.merchant_id !== CIB).length,
  };
}

async function montar() {
  const [v] = await ler(`vendas_dia?select=*&dia=eq.${iso(ontem)}`);
  const [s] = await ler(`vendas_dia?select=*&dia=eq.${iso(semana)}`);
  const ch = await chamados(ontem), chS = await chamados(semana);
  const [ind] = await ler(`indicadores_dia?select=saida_s,entrega_s&loja=ilike.*ALPHAVILLE*&data=eq.${iso(ontem)}`).catch(() => []);
  const faltando = [];
  if (!v) faltando.push('as vendas de ontem não chegaram do Gcom');

  const L = [`📊 *China in Box Alphaville*`, `Relatório de ${DIAS[ontem.getUTCDay()]}, ${dm(ontem)}`];
  if (v) {
    L.push('', `💰 *Faturamento: R$ ${real(v.vl_fat)}*`);
    if (s) L.push(`${pct(v.vl_fat, s.vl_fat)} vs ${DIAS[semana.getUTCDay()]} ${dm(semana)} (R$ ${real(s.vl_fat)})`);
    L.push('', `🛵 *Por canal*`);
    const g = {};
    for (const o of v.origem || []) {
      const n = /IFOOD/.test(o.origem) ? 'iFood' : /BALC/.test(o.origem) ? 'Balcão' : /SAL/.test(o.origem) ? 'Salão'
        : /TELE|FONE/.test(o.origem) ? 'Telefone' : /ALPHACODE/.test(o.origem) ? 'App/site próprio' : o.origem;
      g[n] = g[n] || { v: 0, q: 0 };
      g[n].v += Number(o.valor_vendas); g[n].q += Number(o.qt_vendas);
    }
    for (const [n, x] of Object.entries(g).sort((a, b) => b[1].v - a[1].v)) L.push(`• ${n}: R$ ${real(x.v)} (${x.q} ped.)`);
    L.push('', `🧾 *Pedidos: ${v.tc}*${s ? '  ' + pct(v.tc, s.tc) : ''}`);
    L.push(`🎯 *Ticket médio: R$ ${real(v.tm)}*${s ? '  ' + pct(v.tm, s.tm) : ''}`);
  }
  L.push('', `⏰ *Chamados de atraso (iFood): ${ch.atraso}*  (semana passada: ${chS.atraso})`);
  if (ch.problema) L.push(`⚠️ Reclamações de problema no pedido: ${ch.problema}`);
  if (ch.outras) L.push(`Outras marcas (Gokei/Pokes): ${ch.outras} chamado(s)`);
  if (ind?.saida_s) L.push(`⏱️ Saída média ${Math.floor(ind.saida_s / 60)} min · entrega ${Math.floor(ind.entrega_s / 60)} min`);
  L.push('', `❌ Cancelados: ainda sem dado no Painel`);
  if (v && s && s.tc < 80) L.push('', `ℹ️ Obs.: ${dm(semana)} foi um dia fraco (${s.tc} pedidos), por isso a comparação fica alta.`);
  if (faltando.length) L.push('', `⚠️ Faltando: ${faltando.join('; ')}`);

  const resumo = v
    ? `${dm(ontem)}: R$ ${real(v.vl_fat)}${s ? ' (' + pct(v.vl_fat, s.vl_fat).replace(/🔺 |🔻 /, '') + ')' : ''} · ${v.tc} pedidos · ticket R$ ${real(v.tm)} · ${ch.atraso} chamados de atraso`
    : `${dm(ontem)}: vendas não chegaram do Gcom · ${ch.atraso} chamados de atraso`;
  return { texto: L.join('\n'), resumo, faltando };
}

async function avisar(titulo, texto, chave) {
  await gravar('avisos', { guia: 'vendas', tipo: 'relatorio', titulo: titulo.slice(0, 120), texto: texto.slice(0, 400), chave }, null);
}

// anota o resultado do dia (se a tabela ainda não existir, só avisa na tela e segue)
async function anotar(linha) {
  try { await gravar('relatorio_envios', linha, 'dia'); return true; }
  catch (e) { console.error('Aviso: não deu para anotar em relatorio_envios (' + e.message + ')'); return false; }
}

const SUGESTAO = 'Sugestão: mandar o relatório pelo Telegram (já usado pelo JARVIS) ou só pelo aviso do celular, que não depende do WhatsApp Web nem do app Claude aberto.';

async function main() {
  const modo = process.argv[2] || '';
  if (modo === '--enviado') {
    if (await anotar({ dia: iso(hoje), ok: true, motivo: null, enviado_em: new Date().toISOString() }))
      console.log('Anotado: relatório de ' + iso(hoje) + ' enviado.');
    return;
  }
  const r = await montar();
  fs.writeFileSync(ARQ_TEXTO, r.texto, 'utf8');

  if (modo === '--falhou') {
    const motivo = (process.argv[3] || 'motivo não informado').slice(0, 150);
    const [antes] = await ler(`relatorio_envios?select=ok,motivo&dia=eq.${iso(dia(hoje, -1))}`).catch(() => []);
    const repetiu = antes && antes.ok === false && antes.motivo === motivo;
    await anotar({ dia: iso(hoje), ok: false, motivo, enviado_em: new Date().toISOString() });
    const texto = `${motivo}${repetiu ? ' (2º dia seguido! ' + SUGESTAO + ')' : ''}\n${r.resumo}`;
    await avisar(repetiu ? '⚠️ Relatório falhou de novo (2º dia)' : '⚠️ Relatório não foi para o WhatsApp', texto, 'relatorio-falha-' + iso(hoje));
    console.log('Falha anotada e aviso mandado ao celular:\n' + texto);
    return;
  }

  // modo normal: mostra o texto; se faltou dado, já avisa no celular
  if (r.faltando.length) {
    await avisar('⚠️ Relatório de hoje saiu incompleto', `Faltando: ${r.faltando.join('; ')}\n${r.resumo}`, 'relatorio-faltando-' + iso(hoje)).catch(() => {});
  }
  console.log(r.texto);
  console.log('\n[salvo em ' + ARQ_TEXTO + ']' + (r.faltando.length ? ' [FALTANDO: ' + r.faltando.join('; ') + ']' : ''));
}

main().catch((e) => { console.error('ERRO: ' + e.message); process.exit(1); });
