-- Alguns boletos trazem nome|endereço|CEP no campo do beneficiário: fica só o nome.
create or replace function public.limpar_beneficiario()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.beneficiario like '%|%' then new.beneficiario := trim(split_part(new.beneficiario, '|', 1)); end if;
  if new.origem = 'email' and new.descricao like '%|%' then new.descricao := trim(split_part(new.descricao, '|', 1)); end if;
  return new;
end $$;
revoke execute on function public.limpar_beneficiario() from public, anon, authenticated;
create trigger vencimentos_limpar_beneficiario before insert or update on public.vencimentos for each row execute function public.limpar_beneficiario();
