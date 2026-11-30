-- Mês em que a despesa conta no orçamento.
-- Conta paga adiantada (vence em dezembro, paga em novembro) conta no mês do vencimento;
-- conta paga em atraso conta no mês do pagamento (mês anterior já fechado não muda).
alter table lancamentos add column if not exists competencia date;
alter table lancamentos add column if not exists mes_orcamento date
  generated always as (coalesce(competencia, (date_trunc('month', data::timestamp))::date)) stored;
create index if not exists lancamentos_mes_orcamento on lancamentos (mes_orcamento) where excluido_em is null;

create or replace function public.lanc_competencia_do_vencimento() returns trigger
language plpgsql set search_path = public as $$
declare v date;
begin
  if new.vencimento_id is not null then
    select vencimento into v from vencimentos where id = new.vencimento_id;
    if v is not null and date_trunc('month', v::timestamp) > date_trunc('month', new.data::timestamp) then
      new.competencia := date_trunc('month', v::timestamp)::date;
    else
      new.competencia := null;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists lanc_competencia on lancamentos;
create trigger lanc_competencia before insert or update of vencimento_id, data on lancamentos
  for each row execute function public.lanc_competencia_do_vencimento();

-- Vencimento ligado a um lançamento depois (ou data de vencimento editada): recalcula.
create or replace function public.venc_atualiza_competencia() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.lancamento_id is not null then
    update lancamentos set competencia = case
        when date_trunc('month', new.vencimento::timestamp) > date_trunc('month', data::timestamp)
        then date_trunc('month', new.vencimento::timestamp)::date end
      where id = new.lancamento_id and competencia is distinct from case
        when date_trunc('month', new.vencimento::timestamp) > date_trunc('month', data::timestamp)
        then date_trunc('month', new.vencimento::timestamp)::date end;
  end if;
  return new;
end $$;
drop trigger if exists venc_competencia on vencimentos;
create trigger venc_competencia after insert or update of lancamento_id, vencimento on vencimentos
  for each row execute function public.venc_atualiza_competencia();

-- Corrige o que já foi pago adiantado.
update lancamentos l set competencia = date_trunc('month', v.vencimento::timestamp)::date
  from vencimentos v
  where (v.lancamento_id = l.id or l.vencimento_id = v.id)
    and date_trunc('month', v.vencimento::timestamp) > date_trunc('month', l.data::timestamp);
