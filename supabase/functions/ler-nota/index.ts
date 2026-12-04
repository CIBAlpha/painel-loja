// Função "ler-nota" (Supabase Edge Function): recebe a foto/PDF da nota, pede ao Gemini (Google)
// que leia e devolve valor, data, fornecedor e descrição. O que foi lido fica guardado em
// "leituras_nota"; o lançamento da despesa usa esse registro (não dá para trocar pela tela).
//
// Segredos (Supabase > Edge Functions > Secrets), nunca no GitHub:
//   GEMINI_API_KEY  = chave criada em aistudio.google.com
//   GEMINI_MODEL    = (opcional) nome do modelo; se faltar ou o Google aposentar, tenta os da lista MODELOS
import { createClient } from 'npm:@supabase/supabase-js@2';
import { dataValida, escolherTotal, num } from './total.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const TIPOS = ['mercado', 'horti', 'carnes', 'embalagens', 'limpeza', 'gas', 'manutencao', 'utensilios', 'uniforme', 'entregas', 'outros'];
const MIMES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
// O Google aposenta modelos de tempos em tempos: tenta em ordem, pulando os que não existem mais (erro 404)
const MODELOS = ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest', 'gemini-flash-lite-latest'];

const PROMPT = `Você lê notas fiscais, cupons e comprovantes de compra brasileiros de um restaurante.
Responda SOMENTE um JSON com este formato (use null quando não aparecer; NÃO invente):
{
  "fornecedor": "nome da loja/empresa que vendeu (nome fantasia se houver)",
  "data": "aaaa-mm-dd (data da compra/emissão)",
  "itens": [{"descricao": "texto do item", "valor": 0.00}],
  "rodape": [{"rotulo": "texto da linha como está", "valor": 0.00}],
  "valor_total": 0.00,
  "valor_pago": 0.00,
  "troco": 0.00,
  "descricao_curta": "resumo do que foi comprado, até 80 letras",
  "tipo_sugerido": "um destes: ${TIPOS.join(', ')}"
}
Cuidados:
- "valor" de cada item é o VALOR TOTAL DO ITEM (última coluna), não o preço unitário.
- Em "rodape" copie TODAS as linhas depois dos itens (subtotal, desconto, total, valor a pagar, dinheiro, cartão, pix, troco, tributos), cada uma com o número que está NA MESMA LINHA, mesmo que pareça desalinhado.
- "valor_total" é o total da compra. NUNCA use o dinheiro entregue pelo cliente como total.
- Números como número JSON com ponto decimal (ex.: 17.75).
- tipo_sugerido: horti = frutas/verduras/legumes; embalagens = descartáveis, potes, sacolas; entregas = combustível, motoboy; gas = botijão de gás.`;

const resp = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return resp({ erro: 'Use POST' }, 405);
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const servico = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? Deno.env.get('SUPABASE_SECRET_KEY');
    if (!servico) return resp({ erro: 'Função sem a chave de serviço do Supabase.' }, 500);
    const admin = createClient(url, servico, { auth: { persistSession: false } });

    // Quem chamou? Precisa estar logado e ter a guia "despesas" (ou ser administrador)
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: u } = await admin.auth.getUser(jwt);
    if (!u?.user) return resp({ erro: 'Faça login de novo.' }, 401);
    const { data: perfil } = await admin.from('usuarios').select('admin,guias').eq('user_id', u.user.id).maybeSingle();
    if (!perfil || !(perfil.admin || (perfil.guias || []).includes('despesas'))) return resp({ erro: 'Sem permissão.' }, 403);

    const chave = Deno.env.get('GEMINI_API_KEY');
    if (!chave) return resp({ erro: 'A leitura por IA ainda não foi configurada.' }, 503);

    const { arquivo, tipo } = await req.json();
    if (typeof arquivo !== 'string' || !MIMES.includes(tipo)) return resp({ erro: 'Envie uma foto (JPG/PNG) ou PDF.' }, 400);
    if (arquivo.length > 10_000_000) return resp({ erro: 'Arquivo grande demais para ler.' }, 413);

    const corpo = JSON.stringify({
      contents: [{ parts: [{ text: PROMPT }, { inline_data: { mime_type: tipo, data: arquivo } }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0 },
    });
    const lista = [...new Set([Deno.env.get('GEMINI_MODEL'), ...MODELOS].filter(Boolean) as string[])];
    let g: Response | null = null, modelo = '';
    for (const m of lista) {
      modelo = m;
      g = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': chave }, body: corpo,
      });
      if (g.status !== 404) break;
      console.error('modelo indisponível', m);
    }
    if (!g) return resp({ erro: 'A IA não conseguiu ler agora.' }, 502);
    if (!g.ok) {
      const det = (await g.text()).slice(0, 300);
      console.error('gemini', g.status, det);
      return resp({ erro: g.status === 429 ? 'Limite grátis da IA atingido por agora. Preencha à mão.' : 'A IA não conseguiu ler agora.' }, 502);
    }
    const gj = await g.json();
    const texto: string = gj?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text || '').join('') || '';
    let lido: Record<string, unknown>;
    try { lido = JSON.parse(texto.replace(/^```(json)?\s*|\s*```$/g, '')); } catch { return resp({ erro: 'A IA não entendeu a nota.' }, 502); }

    const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const corta = (v: unknown, n: number) => { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return t ? t.slice(0, n) : null; };
    const resultado = {
      valor: escolherTotal(lido as never),
      data: dataValida(lido.data, hoje),
      fornecedor: corta(lido.fornecedor, 120),
      descricao: corta(lido.descricao_curta, 300),
      tipo_sugerido: TIPOS.includes(String(lido.tipo_sugerido)) ? String(lido.tipo_sugerido) : null,
      ia: { modelo, valor_total: num(lido.valor_total), valor_pago: num(lido.valor_pago), troco: num(lido.troco), itens: Array.isArray(lido.itens) ? lido.itens.length : 0 },
    };
    const { data: reg, error } = await admin.from('leituras_nota').insert({ uid: u.user.id, resultado }).select('id').single();
    if (error) { console.error(error); return resp({ erro: 'Não consegui guardar a leitura.' }, 500); }
    return resp({ id: reg.id, ...resultado });
  } catch (e) {
    console.error(e);
    return resp({ erro: 'Erro inesperado na leitura.' }, 500);
  }
});
