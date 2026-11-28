create table public.convites (
  email text primary key,
  nome text not null,
  criado_em timestamptz not null default now()
);
alter table public.convites enable row level security;
create policy convites_ler on public.convites for select to authenticated using (public.is_membro());
comment on table public.convites is 'Só e-mails desta lista conseguem criar conta no app.';

create or replace function public.bloquear_cadastro_nao_convidado()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.convites where lower(email) = lower(new.email)) then
    raise exception 'Cadastro não permitido para este e-mail';
  end if;
  return new;
end $$;

create or replace function public.criar_membro_convidado()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.membros (user_id, nome, email)
  select new.id, c.nome, lower(new.email) from public.convites c where lower(c.email) = lower(new.email)
  on conflict (user_id) do nothing;
  return new;
end $$;

revoke execute on function public.bloquear_cadastro_nao_convidado() from public, anon, authenticated;
revoke execute on function public.criar_membro_convidado() from public, anon, authenticated;

create trigger antes_cadastro before insert on auth.users
  for each row execute function public.bloquear_cadastro_nao_convidado();
create trigger depois_cadastro after insert on auth.users
  for each row execute function public.criar_membro_convidado();

-- e-mails convidados são inseridos fora do repositório (dados pessoais)
