-- Assessor da Casa — esquema inicial (v1)

create extension if not exists pgcrypto;

-- ---------- membros do lar (lista de quem pode acessar)
create table public.membros (
  user_id uuid primary key references auth.users(id) on delete cascade,
  nome text not null,
  email text not null unique,
  criado_em timestamptz not null default now()
);

create or replace function public.is_membro()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.membros where user_id = auth.uid());
$$;

-- ---------- colunas padrão de auditoria
create or replace function public.set_auditoria()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.criado_por := coalesce(new.criado_por, auth.uid());
    new.criado_em := coalesce(new.criado_em, now());
  end if;
  new.atualizado_por := auth.uid();
  new.atualizado_em := now();
  return new;
end $$;

-- ---------- histórico genérico
create table public.historico (
  id bigserial primary key,
  tabela text not null,
  registro_id uuid not null,
  acao text not null check (acao in ('criado','editado','excluido','restaurado')),
  alteracoes jsonb,
  usuario uuid,
  em timestamptz not null default now()
);
create index on public.historico (tabela, registro_id, em desc);

create or replace function public.log_historico()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  diff jsonb := '{}'::jsonb;
  k text;
  ignorar text[] := array['atualizado_em','atualizado_por','criado_em','criado_por'];
  acao text;
begin
  if tg_op = 'INSERT' then
    insert into historico(tabela, registro_id, acao, alteracoes, usuario)
    values (tg_table_name, new.id, 'criado', to_jsonb(new), auth.uid());
    return new;
  end if;
  if tg_op = 'DELETE' then
    insert into historico(tabela, registro_id, acao, alteracoes, usuario)
    values (tg_table_name, old.id, 'excluido', to_jsonb(old), auth.uid());
    return old;
  end if;
  for k in select jsonb_object_keys(to_jsonb(new)) loop
    if not (k = any(ignorar)) and (to_jsonb(new)->k) is distinct from (to_jsonb(old)->k) then
      diff := diff || jsonb_build_object(k, jsonb_build_object('de', to_jsonb(old)->k, 'para', to_jsonb(new)->k));
    end if;
  end loop;
  if diff = '{}'::jsonb then return new; end if;
  acao := 'editado';
  if diff ? 'excluido_em' then
    acao := case when new.excluido_em is null then 'restaurado' else 'excluido' end;
  end if;
  insert into historico(tabela, registro_id, acao, alteracoes, usuario)
  values (tg_table_name, new.id, acao, diff, auth.uid());
  return new;
end $$;

-- macro: colunas comuns
-- criado_por, criado_em, atualizado_por, atualizado_em, excluido_em (lixeira)

-- ---------- orçamento: grupos AUVP e categorias
create table public.grupos (
  id uuid primary key default gen_random_uuid(),
  nome text not null unique,
  pct_principal numeric(5,2) not null,
  pct_alternativa numeric(5,2) not null,
  ordem int not null default 0,
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz
);

create table public.categorias (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  grupo_id uuid references public.grupos(id),
  tipo text not null default 'despesa' check (tipo in ('despesa','receita')),
  limite numeric(12,2),
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz
);

-- ---------- contas bancárias
create table public.contas_bancarias (
  id uuid primary key default gen_random_uuid(),
  banco text not null,
  apelido text not null,
  titular text not null check (titular in ('Lucas','Thayla','Conjunta')),
  tipo text not null default 'corrente' check (tipo in ('corrente','poupanca','carteira','investimento','caixinha')),
  final4 text check (final4 ~ '^[0-9]{4}$'),
  saldo_inicial numeric(14,2) not null default 0,
  data_saldo date not null default current_date,
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz
);

-- ---------- cartões e faturas
create table public.cartoes (
  id uuid primary key default gen_random_uuid(),
  titular text not null check (titular in ('Lucas','Thayla')),
  banco text not null,
  apelido text not null,
  final4 text check (final4 ~ '^[0-9]{4}$'),
  dia_vencimento int not null check (dia_vencimento between 1 and 31),
  dia_fechamento int check (dia_fechamento between 1 and 31),
  limite numeric(14,2),
  juros_rotativo_am numeric(6,3),
  juros_parcelamento_am numeric(6,3),
  multa_atraso_pct numeric(6,3),
  juros_mora_am numeric(6,3),
  iof_obs text,
  anuidade_valor numeric(10,2),
  anuidade_mes int check (anuidade_mes between 1 and 12),
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz
);

create table public.faturas (
  id uuid primary key default gen_random_uuid(),
  cartao_id uuid not null references public.cartoes(id),
  competencia date not null,           -- 1º dia do mês do vencimento
  fechamento date,
  vencimento date not null,
  status text not null default 'aberta' check (status in ('aberta','fechada','paga')),
  pago_em date,
  comprovante_path text,
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz,
  unique (cartao_id, competencia),
  check (status <> 'paga' or comprovante_path is not null)
);

-- ---------- receitas previstas
create table public.receitas_previstas (
  id uuid primary key default gen_random_uuid(),
  descricao text not null,
  pessoa text not null check (pessoa in ('Lucas','Thayla','Conjunta')),
  tipo text not null check (tipo in ('regular','pontual')),
  valor numeric(14,2) not null,
  dia int check (dia between 1 and 31),     -- regular: dia do mês (31 = último dia)
  data date,                                -- pontual: data estimada
  conta_id uuid references public.contas_bancarias(id),
  destino_deposito text,                    -- onde o dinheiro foi colocado
  ativo boolean not null default true,
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz,
  check ((tipo = 'regular' and dia is not null) or (tipo = 'pontual' and data is not null))
);

-- ---------- contas fixas e vencimentos
create table public.contas_fixas (
  id uuid primary key default gen_random_uuid(),
  descricao text not null,
  valor numeric(14,2),
  dia_vencimento int not null check (dia_vencimento between 1 and 31),
  categoria_id uuid references public.categorias(id),
  forma text check (forma in ('boleto','pix','debito','cartao','outro')),
  conta_id uuid references public.contas_bancarias(id),
  ativo boolean not null default true,
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz
);

create table public.vencimentos (
  id uuid primary key default gen_random_uuid(),
  conta_fixa_id uuid references public.contas_fixas(id),
  descricao text not null,
  valor numeric(14,2),
  vencimento date not null,
  categoria_id uuid references public.categorias(id),
  status text not null default 'aberta' check (status in ('aberta','paga')),
  linha_digitavel text,
  boleto_path text,
  comprovante_path text,
  pago_em date,
  lancamento_id uuid,
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz,
  unique (conta_fixa_id, vencimento),
  check (status <> 'paga' or comprovante_path is not null)
);

-- ---------- sazonais
create table public.sazonais (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  valor_previsto numeric(14,2) not null,
  data_estimada date not null,
  grupo_id uuid references public.grupos(id),
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz
);

-- ---------- regras de categorização
create table public.regras (
  id uuid primary key default gen_random_uuid(),
  padrao text not null,                 -- texto normalizado do estabelecimento/favorecido
  tipo_match text not null default 'contem' check (tipo_match in ('contem','igual')),
  categoria_id uuid not null references public.categorias(id),
  tipo_lancamento text check (tipo_lancamento in ('despesa','receita','transferencia')),
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz,
  unique (padrao, tipo_match)
);

-- ---------- importação de extratos/faturas
create table public.importacoes (
  id uuid primary key default gen_random_uuid(),
  origem text not null check (origem in ('extrato','fatura')),
  conta_id uuid references public.contas_bancarias(id),
  cartao_id uuid references public.cartoes(id),
  arquivo_path text not null,
  arquivo_hash text not null unique,
  periodo_inicio date, periodo_fim date,
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz
);

-- ---------- lançamentos
create table public.lancamentos (
  id uuid primary key default gen_random_uuid(),
  tipo text not null check (tipo in ('despesa','receita','transferencia')),
  descricao text not null,
  estabelecimento text,
  valor numeric(14,2) not null check (valor > 0),
  data date not null,
  categoria_id uuid references public.categorias(id),
  conta_id uuid references public.contas_bancarias(id),
  conta_destino_id uuid references public.contas_bancarias(id),  -- transferências
  cartao_id uuid references public.cartoes(id),
  fatura_id uuid references public.faturas(id),
  origem text check (origem in ('cartao','pix','debito','dinheiro','boleto','outro')),
  parcela_num int, parcela_total int, compra_id uuid,
  status_categoria text not null default 'confirmada' check (status_categoria in ('confirmada','a_confirmar','duvida')),
  categorizado_por text not null default 'manual' check (categorizado_por in ('manual','regra','ia','extrato')),
  conferido boolean not null default false,
  reembolso text check (reembolso in ('solicitar','aguardando','reembolsado')),
  vencimento_id uuid references public.vencimentos(id),
  sazonal_id uuid references public.sazonais(id),
  receita_prevista_id uuid references public.receitas_previstas(id),
  anexo_path text,
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz
);
create index on public.lancamentos (data);
create index on public.lancamentos (cartao_id, fatura_id);
alter table public.vencimentos add constraint vencimentos_lanc_fk foreign key (lancamento_id) references public.lancamentos(id);

create table public.extrato_linhas (
  id uuid primary key default gen_random_uuid(),
  importacao_id uuid not null references public.importacoes(id) on delete cascade,
  data date not null,
  descricao text not null,
  valor numeric(14,2) not null,          -- negativo = saída
  linha_hash text not null unique,
  status text not null default 'pendente' check (status in ('pendente','conferido','novo','duvida','ignorado')),
  lancamento_id uuid references public.lancamentos(id),
  criado_por uuid, criado_em timestamptz, atualizado_por uuid, atualizado_em timestamptz,
  excluido_em timestamptz
);

-- ---------- hábitos, avisos e relatórios
create table public.dias_sem_gasto (
  data date not null,
  user_id uuid not null default auth.uid() references auth.users(id),
  em timestamptz not null default now(),
  primary key (data, user_id)
);

create table public.relatorio_vistos (
  referencia text not null,             -- ex.: '2026-W48'
  user_id uuid not null default auth.uid() references auth.users(id),
  visto_em timestamptz not null default now(),
  primary key (referencia, user_id)
);

create table public.push_inscricoes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint text not null unique,
  chaves jsonb not null,
  criado_em timestamptz not null default now()
);

create table public.pins (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  pin_hash text not null,
  tentativas int not null default 0,
  bloqueado_ate timestamptz,
  atualizado_em timestamptz not null default now()
);

-- ---------- uso e limite da IA
create table public.ia_uso (
  id bigserial primary key,
  em timestamptz not null default now(),
  user_id uuid,
  modelo text not null,
  finalidade text,
  tokens_entrada int not null,
  tokens_saida int not null,
  custo_usd numeric(10,6) not null
);

create table public.config (
  chave text primary key,
  valor jsonb not null,
  atualizado_em timestamptz not null default now()
);

-- ---------- triggers de auditoria e histórico
do $$
declare t text;
begin
  foreach t in array array['grupos','categorias','contas_bancarias','cartoes','faturas','receitas_previstas',
    'contas_fixas','vencimentos','sazonais','regras','importacoes','lancamentos','extrato_linhas']
  loop
    execute format('create trigger %I_auditoria before insert or update on public.%I for each row execute function public.set_auditoria()', t, t);
    execute format('create trigger %I_historico after insert or update or delete on public.%I for each row execute function public.log_historico()', t, t);
  end loop;
end $$;

-- ---------- RLS: só membros do lar
do $$
declare t text;
begin
  foreach t in array array['membros','grupos','categorias','contas_bancarias','cartoes','faturas','receitas_previstas',
    'contas_fixas','vencimentos','sazonais','regras','importacoes','lancamentos','extrato_linhas',
    'historico','dias_sem_gasto','relatorio_vistos','ia_uso','config','push_inscricoes','pins']
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
  foreach t in array array['grupos','categorias','contas_bancarias','cartoes','faturas','receitas_previstas',
    'contas_fixas','vencimentos','sazonais','regras','importacoes','lancamentos','extrato_linhas']
  loop
    execute format('create policy membros_tudo on public.%I for all to authenticated using (public.is_membro()) with check (public.is_membro())', t);
  end loop;
end $$;

create policy membros_ler on public.membros for select to authenticated using (public.is_membro());
create policy historico_ler on public.historico for select to authenticated using (public.is_membro());
create policy ia_uso_ler on public.ia_uso for select to authenticated using (public.is_membro());
create policy config_ler on public.config for select to authenticated using (public.is_membro());
create policy config_gravar on public.config for update to authenticated using (public.is_membro()) with check (public.is_membro());
create policy dsg_ler on public.dias_sem_gasto for select to authenticated using (public.is_membro());
create policy dsg_gravar on public.dias_sem_gasto for insert to authenticated with check (public.is_membro() and user_id = auth.uid());
create policy dsg_apagar on public.dias_sem_gasto for delete to authenticated using (user_id = auth.uid());
create policy rv_ler on public.relatorio_vistos for select to authenticated using (public.is_membro());
create policy rv_gravar on public.relatorio_vistos for insert to authenticated with check (public.is_membro() and user_id = auth.uid());
create policy push_proprio on public.push_inscricoes for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid() and public.is_membro());
-- pins: nenhuma policy direta; acesso só por funções abaixo

-- ---------- PIN (hash com bcrypt, verificado no servidor)
create or replace function public.definir_pin(novo_pin text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if not public.is_membro() then raise exception 'sem acesso'; end if;
  if novo_pin !~ '^[0-9]{4,6}$' then raise exception 'PIN deve ter de 4 a 6 dígitos'; end if;
  insert into pins(user_id, pin_hash) values (auth.uid(), crypt(novo_pin, gen_salt('bf')))
  on conflict (user_id) do update set pin_hash = excluded.pin_hash, tentativas = 0, bloqueado_ate = null, atualizado_em = now();
end $$;

create or replace function public.verificar_pin(pin text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare r pins%rowtype;
begin
  select * into r from pins where user_id = auth.uid();
  if not found then return jsonb_build_object('ok', false, 'motivo', 'sem_pin'); end if;
  if r.bloqueado_ate is not null and r.bloqueado_ate > now() then
    return jsonb_build_object('ok', false, 'motivo', 'bloqueado', 'ate', r.bloqueado_ate);
  end if;
  if r.pin_hash = crypt(pin, r.pin_hash) then
    update pins set tentativas = 0, bloqueado_ate = null where user_id = auth.uid();
    return jsonb_build_object('ok', true);
  end if;
  update pins set
    bloqueado_ate = case when tentativas + 1 >= 5 then now() + interval '1 minute' else null end,
    tentativas = case when tentativas + 1 >= 5 then 0 else tentativas + 1 end
  where user_id = auth.uid();
  return jsonb_build_object('ok', false, 'motivo', 'errado');
end $$;

create or replace function public.tem_pin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from pins where user_id = auth.uid());
$$;

-- ---------- storage privado para anexos
insert into storage.buckets (id, name, public) values ('anexos', 'anexos', false)
on conflict (id) do nothing;

create policy anexos_membros_ler on storage.objects for select to authenticated
  using (bucket_id = 'anexos' and public.is_membro());
create policy anexos_membros_enviar on storage.objects for insert to authenticated
  with check (bucket_id = 'anexos' and public.is_membro());
create policy anexos_membros_apagar on storage.objects for delete to authenticated
  using (bucket_id = 'anexos' and public.is_membro());

-- ---------- dados iniciais
insert into public.grupos (nome, pct_principal, pct_alternativa, ordem) values
  ('Custos fixos', 30, 35, 1),
  ('Conforto', 15, 15, 2),
  ('Metas', 15, 10, 3),
  ('Prazeres', 10, 10, 4),
  ('Liberdade financeira', 25, 25, 5),
  ('Conhecimento', 5, 5, 6);

insert into public.categorias (nome, grupo_id)
select c.nome, g.id from (values
  ('Moradia','Custos fixos'),('Contas da casa','Custos fixos'),('Mercado','Custos fixos'),
  ('Escola do Bruno','Custos fixos'),('Transporte','Custos fixos'),('Saúde','Custos fixos'),('Pets','Custos fixos'),
  ('Alimentação fora','Conforto'),('Cuidados pessoais','Conforto'),('Assinaturas','Conforto'),('Família','Conforto'),
  ('Provisão de sazonais','Metas'),('Dívidas e acordos','Metas'),
  ('Lazer','Prazeres'),('Viagens','Prazeres'),('Presentes','Prazeres'),
  ('Investimentos','Liberdade financeira'),('Reserva','Liberdade financeira'),
  ('Cursos','Conhecimento'),('Livros','Conhecimento')
) as c(nome, grupo) join public.grupos g on g.nome = c.grupo;

insert into public.categorias (nome, tipo) values ('Salário','receita'),('13º salário','receita'),('PLR','receita'),('Reembolso','receita'),('Outras receitas','receita');

insert into public.config (chave, valor) values
  ('orcamento_versao', '"principal"'),
  ('ia_limite_mensal_usd', '2'),
  ('avisos', '{"vencimentos":"08:30","anti_esquecimento":"20:30","relatorio_domingo":"19:00","repeticao_domingo":"20:00","repeticoes_semana":["09:00","19:00"]}');
