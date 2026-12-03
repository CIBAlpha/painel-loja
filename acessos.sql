-- Painel da Loja: logins, guias e permissões (+ Lista do Mercado)
-- Cole tudo isto no Supabase em: SQL Editor > New query > Run
-- Pode rodar mais de uma vez sem problema.
--
-- Como funciona:
--   * cada login tem uma linha em "usuarios" com as guias que pode abrir
--     (vendas, mercado, etiquetas, ifood) e se é administrador;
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
  where x in ('vendas','mercado','etiquetas','ifood','os','os_pagar');
  if 'os_pagar' = any(g) and not 'os' = any(g) then g := g || 'os'::text; end if; -- quem paga também vê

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

-- 9) Sala iFood: robô de mensagens do iFood (extensão do Chrome no PC da loja)
--    * o Painel liga/desliga o robô e escolhe "teste" ou "envio de verdade" (só admin);
--    * a extensão dá "sinal de vida" a cada minuto e registra cada mensagem;
--    * a extensão entra com uma chave própria (fica na tabela robo_ifood_chave,
--      que só o admin enxerga). Ela não consegue ler mais nada do banco.
create table if not exists public.robo_ifood_estado (
  id           int primary key default 1 check (id = 1),
  ligado       boolean not null default false,
  modo         text    not null default 'teste' check (modo in ('teste','real')),
  alterado_em  timestamptz,
  alterado_por text,
  visto_em     timestamptz,
  info         jsonb
);
insert into public.robo_ifood_estado (id) values (1) on conflict (id) do nothing;

create table if not exists public.robo_ifood_chave (
  id    int primary key default 1 check (id = 1),
  chave uuid not null default gen_random_uuid()
);
insert into public.robo_ifood_chave (id) values (1) on conflict (id) do nothing;

create table if not exists public.robo_ifood_msgs (
  id         bigserial primary key,
  enviado_em timestamptz not null default now(),
  pedido     text,
  loja       text,
  tipo       text not null,
  modo       text,
  ok         boolean not null default true,
  erro       text
);
alter table public.robo_ifood_msgs drop constraint if exists robo_ifood_msgs_tipo_check;
alter table public.robo_ifood_msgs add constraint robo_ifood_msgs_tipo_check check (tipo in ('rota','avaliacao','quase'));
create index if not exists robo_ifood_msgs_quando_idx on public.robo_ifood_msgs (enviado_em desc);

alter table public.robo_ifood_estado enable row level security;
alter table public.robo_ifood_chave  enable row level security;
alter table public.robo_ifood_msgs   enable row level security;
drop policy if exists "guia ifood" on public.robo_ifood_estado;
create policy "guia ifood" on public.robo_ifood_estado for select to authenticated using (public.tenho_guia('ifood'));
drop policy if exists "guia ifood" on public.robo_ifood_msgs;
create policy "guia ifood" on public.robo_ifood_msgs for select to authenticated using (public.tenho_guia('ifood'));
drop policy if exists "so admin" on public.robo_ifood_chave;
create policy "so admin" on public.robo_ifood_chave for select to authenticated using (public.sou_admin());

-- Botão ligar/desligar e modo (só admin)
create or replace function public.robo_ifood_definir(p_ligado boolean, p_modo text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.sou_admin() then raise exception 'Só o administrador pode ligar ou desligar o robô'; end if;
  if p_modo not in ('teste','real') then raise exception 'Modo inválido'; end if;
  update public.robo_ifood_estado
     set ligado = p_ligado, modo = p_modo, alterado_em = now(),
         alterado_por = (select coalesce(nome, email) from public.usuarios where user_id = auth.uid())
   where id = 1;
end $$;
revoke all on function public.robo_ifood_definir(boolean, text) from public, anon;
grant execute on function public.robo_ifood_definir(boolean, text) to authenticated;

-- Sinal de vida da extensão: responde se deve trabalhar e em qual modo
create or replace function public.robo_ifood_ping(p_chave uuid, p_info jsonb default null)
returns json language plpgsql security definer set search_path = public as $$
declare e public.robo_ifood_estado;
begin
  if not exists (select 1 from public.robo_ifood_chave where id = 1 and chave = p_chave) then
    raise exception 'Chave do robô inválida';
  end if;
  update public.robo_ifood_estado set visto_em = now(), info = p_info where id = 1 returning * into e;
  delete from public.robo_ifood_msgs where enviado_em < now() - interval '60 days';
  return json_build_object('ligado', e.ligado, 'modo', e.modo, 'definido', e.alterado_em is not null);
end $$;
revoke all on function public.robo_ifood_ping(uuid, jsonb) from public;
grant execute on function public.robo_ifood_ping(uuid, jsonb) to anon, authenticated;

-- Mudança feita pela caixinha do robô no PC da loja (o Painel acompanha)
create or replace function public.robo_ifood_definir_pc(p_chave uuid, p_ligado boolean, p_modo text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.robo_ifood_chave where id = 1 and chave = p_chave) then
    raise exception 'Chave do robô inválida';
  end if;
  if p_modo not in ('teste','real') then raise exception 'Modo inválido'; end if;
  update public.robo_ifood_estado
     set ligado = p_ligado, modo = p_modo, alterado_em = now(), alterado_por = 'PC da loja'
   where id = 1;
end $$;
revoke all on function public.robo_ifood_definir_pc(uuid, boolean, text) from public;
grant execute on function public.robo_ifood_definir_pc(uuid, boolean, text) to anon, authenticated;

-- Cada mensagem enviada (ou que deu erro) fica registrada
create or replace function public.robo_ifood_registrar(p_chave uuid, p_pedido text, p_loja text, p_tipo text,
  p_modo text default null, p_ok boolean default true, p_erro text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.robo_ifood_chave where id = 1 and chave = p_chave) then
    raise exception 'Chave do robô inválida';
  end if;
  insert into public.robo_ifood_msgs (pedido, loja, tipo, modo, ok, erro)
  values (left(p_pedido, 40), left(p_loja, 80), p_tipo, left(p_modo, 10), coalesce(p_ok, true), left(p_erro, 300));
end $$;
revoke all on function public.robo_ifood_registrar(uuid, text, text, text, text, boolean, text) from public;
grant execute on function public.robo_ifood_registrar(uuid, text, text, text, text, boolean, text) to anon, authenticated;

-- A Sala iFood atualiza sozinha na tela
do $$
begin
  alter publication supabase_realtime add table public.robo_ifood_estado;
exception when duplicate_object then null; when undefined_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.robo_ifood_msgs;
exception when duplicate_object then null; when undefined_object then null;
end $$;

-- 10) OS: pagamentos por Pix para gerente/funcionários (guia "os")
create table if not exists public.os_pessoas (
  id         bigserial primary key,
  nome       text not null check (char_length(nome) between 1 and 60),
  funcao     text check (funcao is null or char_length(funcao) <= 40),
  tipo_chave text not null default 'cpf' check (tipo_chave in ('cpf','celular','email','aleatoria','cnpj')),
  chave_pix  text not null check (char_length(chave_pix) between 3 and 120),
  ativo      boolean not null default true,
  criado_em  timestamptz not null default now()
);
create table if not exists public.os_lancamentos (
  id         bigserial primary key,
  pessoa_id  bigint not null references public.os_pessoas(id),
  descricao  text not null check (char_length(descricao) between 1 and 200),
  valor      numeric(12,2) not null check (valor > 0),
  data       date not null default ((now() at time zone 'America/Sao_Paulo')::date),
  status     text not null default 'pendente' check (status in ('pendente','pago','cancelado')),
  criado_em  timestamptz not null default now(),
  criado_por text,
  pago_em    timestamptz,
  pago_por   text
);
create index if not exists os_lancamentos_data_idx on public.os_lancamentos (data desc);
create index if not exists os_lancamentos_status_idx on public.os_lancamentos (status);
alter table public.os_pessoas     enable row level security;
alter table public.os_lancamentos enable row level security;
drop policy if exists "guia os" on public.os_pessoas;
create policy "guia os" on public.os_pessoas for all to authenticated
  using (public.tenho_guia('os')) with check (public.tenho_guia('os'));
drop policy if exists "guia os" on public.os_lancamentos;
create policy "guia os" on public.os_lancamentos for all to authenticated
  using (public.tenho_guia('os')) with check (public.tenho_guia('os'));

-- 10b) OS simplificada: nome e chave Pix vão direto em cada OS (sem cadastro de pessoas)
alter table public.os_lancamentos alter column pessoa_id drop not null;
alter table public.os_lancamentos add column if not exists nome text check (nome is null or char_length(nome) between 1 and 60);
alter table public.os_lancamentos add column if not exists chave_pix text check (chave_pix is null or char_length(chave_pix) between 3 and 120);

-- 10c) Comprovantes das OS (fotos/PDF do Pix), guardados num cofre privado
alter table public.os_lancamentos add column if not exists comprovante text;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('os-comprovantes', 'os-comprovantes', false, 15728640, array['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'])
on conflict (id) do nothing;
drop policy if exists "os comprovantes" on storage.objects;
create policy "os comprovantes" on storage.objects for all to authenticated
  using (bucket_id = 'os-comprovantes' and public.tenho_guia('os'))
  with check (bucket_id = 'os-comprovantes' and public.tenho_guia('os'));

-- 10d) Papéis da OS:
--   guia "os"       = lança OS e vê tudo (ex.: gerente). Depois de lançada, não altera.
--   guia "os_pagar" = paga, cancela, desfaz e anexa comprovante (admin sempre pode).
drop policy if exists "guia os" on public.os_lancamentos;
drop policy if exists "os ver" on public.os_lancamentos;
drop policy if exists "os lancar" on public.os_lancamentos;
drop policy if exists "os alterar" on public.os_lancamentos;
drop policy if exists "os apagar" on public.os_lancamentos;
create policy "os ver" on public.os_lancamentos for select to authenticated
  using (public.tenho_guia('os') or public.tenho_guia('os_pagar'));
create policy "os lancar" on public.os_lancamentos for insert to authenticated
  with check ((public.tenho_guia('os') or public.tenho_guia('os_pagar'))
              and (public.tenho_guia('os_pagar') or (status = 'pendente' and pago_em is null and comprovante is null)));
create policy "os alterar" on public.os_lancamentos for update to authenticated
  using (public.tenho_guia('os_pagar')) with check (public.tenho_guia('os_pagar'));
create policy "os apagar" on public.os_lancamentos for delete to authenticated
  using (public.tenho_guia('os_pagar'));

drop policy if exists "os comprovantes" on storage.objects;
drop policy if exists "os comprovantes ver" on storage.objects;
drop policy if exists "os comprovantes enviar" on storage.objects;
drop policy if exists "os comprovantes trocar" on storage.objects;
drop policy if exists "os comprovantes apagar" on storage.objects;
create policy "os comprovantes ver" on storage.objects for select to authenticated
  using (bucket_id = 'os-comprovantes' and (public.tenho_guia('os') or public.tenho_guia('os_pagar')));
create policy "os comprovantes enviar" on storage.objects for insert to authenticated
  with check (bucket_id = 'os-comprovantes' and public.tenho_guia('os_pagar'));
create policy "os comprovantes trocar" on storage.objects for update to authenticated
  using (bucket_id = 'os-comprovantes' and public.tenho_guia('os_pagar')) with check (bucket_id = 'os-comprovantes' and public.tenho_guia('os_pagar'));
create policy "os comprovantes apagar" on storage.objects for delete to authenticated
  using (bucket_id = 'os-comprovantes' and public.tenho_guia('os_pagar'));

-- 10e) OS: o banco grava sozinho QUEM lançou e QUEM pagou (pelo login), sem dar para trocar
alter table public.os_lancamentos add column if not exists criado_uid uuid;
create or replace function public.os_quem_lancou() returns trigger
language plpgsql security definer set search_path = public as $$
declare quem text := (select nullif(trim(nome), '') from public.usuarios where user_id = auth.uid());
begin
  if tg_op = 'INSERT' then
    new.criado_uid := auth.uid();
    new.criado_por := coalesce(quem, new.criado_por);
    new.criado_em  := now();
  else
    new.criado_uid := old.criado_uid; new.criado_por := old.criado_por; new.criado_em := old.criado_em;
    if new.status = 'pago' and old.status is distinct from 'pago' then
      new.pago_por := coalesce(quem, new.pago_por); new.pago_em := now();
    end if;
  end if;
  return new;
end $$;
drop trigger if exists os_quem_lancou on public.os_lancamentos;
create trigger os_quem_lancou before insert or update on public.os_lancamentos
  for each row execute function public.os_quem_lancou();

-- 10f) OS v2: categoria, foto da nota (quem lança pode anexar) e atualização ao vivo
alter table public.os_lancamentos add column if not exists categoria text not null default 'outros'
  check (categoria in ('gas','mercado','manutencao','transporte','limpeza','outros'));
alter table public.os_lancamentos add column if not exists nota text;
drop policy if exists "os comprovantes enviar" on storage.objects;
create policy "os comprovantes enviar" on storage.objects for insert to authenticated
  with check (bucket_id = 'os-comprovantes' and (public.tenho_guia('os_pagar') or (public.tenho_guia('os') and name like 'nota/%')));
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'os_lancamentos') then
    alter publication supabase_realtime add table public.os_lancamentos;
  end if;
end $$;

-- 11) Mercado v2: item urgente + histórico de compras (valor só o admin vê)
alter table public.mercado_itens add column if not exists urgente boolean not null default false;
create table if not exists public.mercado_compras (
  id        bigserial primary key,
  feita_em  timestamptz not null default now(),
  feita_por text,
  total     numeric(12,2) check (total is null or total >= 0),
  itens     jsonb not null default '[]'::jsonb,
  auto      boolean not null default false
);
alter table public.mercado_compras enable row level security;
drop policy if exists "mercado compras registrar" on public.mercado_compras;
drop policy if exists "mercado compras ver" on public.mercado_compras;
drop policy if exists "mercado compras apagar" on public.mercado_compras;
create policy "mercado compras registrar" on public.mercado_compras for insert to authenticated with check (public.tenho_guia('mercado'));
create policy "mercado compras ver" on public.mercado_compras for select to authenticated using (public.sou_admin());
create policy "mercado compras apagar" on public.mercado_compras for delete to authenticated using (public.sou_admin());
