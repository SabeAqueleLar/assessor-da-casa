-- Contas individuais com projetos compartilhados.
-- Cada registro (lançamento, conta a pagar, renda) pertence a um projeto e pode ser "só eu":
-- registros "só eu" só aparecem para quem lançou; os demais aparecem para quem participa do projeto.
-- Os dados atuais vão para o projeto "Orçamento doméstico" com Lucas (dono) e Thayla.

create table if not exists public.projetos (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  criado_por uuid references auth.users(id),
  criado_em timestamptz not null default now(),
  arquivado_em timestamptz
);

create table if not exists public.projeto_membros (
  projeto_id uuid not null references public.projetos(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  papel text not null default 'editor' check (papel in ('dono','editor')),
  criado_em timestamptz not null default now(),
  primary key (projeto_id, user_id)
);

-- Regras de compartilhamento de cada pessoa em cada projeto.
-- item: renda | contas_casa | mercado | resto
-- modo: sempre | so_eu (despesas) · inteira | valor | percentual | nada (renda)
create table if not exists public.regras_compartilhamento (
  user_id uuid not null references auth.users(id) on delete cascade,
  projeto_id uuid not null references public.projetos(id) on delete cascade,
  item text not null check (item in ('renda','contas_casa','mercado','resto')),
  modo text not null check (modo in ('sempre','so_eu','inteira','valor','percentual','nada')),
  valor numeric(12,2),
  atualizado_em timestamptz not null default now(),
  primary key (user_id, projeto_id, item)
);

alter table public.convites add column if not exists projeto_id uuid references public.projetos(id) on delete set null;

create or replace function public.membro_do_projeto(p uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p is null or exists (select 1 from public.projeto_membros where projeto_id = p and user_id = auth.uid());
$$;

create or replace function public.dono_do_projeto(p uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.projeto_membros where projeto_id = p and user_id = auth.uid() and papel = 'dono');
$$;

-- Projeto padrão de uma pessoa: o mais antigo em que ela participa.
create or replace function public.projeto_padrao(u uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(
    (select pm.projeto_id from public.projeto_membros pm join public.projetos p on p.id = pm.projeto_id
      where pm.user_id = u and p.arquivado_em is null order by p.criado_em limit 1),
    (select id from public.projetos where arquivado_em is null order by criado_em limit 1));
$$;

-- Dados atuais → Orçamento doméstico.
do $$
declare casa uuid;
begin
  select id into casa from public.projetos where nome = 'Orçamento doméstico' limit 1;
  if casa is null then
    insert into public.projetos (nome, criado_por)
    values ('Orçamento doméstico', (select user_id from public.membros where nome = 'Lucas' limit 1))
    returning id into casa;
  end if;
  insert into public.projeto_membros (projeto_id, user_id, papel)
  select casa, m.user_id, case when m.nome = 'Lucas' then 'dono' else 'editor' end from public.membros m
  on conflict do nothing;
end $$;

alter table public.lancamentos add column if not exists projeto_id uuid references public.projetos(id);
alter table public.lancamentos add column if not exists so_eu boolean;
alter table public.vencimentos add column if not exists projeto_id uuid references public.projetos(id);
alter table public.vencimentos add column if not exists so_eu boolean;
alter table public.receitas_previstas add column if not exists projeto_id uuid references public.projetos(id);
alter table public.receitas_previstas add column if not exists so_eu boolean;

-- Desliga auditoria/histórico só durante o preenchimento das colunas novas.
alter table public.lancamentos disable trigger user;
alter table public.vencimentos disable trigger user;
alter table public.receitas_previstas disable trigger user;
update public.lancamentos set projeto_id = (select id from public.projetos where nome = 'Orçamento doméstico' limit 1), so_eu = false where projeto_id is null;
update public.vencimentos set projeto_id = (select id from public.projetos where nome = 'Orçamento doméstico' limit 1), so_eu = false where projeto_id is null;
update public.receitas_previstas set projeto_id = (select id from public.projetos where nome = 'Orçamento doméstico' limit 1), so_eu = false where projeto_id is null;
alter table public.lancamentos enable trigger user;
alter table public.vencimentos enable trigger user;
alter table public.receitas_previstas enable trigger user;

-- Ao criar um registro sem dizer onde aparece, aplica as regras de quem lançou.
create or replace function public.aplicar_compartilhamento()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_item text := 'resto';
  v_modo text;
  nome_cat text; nome_grupo text; mensal boolean;
begin
  if new.projeto_id is null then new.projeto_id := public.projeto_padrao(coalesce(new.criado_por, auth.uid())); end if;
  if new.so_eu is not null then return new; end if;
  -- Sem pessoa (boleto ou holerite lido do e-mail): vai para o projeto.
  if new.criado_por is null then new.so_eu := false; return new; end if;
  if tg_table_name = 'receitas_previstas' then
    v_item := 'renda';
  elsif tg_table_name = 'vencimentos' then
    v_item := 'contas_casa';
  else
    if new.tipo = 'receita' then v_item := 'renda';
    else
      select c.nome, g.nome, c.conta_mensal into nome_cat, nome_grupo, mensal
        from public.categorias c left join public.grupos g on g.id = c.grupo_id where c.id = new.categoria_id;
      if nome_grupo ~* 'custos? fixos?' and coalesce(mensal, true) then v_item := 'contas_casa';
      elsif nome_cat ~* '^(mercado|farm[aá]cia|pets?)$' then v_item := 'mercado';
      end if;
    end if;
  end if;
  select r.modo into v_modo from public.regras_compartilhamento r
    where r.user_id = new.criado_por and r.projeto_id = new.projeto_id and r.item = v_item;
  -- Sem regra: compartilha (mantém o funcionamento de hoje).
  new.so_eu := coalesce(v_modo in ('so_eu','nada'), false);
  return new;
end $$;

drop trigger if exists lancamentos_zcompartilhar on public.lancamentos;
create trigger lancamentos_zcompartilhar before insert on public.lancamentos for each row execute function public.aplicar_compartilhamento();
drop trigger if exists vencimentos_zcompartilhar on public.vencimentos;
create trigger vencimentos_zcompartilhar before insert on public.vencimentos for each row execute function public.aplicar_compartilhamento();
drop trigger if exists receitas_zcompartilhar on public.receitas_previstas;
create trigger receitas_zcompartilhar before insert on public.receitas_previstas for each row execute function public.aplicar_compartilhamento();

-- Quem vê o quê: membro do projeto vê o que foi trazido para ele; "só eu" só quem lançou.
do $$
declare t text;
begin
  foreach t in array array['lancamentos','vencimentos','receitas_previstas'] loop
    execute format('drop policy if exists membros_ler on public.%I', t);
    execute format('drop policy if exists membros_criar on public.%I', t);
    execute format('drop policy if exists membros_editar on public.%I', t);
    execute format($p$create policy membros_ler on public.%I for select to authenticated
      using (public.is_membro() and public.membro_do_projeto(projeto_id) and (not coalesce(so_eu, false) or criado_por = auth.uid()))$p$, t);
    execute format($p$create policy membros_criar on public.%I for insert to authenticated
      with check (public.is_membro() and public.membro_do_projeto(projeto_id))$p$, t);
    execute format($p$create policy membros_editar on public.%I for update to authenticated
      using (public.is_membro() and public.membro_do_projeto(projeto_id) and (not coalesce(so_eu, false) or criado_por = auth.uid()))
      with check (public.is_membro() and public.membro_do_projeto(projeto_id))$p$, t);
  end loop;
end $$;

alter table public.projetos enable row level security;
alter table public.projeto_membros enable row level security;
alter table public.regras_compartilhamento enable row level security;

create policy projetos_ler on public.projetos for select to authenticated using (public.is_membro() and public.membro_do_projeto(id));
create policy projetos_criar on public.projetos for insert to authenticated with check (public.is_membro() and criado_por = auth.uid());
create policy projetos_editar on public.projetos for update to authenticated using (public.dono_do_projeto(id)) with check (public.dono_do_projeto(id));

create policy pm_ler on public.projeto_membros for select to authenticated using (public.is_membro() and public.membro_do_projeto(projeto_id));
-- Dono adiciona, muda papel e remove; quem cria um projeto entra nele como dono; cada um pode sair.
create policy pm_criar on public.projeto_membros for insert to authenticated with check (
  public.is_membro() and (public.dono_do_projeto(projeto_id)
    or (user_id = auth.uid() and papel = 'dono' and exists (select 1 from public.projetos p where p.id = projeto_id and p.criado_por = auth.uid()))));
create policy pm_editar on public.projeto_membros for update to authenticated using (public.dono_do_projeto(projeto_id)) with check (public.dono_do_projeto(projeto_id));
create policy pm_sair on public.projeto_membros for delete to authenticated using (user_id = auth.uid() or public.dono_do_projeto(projeto_id));

create policy rc_ler on public.regras_compartilhamento for select to authenticated using (public.is_membro() and public.membro_do_projeto(projeto_id));
create policy rc_gravar on public.regras_compartilhamento for insert to authenticated with check (user_id = auth.uid() and public.membro_do_projeto(projeto_id));
create policy rc_mudar on public.regras_compartilhamento for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Convite para um projeto: o dono convida por e-mail. Quem já tem conta entra direto; quem não tem
-- recebe o convite de cadastro (o cadastro continua só para convidados).
create or replace function public.convidar_para_projeto(p uuid, e text, n text)
returns text language plpgsql security definer set search_path = public as $$
declare u uuid;
begin
  if not public.dono_do_projeto(p) then raise exception 'Só o dono do projeto pode convidar.'; end if;
  e := lower(trim(e));
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'E-mail inválido.'; end if;
  select user_id into u from public.membros where lower(email) = e;
  if u is not null then
    insert into public.projeto_membros (projeto_id, user_id, papel) values (p, u, 'editor') on conflict do nothing;
    return 'adicionado';
  end if;
  -- Ainda não: categorias, bancos, cartões e a conversa seguem comuns a todas as contas do app.
  -- Até isso também ser separado por projeto, só entra num projeto quem já tem conta.
  raise exception 'Por enquanto só dá para adicionar quem já tem conta no app.';
  return 'convidado';
end $$;
revoke all on function public.convidar_para_projeto(uuid, text, text) from public, anon;
grant execute on function public.convidar_para_projeto(uuid, text, text) to authenticated;

-- Novo cadastro: entra no projeto do convite, ou ganha um projeto próprio.
create or replace function public.criar_membro_convidado()
returns trigger language plpgsql security definer set search_path = public as $$
declare c record; novo uuid;
begin
  select * into c from public.convites where lower(email) = lower(new.email) limit 1;
  if not found then return new; end if;
  insert into public.membros (user_id, nome, email) values (new.id, c.nome, lower(new.email)) on conflict (user_id) do nothing;
  if c.projeto_id is not null then
    insert into public.projeto_membros (projeto_id, user_id, papel) values (c.projeto_id, new.id, 'editor') on conflict do nothing;
  else
    insert into public.projetos (nome, criado_por) values ('Meu orçamento', new.id) returning id into novo;
    insert into public.projeto_membros (projeto_id, user_id, papel) values (novo, new.id, 'dono');
  end if;
  return new;
end $$;

-- Novo projeto (viagem, reforma…): quem cria entra como dono.
create or replace function public.criar_projeto(n text)
returns uuid language plpgsql security definer set search_path = public as $$
declare novo uuid;
begin
  if not public.is_membro() then raise exception 'Sem acesso.'; end if;
  if coalesce(trim(n), '') = '' then raise exception 'Dê um nome ao projeto.'; end if;
  insert into public.projetos (nome, criado_por) values (trim(n), auth.uid()) returning id into novo;
  insert into public.projeto_membros (projeto_id, user_id, papel) values (novo, auth.uid(), 'dono');
  return novo;
end $$;
revoke all on function public.criar_projeto(text) from public, anon;
grant execute on function public.criar_projeto(text) to authenticated;
