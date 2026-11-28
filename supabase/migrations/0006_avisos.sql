-- Avisos: extensões, leitura de segredos do cofre (só servidor), registro de avisos e agendamentos.
-- Os segredos (chaves VAPID e cron_secret) ficam no Vault e NÃO estão neste repositório.
create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.obter_segredo(nome text)
returns text language sql stable security definer set search_path = public, vault as $$
  select decrypted_secret from vault.decrypted_secrets where name = nome limit 1;
$$;
revoke execute on function public.obter_segredo(text) from public, anon, authenticated;
grant execute on function public.obter_segredo(text) to service_role;

create table public.avisos_enviados (
  id bigserial primary key, tipo text not null, user_id uuid, chave text, em timestamptz not null default now()
);
alter table public.avisos_enviados enable row level security;
create policy avisos_ler on public.avisos_enviados for select to authenticated using (public.is_membro());

create or replace function public.disparar_aviso(acao text)
returns bigint language sql security definer set search_path = public, extensions, vault as $$
  select net.http_post(
    url := 'https://duzcyhprzlgjljeytgbf.supabase.co/functions/v1/avisos',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',(select decrypted_secret from vault.decrypted_secrets where name='cron_secret')),
    body := jsonb_build_object('acao', acao));
$$;
revoke execute on function public.disparar_aviso(text) from public, anon, authenticated;

-- Horários em UTC (São Paulo = UTC−3).
select cron.schedule('avisos-manha-0830', '30 11 * * *', $$select public.disparar_aviso('manha')$$);
select cron.schedule('avisos-noite-2030', '30 23 * * *', $$select public.disparar_aviso('noite')$$);
select cron.schedule('relatorio-domingo-1900', '0 22 * * 0', $$select public.disparar_aviso('relatorio')$$);
select cron.schedule('relatorio-domingo-2000', '0 23 * * 0', $$select public.disparar_aviso('relatorio')$$);
select cron.schedule('relatorio-repete-0900', '0 12 * * 1-6', $$select public.disparar_aviso('relatorio')$$);
select cron.schedule('relatorio-repete-1900', '0 22 * * 1-6', $$select public.disparar_aviso('relatorio')$$);
