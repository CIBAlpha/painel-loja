-- Resumo de vendas para robôs de conversa (OpenBot/WhatsApp)
-- Uma função só de leitura que devolve um texto pronto com as vendas de hoje.
-- Quem chama precisa de uma chave cadastrada em bot_chaves. Não altera nada.

create table if not exists public.bot_chaves (
  chave     text primary key,
  nome      text,
  criado_em timestamptz not null default now()
);
alter table public.bot_chaves enable row level security;  -- sem regras: ninguém lê pela internet

create or replace function public.resumo_vendas(chave text) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  s record; c jsonb; txt text;
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  meta numeric := 200000;  -- mesma meta do Painel
  fat numeric; mes numeric;
  brl text;
begin
  if chave is null or not exists (select 1 from public.bot_chaves b where b.chave = resumo_vendas.chave) then
    raise exception 'Chave inválida';
  end if;
  select * into s from public.vendas_snapshot order by coletado_em desc limit 1;
  if not found then return 'Ainda não há dados de vendas.'; end if;
  c := s.dados -> 'comparativo';
  fat := case when s.dia = hoje then coalesce((c->0->>'vl_fat')::numeric, 0) else 0 end;
  mes := greatest(coalesce((c->4->>'vl_fat')::numeric, 0), fat);  -- no dia 1 o Gcom ainda não somou o mês
  txt := 'China in Box Alphaville — vendas de hoje (' || to_char(hoje, 'DD/MM') || ')' || chr(10)
    || '• Faturamento até agora: ' || public.fmt_brl(fat) || chr(10);
  if s.dia = hoje then
    txt := txt
      || '• Pedidos: ' || coalesce(c->0->>'tc', '0') || chr(10)
      || '• Ticket médio: ' || public.fmt_brl((c->0->>'tm')::numeric) || chr(10)
      || '• Mesmo dia da semana passada fechou em: ' || public.fmt_brl((c->1->>'vl_fat')::numeric) || chr(10);
  else
    txt := txt || '• A loja ainda não registrou vendas hoje.' || chr(10);
  end if;
  txt := txt
    || '• Ontem: ' || public.fmt_brl((c->2->>'vl_fat')::numeric) || chr(10)
    || '• Mês até hoje: ' || public.fmt_brl(mes) || ' (' || round(mes / meta * 100) || '% da meta de ' || public.fmt_brl(meta) || ')' || chr(10)
    || 'Fonte: Gcom, atualizado a cada 15 min. Última atualização às '
    || to_char(s.coletado_em at time zone 'America/Sao_Paulo', 'HH24:MI') || '.';
  return txt;
end $$;

create or replace function public.fmt_brl(v numeric) returns text
language sql immutable as $$
  select 'R$ ' || translate(to_char(coalesce(v, 0), 'FM999,999,990.00'), ',.', '.,');
$$;

revoke all on function public.resumo_vendas(text) from public;
grant execute on function public.resumo_vendas(text) to anon, authenticated;

-- A chave do robô NÃO fica neste arquivo (o repositório é público).
-- Para criar uma: insert into public.bot_chaves (chave, nome) values ('<senha>', 'OpenBot WhatsApp');
-- Para cortar o acesso: delete from public.bot_chaves where nome = 'OpenBot WhatsApp';
