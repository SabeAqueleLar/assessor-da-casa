-- Fixas essenciais x opcionais e forma de recebimento (vale + salário).
alter table public.categorias add column if not exists essencial boolean not null default true;
update public.categorias set essencial = false where nome in ('Clube','Futebol') and excluido_em is null;

create table if not exists public.recebimento_pessoa (
  pessoa text primary key,
  forma text not null check (forma in ('mensal','vale_salario','outro')),
  atualizado_em timestamptz not null default now()
);
alter table public.recebimento_pessoa enable row level security;
create policy recebimento_ler on public.recebimento_pessoa for select to authenticated using (public.is_membro());
create policy recebimento_gravar on public.recebimento_pessoa for insert to authenticated with check (public.is_membro());
create policy recebimento_mudar on public.recebimento_pessoa for update to authenticated using (public.is_membro()) with check (public.is_membro());
