-- Reajuste do orçamento só para um mês (remanejamento entre grupos para fechar o mês).
-- A soma dos deltas de um mês é zero: o que sai de um grupo entra em outro. As % base não mudam.
create table public.orcamento_ajustes (
  id uuid primary key default gen_random_uuid(),
  competencia text not null check (competencia ~ '^\d{4}-\d{2}$'),
  grupo_id uuid not null references public.grupos(id),
  delta numeric(14,2) not null,
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz,
  unique (competencia, grupo_id)
);
create trigger orcamento_ajustes_auditoria before insert or update on public.orcamento_ajustes for each row execute function public.set_auditoria();
create trigger orcamento_ajustes_historico after insert or update or delete on public.orcamento_ajustes for each row execute function public.log_historico();
alter table public.orcamento_ajustes enable row level security;
create policy membros_tudo on public.orcamento_ajustes for all to authenticated using (public.is_membro()) with check (public.is_membro());
