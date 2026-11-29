-- Categorias do dia a dia (mesmo dentro de Custos fixos) não entram em Pagamentos do mês.
alter table public.categorias add column conta_mensal boolean not null default true;
comment on column public.categorias.conta_mensal is 'Se false, a categoria (mesmo em Custos fixos) não aparece em Pagamentos do mês: é gasto do dia a dia, não conta com vencimento.';
update public.categorias set conta_mensal = false where nome in ('Mercado', 'Transporte', 'Farmácia', 'Pets') and excluido_em is null;
