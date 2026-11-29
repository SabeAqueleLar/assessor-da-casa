-- Biometria (WebAuthn): chaves públicas dos celulares e desafios de uso único.
-- Gravação só pelo servidor (Edge Function "biometria"); o app só lê e remove as próprias.
create table public.biometria_credenciais (
  id text primary key,                        -- credential id (base64url)
  user_id uuid not null references auth.users(id) on delete cascade,
  chave_publica text not null,                -- base64url
  contador bigint not null default 0,
  transportes text[],
  aparelho text,
  criado_em timestamptz not null default now(),
  usado_em timestamptz
);
alter table public.biometria_credenciais enable row level security;
create policy bio_ler on public.biometria_credenciais for select to authenticated using (user_id = auth.uid());
create policy bio_apagar on public.biometria_credenciais for delete to authenticated using (user_id = auth.uid());

create table public.biometria_desafios (
  user_id uuid primary key references auth.users(id) on delete cascade,
  desafio text not null,
  tipo text not null check (tipo in ('registro', 'entrada')),
  expira_em timestamptz not null
);
alter table public.biometria_desafios enable row level security;
comment on table public.biometria_desafios is 'Sem policies de propósito: só a Edge Function biometria (service_role) acessa.';

revoke all on public.biometria_credenciais, public.biometria_desafios from anon;
