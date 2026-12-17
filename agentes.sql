-- ============================================================
--  Agentes da loja (agentes.mjs) — avisos no grupo "Agentes" do WhatsApp
--  Já aplicado no Supabase em 17/12/2026. Rodar de novo não estraga nada.
--
--  whatsapp_em: quando o "carteiro" (tarefa agendada do app Claude) mandou o aviso
--  no WhatsApp. Vazio = ainda não foi. Os avisos antigos foram marcados como enviados
--  para não irem todos de uma vez no primeiro envio.
-- ============================================================
alter table public.avisos add column if not exists whatsapp_em timestamptz;
create index if not exists avisos_whatsapp_pendentes on public.avisos (criado_em) where whatsapp_em is null;
