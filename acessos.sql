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
  where x in ('vendas','mercado','etiquetas','ifood','os','os_pagar','manutencao','manutencao_gerir','despesas','equipe','escala','atestados','indicadores');
  if 'os_pagar' = any(g) and not 'os' = any(g) then g := g || 'os'::text; end if; -- quem paga também vê
  if 'manutencao_gerir' = any(g) and not 'manutencao' = any(g) then g := g || 'manutencao'::text; end if; -- quem decide também vê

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

-- 12) Manutenção: chamados (conserto/compra) com fotos e conversa, preventiva e prestadores
--   guia "manutencao"       = abre chamados, conversa e vê a agenda e os prestadores (ex.: gerente)
--   guia "manutencao_gerir" = muda situação/prioridade, cadastra prestadores e preventivas,
--                             vê valores e Pix (admin sempre pode)
create table if not exists public.manut_prestadores (
  id         bigserial primary key,
  nome       text not null check (char_length(nome) between 2 and 80),
  ramo       text not null check (char_length(ramo) between 2 and 40),
  telefone   text check (telefone is null or char_length(telefone) <= 40),
  contato    text check (contato is null or char_length(contato) <= 80),
  email      text check (email is null or (char_length(email) <= 120 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  obs        text check (obs is null or char_length(obs) <= 500),
  ativo      boolean not null default true,
  criado_em  timestamptz not null default now()
);
create unique index if not exists manut_prestadores_nome_uk on public.manut_prestadores (lower(nome));
-- Pix fica numa tabela à parte: só quem decide vê
create table if not exists public.manut_prestador_pix (
  prestador_id bigint primary key references public.manut_prestadores(id) on delete cascade,
  chave_pix    text not null check (char_length(chave_pix) between 3 and 120)
);

create table if not exists public.manut_chamados (
  id            bigserial primary key,
  tipo          text not null check (tipo in ('manutencao','compra')),
  item          text not null check (char_length(item) between 3 and 80),
  descricao     text not null check (char_length(descricao) between 5 and 1000),
  prioridade    text not null default 'media' check (prioridade in ('baixa','media','alta','urgente')),
  status        text not null default 'aberto'
                check (status in ('aberto','analise','aguardando','aprovado','comprado','execucao','concluido','cancelado')),
  fotos         text[] not null default '{}' check (coalesce(array_length(fotos, 1), 0) <= 6),
  compra_ref    text check (compra_ref is null or char_length(compra_ref) <= 200),
  prestador_id  bigint references public.manut_prestadores(id) on delete set null,
  chave_envio   uuid not null,
  aberto_em     timestamptz not null default now(),
  aberto_por    text,
  aberto_uid    uuid,
  atualizado_em timestamptz not null default now(),
  atualizado_por text,
  finalizado_em timestamptz
);
create unique index if not exists manut_chamados_envio_uk on public.manut_chamados (aberto_uid, chave_envio); -- toque duplo não cria dois
create index if not exists manut_chamados_status_idx on public.manut_chamados (status, aberto_em desc);

create table if not exists public.manut_mensagens (
  id          bigserial primary key,
  chamado_id  bigint not null references public.manut_chamados(id) on delete cascade,
  texto       text check (texto is null or char_length(texto) <= 1000),
  fotos       text[] not null default '{}' check (coalesce(array_length(fotos, 1), 0) <= 6),
  auto        boolean not null default false,
  autor       text,
  autor_uid   uuid,
  em          timestamptz not null default now(),
  check (auto or nullif(trim(texto), '') is not null or coalesce(array_length(fotos, 1), 0) > 0)
);
create index if not exists manut_mensagens_chamado_idx on public.manut_mensagens (chamado_id, em);

create table if not exists public.manut_preventivas (
  id           bigserial primary key,
  servico      text not null check (char_length(servico) between 2 and 80),
  prestador_id bigint references public.manut_prestadores(id) on delete set null,
  a_cada_meses int  not null check (a_cada_meses between 1 and 24),
  data_base    date not null,
  obs          text check (obs is null or char_length(obs) <= 500),
  ativo        boolean not null default true,
  criado_em    timestamptz not null default now()
);
-- Valor fica à parte: só quem decide vê
create table if not exists public.manut_preventiva_valores (
  preventiva_id bigint primary key references public.manut_preventivas(id) on delete cascade,
  valor         numeric(12,2) check (valor is null or valor >= 0),
  vezes         int not null default 1 check (vezes between 1 and 12)
);

-- Quem abriu, quem mexeu, data de fim e mensagem automática: o banco grava sozinho (não dá para trocar pela tela)
create or replace function public.manut_chamado_auto() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  quem text := coalesce((select nullif(trim(nome), '') from public.usuarios where user_id = auth.uid()), 'Alguém');
  nst  jsonb := '{"aberto":"Aberto","analise":"Em análise","aguardando":"Aguardando informação","aprovado":"Aprovado","comprado":"Comprado - aguardando chegar","execucao":"Em execução","concluido":"Concluído","cancelado":"Cancelado"}';
  npr  jsonb := '{"baixa":"Baixa","media":"Média","alta":"Alta","urgente":"Urgente"}';
  partes text[] := '{}';
begin
  if tg_op = 'INSERT' then
    new.aberto_uid := auth.uid(); new.aberto_por := quem; new.aberto_em := now();
    new.status := 'aberto'; new.finalizado_em := null; new.compra_ref := null; new.prestador_id := null;
    new.atualizado_em := now(); new.atualizado_por := quem;
    return new;
  end if;
  new.aberto_uid := old.aberto_uid; new.aberto_por := old.aberto_por; new.aberto_em := old.aberto_em; new.chave_envio := old.chave_envio;
  if new.status in ('concluido','cancelado') then
    if old.status not in ('concluido','cancelado') then new.finalizado_em := now(); else new.finalizado_em := old.finalizado_em; end if;
  else
    new.finalizado_em := null;
  end if;
  if new.status is distinct from old.status then partes := partes || format('situação para "%s"', nst->>new.status); end if;
  if new.prioridade is distinct from old.prioridade then partes := partes || format('prioridade para "%s"', npr->>new.prioridade); end if;
  if new.compra_ref is distinct from old.compra_ref then
    partes := partes || case when new.compra_ref is null then 'tirou o nº da compra' else format('nº da compra para "%s"', new.compra_ref) end;
  end if;
  if new.prestador_id is distinct from old.prestador_id then
    partes := partes || case when new.prestador_id is null then 'tirou o prestador'
                             else format('prestador para "%s"', (select nome from public.manut_prestadores where id = new.prestador_id)) end;
  end if;
  if array_length(partes, 1) > 0 then
    new.atualizado_em := now(); new.atualizado_por := quem;
    insert into public.manut_mensagens (chamado_id, texto, auto, autor, autor_uid)
    values (new.id, 'Mudou ' || array_to_string(partes, ', ') || '.', true, quem, auth.uid());
  end if;
  return new;
end $$;
drop trigger if exists manut_chamado_auto on public.manut_chamados;
create trigger manut_chamado_auto before insert or update on public.manut_chamados
  for each row execute function public.manut_chamado_auto();

create or replace function public.manut_mensagem_auto() returns trigger
language plpgsql security definer set search_path = public as $$
declare quem text := coalesce((select nullif(trim(nome), '') from public.usuarios where user_id = auth.uid()), 'Alguém');
begin
  if not new.auto then
    new.autor := quem; new.autor_uid := auth.uid(); new.em := now();
    update public.manut_chamados set atualizado_em = now(), atualizado_por = quem where id = new.chamado_id;
  end if;
  return new;
end $$;
drop trigger if exists manut_mensagem_auto on public.manut_mensagens;
create trigger manut_mensagem_auto before insert on public.manut_mensagens
  for each row execute function public.manut_mensagem_auto();

-- Regras de quem pode o quê
alter table public.manut_prestadores        enable row level security;
alter table public.manut_prestador_pix      enable row level security;
alter table public.manut_chamados           enable row level security;
alter table public.manut_mensagens          enable row level security;
alter table public.manut_preventivas        enable row level security;
alter table public.manut_preventiva_valores enable row level security;

drop policy if exists "manut ver" on public.manut_chamados;
drop policy if exists "manut abrir" on public.manut_chamados;
drop policy if exists "manut decidir" on public.manut_chamados;
drop policy if exists "manut apagar" on public.manut_chamados;
create policy "manut ver" on public.manut_chamados for select to authenticated using (public.tenho_guia('manutencao') or public.tenho_guia('manutencao_gerir'));
create policy "manut abrir" on public.manut_chamados for insert to authenticated with check (public.tenho_guia('manutencao') or public.tenho_guia('manutencao_gerir'));
create policy "manut decidir" on public.manut_chamados for update to authenticated using (public.tenho_guia('manutencao_gerir')) with check (public.tenho_guia('manutencao_gerir'));
create policy "manut apagar" on public.manut_chamados for delete to authenticated using (public.tenho_guia('manutencao_gerir'));

drop policy if exists "manut msg ver" on public.manut_mensagens;
drop policy if exists "manut msg escrever" on public.manut_mensagens;
create policy "manut msg ver" on public.manut_mensagens for select to authenticated using (public.tenho_guia('manutencao') or public.tenho_guia('manutencao_gerir'));
create policy "manut msg escrever" on public.manut_mensagens for insert to authenticated
  with check ((public.tenho_guia('manutencao') or public.tenho_guia('manutencao_gerir')) and not auto);

do $$
declare t text;
begin
  foreach t in array array['manut_prestadores','manut_preventivas'] loop
    execute format('drop policy if exists "manut ver" on public.%I', t);
    execute format('drop policy if exists "manut gerir" on public.%I', t);
    execute format('create policy "manut ver" on public.%I for select to authenticated using (public.tenho_guia(''manutencao'') or public.tenho_guia(''manutencao_gerir''))', t);
    execute format('create policy "manut gerir" on public.%I for all to authenticated using (public.tenho_guia(''manutencao_gerir'')) with check (public.tenho_guia(''manutencao_gerir''))', t);
  end loop;
  foreach t in array array['manut_prestador_pix','manut_preventiva_valores'] loop
    execute format('drop policy if exists "manut gerir" on public.%I', t);
    execute format('create policy "manut gerir" on public.%I for all to authenticated using (public.tenho_guia(''manutencao_gerir'')) with check (public.tenho_guia(''manutencao_gerir''))', t);
  end loop;
end $$;

-- Fotos dos chamados: cofre privado (só quem tem a guia vê; ninguém apaga, só quem decide)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('manutencao', 'manutencao', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
drop policy if exists "manut fotos ver" on storage.objects;
drop policy if exists "manut fotos enviar" on storage.objects;
drop policy if exists "manut fotos apagar" on storage.objects;
create policy "manut fotos ver" on storage.objects for select to authenticated
  using (bucket_id = 'manutencao' and (public.tenho_guia('manutencao') or public.tenho_guia('manutencao_gerir')));
create policy "manut fotos enviar" on storage.objects for insert to authenticated
  with check (bucket_id = 'manutencao' and (public.tenho_guia('manutencao') or public.tenho_guia('manutencao_gerir')));
create policy "manut fotos apagar" on storage.objects for delete to authenticated
  using (bucket_id = 'manutencao' and public.tenho_guia('manutencao_gerir'));

-- A lista e a conversa atualizam sozinhas na tela de todo mundo
do $$
declare t text;
begin
  foreach t in array array['manut_chamados','manut_mensagens'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- 13) Despesas: o que sai direto da loja (caixa, cofre, cartão, conta), com foto da nota
--   guia "despesas" = lança e consulta. Só o administrador apaga.
--   A leitura da nota pela IA (função "ler-nota") fica guardada no banco; o lançamento usa
--   o que a IA leu, a não ser que a pessoa marque que a leitura errou (fica registrado).
create table if not exists public.leituras_nota (
  id        bigserial primary key,
  uid       uuid not null,
  em        timestamptz not null default now(),
  resultado jsonb not null
);
alter table public.leituras_nota enable row level security;
drop policy if exists "leitura minha" on public.leituras_nota;
create policy "leitura minha" on public.leituras_nota for select to authenticated
  using (uid = auth.uid() or public.sou_admin()); -- gravar: só a função ler-nota (chave de serviço)

create table if not exists public.despesas (
  id           bigserial primary key,
  data         date not null,
  valor        numeric(12,2) not null check (valor > 0),
  tipo         text not null check (tipo in ('mercado','horti','carnes','embalagens','limpeza','gas','manutencao','utensilios','uniforme','entregas','outros')),
  forma        text not null check (forma in ('caixa','cofre','cartao','conta','outro')),
  fornecedor   text check (fornecedor is null or char_length(fornecedor) <= 120),
  descricao    text check (descricao is null or char_length(descricao) <= 300),
  obs          text check (obs is null or char_length(obs) <= 500),
  notas        text[] not null default '{}' check (coalesce(array_length(notas, 1), 0) <= 5),
  leitura_id   bigint references public.leituras_nota(id) on delete set null,
  corrigida    boolean not null default false,  -- a pessoa disse que a IA leu errado e digitou à mão
  origem       text not null default 'tela' check (origem in ('tela','mercado')),
  mercado_compra_id bigint unique references public.mercado_compras(id) on delete set null,
  chave_envio  uuid,
  criado_em    timestamptz not null default now(),
  criado_por   text,
  criado_uid   uuid
);
create unique index if not exists despesas_envio_uk on public.despesas (criado_uid, chave_envio); -- toque duplo não lança duas
create index if not exists despesas_data_idx on public.despesas (data desc);

create or replace function public.despesa_auto() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  l jsonb;
begin
  new.criado_em := now();
  if new.origem = 'mercado' then return new; end if; -- veio da guia Mercado (gatilho abaixo)
  new.criado_uid := auth.uid();
  new.criado_por := coalesce((select nullif(trim(nome), '') from public.usuarios where user_id = auth.uid()), new.criado_por);
  if coalesce(array_length(new.notas, 1), 0) = 0 and not public.sou_admin() then
    raise exception 'Anexe a foto da nota ou do comprovante.';
  end if;
  if new.leitura_id is not null then
    select resultado into l from public.leituras_nota
     where id = new.leitura_id and uid = auth.uid() and em > now() - interval '2 hours';
    if l is null then new.leitura_id := null;
    elsif not new.corrigida then -- vale o que a IA leu, não o que veio da tela
      if (l->>'valor') is not null and (l->>'valor')::numeric > 0 then new.valor := round((l->>'valor')::numeric, 2); end if;
      if (l->>'data') ~ '^\d{4}-\d{2}-\d{2}$' and (l->>'data')::date <= hoje then new.data := (l->>'data')::date; end if;
      if nullif(trim(l->>'fornecedor'), '') is not null then new.fornecedor := left(trim(l->>'fornecedor'), 120); end if;
    end if;
  end if;
  if new.data > hoje then raise exception 'A data não pode ser no futuro.'; end if;
  if new.data < hoje - 400 then raise exception 'Data muito antiga. Confira o ano.'; end if;
  return new;
end $$;
drop trigger if exists despesa_auto on public.despesas;
create trigger despesa_auto before insert on public.despesas
  for each row execute function public.despesa_auto();

alter table public.despesas enable row level security;
drop policy if exists "despesas ver" on public.despesas;
drop policy if exists "despesas lancar" on public.despesas;
drop policy if exists "despesas apagar" on public.despesas;
create policy "despesas ver" on public.despesas for select to authenticated using (public.tenho_guia('despesas'));
create policy "despesas lancar" on public.despesas for insert to authenticated
  with check (public.tenho_guia('despesas') and origem = 'tela' and mercado_compra_id is null);
create policy "despesas apagar" on public.despesas for delete to authenticated using (public.sou_admin());

-- Anexar a nota depois (ex.: compra que veio da guia Mercado sem cupom). Só acrescenta, não troca.
create or replace function public.despesa_anexar(p_id bigint, p_caminhos text[])
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.tenho_guia('despesas') then raise exception 'Sem permissão'; end if;
  if coalesce(array_length(p_caminhos, 1), 0) = 0 or exists (select 1 from unnest(p_caminhos) c where c !~ '^notas/') then
    raise exception 'Arquivo inválido';
  end if;
  update public.despesas set notas = notas || p_caminhos
   where id = p_id and coalesce(array_length(notas, 1), 0) + array_length(p_caminhos, 1) <= 5;
  if not found then raise exception 'Despesa não encontrada ou com notas demais'; end if;
end $$;
revoke all on function public.despesa_anexar(bigint, text[]) from public, anon;
grant execute on function public.despesa_anexar(bigint, text[]) to authenticated;

-- Notas e comprovantes: cofre privado
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('despesas', 'despesas', false, 15728640, array['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'])
on conflict (id) do nothing;
drop policy if exists "despesas notas ver" on storage.objects;
drop policy if exists "despesas notas enviar" on storage.objects;
drop policy if exists "despesas notas apagar" on storage.objects;
create policy "despesas notas ver" on storage.objects for select to authenticated
  using (bucket_id = 'despesas' and public.tenho_guia('despesas'));
create policy "despesas notas enviar" on storage.objects for insert to authenticated
  with check (bucket_id = 'despesas' and public.tenho_guia('despesas') and name like 'notas/%');
create policy "despesas notas apagar" on storage.objects for delete to authenticated
  using (bucket_id = 'despesas' and public.sou_admin());

-- Compra finalizada na guia Mercado, com valor e "de onde saiu", vira despesa sozinha (tipo Mercado)
alter table public.mercado_compras add column if not exists forma text
  check (forma is null or forma in ('caixa','cofre','cartao','conta','outro'));
create or replace function public.mercado_vira_despesa() returns trigger
language plpgsql security definer set search_path = public as $$
declare lista text;
begin
  if new.auto or new.total is null or new.total <= 0 or new.forma is null then return new; end if;
  select left(string_agg(x->>'texto', ', '), 300) into lista from jsonb_array_elements(new.itens) x;
  insert into public.despesas (data, valor, tipo, forma, descricao, origem, mercado_compra_id, criado_por, obs)
  values ((new.feita_em at time zone 'America/Sao_Paulo')::date, new.total, 'mercado', new.forma,
          coalesce(lista, 'Compra do mercado'), 'mercado', new.id, new.feita_por, 'Lançada pela guia Mercado')
  on conflict (mercado_compra_id) do nothing;
  return new;
end $$;
drop trigger if exists mercado_vira_despesa on public.mercado_compras;
create trigger mercado_vira_despesa after insert on public.mercado_compras
  for each row execute function public.mercado_vira_despesa();

-- 14) Prêmio de meta semanal (dentro da OS)
--   Semana = segunda a domingo. Faturado = soma das vendas do Gcom (vendas_dia) nos 7 dias.
--   Três metas e três prêmios por pessoa; vale a configuração mais recente até a semana.
--   O banco confere a meta AO LANÇAR e DE NOVO AO PAGAR, e não deixa a mesma pessoa
--   receber dois prêmios na mesma semana.
create table if not exists public.premio_metas (
  desde  date primary key check (extract(day from desde) = 1),
  meta1  numeric(12,2) not null check (meta1 > 0),
  meta2  numeric(12,2) not null,
  meta3  numeric(12,2) not null,
  v1     numeric(8,2)  not null check (v1 > 0),
  v2     numeric(8,2)  not null,
  v3     numeric(8,2)  not null,
  check (meta1 < meta2 and meta2 < meta3 and v1 < v2 and v2 < v3)
);
insert into public.premio_metas (desde, meta1, meta2, meta3, v1, v2, v3)
values ('2026-12-01', 50000, 55000, 60000, 50, 75, 100) on conflict (desde) do nothing;
alter table public.premio_metas enable row level security;
drop policy if exists "premio metas ver" on public.premio_metas;
drop policy if exists "premio metas admin" on public.premio_metas;
create policy "premio metas ver" on public.premio_metas for select to authenticated using (public.tenho_guia('os') or public.tenho_guia('os_pagar'));
create policy "premio metas admin" on public.premio_metas for all to authenticated using (public.sou_admin()) with check (public.sou_admin());

alter table public.os_lancamentos drop constraint if exists os_lancamentos_categoria_check;
alter table public.os_lancamentos add constraint os_lancamentos_categoria_check
  check (categoria in ('gas','mercado','manutencao','transporte','limpeza','outros','premio'));
alter table public.os_lancamentos add column if not exists premio_semana date;
create unique index if not exists os_premio_uk on public.os_lancamentos (lower(trim(nome)), premio_semana)
  where categoria = 'premio' and status <> 'cancelado';

-- Conta da semana (uso interno: mostra o faturado). Não é liberada para a tela.
create or replace function public.premio_interno(p_seg date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare m public.premio_metas; fat numeric; dias int; nivel int := 0;
begin
  select * into m from public.premio_metas where desde <= p_seg + 6 order by desde desc limit 1;
  select coalesce(sum(vl_fat), 0), count(*) into fat, dias from public.vendas_dia where dia between p_seg and p_seg + 6;
  if m.desde is not null then
    nivel := case when fat >= m.meta3 - 0.01 then 3 when fat >= m.meta2 - 0.01 then 2 when fat >= m.meta1 - 0.01 then 1 else 0 end;
  end if;
  return jsonb_build_object('seg', p_seg, 'fim', p_seg + 6, 'faturado', round(fat, 2), 'dias', dias, 'tem_meta', m.desde is not null,
    'metas', jsonb_build_array(m.meta1, m.meta2, m.meta3), 'premios', jsonb_build_array(m.v1, m.v2, m.v3), 'nivel', nivel,
    'liberado', case nivel when 3 then m.v3 when 2 then m.v2 when 1 then m.v1 else 0 end);
end $$;
revoke all on function public.premio_interno(date) from public, anon, authenticated;

-- Para a tela: só quem tem a guia Vendas vê quanto faturou; os outros veem só quais metas bateram.
create or replace function public.premio_semana(p_seg date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  if not (public.tenho_guia('os') or public.tenho_guia('os_pagar')) then raise exception 'Sem permissão'; end if;
  if extract(isodow from p_seg) <> 1 then raise exception 'A semana começa na segunda-feira.'; end if;
  r := public.premio_interno(p_seg);
  if not public.tenho_guia('vendas') then r := r - 'faturado'; end if;
  return r;
end $$;
revoke all on function public.premio_semana(date) from public, anon;
grant execute on function public.premio_semana(date) to authenticated;

create or replace function public.os_premio_confere() returns trigger
language plpgsql security definer set search_path = public as $$
declare c jsonb; premios numeric[];
begin
  if new.categoria is distinct from 'premio' then return new; end if;
  if tg_op = 'UPDATE' and old.categoria = 'premio' and new.premio_semana is distinct from old.premio_semana then
    raise exception 'Não dá para trocar a semana de um prêmio. Cancele e lance de novo.';
  end if;
  if new.premio_semana is null or extract(isodow from new.premio_semana) <> 1 then
    raise exception 'Escolha a semana do prêmio (de segunda a domingo).';
  end if;
  if tg_op = 'INSERT' or (new.status = 'pago' and old.status is distinct from 'pago')
     or (tg_op = 'UPDATE' and old.status = 'cancelado' and new.status <> 'cancelado') then
    c := public.premio_interno(new.premio_semana);
    if not (c->>'tem_meta')::boolean then raise exception 'Ainda não há metas cadastradas para essa semana.'; end if;
    premios := array[(c->'premios'->>0)::numeric, (c->'premios'->>1)::numeric, (c->'premios'->>2)::numeric];
    if not (new.valor = any(premios)) then
      raise exception 'O prêmio tem que ser de R$ %, R$ % ou R$ %.', premios[1], premios[2], premios[3];
    end if;
    if new.valor > (c->>'liberado')::numeric then
      raise exception 'Na semana de % a % a loja ainda não bateu a meta desse prêmio. Liberado até R$ %.',
        to_char(new.premio_semana, 'DD/MM'), to_char(new.premio_semana + 6, 'DD/MM'), (c->>'liberado')::numeric;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists os_premio_confere on public.os_lancamentos;
create trigger os_premio_confere before insert or update on public.os_lancamentos
  for each row execute function public.os_premio_confere();

-- 15) Loja fechada no iFood + sino de avisos
--    * O robô de mensagens (PC da loja) só ESCUTA a situação que o Gestor de Pedidos já recebe do
--      iFood (não faz consulta nova) e manda aqui a cada mudança ou a cada 2 minutos.
--    * Fechada DENTRO do horário por 10 minutos -> aviso no sino; reabriu -> aviso "reaberta".
--      Fechada fora do horário (ou loja desativada) não avisa.
--    * O sino mostra os avisos das guias que a pessoa tem; cada um marca até onde já leu.
create table if not exists public.ifood_lojas (
  merchant_id   text primary key check (merchant_id ~ '^[A-Za-z0-9-]{1,80}$'),
  nome          text check (nome is null or char_length(nome) between 1 and 60),
  disponivel    boolean,
  estado        text,
  codigos       text[] not null default '{}',
  motivo        text,
  visto_em      timestamptz,
  fechada_desde timestamptz,           -- fechada DENTRO do horário desde (null = aberta ou fora do horário)
  avisado       boolean not null default false,
  criado_em     timestamptz not null default now()
);
create table if not exists public.ifood_fechamentos (
  id            bigserial primary key,
  merchant_id   text not null references public.ifood_lojas(merchant_id) on delete cascade,
  fechou_em     timestamptz not null,
  reabriu_em    timestamptz,
  minutos       int,
  motivo        text,
  como_terminou text check (como_terminou in ('Reabriu', 'Saiu do horário fechada'))
);
create index if not exists ifood_fechamentos_idx on public.ifood_fechamentos (fechou_em desc);
create table if not exists public.avisos (
  id        bigserial primary key,
  criado_em timestamptz not null default now(),
  guia      text not null,               -- quem tem essa guia vê
  tipo      text not null,
  titulo    text not null check (char_length(titulo) <= 120),
  texto     text check (char_length(texto) <= 400),
  chave     text unique                  -- evita aviso repetido da mesma ocorrência
);
create index if not exists avisos_idx on public.avisos (criado_em desc);
create table if not exists public.avisos_lidos (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  ate     bigint not null default 0      -- último aviso já visto
);

alter table public.ifood_lojas       enable row level security;
alter table public.ifood_fechamentos enable row level security;
alter table public.avisos            enable row level security;
alter table public.avisos_lidos      enable row level security;
drop policy if exists "guia ifood" on public.ifood_lojas;
create policy "guia ifood" on public.ifood_lojas for select to authenticated using (public.tenho_guia('ifood'));
drop policy if exists "guia ifood" on public.ifood_fechamentos;
create policy "guia ifood" on public.ifood_fechamentos for select to authenticated using (public.tenho_guia('ifood'));
drop policy if exists "pela guia" on public.avisos;
create policy "pela guia" on public.avisos for select to authenticated using (public.tenho_guia(guia));
drop policy if exists "o meu" on public.avisos_lidos;
create policy "o meu" on public.avisos_lidos for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- O robô manda a situação de uma loja do iFood
create or replace function public.ifood_loja_situacao(p_chave uuid, p_merchant text, p_disponivel boolean,
  p_estado text default null, p_codigos text[] default '{}', p_motivo text default null)
returns void language plpgsql security definer set search_path = public as $$
declare l public.ifood_lojas; esperado boolean; fechada boolean; agora timestamptz := now(); nome text; mins int;
begin
  if not exists (select 1 from public.robo_ifood_chave where id = 1 and chave = p_chave) then
    raise exception 'Chave do robô inválida';
  end if;
  if p_merchant is null or p_merchant !~ '^[A-Za-z0-9-]{1,80}$' or p_disponivel is null then
    raise exception 'Situação inválida';
  end if;
  insert into public.ifood_lojas (merchant_id) values (p_merchant) on conflict (merchant_id) do nothing;
  select * into l from public.ifood_lojas where merchant_id = p_merchant for update;
  -- fora do horário, sem horário cadastrado ou loja desativada: fechada "de propósito"
  esperado := exists (select 1 from unnest(coalesce(p_codigos, '{}')) c where c ~ '(outside|no)\.opening-hours|churn');
  fechada := not p_disponivel and not esperado;
  nome := coalesce(l.nome, 'Loja do iFood');
  if fechada then
    if l.fechada_desde is null then l.fechada_desde := agora; l.avisado := false; end if;
    if not l.avisado and agora - l.fechada_desde >= interval '10 minutes' then
      insert into public.avisos (guia, tipo, titulo, texto, chave)
      values ('ifood', 'ifood_fechada', left('🔴 ' || nome || ' fechada no iFood', 120),
        left('Fechada dentro do horário desde ' || to_char(l.fechada_desde at time zone 'America/Sao_Paulo', 'HH24:MI')
          || coalesce('. Motivo: ' || nullif(trim(p_motivo), ''), '') || '. Confira o Gestor de Pedidos.', 400),
        'ifood-fechada-' || p_merchant || '-' || extract(epoch from l.fechada_desde)::bigint)
      on conflict (chave) do nothing;
      insert into public.ifood_fechamentos (merchant_id, fechou_em, motivo) values (p_merchant, l.fechada_desde, left(p_motivo, 200));
      l.avisado := true;
    end if;
  elsif l.fechada_desde is not null then
    if l.avisado then
      mins := greatest(1, round(extract(epoch from agora - l.fechada_desde) / 60)::int);
      update public.ifood_fechamentos
         set reabriu_em = agora, minutos = mins,
             como_terminou = case when p_disponivel then 'Reabriu' else 'Saiu do horário fechada' end
       where merchant_id = p_merchant and reabriu_em is null;
      if p_disponivel then
        insert into public.avisos (guia, tipo, titulo, texto, chave)
        values ('ifood', 'ifood_reaberta', left('🟢 ' || nome || ' reaberta no iFood', 120),
          'Ficou fechada ' || mins || ' min (desde ' || to_char(l.fechada_desde at time zone 'America/Sao_Paulo', 'HH24:MI') || ').',
          'ifood-reaberta-' || p_merchant || '-' || extract(epoch from l.fechada_desde)::bigint)
        on conflict (chave) do nothing;
      end if;
    end if;
    l.fechada_desde := null; l.avisado := false;
  end if;
  update public.ifood_lojas
     set disponivel = p_disponivel, estado = left(p_estado, 20), codigos = coalesce(p_codigos[1:20], '{}'),
         motivo = left(p_motivo, 200), visto_em = agora, fechada_desde = l.fechada_desde, avisado = l.avisado
   where merchant_id = p_merchant;
  delete from public.avisos where criado_em < agora - interval '90 days';
  delete from public.ifood_fechamentos where fechou_em < agora - interval '180 days';
end $$;
revoke all on function public.ifood_loja_situacao(uuid, text, boolean, text, text[], text) from public;
grant execute on function public.ifood_loja_situacao(uuid, text, boolean, text, text[], text) to anon, authenticated;

-- Dar nome a cada loja do iFood (só admin)
create or replace function public.ifood_loja_nomear(p_merchant text, p_nome text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.sou_admin() then raise exception 'Só o administrador dá nome às lojas'; end if;
  update public.ifood_lojas set nome = nullif(left(trim(p_nome), 60), '') where merchant_id = p_merchant;
end $$;
revoke all on function public.ifood_loja_nomear(text, text) from public, anon;
grant execute on function public.ifood_loja_nomear(text, text) to authenticated;

-- Marcar os avisos como lidos (até um número)
create or replace function public.avisos_marcar_lidos(p_ate bigint)
returns void language sql security definer set search_path = public as $$
  insert into public.avisos_lidos (user_id, ate) select auth.uid(), p_ate where auth.uid() is not null
  on conflict (user_id) do update set ate = greatest(public.avisos_lidos.ate, excluded.ate);
$$;
revoke all on function public.avisos_marcar_lidos(bigint) from public, anon;
grant execute on function public.avisos_marcar_lidos(bigint) to authenticated;

do $$
begin
  alter publication supabase_realtime add table public.avisos;
exception when duplicate_object then null; when undefined_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.ifood_lojas;
exception when duplicate_object then null; when undefined_object then null;
end $$;

-- 16) Equipe: cadastro dos funcionários e pasta de documentos (guia "equipe")
--    Dados pessoais (LGPD): só quem tem a guia vê; o salário fica numa tabela à parte que só o
--    administrador vê; os documentos ficam no cofre privado "equipe". Quem sai vira "desligado"
--    (nunca apagado); excluir de vez é só para erro de cadastro (só administrador).
create or replace function public.cpf_ok(c text) returns boolean
language plpgsql immutable as $$
declare s int; d1 int; d2 int;
begin
  if c is null or c !~ '^\d{11}$' or c ~ '^(\d)\1{10}$' then return false; end if;
  s := 0; for i in 1..9 loop s := s + substr(c, i, 1)::int * (11 - i); end loop;
  d1 := (s * 10) % 11; if d1 = 10 then d1 := 0; end if;
  s := 0; for i in 1..10 loop s := s + substr(c, i, 1)::int * (12 - i); end loop;
  d2 := (s * 10) % 11; if d2 = 10 then d2 := 0; end if;
  return d1 = substr(c, 10, 1)::int and d2 = substr(c, 11, 1)::int;
end $$;

create table if not exists public.equipe (
  id               bigserial primary key,
  nome             text not null check (char_length(nome) between 2 and 80),
  cargo            text not null check (cargo in ('Gerente','Subgerente','Cozinha','Atendimento','Caixa','Entregador','Auxiliar','Estagiário')),
  situacao         text not null default 'ativo' check (situacao in ('ativo','afastado','desligado')),
  inicio_teste     date,
  admissao         date,
  venc_experiencia date,
  prorrogacao      date,
  saida            date,
  nascimento       date,
  cpf              text unique check (cpf is null or public.cpf_ok(cpf)),
  rg               text check (rg is null or char_length(rg) between 4 and 20),
  rg_orgao         text check (rg_orgao is null or char_length(rg_orgao) <= 20),
  rg_uf            text check (rg_uf is null or rg_uf ~ '^[A-Z]{2}$'),
  telefone         text check (telefone is null or telefone ~ '^\d{10,11}$'),
  email            text check (email is null or (char_length(email) <= 120 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  emerg_nome       text check (emerg_nome is null or char_length(emerg_nome) <= 80),
  emerg_tel        text check (emerg_tel is null or emerg_tel ~ '^\d{10,11}$'),
  emerg_parentesco text check (emerg_parentesco is null or emerg_parentesco in ('Mãe','Pai','Cônjuge','Companheiro(a)','Filho(a)','Irmão(ã)','Avô/Avó','Tio(a)','Primo(a)','Amigo(a)','Outro')),
  alergias         text check (alergias is null or char_length(alergias) <= 300),
  tam_calca        text check (tam_calca is null or tam_calca in ('36','38','40','42','44','46','48','50','52')),
  tam_camiseta     text check (tam_camiseta is null or tam_camiseta in ('PP','P','M','G','GG','XG','XGG')),
  tam_calcado      text check (tam_calcado is null or tam_calcado ~ '^(3[3-9]|4[0-6])$'),
  obs              text check (obs is null or char_length(obs) <= 500),
  criado_em        timestamptz not null default now(),
  criado_por       text,
  atualizado_em    timestamptz,
  atualizado_por   text
);
create table if not exists public.equipe_salario (
  pessoa_id     bigint primary key references public.equipe(id) on delete cascade,
  valor         numeric(12,2) not null check (valor >= 0),
  atualizado_em timestamptz not null default now()
);
create table if not exists public.equipe_docs (
  id         bigserial primary key,
  pessoa_id  bigint not null references public.equipe(id) on delete cascade,
  tipo       text not null check (tipo in ('foto','documento','contrato','aso','endereco','epi','uniforme','demissao','outros')),
  caminho    text not null unique check (caminho like 'pessoas/%'),
  nome       text check (nome is null or char_length(nome) <= 120),
  enviado_em timestamptz not null default now(),
  enviado_por text
);
create index if not exists equipe_docs_pessoa_idx on public.equipe_docs (pessoa_id);

-- Confere as datas, limpa os textos e registra quem mexeu
create or replace function public.equipe_confere() returns trigger
language plpgsql security definer set search_path = public as $$
declare hoje date := (now() at time zone 'America/Sao_Paulo')::date; quem text;
begin
  quem := (select coalesce(nome, email) from public.usuarios where user_id = auth.uid());
  new.nome := regexp_replace(trim(new.nome), '\s+', ' ', 'g');
  new.emerg_nome := nullif(regexp_replace(trim(coalesce(new.emerg_nome, '')), '\s+', ' ', 'g'), '');
  new.rg_uf := nullif(upper(trim(coalesce(new.rg_uf, ''))), '');
  new.rg_orgao := nullif(upper(trim(coalesce(new.rg_orgao, ''))), '');
  new.email := nullif(lower(trim(coalesce(new.email, ''))), '');
  if new.nascimento is not null and (new.nascimento >= hoje or new.nascimento < date '1930-01-01') then raise exception 'Data de nascimento inválida.'; end if;
  if new.admissao is not null and new.admissao > hoje then raise exception 'A admissão não pode ser no futuro.'; end if;
  if new.inicio_teste is not null and new.admissao is not null and new.inicio_teste > new.admissao then raise exception 'O início do teste não pode ser depois da admissão.'; end if;
  if new.venc_experiencia is not null and new.admissao is not null and new.venc_experiencia < new.admissao then raise exception 'O fim da experiência não pode ser antes da admissão.'; end if;
  if new.prorrogacao is not null and (new.venc_experiencia is null or new.prorrogacao < new.venc_experiencia) then raise exception 'A prorrogação tem que ser depois do fim da experiência.'; end if;
  if new.situacao = 'desligado' then
    if new.saida is null then raise exception 'Informe a data de saída de quem foi desligado.'; end if;
    if new.saida > hoje then raise exception 'A data de saída não pode ser no futuro.'; end if;
    if new.saida < coalesce(new.admissao, new.inicio_teste, new.saida) then raise exception 'A saída não pode ser antes da entrada.'; end if;
  else
    new.saida := null;
  end if;
  if tg_op = 'INSERT' then
    new.criado_em := now(); new.criado_por := quem; new.atualizado_em := null; new.atualizado_por := null;
  else
    new.criado_em := old.criado_em; new.criado_por := old.criado_por; new.atualizado_em := now(); new.atualizado_por := quem;
  end if;
  return new;
end $$;
drop trigger if exists equipe_confere on public.equipe;
create trigger equipe_confere before insert or update on public.equipe
  for each row execute function public.equipe_confere();

create or replace function public.equipe_doc_auto() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.enviado_em := now();
  new.enviado_por := (select coalesce(nome, email) from public.usuarios where user_id = auth.uid());
  if new.caminho not like 'pessoas/' || new.pessoa_id || '/%' then raise exception 'Arquivo no lugar errado.'; end if;
  return new;
end $$;
drop trigger if exists equipe_doc_auto on public.equipe_docs;
create trigger equipe_doc_auto before insert on public.equipe_docs
  for each row execute function public.equipe_doc_auto();

alter table public.equipe         enable row level security;
alter table public.equipe_salario enable row level security;
alter table public.equipe_docs    enable row level security;
drop policy if exists "equipe ver" on public.equipe;
drop policy if exists "equipe incluir" on public.equipe;
drop policy if exists "equipe mudar" on public.equipe;
drop policy if exists "equipe apagar" on public.equipe;
create policy "equipe ver" on public.equipe for select to authenticated using (public.tenho_guia('equipe'));
create policy "equipe incluir" on public.equipe for insert to authenticated with check (public.tenho_guia('equipe'));
create policy "equipe mudar" on public.equipe for update to authenticated using (public.tenho_guia('equipe')) with check (public.tenho_guia('equipe'));
create policy "equipe apagar" on public.equipe for delete to authenticated using (public.sou_admin());
drop policy if exists "so admin" on public.equipe_salario;
create policy "so admin" on public.equipe_salario for all to authenticated using (public.sou_admin()) with check (public.sou_admin());
drop policy if exists "docs ver" on public.equipe_docs;
drop policy if exists "docs incluir" on public.equipe_docs;
drop policy if exists "docs apagar" on public.equipe_docs;
create policy "docs ver" on public.equipe_docs for select to authenticated using (public.tenho_guia('equipe'));
create policy "docs incluir" on public.equipe_docs for insert to authenticated with check (public.tenho_guia('equipe'));
create policy "docs apagar" on public.equipe_docs for delete to authenticated using (public.tenho_guia('equipe'));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('equipe', 'equipe', false, 15728640, array['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'])
on conflict (id) do nothing;
drop policy if exists "equipe docs ver" on storage.objects;
drop policy if exists "equipe docs enviar" on storage.objects;
drop policy if exists "equipe docs apagar" on storage.objects;
create policy "equipe docs ver" on storage.objects for select to authenticated
  using (bucket_id = 'equipe' and public.tenho_guia('equipe'));
create policy "equipe docs enviar" on storage.objects for insert to authenticated
  with check (bucket_id = 'equipe' and public.tenho_guia('equipe') and name like 'pessoas/%');
create policy "equipe docs apagar" on storage.objects for delete to authenticated
  using (bucket_id = 'equipe' and public.tenho_guia('equipe'));

-- 17) Escala do mês (guia "escala")
--    * Uma linha por (dia, pessoa) ou (dia, vaga de freelancer 1..8). Dia vazio = sem linha.
--    * A tela grava só pela função escala_gravar. O administrador grava direto; quem tem a guia
--      Escala também, MENOS o que passa a ser Extra, Férias ou Freelancer: isso vira pedido e só vale
--      quando o administrador aprovar (até lá vale o que estava).
--    * A tela da escala vê só nome, cargo e horário da equipe (nada pessoal), por escala_equipe().
alter table public.equipe add column if not exists escala_tipo text check (escala_tipo is null or escala_tipo in ('6x1','5x2','12x36'));
alter table public.equipe add column if not exists hora_entrada text check (hora_entrada is null or hora_entrada ~ '^([01]\d|2[0-3]):[0-5]\d$');
alter table public.equipe add column if not exists hora_saida text check (hora_saida is null or hora_saida ~ '^([01]\d|2[0-3]):[0-5]\d$');

create table if not exists public.escala_config (
  id         int primary key default 1 check (id = 1),
  min_almoco int not null default 3 check (min_almoco between 0 and 30),
  min_janta  int not null default 3 check (min_janta between 0 and 30)
);
insert into public.escala_config (id) values (1) on conflict (id) do nothing;

create table if not exists public.escala_dias (
  id           bigserial primary key,
  data         date not null,
  pessoa_id    bigint references public.equipe(id) on delete cascade,
  vaga         smallint check (vaga between 1 and 8),
  tipo         text not null check (tipo in ('trabalho','alterado','extra','folga','ferias','atestado','ausencia','falta','freela')),
  entrada      text check (entrada is null or entrada ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  saida        text check (saida is null or saida ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  obs          text check (obs is null or char_length(obs) <= 200),
  freela_nome  text check (freela_nome is null or char_length(freela_nome) <= 60),
  alterado_por text,
  alterado_em  timestamptz not null default now(),
  aprovado_por text,
  check ((pessoa_id is null) <> (vaga is null)),
  check ((vaga is null) = (tipo <> 'freela'))
);
create unique index if not exists escala_pessoa_uk on public.escala_dias (data, pessoa_id) where pessoa_id is not null;
create unique index if not exists escala_vaga_uk on public.escala_dias (data, vaga) where vaga is not null;
create index if not exists escala_dias_data_idx on public.escala_dias (data);

create table if not exists public.escala_pedidos (
  id           bigserial primary key,
  data         date not null,
  pessoa_id    bigint references public.equipe(id) on delete cascade,
  vaga         smallint check (vaga between 1 and 8),
  novo         jsonb not null,           -- {tipo, entrada, saida, obs, freela_nome}
  pedido_por   text,
  pedido_uid   uuid,
  pedido_em    timestamptz not null default now(),
  situacao     text not null default 'pendente' check (situacao in ('pendente','aprovado','recusado','cancelado','substituido')),
  decidido_por text,
  decidido_em  timestamptz,
  motivo       text check (motivo is null or char_length(motivo) <= 200),
  check ((pessoa_id is null) <> (vaga is null))
);
create index if not exists escala_pedidos_idx on public.escala_pedidos (situacao, data);

alter table public.escala_config  enable row level security;
alter table public.escala_dias    enable row level security;
alter table public.escala_pedidos enable row level security;
drop policy if exists "guia escala" on public.escala_config;
create policy "guia escala" on public.escala_config for select to authenticated using (public.tenho_guia('escala'));
drop policy if exists "so admin muda" on public.escala_config;
create policy "so admin muda" on public.escala_config for update to authenticated using (public.sou_admin()) with check (public.sou_admin());
drop policy if exists "guia escala" on public.escala_dias;
create policy "guia escala" on public.escala_dias for select to authenticated using (public.tenho_guia('escala'));
drop policy if exists "guia escala" on public.escala_pedidos;
create policy "guia escala" on public.escala_pedidos for select to authenticated using (public.tenho_guia('escala'));

-- Equipe vista pela escala: só o necessário (sem dados pessoais)
create or replace function public.escala_equipe()
returns table (id bigint, nome text, cargo text, situacao text, saida date, entrou date, escala_tipo text, hora_entrada text, hora_saida text)
language sql stable security definer set search_path = public as $$
  select e.id, e.nome, e.cargo, e.situacao, e.saida, coalesce(e.inicio_teste, e.admissao), e.escala_tipo, e.hora_entrada, e.hora_saida
    from public.equipe e where public.tenho_guia('escala') or public.tenho_guia('equipe') or public.tenho_guia('atestados');
$$;
revoke all on function public.escala_equipe() from public, anon;
grant execute on function public.escala_equipe() to authenticated;

-- Grava (ou apaga, se tipo for null) uma célula. Uso interno.
create or replace function public.escala_por(d date, pid bigint, vg int, tp text, ent text, sai text, ob text, fn text, quem text, aprov text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if tp is null then
    delete from public.escala_dias where data = d and ((pid is not null and pessoa_id = pid) or (vg is not null and vaga = vg));
  elsif pid is not null then
    insert into public.escala_dias (data, pessoa_id, tipo, entrada, saida, obs, alterado_por, alterado_em, aprovado_por)
    values (d, pid, tp, ent, sai, ob, quem, now(), aprov)
    on conflict (data, pessoa_id) where pessoa_id is not null
    do update set tipo = excluded.tipo, entrada = excluded.entrada, saida = excluded.saida, obs = excluded.obs,
      alterado_por = excluded.alterado_por, alterado_em = now(), aprovado_por = excluded.aprovado_por;
  else
    insert into public.escala_dias (data, vaga, tipo, entrada, saida, obs, freela_nome, alterado_por, alterado_em, aprovado_por)
    values (d, vg, tp, ent, sai, ob, fn, quem, now(), aprov)
    on conflict (data, vaga) where vaga is not null
    do update set tipo = excluded.tipo, entrada = excluded.entrada, saida = excluded.saida, obs = excluded.obs, freela_nome = excluded.freela_nome,
      alterado_por = excluded.alterado_por, alterado_em = now(), aprovado_por = excluded.aprovado_por;
  end if;
end $$;
revoke all on function public.escala_por(date, bigint, int, text, text, text, text, text, text, text) from public, anon, authenticated;

-- A tela manda uma lista de células: [{data, pessoa_id | vaga, tipo (null = deixar vazio), entrada, saida, obs, freela_nome}]
create or replace function public.escala_gravar(p_itens jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare it jsonb; adm boolean := public.sou_admin(); quem text; d date; pid bigint; vg int; tp text; ent text; sai text; ob text; fn text;
  atual public.escala_dias; pess public.equipe; feitos int := 0; pend int := 0; ign int := 0; hora text := '^([01]\d|2[0-3]):[0-5]\d$';
begin
  if not public.tenho_guia('escala') then raise exception 'Sem permissão para mexer na escala.'; end if;
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) > 700 then raise exception 'Lista inválida.'; end if;
  quem := (select coalesce(nome, email) from public.usuarios where user_id = auth.uid());
  for it in select * from jsonb_array_elements(p_itens) loop
    d := (it->>'data')::date;
    pid := nullif(it->>'pessoa_id', '')::bigint; vg := nullif(it->>'vaga', '')::int;
    tp := nullif(it->>'tipo', ''); ent := nullif(it->>'entrada', ''); sai := nullif(it->>'saida', '');
    ob := left(nullif(trim(coalesce(it->>'obs', '')), ''), 200); fn := left(nullif(regexp_replace(trim(coalesce(it->>'freela_nome', '')), '\s+', ' ', 'g'), ''), 60);
    if d is null or (pid is null) = (vg is null) then raise exception 'Item inválido na escala.'; end if;
    if vg is not null and (vg < 1 or vg > 8) then raise exception 'Vaga de freelancer inválida.'; end if;
    if pid is not null then
      select * into pess from public.equipe where id = pid;
      if not found then raise exception 'Pessoa não encontrada.'; end if;
      if tp is not null and pess.situacao = 'desligado' and d > pess.saida then ign := ign + 1; continue; end if;
    end if;
    if tp is not null then
      if tp not in ('trabalho','alterado','extra','folga','ferias','atestado','ausencia','falta','freela') then raise exception 'Tipo inválido.'; end if;
      if (vg is not null) <> (tp = 'freela') then raise exception 'Freelancer só na coluna Freelance.'; end if;
      if tp in ('trabalho','alterado','extra','freela') then
        if ent is null or sai is null or ent !~ hora or sai !~ hora then raise exception 'Horário inválido em %.', to_char(d, 'DD/MM'); end if;
        if sai <= ent then raise exception 'A saída tem que ser depois da entrada (%).', to_char(d, 'DD/MM'); end if;
      else ent := null; sai := null; end if;
      if tp = 'freela' and fn is null then raise exception 'Escreva o nome do freelancer (%).', to_char(d, 'DD/MM'); end if;
      if tp <> 'freela' then fn := null; end if;
    end if;
    select * into atual from public.escala_dias where data = d and ((pid is not null and pessoa_id = pid) or (vg is not null and vaga = vg));
    -- fecha o pedido aberto desta célula (a mudança nova manda)
    update public.escala_pedidos set situacao = 'substituido', decidido_em = now()
     where situacao = 'pendente' and data = d and ((pid is not null and pessoa_id = pid) or (vg is not null and vaga = vg));
    if (tp is null and atual.id is null) or (tp is not null and atual.id is not null and atual.tipo = tp
        and coalesce(atual.entrada, '') = coalesce(ent, '') and coalesce(atual.saida, '') = coalesce(sai, '')
        and coalesce(atual.obs, '') = coalesce(ob, '') and coalesce(atual.freela_nome, '') = coalesce(fn, '')) then
      continue; -- já está assim
    end if;
    if not adm and tp in ('extra','ferias','freela') then
      insert into public.escala_pedidos (data, pessoa_id, vaga, novo, pedido_por, pedido_uid)
      values (d, pid, vg, jsonb_build_object('tipo', tp, 'entrada', ent, 'saida', sai, 'obs', ob, 'freela_nome', fn), quem, auth.uid());
      pend := pend + 1;
    else
      perform public.escala_por(d, pid, vg, tp, ent, sai, ob, fn, quem, case when adm then quem end);
      feitos := feitos + 1;
    end if;
  end loop;
  if pend > 0 then
    insert into public.avisos (guia, tipo, titulo, texto)
    values ('admin', 'escala_pedido', '📅 Escala: ' || pend || ' pedido' || case when pend > 1 then 's' else '' end || ' para aprovar',
      coalesce(quem, 'Alguém') || ' pediu extra, férias ou freelancer. Abra a Escala para aprovar ou recusar.');
  end if;
  return jsonb_build_object('feitos', feitos, 'pendentes', pend, 'ignorados', ign);
end $$;
revoke all on function public.escala_gravar(jsonb) from public, anon;
grant execute on function public.escala_gravar(jsonb) to authenticated;

-- Aprovar ou recusar pedidos (só administrador)
create or replace function public.escala_decidir(p_ids bigint[], p_aprovar boolean, p_motivo text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare pe public.escala_pedidos; quem text; feitos int := 0; ign int := 0; pess public.equipe; autores text[] := '{}';
begin
  if not public.sou_admin() then raise exception 'Só o administrador aprova a escala.'; end if;
  if coalesce(array_length(p_ids, 1), 0) = 0 or array_length(p_ids, 1) > 400 then raise exception 'Escolha de 1 a 400 pedidos.'; end if;
  if not p_aprovar and nullif(trim(coalesce(p_motivo, '')), '') is null then raise exception 'Diga o motivo da recusa.'; end if;
  quem := (select coalesce(nome, email) from public.usuarios where user_id = auth.uid());
  for pe in select * from public.escala_pedidos where id = any(p_ids) and situacao = 'pendente' order by id for update loop
    if p_aprovar then
      if pe.pessoa_id is not null then
        select * into pess from public.equipe where id = pe.pessoa_id;
        if pess.situacao = 'desligado' and pe.data > pess.saida then
          update public.escala_pedidos set situacao = 'cancelado', decidido_por = quem, decidido_em = now(), motivo = 'Pessoa desligada' where id = pe.id;
          ign := ign + 1; continue;
        end if;
      end if;
      perform public.escala_por(pe.data, pe.pessoa_id, pe.vaga, pe.novo->>'tipo', pe.novo->>'entrada', pe.novo->>'saida', pe.novo->>'obs', pe.novo->>'freela_nome', pe.pedido_por, quem);
      update public.escala_pedidos set situacao = 'aprovado', decidido_por = quem, decidido_em = now() where id = pe.id;
    else
      update public.escala_pedidos set situacao = 'recusado', decidido_por = quem, decidido_em = now(), motivo = left(trim(p_motivo), 200) where id = pe.id;
    end if;
    feitos := feitos + 1;
    if pe.pedido_por is not null and not pe.pedido_por = any(autores) then autores := autores || pe.pedido_por; end if;
  end loop;
  if feitos > 0 then
    insert into public.avisos (guia, tipo, titulo, texto)
    values ('escala', 'escala_decisao',
      case when p_aprovar then '✅ Escala: ' || feitos || ' pedido' || case when feitos > 1 then 's aprovados' else ' aprovado' end
           else '❌ Escala: ' || feitos || ' pedido' || case when feitos > 1 then 's recusados' else ' recusado' end end,
      left('De: ' || coalesce(array_to_string(autores, ', '), '—') || case when p_aprovar then '' else '. Motivo: ' || trim(p_motivo) end, 400));
  end if;
  return jsonb_build_object('feitos', feitos, 'ignorados', ign);
end $$;
revoke all on function public.escala_decidir(bigint[], boolean, text) from public, anon;
grant execute on function public.escala_decidir(bigint[], boolean, text) to authenticated;

-- Cancelar o próprio pedido (ou qualquer um, se administrador)
create or replace function public.escala_cancelar(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.escala_pedidos set situacao = 'cancelado', decidido_em = now(),
         decidido_por = (select coalesce(nome, email) from public.usuarios where user_id = auth.uid())
   where id = p_id and situacao = 'pendente' and (pedido_uid = auth.uid() or public.sou_admin());
  if not found then raise exception 'Pedido não encontrado ou já decidido.'; end if;
end $$;
revoke all on function public.escala_cancelar(bigint) from public, anon;
grant execute on function public.escala_cancelar(bigint) to authenticated;

-- Limpar o mês inteiro (só administrador)
create or replace function public.escala_limpar(p_mes date)
returns int language plpgsql security definer set search_path = public as $$
declare ini date := date_trunc('month', p_mes)::date; n int;
begin
  if not public.sou_admin() then raise exception 'Só o administrador limpa o mês.'; end if;
  delete from public.escala_dias where data between ini and (ini + interval '1 month - 1 day')::date;
  get diagnostics n = row_count;
  update public.escala_pedidos set situacao = 'cancelado', decidido_em = now(), motivo = 'Mês limpo'
   where situacao = 'pendente' and data between ini and (ini + interval '1 month - 1 day')::date;
  return n;
end $$;
revoke all on function public.escala_limpar(date) from public, anon;
grant execute on function public.escala_limpar(date) to authenticated;

do $$
begin
  alter publication supabase_realtime add table public.escala_dias;
exception when duplicate_object then null; when undefined_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.escala_pedidos;
exception when duplicate_object then null; when undefined_object then null;
end $$;

-- 18) Atestados (guia "atestados")
--    * Quem tem a guia lança e corrige; só o administrador exclui.
--    * Médico e CID (dado de saúde) ficam à parte em atestados_saude: só o administrador e quem tem a guia Equipe veem.
--    * A foto/PDF fica no cofre privado "atestados" e NÃO vai para a IA grátis (o Google pode usar o conteúdo).
--    * "Marcar na escala": os dias do atestado viram Atestado na escala na hora (não precisa de aprovação).
--    * Tudo grava pela função atestado_salvar; a tela só lê as tabelas.
create table if not exists public.atestados (
  id             bigint generated always as identity primary key,
  pessoa_id      bigint not null references public.equipe(id) on delete cascade,
  data_inicio    date not null,
  dias           smallint not null check (dias between 0 and 60),   -- 0 = só algumas horas (declaração de comparecimento)
  data_fim       date generated always as (data_inicio + greatest(dias, 1) - 1) stored,
  hospital       text check (char_length(hospital) <= 120),
  obs            text check (char_length(obs) <= 300),
  caminho        text not null check (caminho ~ '^pessoas/[0-9]+/[^/]+$'),
  marcou_escala  boolean not null default false,
  criado_em      timestamptz not null default now(),
  criado_por     text,
  atualizado_em  timestamptz,
  atualizado_por text
);
create index if not exists atestados_idx on public.atestados (data_inicio, data_fim);
create index if not exists atestados_pessoa_idx on public.atestados (pessoa_id, data_inicio);
create table if not exists public.atestados_saude (
  atestado_id bigint primary key references public.atestados(id) on delete cascade,
  medico      text check (char_length(medico) <= 120),
  cid         text check (cid ~ '^[A-Z0-9 .,/-]{1,20}$')
);
alter table public.atestados enable row level security;
alter table public.atestados_saude enable row level security;
drop policy if exists "guia atestados" on public.atestados;
create policy "guia atestados" on public.atestados for select to authenticated using (public.tenho_guia('atestados'));
drop policy if exists "saude" on public.atestados_saude;
create policy "saude" on public.atestados_saude for select to authenticated using (public.tenho_guia('equipe') and public.tenho_guia('atestados'));

-- Lança ou corrige. p = {id?, pessoa_id, data_inicio, dias, hospital, obs, caminho?, medico, cid, marcar}
create or replace function public.atestado_salvar(p jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_id bigint := nullif(p->>'id', '')::bigint;
  pid bigint := nullif(p->>'pessoa_id', '')::bigint;
  ini date := nullif(p->>'data_inicio', '')::date;
  nd int := nullif(p->>'dias', '')::int;
  marcar boolean := coalesce((p->>'marcar')::boolean, false);
  cam text := nullif(p->>'caminho', '');
  hosp text := nullif(trim(coalesce(p->>'hospital', '')), '');
  ob text := nullif(trim(coalesce(p->>'obs', '')), '');
  med text := nullif(trim(coalesce(p->>'medico', '')), '');
  cd text := upper(nullif(trim(coalesce(p->>'cid', '')), ''));
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  saude boolean := public.tenho_guia('equipe');
  fim date; quem text; pess record; velho record; d date;
begin
  if not public.tenho_guia('atestados') then raise exception 'Sem permissão para lançar atestado.'; end if;
  select id, nome, situacao, saida into pess from public.equipe where id = pid;
  if not found then raise exception 'Escolha a pessoa.'; end if;
  if ini is null or nd is null or nd < 0 or nd > 60 then raise exception 'Confira a data e os dias do atestado (0 a 60).'; end if;
  if ini > hoje + 7 then raise exception 'A data do atestado está no futuro.'; end if;
  if ini < hoje - 400 then raise exception 'Atestado com mais de um ano.'; end if;
  if char_length(coalesce(hosp, '')) > 120 or char_length(coalesce(med, '')) > 120 or char_length(coalesce(ob, '')) > 300 then raise exception 'Texto grande demais.'; end if;
  if cd is not null and cd !~ '^[A-Z0-9 .,/-]{1,20}$' then raise exception 'CID inválido (ex.: J11).'; end if;
  if cam is not null and cam !~ ('^pessoas/' || pid || '/[^/]+$') then raise exception 'Arquivo inválido.'; end if;
  fim := ini + greatest(nd, 1) - 1;
  quem := (select coalesce(nome, email) from public.usuarios where user_id = auth.uid());
  if v_id is null then
    if cam is null then raise exception 'Anexe a foto ou o PDF do atestado.'; end if;
    insert into public.atestados (pessoa_id, data_inicio, dias, hospital, obs, caminho, criado_por)
    values (pid, ini, nd, hosp, ob, cam, quem) returning id into v_id;
    if med is not null or cd is not null then insert into public.atestados_saude values (v_id, med, cd); end if;
    insert into public.avisos (guia, tipo, titulo, texto, chave)
    values ('equipe', 'atestado', '📄 Atestado: ' || split_part(pess.nome, ' ', 1),
      to_char(ini, 'DD/MM') || case when nd > 1 then ' a ' || to_char(fim, 'DD/MM') else '' end || ' · '
        || case when nd = 0 then 'algumas horas' when nd = 1 then '1 dia' else nd || ' dias' end
        || coalesce(' · lançado por ' || quem, ''),
      'atestado-' || v_id)
    on conflict (chave) do nothing;
  else
    select * into velho from public.atestados where id = v_id for update;
    if not found then raise exception 'Atestado não encontrado.'; end if;
    -- dias que eram deste atestado e saíram do período voltam a ficar vazios na escala
    if velho.marcou_escala then
      delete from public.escala_dias e where e.pessoa_id = velho.pessoa_id and e.tipo = 'atestado'
        and e.data between velho.data_inicio and velho.data_fim
        and not (marcar and nd > 0 and velho.pessoa_id = pid and e.data between ini and fim);
    end if;
    update public.atestados set pessoa_id = pid, data_inicio = ini, dias = nd, hospital = hosp, obs = ob,
      caminho = coalesce(cam, caminho), atualizado_em = now(), atualizado_por = quem
     where id = v_id;
    if saude then
      delete from public.atestados_saude where atestado_id = v_id;
      if med is not null or cd is not null then insert into public.atestados_saude values (v_id, med, cd); end if;
    end if;
  end if;
  if marcar and nd > 0 then
    for d in select g::date from generate_series(ini, fim, interval '1 day') g loop
      if pess.situacao = 'desligado' and d > pess.saida then continue; end if;
      perform public.escala_por(d, pid, null, 'atestado', null, null, 'Atestado', null, quem, null);
      update public.escala_pedidos set situacao = 'substituido', decidido_em = now()
       where situacao = 'pendente' and pessoa_id = pid and data = d;
    end loop;
  end if;
  update public.atestados set marcou_escala = (marcar and nd > 0) where id = v_id;
  return v_id;
end $$;
revoke all on function public.atestado_salvar(jsonb) from public, anon;
grant execute on function public.atestado_salvar(jsonb) to authenticated;

-- Excluir (só administrador, para atestado lançado errado). Devolve o arquivo para a tela apagar do cofre.
create or replace function public.atestado_apagar(p_id bigint)
returns text language plpgsql security definer set search_path = public as $$
declare a record;
begin
  if not public.sou_admin() then raise exception 'Só o administrador exclui atestado.'; end if;
  select * into a from public.atestados where id = p_id;
  if not found then raise exception 'Atestado não encontrado.'; end if;
  if a.marcou_escala then
    delete from public.escala_dias where pessoa_id = a.pessoa_id and tipo = 'atestado' and data between a.data_inicio and a.data_fim;
  end if;
  delete from public.atestados where id = p_id;
  return a.caminho;
end $$;
revoke all on function public.atestado_apagar(bigint) from public, anon;
grant execute on function public.atestado_apagar(bigint) to authenticated;

-- Faltas marcadas na escala sem atestado cobrindo o dia
create or replace function public.faltas_sem_atestado(p_de date, p_ate date)
returns table (data date, pessoa_id bigint, nome text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.tenho_guia('atestados') then raise exception 'Sem permissão.'; end if;
  if p_ate < p_de or p_ate - p_de > 62 then raise exception 'Período inválido.'; end if;
  return query
    select e.data, e.pessoa_id, q.nome from public.escala_dias e join public.equipe q on q.id = e.pessoa_id
     where e.tipo = 'falta' and e.data between p_de and p_ate
       and not exists (select 1 from public.atestados a where a.pessoa_id = e.pessoa_id and e.data between a.data_inicio and a.data_fim)
     order by e.data, q.nome;
end $$;
revoke all on function public.faltas_sem_atestado(date, date) from public, anon;
grant execute on function public.faltas_sem_atestado(date, date) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('atestados', 'atestados', false, 15728640, array['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'])
on conflict (id) do nothing;
drop policy if exists "atestados ver" on storage.objects;
drop policy if exists "atestados enviar" on storage.objects;
drop policy if exists "atestados apagar" on storage.objects;
create policy "atestados ver" on storage.objects for select to authenticated
  using (bucket_id = 'atestados' and public.tenho_guia('atestados'));
create policy "atestados enviar" on storage.objects for insert to authenticated
  with check (bucket_id = 'atestados' and public.tenho_guia('atestados') and name like 'pessoas/%');
create policy "atestados apagar" on storage.objects for delete to authenticated
  using (bucket_id = 'atestados' and public.sou_admin());

-- 19) Avaliações dos clientes no iFood (guia "ifood")
--    * O robô do PC da loja lê as avaliações dos últimos 7 dias de cada loja (usando o login que o Gestor de Pedidos
--      já tem aberto; nada de senha ou chave guardada) e manda para cá por ifood_avaliacoes_gravar.
--    * Guarda só: primeiro nome do cliente, nota, comentário, marcações, número curto do pedido, data, situação e a
--      resposta da loja. O id da avaliação no iFood serve para responder depois.
--    * Nota 1 ou 2 nova cria aviso no sino de quem tem a guia iFood.
create table if not exists public.ifood_avaliacoes (
  review_id     text primary key check (review_id ~ '^[A-Za-z0-9-]{1,80}$'),
  merchant_id   text not null check (merchant_id ~ '^[A-Za-z0-9-]{1,80}$'),
  nota          smallint not null check (nota between 1 and 5),
  comentario    text check (char_length(comentario) <= 1500),
  marcacoes     text[] not null default '{}',
  cliente       text check (char_length(cliente) <= 40),
  pedido_curto  text check (char_length(pedido_curto) <= 20),
  avaliada_em   timestamptz not null,
  status        text check (char_length(status) <= 30),
  resposta      text check (char_length(resposta) <= 1500),
  nota_mudou    boolean not null default false,
  versao        text check (char_length(versao) <= 40),
  lida_em       timestamptz not null default now(),
  atualizada_em timestamptz not null default now()
);
create index if not exists ifood_avaliacoes_idx on public.ifood_avaliacoes (avaliada_em desc);
alter table public.ifood_avaliacoes enable row level security;
drop policy if exists "guia ifood" on public.ifood_avaliacoes;
create policy "guia ifood" on public.ifood_avaliacoes for select to authenticated using (public.tenho_guia('ifood'));

-- O robô manda a lista de uma loja. Campos de detalhe (comentário, marcações, cliente) só vêm quando o robô
-- leu o detalhe; se não vierem, fica o que já estava guardado.
create or replace function public.ifood_avaliacoes_gravar(p_chave uuid, p_merchant text, p_itens jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare it jsonb; n int := 0; nova boolean; nome_loja text; rid text; nt int;
begin
  if not exists (select 1 from public.robo_ifood_chave where id = 1 and chave = p_chave) then
    raise exception 'Chave do robô inválida';
  end if;
  if p_merchant is null or p_merchant !~ '^[A-Za-z0-9-]{1,80}$' then raise exception 'Loja inválida'; end if;
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) > 600 then raise exception 'Lista inválida'; end if;
  insert into public.ifood_lojas (merchant_id) values (p_merchant) on conflict (merchant_id) do nothing;
  select coalesce(nome, 'Loja ' || left(p_merchant, 8)) into nome_loja from public.ifood_lojas where merchant_id = p_merchant;
  for it in select * from jsonb_array_elements(p_itens) loop
    rid := it->>'id'; nt := (it->>'nota')::int;
    if rid is null or rid !~ '^[A-Za-z0-9-]{1,80}$' or nt is null or nt not between 1 and 5 or (it->>'avaliada_em') is null then continue; end if;
    nova := not exists (select 1 from public.ifood_avaliacoes where review_id = rid);
    insert into public.ifood_avaliacoes as a (review_id, merchant_id, nota, comentario, marcacoes, cliente, pedido_curto, avaliada_em, status, resposta, nota_mudou, versao)
    values (rid, p_merchant, nt,
      left(nullif(trim(it->>'comentario'), ''), 1500),
      coalesce(array(select left(x, 80) from jsonb_array_elements_text(case when jsonb_typeof(it->'marcacoes') = 'array' then it->'marcacoes' else '[]' end) x limit 20), '{}'),
      left(nullif(trim(it->>'cliente'), ''), 40),
      left(it->>'pedido_curto', 20), (it->>'avaliada_em')::timestamptz, left(it->>'status', 30),
      left(nullif(trim(it->>'resposta'), ''), 1500), coalesce((it->>'nota_mudou')::boolean, false), left(it->>'versao', 40))
    on conflict (review_id) do update set
      nota = excluded.nota, status = excluded.status, nota_mudou = excluded.nota_mudou, versao = excluded.versao,
      comentario  = case when it ? 'comentario' then excluded.comentario else a.comentario end,
      marcacoes   = case when it ? 'marcacoes' then excluded.marcacoes else a.marcacoes end,
      cliente     = case when it ? 'cliente' then excluded.cliente else a.cliente end,
      resposta    = case when it ? 'resposta' then excluded.resposta else a.resposta end,
      atualizada_em = now();
    n := n + 1;
    if nova and nt <= 2 and (it->>'avaliada_em')::timestamptz > now() - interval '3 days' then
      insert into public.avisos (guia, tipo, titulo, texto, chave)
      values ('ifood', 'avaliacao', '⭐ Avaliação nota ' || nt || ' · ' || left(nome_loja, 60),
        coalesce(left(nullif(trim(it->>'comentario'), ''), 300), 'Sem comentário.') || coalesce(' · pedido ' || (it->>'pedido_curto'), ''),
        'aval-' || rid)
      on conflict (chave) do nothing;
    end if;
  end loop;
  delete from public.ifood_avaliacoes where avaliada_em < now() - interval '180 days';
  return n;
end $$;
revoke all on function public.ifood_avaliacoes_gravar(uuid, text, jsonb) from public, authenticated;
grant execute on function public.ifood_avaliacoes_gravar(uuid, text, jsonb) to anon;

-- 20) Responder avaliações do iFood (guia "ifood")
--    * A pessoa escreve (ou escolhe uma das 3 sugestões da IA, função "sugerir-resposta") e toca em Enviar:
--      a resposta entra na fila (envio_situacao = 'na fila'); o robô do PC da loja publica no iFood e confirma.
--    * Regras da resposta (aqui no banco, além da tela): 10 a 300 letras e NUNCA pedir contato
--      (no iFood o cliente não consegue responder à resposta da loja).
--    * Só avaliação que o iFood marca como NOT_REPLIED e ainda sem resposta da loja.
alter table public.ifood_avaliacoes add column if not exists sugestoes text[] not null default '{}';
alter table public.ifood_avaliacoes add column if not exists sugerido_em timestamptz;
alter table public.ifood_avaliacoes add column if not exists envio_texto text check (envio_texto is null or char_length(envio_texto) between 10 and 300);
alter table public.ifood_avaliacoes add column if not exists envio_situacao text check (envio_situacao is null or envio_situacao in ('na fila','enviando','enviada','falhou'));
alter table public.ifood_avaliacoes add column if not exists envio_erro text check (char_length(envio_erro) <= 200);
alter table public.ifood_avaliacoes add column if not exists envio_por text;
alter table public.ifood_avaliacoes add column if not exists envio_uid uuid;
alter table public.ifood_avaliacoes add column if not exists envio_pedido_em timestamptz;
alter table public.ifood_avaliacoes add column if not exists envio_em timestamptz;

-- Confere o texto; devolve null se está tudo certo, ou o motivo
create or replace function public.ifood_resposta_problema(t text)
returns text language sql immutable set search_path = public as $$
  select case
    when t is null or char_length(trim(t)) < 10 then 'A resposta precisa ter pelo menos 10 letras.'
    when char_length(trim(t)) > 300 then 'A resposta pode ter no máximo 300 letras.'
    when lower(t) ~ '(\mchat\M|whats|\mzap|telefone|celular|\mligu[ea]\M|liga[cç][aã]o|e-?mail|fale conosco|fale com a gente|entre em contato|\mcontate|\mcontat[ea] (a gente|a loja|o restaurante)|nos conte|mais detalhes|envie (uma )?mensagem|mande (uma )?mensagem|direct|instagram|insta\M|https?://|www\.|@|\d{4,})'
      then 'Não peça contato nem coloque telefone, e-mail ou site: no iFood o cliente não consegue responder à resposta da loja.'
    else null end;
$$;
grant execute on function public.ifood_resposta_problema(text) to authenticated, anon;

create or replace function public.ifood_avaliacao_responder(p_review text, p_texto text)
returns void language plpgsql security definer set search_path = public as $$
declare a public.ifood_avaliacoes; prob text; t text := trim(regexp_replace(coalesce(p_texto, ''), '\s+', ' ', 'g'));
begin
  if not public.tenho_guia('ifood') then raise exception 'Sem permissão.'; end if;
  select * into a from public.ifood_avaliacoes where review_id = p_review for update;
  if not found then raise exception 'Avaliação não encontrada.'; end if;
  if a.status is distinct from 'NOT_REPLIED' or a.resposta is not null then raise exception 'Esta avaliação não aceita mais resposta.'; end if;
  if a.envio_situacao in ('na fila', 'enviando', 'enviada') then raise exception 'Já existe uma resposta para esta avaliação (%).', a.envio_situacao; end if;
  prob := public.ifood_resposta_problema(t);
  if prob is not null then raise exception '%', prob; end if;
  update public.ifood_avaliacoes set envio_texto = t, envio_situacao = 'na fila', envio_erro = null, envio_em = null,
    envio_por = (select coalesce(nome, email) from public.usuarios where user_id = auth.uid()), envio_uid = auth.uid(), envio_pedido_em = now()
   where review_id = p_review;
end $$;
revoke all on function public.ifood_avaliacao_responder(text, text) from public, anon;
grant execute on function public.ifood_avaliacao_responder(text, text) to authenticated;

create or replace function public.ifood_avaliacao_cancelar(p_review text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.tenho_guia('ifood') then raise exception 'Sem permissão.'; end if;
  update public.ifood_avaliacoes set envio_situacao = null, envio_texto = null, envio_erro = null
   where review_id = p_review and envio_situacao in ('na fila', 'falhou');
  if not found then raise exception 'Não dá mais para cancelar: o robô já está enviando.'; end if;
end $$;
revoke all on function public.ifood_avaliacao_cancelar(text) from public, anon;
grant execute on function public.ifood_avaliacao_cancelar(text) to authenticated;

-- Robô: pega a fila (e marca como "enviando")
create or replace function public.ifood_respostas_fila(p_chave uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  if not exists (select 1 from public.robo_ifood_chave where id = 1 and chave = p_chave) then raise exception 'Chave do robô inválida'; end if;
  -- "enviando" há mais de 30 min sem resposta do robô: não sabemos se entrou
  update public.ifood_avaliacoes set envio_situacao = 'falhou', envio_erro = 'Sem confirmação do robô. Confira no iFood antes de tentar de novo.'
   where envio_situacao = 'enviando' and envio_em < now() - interval '30 minutes';
  with f as (
    update public.ifood_avaliacoes set envio_situacao = 'enviando', envio_em = now()
     where review_id in (select review_id from public.ifood_avaliacoes where envio_situacao = 'na fila' order by envio_pedido_em limit 10)
    returning review_id, merchant_id, envio_texto
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', review_id, 'loja', merchant_id, 'texto', envio_texto)), '[]') into r from f;
  return r;
end $$;
revoke all on function public.ifood_respostas_fila(uuid) from public, authenticated;
grant execute on function public.ifood_respostas_fila(uuid) to anon;

-- Robô: resultado do envio
create or replace function public.ifood_resposta_resultado(p_chave uuid, p_review text, p_ok boolean, p_erro text default null, p_resposta text default null, p_status text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.robo_ifood_chave where id = 1 and chave = p_chave) then raise exception 'Chave do robô inválida'; end if;
  if p_ok then
    update public.ifood_avaliacoes set envio_situacao = 'enviada', envio_erro = null, envio_em = now(),
      resposta = left(coalesce(nullif(trim(p_resposta), ''), envio_texto), 1500), status = coalesce(left(p_status, 30), status), atualizada_em = now()
     where review_id = p_review and envio_situacao = 'enviando';
  else
    update public.ifood_avaliacoes set envio_situacao = 'falhou', envio_erro = left(coalesce(p_erro, 'Erro ao enviar.'), 200),
      status = coalesce(left(p_status, 30), status), resposta = coalesce(left(nullif(trim(p_resposta), ''), 1500), resposta)
     where review_id = p_review and envio_situacao = 'enviando';
  end if;
end $$;
revoke all on function public.ifood_resposta_resultado(uuid, text, boolean, text, text, text) from public, authenticated;
grant execute on function public.ifood_resposta_resultado(uuid, text, boolean, text, text, text) to anon;

-- =====================================================================
-- 21) Pedidos em preparo no iFood (guia "ifood")
--    * O robô de mensagens conta, por loja, os pedidos da coluna "Em preparo" do Gestor de Pedidos
--      (só leitura da memória do Gestor) e manda aqui quando o número muda ou a cada 1 minuto.
--    * Loja que não veio na lista = 0 em preparo. Cada mudança fica no histórico (pico do dia).
-- =====================================================================
alter table public.ifood_lojas add column if not exists em_preparo    int;
alter table public.ifood_lojas add column if not exists preparo_desde timestamptz;  -- pedido em preparo mais antigo
alter table public.ifood_lojas add column if not exists preparo_em    timestamptz;  -- última contagem do robô
alter table public.ifood_lojas add column if not exists preparo_pedidos jsonb;      -- [{p, c, prazo, desde, ag, quem}] (nome curto, sem telefone/endereço)
create table if not exists public.ifood_preparo_hist (
  id          bigserial primary key,
  merchant_id text not null references public.ifood_lojas(merchant_id) on delete cascade,
  em          timestamptz not null default now(),
  n           int not null check (n between 0 and 999)
);
create index if not exists ifood_preparo_hist_idx on public.ifood_preparo_hist (em desc);
alter table public.ifood_preparo_hist enable row level security;
drop policy if exists "guia ifood" on public.ifood_preparo_hist;
create policy "guia ifood" on public.ifood_preparo_hist for select to authenticated using (public.tenho_guia('ifood'));

create or replace function public.ifood_preparo_gravar(p_chave uuid, p_itens jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.robo_ifood_chave where id = 1 and chave = p_chave) then raise exception 'Chave do robô inválida'; end if;
  if p_itens is null or jsonb_typeof(p_itens) <> 'array' or jsonb_array_length(p_itens) > 20 then raise exception 'Lista inválida'; end if;
  if exists (select 1 from jsonb_array_elements(p_itens) i
              where coalesce(i->>'merchant', '') !~ '^[A-Za-z0-9-]{1,80}$' or coalesce(i->>'n', '') !~ '^\d{1,3}$') then
    raise exception 'Lista inválida';
  end if;
  insert into public.ifood_lojas (merchant_id)
  select distinct i->>'merchant' from jsonb_array_elements(p_itens) i
  on conflict (merchant_id) do nothing;

  create temp table if not exists _preparo (merchant_id text primary key, n int, desde timestamptz, pedidos jsonb) on commit drop;
  delete from _preparo where true;   -- o Supabase recusa DELETE sem WHERE vindo da API
  insert into _preparo
  select l.merchant_id, coalesce(x.n, 0), case when coalesce(x.n, 0) > 0 then x.desde end,
         case when coalesce(x.n, 0) > 0 then x.pedidos else '[]'::jsonb end
    from public.ifood_lojas l
    left join (select i->>'merchant' as m, (i->>'n')::int as n,
                      case when (i->>'desde') ~ '^\d{4}-\d\d-\d\dT[0-9:.]+Z$' then (i->>'desde')::timestamptz end as desde,
                      case when jsonb_typeof(i->'pedidos') = 'array' and jsonb_array_length(i->'pedidos') <= 60
                            and octet_length((i->'pedidos')::text) <= 20000 then i->'pedidos' end as pedidos
                 from jsonb_array_elements(p_itens) i) x on x.m = l.merchant_id;

  insert into public.ifood_preparo_hist (merchant_id, n)
  select p.merchant_id, p.n from _preparo p join public.ifood_lojas l using (merchant_id)
   where l.em_preparo is distinct from p.n;
  update public.ifood_lojas l set em_preparo = p.n, preparo_desde = p.desde, preparo_em = now(), preparo_pedidos = p.pedidos
    from _preparo p where p.merchant_id = l.merchant_id;
  delete from public.ifood_preparo_hist where em < now() - interval '90 days';
end $$;
revoke all on function public.ifood_preparo_gravar(uuid, jsonb) from public, authenticated;
grant execute on function public.ifood_preparo_gravar(uuid, jsonb) to anon;

-- =====================================================================
-- 22) Chamados dos clientes no iFood (guia "ifood")
--    * O robô de mensagens lê, a cada 30 s, os chamados que o Gestor de Pedidos recebe do iFood
--      (cliente reclamou de atraso ou de problema no pedido), a resposta da loja e o resultado,
--      e o resumo do dia que o iFood manda (total, respondidos, ignorados). Só leitura do Gestor.
--    * Chamado novo avisa no sino. Fica guardado 1 ano (indicador de chamados do Super iFood).
-- =====================================================================
create table if not exists public.ifood_chamados (
  id             text primary key check (id ~ '^[A-Za-z0-9-]{1,80}$'),
  merchant_id    text not null references public.ifood_lojas(merchant_id) on delete cascade,
  pedido         text,
  aberto_em      timestamptz,
  prazo_resposta timestamptz,
  acao           text,
  tipo_hs        text,
  grupo          text,
  tipo           text not null default 'pedido' check (tipo in ('atraso', 'pedido')),
  mensagem       text,
  resposta       text,
  situacao       text,
  resultado      text,
  visto_em       timestamptz not null default now(),
  criado_em      timestamptz not null default now()
);
create index if not exists ifood_chamados_idx on public.ifood_chamados (aberto_em desc);
alter table public.ifood_chamados enable row level security;
drop policy if exists "guia ifood" on public.ifood_chamados;
create policy "guia ifood" on public.ifood_chamados for select to authenticated using (public.tenho_guia('ifood'));
alter table public.ifood_lojas add column if not exists chamados_resumo    jsonb;
alter table public.ifood_lojas add column if not exists chamados_resumo_em timestamptz;

create or replace function public.ifood_chamados_gravar(p_chave uuid, p_itens jsonb, p_resumos jsonb default '[]')
returns int language plpgsql security definer set search_path = public as $$
declare i jsonb; novos int := 0; ja boolean; v_nome text; ped text; aberto timestamptz;
begin
  if not exists (select 1 from public.robo_ifood_chave where id = 1 and chave = p_chave) then raise exception 'Chave do robô inválida'; end if;
  if p_itens is null or jsonb_typeof(p_itens) <> 'array' or jsonb_array_length(p_itens) > 50 then raise exception 'Lista inválida'; end if;
  for i in select * from jsonb_array_elements(p_itens) loop
    continue when coalesce(i->>'id', '') !~ '^[A-Za-z0-9-]{1,80}$' or coalesce(i->>'loja', '') !~ '^[A-Za-z0-9-]{1,80}$';
    insert into public.ifood_lojas (merchant_id) values (i->>'loja') on conflict (merchant_id) do nothing;
    aberto := case when (i->>'aberto') ~ '^\d{4}-\d\d-\d\dT[0-9:.]+Z$' then (i->>'aberto')::timestamptz end;
    ped := nullif(left(regexp_replace(coalesce(i->>'pedido', ''), '[^0-9A-Za-z-]', '', 'g'), 12), '');
    ja := exists (select 1 from public.ifood_chamados where id = i->>'id');
    insert into public.ifood_chamados as c (id, merchant_id, pedido, aberto_em, prazo_resposta, acao, tipo_hs, grupo, tipo, mensagem, resposta, situacao, resultado)
    values (i->>'id', i->>'loja', ped, aberto,
      case when (i->>'prazo') ~ '^\d{4}-\d\d-\d\dT[0-9:.]+Z$' then (i->>'prazo')::timestamptz end,
      nullif(left(i->>'acao', 40), ''), nullif(left(i->>'tipoHs', 60), ''), nullif(left(i->>'grupo', 60), ''),
      case when i->>'tipo' = 'atraso' then 'atraso' else 'pedido' end,
      nullif(left(i->>'msg', 400), ''), nullif(left(i->>'resposta', 120), ''), nullif(left(i->>'situacao', 40), ''), nullif(left(i->>'resultado', 200), ''))
    on conflict (id) do update set
      pedido = coalesce(excluded.pedido, c.pedido), aberto_em = coalesce(c.aberto_em, excluded.aberto_em),
      prazo_resposta = coalesce(excluded.prazo_resposta, c.prazo_resposta), acao = coalesce(excluded.acao, c.acao),
      tipo_hs = coalesce(excluded.tipo_hs, c.tipo_hs), grupo = coalesce(excluded.grupo, c.grupo), tipo = excluded.tipo,
      mensagem = coalesce(excluded.mensagem, c.mensagem), resposta = coalesce(excluded.resposta, c.resposta),
      -- "aberto" que chega depois de já ter resposta (memória do Gestor recarregada) não apaga o andamento
      situacao = case when excluded.situacao = 'aberto' and c.situacao is not null and c.situacao <> 'aberto' then c.situacao else coalesce(excluded.situacao, c.situacao) end,
      resultado = coalesce(excluded.resultado, c.resultado), visto_em = now();
    if not ja then
      novos := novos + 1;
      if aberto is null or aberto > now() - interval '6 hours' then
        select coalesce(nome, 'Loja do iFood') into v_nome from public.ifood_lojas where merchant_id = i->>'loja';
        insert into public.avisos (guia, tipo, titulo, texto, chave)
        values ('ifood', 'ifood_chamado',
          left('📞 Chamado ' || case when i->>'tipo' = 'atraso' then 'de atraso' else 'de problema no pedido' end || coalesce(' · pedido #' || ped, '') || ' · ' || coalesce(v_nome, 'Loja do iFood'), 120),
          left(coalesce('Cliente: "' || nullif(trim(i->>'msg'), '') || '"', 'Cliente abriu chamado no iFood.') || ' Responda pelo Gestor de Pedidos.', 400),
          'chamado-' || (i->>'id'))
        on conflict (chave) do nothing;
      end if;
    end if;
  end loop;
  if p_resumos is not null and jsonb_typeof(p_resumos) = 'array' then
    for i in select * from jsonb_array_elements(p_resumos) limit 20 loop
      continue when coalesce(i->>'merchant', '') !~ '^[A-Za-z0-9-]{1,80}$';
      update public.ifood_lojas set chamados_resumo = jsonb_build_object(
          'total', least(greatest(coalesce((i->>'total')::int, 0), 0), 9999), 'respondidos', least(greatest(coalesce((i->>'respondidos')::int, 0), 0), 9999),
          'ignorados', least(greatest(coalesce((i->>'ignorados')::int, 0), 0), 9999), 'abertos', least(greatest(coalesce((i->>'abertos')::int, 0), 0), 9999),
          'abertos_atraso', least(greatest(coalesce((i->>'abertos_atraso')::int, 0), 0), 9999)),
        chamados_resumo_em = now()
       where merchant_id = i->>'merchant';
    end loop;
  end if;
  delete from public.ifood_chamados where criado_em < now() - interval '365 days';
  return novos;
end $$;
revoke all on function public.ifood_chamados_gravar(uuid, jsonb, jsonb) from public, authenticated;
grant execute on function public.ifood_chamados_gravar(uuid, jsonb, jsonb) to anon;

-- =====================================================================
-- 23) Programa Super do iFood e chamados do relatório (guia "ifood")
--    * De 3 em 3 horas o robô lê no portal do parceiro (com a sessão do Gestor, sem login):
--      o nível do Super, os 3 pilares, chamados de culpa da loja e pedidos por mês e dos
--      últimos 7 dias, e a lista de pedidos com chamado dos últimos 30 dias (até ontem).
--    * O Painel mostra o quadro "Meta Super" (teto de chamados: 2,4% dos pedidos).
--    * Chamado do relatório que o robô já tinha anotado pelo Gestor não entra de novo.
-- =====================================================================
alter table public.ifood_lojas add column if not exists super    jsonb;
alter table public.ifood_lojas add column if not exists super_em timestamptz;

create or replace function public.ifood_super_gravar(p_chave uuid, p_merchant text, p_super jsonb, p_chamados jsonb default '[]')
returns int language plpgsql security definer set search_path = public as $$
declare i jsonb; novos int := 0; n int; aberto timestamptz; ped text;
begin
  if not exists (select 1 from public.robo_ifood_chave where id = 1 and chave = p_chave) then raise exception 'Chave do robô inválida'; end if;
  if coalesce(p_merchant, '') !~ '^[A-Za-z0-9-]{1,80}$' then raise exception 'Loja inválida'; end if;
  if p_super is null or jsonb_typeof(p_super) <> 'object' or length(p_super::text) > 20000 then raise exception 'Dados do Super inválidos'; end if;
  if p_chamados is null or jsonb_typeof(p_chamados) <> 'array' or jsonb_array_length(p_chamados) > 500 then raise exception 'Lista inválida'; end if;
  insert into public.ifood_lojas (merchant_id) values (p_merchant) on conflict (merchant_id) do nothing;
  update public.ifood_lojas set super = p_super, super_em = now() where merchant_id = p_merchant;
  for i in select * from jsonb_array_elements(p_chamados) loop
    continue when coalesce(i->>'id', '') !~ '^[A-Za-z0-9-]{1,80}$' or coalesce(i->>'dia', '') !~ '^\d{4}-\d\d-\d\d$';
    ped := nullif(left(regexp_replace(coalesce(i->>'pedido', ''), '[^0-9A-Za-z-]', '', 'g'), 12), '');
    aberto := ((i->>'dia') || ' ' || case when coalesce(i->>'hora', '') ~ '^\d\d:\d\d$' then i->>'hora' else '12:00' end)::timestamp at time zone 'America/Sao_Paulo';
    -- já anotado pelo Gestor (mesmo pedido, mesmos dias)?
    continue when ped is not null and exists (select 1 from public.ifood_chamados where merchant_id = p_merchant and pedido = ped
                                              and aberto_em between aberto - interval '1 day' and aberto + interval '2 days');
    insert into public.ifood_chamados (id, merchant_id, pedido, aberto_em, tipo, grupo, situacao, resultado)
    values (i->>'id', p_merchant, ped, aberto, case when i->>'tipo' = 'atraso' then 'atraso' else 'pedido' end,
            case when i->>'tipo' = 'atraso' then 'DELAY' else 'AFTER_DELIVERY_ALL' end, 'registrado',
            'Registrado no relatório do iFood (horário do pedido)')
    on conflict (id) do nothing;
    get diagnostics n = row_count; novos := novos + n;
  end loop;
  return novos;
end $$;
revoke all on function public.ifood_super_gravar(uuid, text, jsonb, jsonb) from public, authenticated;
grant execute on function public.ifood_super_gravar(uuid, text, jsonb, jsonb) to anon;

-- =====================================================================
-- 24) Indicadores do TrigON (guia "indicadores")
--    * Todo dia às 8h (e de novo das 9h às 13h, se ontem ainda não veio) o robô do PC da loja
--      (trigon.mjs) entra no TrigON com o login do dono (só no PC, arquivo trigon.env) e lê 3
--      relatórios: Tempos, Avaliações e NPS (com comentários) e Fidelidade. SÓ a loja de Alphaville.
--    * Regrava sempre os últimos 7 dias (o TrigON corrige números atrasados); 60 na primeira vez.
--    * Grava com a chave de serviço (não passa pela tela); a tela só lê, por quem tem a guia.
--    * A lista de guias do salvar_acesso (seção do começo) ganhou 'indicadores'.
-- =====================================================================
create table if not exists public.indicadores_dia (
  loja                  text not null default 'alphaville',
  data                  date not null,
  pedidos               integer,
  atendimento_s         integer,      -- guardado, não exibido
  producao_s            integer,
  expedicao_s           integer,
  saida_s               integer,      -- "Saída" do próprio TrigON
  entrega_s             integer,
  avaliacoes            integer,
  nps                   numeric(5,1) check (nps between -100 and 100),
  promotores            integer,
  neutros               integer,
  detratores            integer,
  clientes              integer,
  pedidos_identificados integer,
  identificados_pct     numeric(7,4) check (identificados_pct between 0 and 1),
  fat_liquido           numeric(12,2),
  fat_identificado      numeric(12,2),
  clientes_resgate      integer,
  frequencia            numeric(8,3),
  margem_cliente        numeric(12,2),
  tempos_em             timestamptz,  -- quando cada relatório gravou por último
  nps_em                timestamptz,
  fidelidade_em         timestamptz,
  primary key (loja, data)
);
create table if not exists public.indicadores_comentarios (
  id        bigserial primary key,
  loja      text not null default 'alphaville',
  data      date not null,
  nota      smallint check (nota in (-100, 0, 100)),   -- 100 promotor, 0 neutro, -100 detrator
  assuntos  text[] not null default '{}',
  texto     text not null check (char_length(texto) between 1 and 2000),
  criado_em timestamptz not null default now()
);
create index if not exists indicadores_comentarios_idx on public.indicadores_comentarios (loja, data desc);
create table if not exists public.indicadores_busca (
  id         bigserial primary key,
  loja       text not null default 'alphaville',
  quando     timestamptz not null default now(),
  origem     text not null check (origem in ('rotina', 'rebusca', 'manual')),
  ok         boolean not null,
  motivo     text check (char_length(motivo) <= 300),     -- nunca login/senha
  avisos     text[] not null default '{}',
  paineis_ok text[] not null default '{}',
  de         date,
  ate        date
);
create index if not exists indicadores_busca_idx on public.indicadores_busca (quando desc);

alter table public.indicadores_dia         enable row level security;
alter table public.indicadores_comentarios enable row level security;
alter table public.indicadores_busca       enable row level security;
drop policy if exists "guia indicadores" on public.indicadores_dia;
create policy "guia indicadores" on public.indicadores_dia for select to authenticated using (public.tenho_guia('indicadores'));
drop policy if exists "guia indicadores" on public.indicadores_comentarios;
create policy "guia indicadores" on public.indicadores_comentarios for select to authenticated using (public.tenho_guia('indicadores'));
drop policy if exists "guia indicadores" on public.indicadores_busca;
create policy "guia indicadores" on public.indicadores_busca for select to authenticated using (public.tenho_guia('indicadores'));
revoke insert, update, delete on public.indicadores_dia, public.indicadores_comentarios, public.indicadores_busca from anon, authenticated;

-- =====================================================================
-- 25) Avisos do sino no celular (notificação / Web Push)
--    * Cada celular liga os avisos no Painel (botão do sino) → push_inscrever guarda o endereço dele.
--    * Entrou aviso novo em "avisos" → o gatilho chama a função "push" (Supabase Edge Function), que
--      manda a notificação para os celulares de quem tem a guia do aviso (admin recebe tudo).
--    * As chaves do servidor nascem dentro da função e ficam só aqui (push_config, sem acesso pela tela).
--    * Endereço que o celular recusou (saiu/desinstalou) é apagado; 5 falhas seguidas também.
-- =====================================================================
create extension if not exists pg_net;

create table if not exists public.push_config (
  id            int primary key default 1 check (id = 1),
  vapid_publica text,
  vapid_privada jsonb,
  segredo       text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
);
insert into public.push_config (id) values (1) on conflict (id) do nothing;
alter table public.push_config enable row level security;   -- sem regra: só a chave de serviço lê
revoke all on public.push_config from anon, authenticated;

create table if not exists public.push_inscricoes (
  endpoint  text primary key check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  user_id   uuid not null references auth.users(id) on delete cascade,
  p256dh    text not null check (char_length(p256dh) between 40 and 200),
  auth      text not null check (char_length(auth) between 10 and 100),
  aparelho  text check (char_length(aparelho) <= 120),
  criado_em timestamptz not null default now(),
  ultimo_ok timestamptz,
  falhas    int not null default 0
);
create index if not exists push_inscricoes_user_idx on public.push_inscricoes (user_id);
alter table public.push_inscricoes enable row level security;
drop policy if exists "as minhas" on public.push_inscricoes;
create policy "as minhas" on public.push_inscricoes for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on public.push_inscricoes from anon, authenticated;

alter table public.avisos add column if not exists push_em timestamptz;
update public.avisos set push_em = now() where push_em is null;   -- avisos antigos não vão para o celular

create or replace function public.push_inscrever(p_endpoint text, p_p256dh text, p_auth text, p_aparelho text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Faça login de novo.'; end if;
  if coalesce(p_endpoint, '') !~ '^https://\S+$' or char_length(p_endpoint) not between 18 and 1000 then raise exception 'Endereço inválido'; end if;
  insert into public.push_inscricoes (endpoint, user_id, p256dh, auth, aparelho)
  values (p_endpoint, auth.uid(), p_p256dh, p_auth, left(p_aparelho, 120))
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
    aparelho = excluded.aparelho, falhas = 0;
end $$;
create or replace function public.push_sair(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from public.push_inscricoes where endpoint = p_endpoint and user_id = auth.uid();
$$;
revoke all on function public.push_inscrever(text, text, text, text) from public, anon;
revoke all on function public.push_sair(text) from public, anon;
grant execute on function public.push_inscrever(text, text, text, text) to authenticated;
grant execute on function public.push_sair(text) to authenticated;

-- usadas só pela função "push" (chave de serviço)
create or replace function public.push_falhou(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  update public.push_inscricoes set falhas = falhas + 1 where endpoint = p_endpoint;
  delete from public.push_inscricoes where endpoint = p_endpoint and falhas >= 5;
$$;
create or replace function public.push_pegar_avisos()
returns table (id bigint, guia text, titulo text, texto text)
language sql security definer set search_path = public as $$
  update public.avisos a set push_em = now()
   where a.push_em is null and a.criado_em > now() - interval '15 minutes'
  returning a.id, a.guia, a.titulo, a.texto;
$$;
revoke all on function public.push_falhou(text) from public, anon, authenticated;
revoke all on function public.push_pegar_avisos() from public, anon, authenticated;

-- gatilho: aviso novo → chama a função (nunca atrapalha a gravação do aviso)
create or replace function public.push_avisar()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    perform net.http_post(
      url := 'https://vncwdtbpiwfnzdjpjnjb.supabase.co/functions/v1/push',
      body := '{"acao":"enviar"}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json',
                                    'x-push-segredo', (select segredo from public.push_config where id = 1)),
      timeout_milliseconds := 10000);
  exception when others then null;
  end;
  return null;
end $$;
drop trigger if exists push_avisar on public.avisos;
create trigger push_avisar after insert on public.avisos for each row execute function public.push_avisar();

-- =====================================================================
-- 26) Vigia do robô do iFood (aviso no sino e no celular)
--    * De 5 em 5 minutos, das 11h às 23h (horário de São Paulo), o próprio banco confere:
--        - o PC da loja (robô de mensagens) não dá notícia há mais de 10 min;
--        - o robô está ligado mas o Gestor de Pedidos está fechado;
--        - o Gestor está aberto mas a situação das lojas não chega há mais de 10 min.
--    * Começou um problema → um aviso (guia ifood), que vai para o celular pela seção 25.
--      Voltou ao normal → aviso "voltou". Não repete enquanto o mesmo problema continua.
--    * Mesma regra que o sino já mostra na tela (sinteticos() no index.html).
-- =====================================================================
create extension if not exists pg_cron;

create table if not exists public.vigia_estado (
  id       int primary key default 1 check (id = 1),
  problema text,
  desde    timestamptz
);
insert into public.vigia_estado (id) values (1) on conflict (id) do nothing;
alter table public.vigia_estado enable row level security;   -- sem regra: só o banco mexe
revoke all on public.vigia_estado from anon, authenticated;

create or replace function public.vigia_robo()
returns void language plpgsql security definer set search_path = public as $$
declare
  v record; e record; p text; tit text; txt text;
  hora time := (now() at time zone 'America/Sao_Paulo')::time;
begin
  select * into v from public.vigia_estado where id = 1 for update;
  if hora < time '11:00' or hora >= time '23:00' then   -- fora do horário: esquece, sem avisar
    update public.vigia_estado set problema = null, desde = null where id = 1;
    return;
  end if;

  select visto_em, info into e from public.robo_ifood_estado where id = 1;
  if e.visto_em is null or e.visto_em < now() - interval '10 minutes' then p := 'robo';
  elsif e.info->>'gestor' = 'false' then p := 'gestor';
  elsif exists (select 1 from public.ifood_lojas)
    and not exists (select 1 from public.ifood_lojas where visto_em > now() - interval '10 minutes') then p := 'lojas';
  end if;

  if p is not distinct from v.problema then return; end if;   -- nada mudou

  if p is null then
    tit := '✅ Robô do iFood voltou a funcionar';
    txt := 'Tudo normal de novo. Tinha parado às ' || to_char(v.desde at time zone 'America/Sao_Paulo', 'HH24:MI') || '.';
  elsif p = 'robo' then
    tit := '⚠️ Robô do iFood sem sinal';
    txt := 'O PC da loja parou de dar notícia. Confira se o computador está ligado e com internet. Sem ele, o aviso de loja fechada não funciona.';
  elsif p = 'gestor' then
    tit := '⚠️ Gestor de Pedidos fechado';
    txt := 'O robô está ligado, mas o Gestor de Pedidos não está aberto no PC da loja. Sem ele a loja fecha no iFood.';
  else
    tit := '⚠️ Sem notícia das lojas no iFood';
    txt := 'O Gestor está aberto, mas a situação das lojas não chega há mais de 10 minutos.';
  end if;

  insert into public.avisos (guia, tipo, titulo, texto, chave)
  values ('ifood', case when p is null then 'robo_voltou' else 'robo_parado' end, tit, txt,
          'vigia-' || coalesce(p, 'ok') || '-' || extract(epoch from now())::bigint)
  on conflict (chave) do nothing;
  update public.vigia_estado set problema = p, desde = case when p is null then null else now() end where id = 1;
end $$;
revoke all on function public.vigia_robo() from public, anon, authenticated;

select cron.schedule('vigia-robo', '*/5 * * * *', 'select public.vigia_robo()');

-- =====================================================================
-- 27) Relatório diário no WhatsApp (grupo "CIB Atualizações")
--    * Às 7h o app Claude do PC da loja roda relatorio-diario.mjs, manda o texto
--      no grupo e anota aqui (relatorio_envios: ok = true). Se não conseguir,
--      anota ok = false com o motivo e cria um aviso (guia vendas) com o resumo,
--      que chega no celular pela seção 25.
--    * Às 7h30 o próprio banco confere: se o relatório de hoje não foi anotado
--      (PC desligado, app Claude fechado), avisa no celular com o resumo de ontem.
--      Dois dias seguidos sem nada → o aviso diz e sugere outro jeito de enviar.
-- =====================================================================
create table if not exists public.relatorio_envios (
  dia        date primary key,
  ok         boolean not null,
  motivo     text,
  enviado_em timestamptz not null default now()
);
alter table public.relatorio_envios enable row level security;   -- sem regra: só o robô e o banco
revoke all on public.relatorio_envios from anon, authenticated;

create or replace function public.relatorio_vigia()
returns void language plpgsql security definer set search_path = public as $$
declare
  hoje  date := (now() at time zone 'America/Sao_Paulo')::date;
  v record; ontem_ok boolean; txt text;
begin
  if exists (select 1 from public.relatorio_envios where dia = hoje) then return; end if;
  -- 2º dia seguido = ontem também falhou (anotado como falha ou o vigia já tinha avisado)
  ontem_ok := not (exists (select 1 from public.relatorio_envios where dia = hoje - 1 and not ok)
                or exists (select 1 from public.avisos where chave = 'relatorio-vigia-' || (hoje - 1)));
  select * into v from public.vendas_dia where dia = hoje - 1;
  txt := 'O relatório das 7h não saiu: o PC da loja pode estar desligado ou o app Claude fechado.';
  if not ontem_ok then
    txt := txt || ' (2º dia seguido! Sugestão: mandar pelo Telegram ou só por este aviso, que não depende do PC.)';
  end if;
  if v.dia is not null then
    txt := txt || E'\n' || to_char(v.dia, 'DD/MM') || ': R$ ' || to_char(v.vl_fat, 'FM999G990D00') || ' · '
        || v.tc::int || ' pedidos · ticket R$ ' || to_char(v.tm, 'FM990D00');
  else
    txt := txt || E'\nAs vendas de ontem também não chegaram do Gcom.';
  end if;
  insert into public.avisos (guia, tipo, titulo, texto, chave)
  values ('vendas', 'relatorio', '⚠️ Relatório do dia não foi enviado', left(txt, 400), 'relatorio-vigia-' || hoje)
  on conflict (chave) do nothing;
end $$;
revoke all on function public.relatorio_vigia() from public, anon, authenticated;

select cron.schedule('relatorio-vigia', '30 10 * * *', 'select public.relatorio_vigia()');  -- 10:30 UTC = 7h30 em São Paulo

-- =====================================================================
-- 28) Alerta de muitos pedidos em preparo no iFood (guia "ifood")
--    * Toda vez que o robô grava a contagem (seção 21, a cada minuto), o banco soma
--      os pedidos "Em preparo" de todas as lojas (só contagens com menos de 5 min,
--      sem loja desativada).
--    * A soma chegou a 10 → um aviso no sino, que vai para o celular pela seção 25:
--      ajustar o tempo de entrega no Gestor para não atrasar.
--    * Não repete enquanto continua alto. Só avisa de novo depois que a soma cair
--      para 7 ou menos e voltar a 10.
--    * Para mudar os números: update public.ifood_preparo_alerta set limite = 12, rearma = 8;
-- =====================================================================
create table if not exists public.ifood_preparo_alerta (
  id      int primary key default 1 check (id = 1),
  limite  int not null default 10 check (limite between 1 and 999),
  rearma  int not null default 7  check (rearma >= 0),
  armado  boolean not null default true,
  ultimo  timestamptz
);
insert into public.ifood_preparo_alerta (id) values (1) on conflict (id) do nothing;
alter table public.ifood_preparo_alerta enable row level security;   -- sem regra: só o banco mexe
revoke all on public.ifood_preparo_alerta from anon, authenticated;

create or replace function public.ifood_preparo_conferir()
returns trigger language plpgsql security definer set search_path = public as $$
declare a record; total int;
begin
  select * into a from public.ifood_preparo_alerta where id = 1 for update;
  if not found then return null; end if;
  select coalesce(sum(em_preparo), 0) into total
    from public.ifood_lojas
   where preparo_em > now() - interval '5 minutes'
     and not exists (select 1 from unnest(codigos) c where c ~ 'churn');

  if a.armado and total >= a.limite then
    insert into public.avisos (guia, tipo, titulo, texto, chave)
    values ('ifood', 'preparo_alto', '🔥 ' || total || ' pedidos em preparo no iFood',
            'A soma das lojas chegou a ' || total || ' pedidos em preparo. Ajuste o tempo de entrega no Gestor de Pedidos para não atrasar.',
            'preparo-alto-' || extract(epoch from now())::bigint)
    on conflict (chave) do nothing;
    update public.ifood_preparo_alerta set armado = false, ultimo = now() where id = 1;
  elsif not a.armado and total <= a.rearma then
    update public.ifood_preparo_alerta set armado = true where id = 1;
  end if;
  return null;
end $$;
revoke all on function public.ifood_preparo_conferir() from public, anon, authenticated;

drop trigger if exists ifood_preparo_conferir on public.ifood_lojas;
create trigger ifood_preparo_conferir after update of em_preparo, preparo_em on public.ifood_lojas
  for each statement execute function public.ifood_preparo_conferir();

-- =====================================================================
-- 29) Escritório: balão de status do Robô do Relatório
--    * A tabela relatorio_envios (seção 27) continua trancada. Esta função
--      só MOSTRA o resultado de hoje e o último envio, para quem tem a guia
--      Vendas (admin vê tudo). Não muda nada.
--    * O Painel usa para pintar o balão: 💤 antes das 7h30, 🟢 enviou hoje,
--      🔴 falhou ou não saiu até 7h30.
-- =====================================================================
create or replace function public.relatorio_situacao()
returns json language sql stable security definer set search_path = public as $$
  select case when not public.tenho_guia('vendas') then null else json_build_object(
    'hoje',   (select json_build_object('ok', ok, 'motivo', motivo, 'em', enviado_em)
                 from public.relatorio_envios
                where dia = (now() at time zone 'America/Sao_Paulo')::date),
    'ultimo', (select json_build_object('dia', dia, 'ok', ok, 'motivo', motivo, 'em', enviado_em)
                 from public.relatorio_envios order by dia desc limit 1)
  ) end;
$$;
revoke all on function public.relatorio_situacao() from public, anon;
grant execute on function public.relatorio_situacao() to authenticated;
