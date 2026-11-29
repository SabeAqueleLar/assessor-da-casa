-- Correções da revisão de segurança (28/11/2026).

-- 1) Só vira membro depois de confirmar o e-mail (antes: já no cadastro).
drop trigger if exists depois_cadastro on auth.users;
create trigger depois_confirmacao
  after update of email_confirmed_at on auth.users
  for each row
  when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function public.criar_membro_convidado();

-- Quem se cadastrou mas não confirmou não tem acesso.
delete from public.membros m using auth.users u
  where u.id = m.user_id and u.email_confirmed_at is null;

-- 2) Autoria não pode ser forjada nem reescrita pelo app.
create or replace function public.set_auditoria()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    -- Pelo app, sempre o usuário logado; só o servidor (sem auth.uid()) pode informar outro.
    new.criado_por := coalesce(auth.uid(), new.criado_por);
    new.criado_em := case when auth.uid() is null then coalesce(new.criado_em, now()) else now() end;
  else
    new.criado_por := old.criado_por;
    new.criado_em := old.criado_em;
  end if;
  new.atualizado_por := auth.uid();
  new.atualizado_em := now();
  return new;
end $$;
revoke execute on function public.set_auditoria() from public, anon, authenticated;

-- 3) Limite da IA fora do alcance do app + reserva atômica de gasto.
drop policy if exists config_gravar on public.config;
create policy config_gravar on public.config for update to authenticated
  using (public.is_membro() and chave in ('orcamento_versao', 'avisos'))
  with check (public.is_membro() and chave in ('orcamento_versao', 'avisos'));

create or replace function public.reservar_ia(estimativa numeric, uid uuid, finalidade text)
returns bigint language plpgsql security definer set search_path = public as $$
declare gasto numeric; limite numeric; novo bigint;
begin
  perform pg_advisory_xact_lock(4242);
  select coalesce(sum(custo_usd), 0) into gasto from ia_uso where em >= date_trunc('month', now());
  select (valor #>> '{}')::numeric into limite from config where chave = 'ia_limite_mensal_usd';
  if gasto + estimativa > coalesce(limite, 2) then return null; end if;
  insert into ia_uso(user_id, modelo, finalidade, tokens_entrada, tokens_saida, custo_usd)
  values (uid, 'reserva', finalidade, 0, 0, estimativa) returning id into novo;
  return novo;
end $$;
revoke execute on function public.reservar_ia(numeric, uuid, text) from public, anon, authenticated;
grant execute on function public.reservar_ia(numeric, uuid, text) to service_role;

-- 4) PIN: bloqueio crescente, saída forçada após 10 erros, troca exige PIN atual ou login recente.
create or replace function public.verificar_pin(pin text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare r pins%rowtype; n int;
begin
  select * into r from pins where user_id = auth.uid() for update;
  if not found then return jsonb_build_object('ok', false, 'motivo', 'sem_pin'); end if;
  if r.tentativas >= 10 then return jsonb_build_object('ok', false, 'motivo', 'sair'); end if;
  if r.bloqueado_ate is not null and r.bloqueado_ate > now() then
    return jsonb_build_object('ok', false, 'motivo', 'bloqueado', 'ate', r.bloqueado_ate);
  end if;
  if r.pin_hash = crypt(pin, r.pin_hash) then
    update pins set tentativas = 0, bloqueado_ate = null where user_id = auth.uid();
    return jsonb_build_object('ok', true);
  end if;
  n := r.tentativas + 1;
  update pins set
    tentativas = n,
    -- 5º erro: 1 min; 6º: 2 min; 7º: 4 min... O contador não zera sozinho.
    bloqueado_ate = case when n >= 5 then now() + make_interval(mins => power(2, n - 5)::int) else null end
  where user_id = auth.uid();
  if n >= 10 then return jsonb_build_object('ok', false, 'motivo', 'sair'); end if;
  return jsonb_build_object('ok', false, 'motivo', case when n >= 5 then 'bloqueado' else 'errado' end,
    'restantes', greatest(0, 5 - n), 'ate', case when n >= 5 then now() + make_interval(mins => power(2, n - 5)::int) end);
end $$;

-- Login (senha ou link de recuperação) feito há até 10 minutos, segundo o próprio token.
create or replace function public.login_recente()
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]'::jsonb)) a
    where (a ->> 'timestamp')::bigint > extract(epoch from now()) - 600);
$$;

drop function if exists public.definir_pin(text);
create or replace function public.definir_pin(novo_pin text, pin_atual text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare r pins%rowtype;
begin
  if not public.is_membro() then raise exception 'sem acesso'; end if;
  if novo_pin !~ '^[0-9]{4,6}$' then raise exception 'PIN deve ter de 4 a 6 dígitos'; end if;
  select * into r from pins where user_id = auth.uid();
  if found
     and not public.login_recente()
     and (pin_atual is null or r.pin_hash <> crypt(pin_atual, r.pin_hash)) then
    raise exception 'Confirme o PIN atual ou a senha da conta';
  end if;
  insert into pins(user_id, pin_hash) values (auth.uid(), crypt(novo_pin, gen_salt('bf')))
  on conflict (user_id) do update set pin_hash = excluded.pin_hash, tentativas = 0, bloqueado_ate = null, atualizado_em = now();
end $$;
revoke execute on function public.definir_pin(text, text) from public, anon;
grant execute on function public.definir_pin(text, text) to authenticated;
revoke execute on function public.login_recente() from public, anon;
grant execute on function public.login_recente() to authenticated;

-- 5) Push só para os serviços de push conhecidos.
alter table public.push_inscricoes add constraint endpoint_push_conhecido check (
  endpoint ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)/');

-- 6) Sem exclusão física pelo app (a exclusão continua sendo lógica, por excluido_em).
do $$
declare t text;
begin
  foreach t in array array['grupos','categorias','contas_bancarias','cartoes','faturas','receitas_previstas',
    'contas_fixas','vencimentos','sazonais','regras','importacoes','lancamentos','extrato_linhas','holerites','orcamento_ajustes']
  loop
    execute format('drop policy if exists membros_tudo on public.%I', t);
    execute format('create policy membros_ler on public.%I for select to authenticated using (public.is_membro())', t);
    execute format('create policy membros_criar on public.%I for insert to authenticated with check (public.is_membro())', t);
    execute format('create policy membros_editar on public.%I for update to authenticated using (public.is_membro()) with check (public.is_membro())', t);
  end loop;
end $$;
drop policy if exists anexos_membros_apagar on storage.objects;

-- 7) Anexos: até 20 MB, só imagens e PDF.
update storage.buckets set file_size_limit = 20971520,
  allowed_mime_types = array['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif','application/pdf']
where id = 'anexos';

-- 9) Nada para quem não está logado (o RLS já bloqueava; esta é a segunda camada).
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke all on all functions in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke all on functions from anon;
