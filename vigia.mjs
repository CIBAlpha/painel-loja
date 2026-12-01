// Vigia do botão "Atualizar agora" do Painel
// Roda a cada 1 minuto (Agendador do Windows). Se o administrador apertou o botão,
// roda o robô (coletar.mjs) na hora. Não mexe na rotina de 15 em 15 minutos.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PASTA = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY']) {
  env[k] = (env[k] || '').trim();
  if (!env[k]) { console.error('Falta', k, 'no config.env'); process.exit(1); }
}
const SB = env.SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/robo_pedidos';
const KEY = env.SUPABASE_SERVICE_KEY;
const H = {
  apikey: KEY,
  ...(KEY.startsWith('sb_') ? {} : { Authorization: 'Bearer ' + KEY }),
  'Content-Type': 'application/json',
};
const agora = () => new Date().toISOString();
const atras = (min) => new Date(Date.now() - min * 60e3).toISOString();

async function api(url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { ...H, ...(opt.headers || {}) } });
  if (!r.ok) throw new Error(`Supabase ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : r.json();
}

// Trava: se outro vigia ainda está rodando o robô, não faz nada
const TRAVA = path.join(PASTA, 'vigia.trava');
try { if (Date.now() - fs.statSync(TRAVA).mtimeMs < 5 * 60e3) process.exit(0); } catch {}

// Pedidos dos últimos 10 min, ainda não atendidos (e que ninguém começou nos últimos 5 min)
const busca = `${SB}?select=id&atendido_em=is.null&pedido_em=gte.${atras(10)}` +
  `&or=(iniciado_em.is.null,iniciado_em.lt.${atras(5)})&order=pedido_em.asc`;
let pedidos;
try { pedidos = await api(busca); } catch (e) { console.error('Sem conexão:', e.message); process.exit(0); }
if (!pedidos.length) process.exit(0);

// Bem na hora da rotina de 15 min (:00, :15, :30, :45) o robô normal já está rodando:
// espera o próximo minuto para não abrir dois Chromes no Gcom ao mesmo tempo.
const minuto = new Date().getMinutes();
if (minuto % 15 < 2) { console.log('Rotina de 15 min rodando agora; tento no próximo minuto.'); process.exit(0); }

const ids = pedidos.map((p) => p.id).join(',');
fs.writeFileSync(TRAVA, agora());
try {
  await api(`${SB}?id=in.(${ids})`, { method: 'PATCH', body: JSON.stringify({ iniciado_em: agora() }) });
  console.log('Pedido(s)', ids, '— rodando o robô agora...');
  const ok = await new Promise((resolve) => {
    const filho = spawn(process.execPath, ['--env-file=config.env', 'coletar.mjs'], {
      cwd: PASTA, env: { ...process.env, FORCAR: '1' }, stdio: 'inherit', windowsHide: true,
    });
    const limite = setTimeout(() => { filho.kill(); resolve(false); }, 4 * 60e3);
    filho.on('exit', (code) => { clearTimeout(limite); resolve(code === 0); });
    filho.on('error', () => { clearTimeout(limite); resolve(false); });
  });
  await api(`${SB}?id=in.(${ids})`, { method: 'PATCH', body: JSON.stringify({ atendido_em: agora(), ok }) });
  console.log(ok ? 'OK, atualizado.' : 'O robô deu erro (veja ultimo-vigia.txt).');
} finally {
  try { fs.unlinkSync(TRAVA); } catch {}
}
