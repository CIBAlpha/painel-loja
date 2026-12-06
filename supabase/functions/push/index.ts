// Função "push" (Supabase Edge Function): manda os avisos do sino 🔔 para o celular (notificação).
// Publicar com "Verify JWT" DESLIGADO: a própria função confere quem chamou.
//   { acao: 'chave' }   pessoa logada → chave pública do servidor (criada sozinha na 1ª vez)
//   { acao: 'teste' }   pessoa logada → manda uma notificação de teste para os celulares dela
//   { acao: 'enviar' }  o banco (gatilho dos avisos), com o segredo de push_config → manda os avisos pendentes
// A chave privada nasce e fica só no banco (push_config, sem acesso pela tela). Nada de segredo no GitHub.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { enviar, novasChaves } from './webpush.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-push-segredo',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const CONTATO = 'https://cibalpha.github.io/painel-loja/';
const ABA = { ifood: 'ifood', escala: 'escala', equipe: 'atestados', admin: 'escala', indicadores: 'indicadores', manutencao: 'manutencao', manutencao_gerir: 'manutencao' } as Record<string, string>;
const resp = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return resp({ erro: 'Use POST' }, 405);
  try {
    const servico = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? Deno.env.get('SUPABASE_SECRET_KEY');
    if (!servico) return resp({ erro: 'Função sem a chave de serviço do Supabase.' }, 500);
    const db = createClient(Deno.env.get('SUPABASE_URL')!, servico, { auth: { persistSession: false } });
    const { acao } = await req.json().catch(() => ({}));

    // chaves do servidor (criadas na primeira vez)
    let { data: cfg } = await db.from('push_config').select('*').eq('id', 1).maybeSingle();
    if (!cfg) return resp({ erro: 'Falta preparar o banco (push_config).' }, 500);
    if (!cfg.vapid_publica) {
      const k = await novasChaves();
      const { data } = await db.from('push_config').update({ vapid_publica: k.publica, vapid_privada: k.privada })
        .eq('id', 1).is('vapid_publica', null).select('*').maybeSingle();
      cfg = data || (await db.from('push_config').select('*').eq('id', 1).single()).data;
    }
    const vapid = { publica: cfg.vapid_publica, privada: cfg.vapid_privada, contato: CONTATO };

    const mandar = async (lista: { endpoint: string; p256dh: string; auth: string }[], dados: unknown) => {
      let ok = 0;
      for (const ins of lista) {
        try {
          const st = await enviar(ins, dados, vapid);
          if (st === 404 || st === 410) await db.from('push_inscricoes').delete().eq('endpoint', ins.endpoint);
          else if (st >= 200 && st < 300) { ok++; await db.from('push_inscricoes').update({ ultimo_ok: new Date().toISOString(), falhas: 0 }).eq('endpoint', ins.endpoint); }
          else await db.rpc('push_falhou', { p_endpoint: ins.endpoint });
        } catch (_) { await db.rpc('push_falhou', { p_endpoint: ins.endpoint }); }
      }
      return ok;
    };

    if (acao === 'enviar') {
      if (!cfg.segredo || req.headers.get('x-push-segredo') !== cfg.segredo) return resp({ erro: 'Sem permissão.' }, 403);
      // pega (e marca) os avisos dos últimos 15 min que ainda não foram para o celular
      const { data: avisos } = await db.rpc('push_pegar_avisos');
      if (!avisos?.length) return resp({ enviados: 0 });
      const { data: usuarios } = await db.from('usuarios').select('user_id,admin,guias');
      const { data: inscricoes } = await db.from('push_inscricoes').select('endpoint,p256dh,auth,user_id');
      let total = 0;
      for (const a of avisos) {
        const quem = new Set((usuarios || []).filter((u) => u.admin || (u.guias || []).includes(a.guia)).map((u) => u.user_id));
        const lista = (inscricoes || []).filter((i) => quem.has(i.user_id));
        total += await mandar(lista, { titulo: a.titulo, texto: a.texto || '', url: './#' + (ABA[a.guia] || ''), tag: 'aviso-' + a.id });
      }
      return resp({ enviados: total });
    }

    // daqui para baixo: pessoa logada
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: u } = await db.auth.getUser(jwt);
    if (!u?.user) return resp({ erro: 'Faça login de novo.' }, 401);

    if (acao === 'chave') return resp({ chave: vapid.publica });
    if (acao === 'teste') {
      const { data: lista } = await db.from('push_inscricoes').select('endpoint,p256dh,auth').eq('user_id', u.user.id);
      if (!lista?.length) return resp({ erro: 'Este usuário ainda não ligou os avisos em nenhum celular.' }, 400);
      const ok = await mandar(lista, { titulo: '🔔 Teste do Painel', texto: 'Pronto! Os avisos do sino vão chegar aqui.', url: './', tag: 'teste' });
      return resp({ enviados: ok, celulares: lista.length });
    }
    return resp({ erro: 'Ação desconhecida' }, 400);
  } catch (e) {
    return resp({ erro: String((e as Error)?.message || e).slice(0, 200) }, 500);
  }
});
