-- PIN passa a ter exatamente 4 dígitos (o app confere sozinho ao digitar o quarto).
create or replace function public.definir_pin(novo_pin text, pin_atual text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare r pins%rowtype;
begin
  if not public.is_membro() then raise exception 'sem acesso'; end if;
  if novo_pin !~ '^[0-9]{4}$' then raise exception 'PIN deve ter 4 dígitos'; end if;
  select * into r from pins where user_id = auth.uid();
  if found
     and not public.login_recente()
     and (pin_atual is null or r.pin_hash <> crypt(pin_atual, r.pin_hash)) then
    raise exception 'Confirme o PIN atual ou a senha da conta';
  end if;
  insert into pins(user_id, pin_hash) values (auth.uid(), crypt(novo_pin, gen_salt('bf')))
  on conflict (user_id) do update set pin_hash = excluded.pin_hash, tentativas = 0, bloqueado_ate = null, atualizado_em = now();
end $$;
