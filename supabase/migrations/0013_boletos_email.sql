-- Boletos por e-mail (caixa urcontas19): dados extras do boleto, registro dos e-mails lidos e leitura a cada 15 min.
alter table public.vencimentos
  add column beneficiario text,
  add column beneficiario_doc text,
  add column pix_copia_cola text,
  add column origem text,
  add column alerta text;
create unique index vencimentos_linha_unica on public.vencimentos (linha_digitavel) where linha_digitavel is not null and excluido_em is null;

create table public.emails_processados (
  id bigserial primary key,
  message_id text not null unique,
  remetente text,
  assunto text,
  resultado text not null,
  vencimento_id uuid references public.vencimentos(id),
  em timestamptz not null default now()
);
alter table public.emails_processados enable row level security;
create policy emails_ler on public.emails_processados for select to authenticated using (public.is_membro());
revoke all on public.emails_processados from anon;

create or replace function public.buscar_boletos()
returns bigint language sql security definer set search_path = public, extensions, vault as $$
  select net.http_post(
    url := 'https://duzcyhprzlgjljeytgbf.supabase.co/functions/v1/boletos-email',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',(select decrypted_secret from vault.decrypted_secrets where name='cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000);
$$;
revoke execute on function public.buscar_boletos() from public, anon, authenticated;

select cron.schedule('boletos-email-15min', '*/15 * * * *', $$select public.buscar_boletos()$$);
