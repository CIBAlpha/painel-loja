-- Painel da Loja: logins, guias e permissões (+ Lista do Mercado)
-- Cole tudo isto no Supabase em: SQL Editor > New query > Run
-- Pode rodar mais de uma vez sem problema.
--
-- Como funciona:
--   * cada login tem uma linha em "usuarios" com as guias que pode abrir
--     (vendas, mercado, etiquetas) e se é administrador;
--   * o administrador vê tudo e é o único que muda acessos (guia "Usuários" do Painel);
--   * as regras ficam aqui no banco: quem não tem a guia não lê os dados,
--     mesmo que tente fora do Painel.

-- 1) Quem é quem
create table if not exists public.usuarios (
  user_id   uuid primary key references auth.users(id) on delete cascade,
  email     text,
  nome      text,
  admin     boolean not null default false,
  guias     text[]  not null default '{}',
  criado_em timestamptz not null default now()
);

-- 2) Todo login novo ganha uma linha automaticamente (sem acesso a nada até o admin liberar)
create or replace function public.novo_usuario() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.usuarios (user_id, email, nome)
  values (new.id, new.email, coalesce(nullif(trim(new.raw_user_meta_data->>'nome'), ''), split_part(new.email, '@', 1)))
  on conflict (user_id) do nothing;
  return new;
end $$;
drop trigger if exists ao_criar_usuario on auth.users;
create trigger ao_criar_usuario after insert on auth.users
  for each row execute function public.novo_usuario();

-- 3) Cadastra os logins que já existem
insert into public.usuarios (user_id, email, nome)
select id, email, split_part(email, '@', 1) from auth.users
on conflict (user_id) do nothing;

-- Primeira vez: quem era "gerente" no Etiqueta Fácil vira administrador;
-- a conta do computador da loja fica só com o Etiqueta Fácil.
-- (Só mexe em quem ainda não tem nenhum acesso, para não desfazer ajustes do admin.)
update public.usuarios u set admin = true, guias = array['vendas','mercado','etiquetas']
from public.etq_membros m
where m.user_id = u.user_id and m.papel = 'gerente' and u.guias = '{}' and not u.admin;

update public.usuarios u set guias = array['etiquetas']
from public.etq_membros m
where m.user_id = u.user_id and m.papel = 'loja' and u.guias = '{}' and not u.admin;

-- Garantia: se ninguém virou administrador, o primeiro login criado vira.
update public.usuarios set admin = true, guias = array['vendas','mercado','etiquetas']
where user_id = (select id from auth.users order by created_at limit 1)
  and not exists (select 1 from public.usuarios where admin);

-- 4) Funções que as regras usam
create or replace function public.sou_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select admin from public.usuarios where user_id = auth.uid()), false);
$$;

create or replace function public.tenho_guia(g text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select admin or g = any(guias) from public.usuarios where user_id = auth.uid()), false);
$$;

-- Só o admin muda acessos. Também liga/desliga o acesso ao Etiqueta Fácil.
create or replace function public.salvar_acesso(p_user uuid, p_nome text, p_admin boolean, p_guias text[])
returns void language plpgsql security definer set search_path = public as $$
declare g text[];
begin
  if not public.sou_admin() then
    raise exception 'Só o administrador pode mudar acessos';
  end if;
  if p_user = auth.uid() and not p_admin then
    raise exception 'Você não pode tirar o seu próprio acesso de administrador';
  end if;
  select coalesce(array_agg(distinct x), '{}') into g
  from unnest(coalesce(p_guias, '{}')) as x
  where x in ('vendas','mercado','etiquetas');

  update public.usuarios
     set nome = coalesce(nullif(trim(p_nome), ''), nome), admin = p_admin, guias = g
   where user_id = p_user;
  if not found then raise exception 'Usuário não encontrado'; end if;

  if p_admin or 'etiquetas' = any(g) then
    insert into public.etq_membros (user_id, loja_id, papel)
    values (p_user, 'alphaville', case when p_admin or 'vendas' = any(g) then 'gerente' else 'loja' end)
    on conflict (user_id, loja_id) do update set papel = excluded.papel;
  else
    delete from public.etq_membros where user_id = p_user;
  end if;
end $$;
revoke all on function public.salvar_acesso(uuid, text, boolean, text[]) from public, anon;
grant execute on function public.salvar_acesso(uuid, text, boolean, text[]) to authenticated;

-- 5) Segurança da tabela de usuários: cada um vê a própria linha; o admin vê todas.
--    Ninguém altera direto: só pela função salvar_acesso.
alter table public.usuarios enable row level security;
drop policy if exists "ver usuarios" on public.usuarios;
create policy "ver usuarios" on public.usuarios for select to authenticated
  using (user_id = auth.uid() or public.sou_admin());

-- 6) Vendas: só quem tem a guia "vendas" (ou é admin) lê.
do $$
declare t text;
begin
  foreach t in array array['vendas_snapshot','vendas_dia','robo_status','vendas_produtos'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop policy if exists "leitura logado" on public.%I', t);
      execute format('drop policy if exists "bloqueia conta etiquetas" on public.%I', t);
      execute format('drop policy if exists "guia vendas" on public.%I', t);
      execute format('create policy "guia vendas" on public.%I for select to authenticated using (public.tenho_guia(''vendas''))', t);
    end if;
  end loop;
end $$;

-- 7) Lista do Mercado
create table if not exists public.mercado_itens (
  id         bigserial primary key,
  texto      text not null check (char_length(texto) between 1 and 80),
  qtd        text check (qtd is null or char_length(qtd) <= 30),
  pedido_em  timestamptz not null default now(),
  pedido_por text,
  pego_em    timestamptz,
  pego_por   text
);
alter table public.mercado_itens enable row level security;
drop policy if exists "guia mercado" on public.mercado_itens;
create policy "guia mercado" on public.mercado_itens for all to authenticated
  using (public.tenho_guia('mercado')) with check (public.tenho_guia('mercado'));

-- A lista atualiza sozinha na tela de todo mundo
do $$
begin
  alter publication supabase_realtime add table public.mercado_itens;
exception when duplicate_object then null;
          when undefined_object then null;
end $$;

-- 8) Botão "Atualizar agora" (só admin): o Painel grava um pedido aqui;
--    o vigia do PC da loja vê o pedido, roda o robô na hora e marca como atendido.
--    A rotina de 15 em 15 minutos continua igual.
create table if not exists public.robo_pedidos (
  id          bigserial primary key,
  pedido_em   timestamptz not null default now(),
  pedido_por  text,
  iniciado_em timestamptz,
  atendido_em timestamptz,
  ok          boolean
);
alter table public.robo_pedidos enable row level security;
drop policy if exists "admin pede" on public.robo_pedidos;
create policy "admin pede" on public.robo_pedidos for insert to authenticated with check (public.sou_admin());
drop policy if exists "admin ve" on public.robo_pedidos;
create policy "admin ve" on public.robo_pedidos for select to authenticated using (public.sou_admin());
