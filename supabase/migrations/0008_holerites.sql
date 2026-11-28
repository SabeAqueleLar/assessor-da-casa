create table public.holerites (
  id uuid primary key default gen_random_uuid(),
  receita_prevista_id uuid not null references public.receitas_previstas(id),
  competencia text not null check (competencia ~ '^\d{4}-\d{2}$'),
  valor_liquido numeric(14,2) not null,
  base_na_epoca numeric(14,2),
  define_base boolean not null default false,
  itens jsonb not null default '[]'::jsonb,
  arquivo_path text,
  lancamento_id uuid references public.lancamentos(id),
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz,
  unique (receita_prevista_id, competencia)
);
alter table public.receitas_previstas add column base_definida_em text;
create trigger holerites_auditoria before insert or update on public.holerites for each row execute function public.set_auditoria();
create trigger holerites_historico after insert or update or delete on public.holerites for each row execute function public.log_historico();
alter table public.holerites enable row level security;
create policy membros_tudo on public.holerites for all to authenticated using (public.is_membro()) with check (public.is_membro());
