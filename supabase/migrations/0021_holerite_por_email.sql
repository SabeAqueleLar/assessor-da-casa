-- Holerite encaminhado para o e-mail de contas: fica pendente até alguém conferir no app.
create table public.holerites_recebidos (
  id uuid primary key default gen_random_uuid(),
  pessoa text,
  receita_prevista_id uuid references public.receitas_previstas(id),
  competencia text check (competencia is null or competencia ~ '^\d{4}-\d{2}$'),
  valor_liquido numeric(14,2),
  data_pagamento date,
  arquivo_path text,
  assunto text,
  remetente text,
  status text not null default 'pendente' check (status in ('pendente','confirmado','descartado')),
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz
);
create trigger holerites_recebidos_auditoria before insert or update on public.holerites_recebidos for each row execute function public.set_auditoria();
create trigger holerites_recebidos_historico after insert or update or delete on public.holerites_recebidos for each row execute function public.log_historico();
alter table public.holerites_recebidos enable row level security;
create policy membros_tudo on public.holerites_recebidos for all to authenticated using (public.is_membro()) with check (public.is_membro());
revoke all on public.holerites_recebidos from anon;

-- Outros e-mails de vocês (ex.: o da empresa) que podem mandar boletos e holerites, ligados a uma pessoa.
create table public.remetentes_autorizados (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  pessoa text not null,
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz
);
create unique index remetentes_autorizados_email on public.remetentes_autorizados (lower(email)) where excluido_em is null;
create trigger remetentes_autorizados_auditoria before insert or update on public.remetentes_autorizados for each row execute function public.set_auditoria();
create trigger remetentes_autorizados_historico after insert or update or delete on public.remetentes_autorizados for each row execute function public.log_historico();
alter table public.remetentes_autorizados enable row level security;
create policy membros_tudo on public.remetentes_autorizados for all to authenticated using (public.is_membro()) with check (public.is_membro());
revoke all on public.remetentes_autorizados from anon;
