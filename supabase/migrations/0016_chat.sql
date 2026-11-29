-- Chat do Assessor salvo e compartilhado entre os membros (mensagens dos dois e do Assessor), em tempo real.
create table public.chat_mensagens (
  id bigserial primary key,
  autor uuid references auth.users(id),          -- null = Assessor
  texto text,
  audio boolean not null default false,          -- veio de áudio (guarda só a transcrição)
  anexo_path text,
  anexo_nome text,
  lanc jsonb,                                    -- cartão de lançamento: rascunho, ids, estado, falta
  botoes jsonb,
  tom text,
  ref text unique,                               -- evita mensagem de evento repetida
  criado_em timestamptz not null default now(),
  editado_em timestamptz,
  excluido_em timestamptz
);
create index on public.chat_mensagens (criado_em desc);
alter table public.chat_mensagens enable row level security;
create policy chat_ler on public.chat_mensagens for select to authenticated using (public.is_membro());
-- Cada um escreve como si mesmo; mensagens do Assessor (autor nulo) são gravadas pelo app de quem conversa.
create policy chat_criar on public.chat_mensagens for insert to authenticated with check (public.is_membro() and (autor = auth.uid() or autor is null));
-- Cartões e botões do Assessor podem ser atualizados por qualquer membro; mensagem de pessoa, só pelo autor.
create policy chat_editar on public.chat_mensagens for update to authenticated
  using (public.is_membro() and (autor is null or autor = auth.uid()))
  with check (public.is_membro() and (autor is null or autor = auth.uid()));
revoke all on public.chat_mensagens from anon;
alter publication supabase_realtime add table public.chat_mensagens;

-- ---------- eventos da casa viram mensagens do Assessor
create or replace function public.chat_evento(p_texto text, p_ref text, p_tom text default null)
returns void language sql security definer set search_path = public as $$
  insert into chat_mensagens (autor, texto, tom, ref) values (null, p_texto, p_tom, p_ref) on conflict (ref) do nothing;
$$;
revoke execute on function public.chat_evento(text, text, text) from public, anon, authenticated;

create or replace function public.brl(v numeric) returns text language sql immutable as $$
  select 'R$ ' || replace(replace(replace(to_char(coalesce(v, 0), 'FM999G999G990D00'), ',', '#'), '.', ','), '#', '.');
$$;

create or replace function public.chat_eventos_vencimento()
returns trigger language plpgsql security definer set search_path = public as $$
declare quem text; novo_email boolean;
begin
  if tg_op = 'INSERT' then novo_email := new.origem = 'email';
  else novo_email := new.origem = 'email' and old.origem is distinct from 'email'; end if;
  if novo_email then
    perform chat_evento('🧾 Chegou por e-mail: ' || new.descricao || coalesce(', ' || brl(new.valor), '') || ', vence ' || to_char(new.vencimento, 'DD/MM') ||
      case when new.alerta is not null then '. ⚠️ ' || new.alerta else '. Está em Contas.' end, 'venc-email:' || new.id);
  end if;
  if tg_op = 'UPDATE' then if old.status = 'aberta' and new.status = 'paga' then
    select nome into quem from membros where user_id = auth.uid();
    perform chat_evento('✓ ' || new.descricao || ' foi paga' || coalesce(' por ' || quem, '') || coalesce(' (' || brl(new.valor) || ')', '') || '.', 'venc-paga:' || new.id, 'ok');
  end if; end if;
  return new;
end $$;
revoke execute on function public.chat_eventos_vencimento() from public, anon, authenticated;
create trigger vencimentos_chat after insert or update on public.vencimentos for each row execute function public.chat_eventos_vencimento();

create or replace function public.chat_eventos_fatura()
returns trigger language plpgsql security definer set search_path = public as $$
declare quem text; cartao text;
begin
  if old.status <> 'paga' and new.status = 'paga' then
    select nome into quem from membros where user_id = auth.uid();
    select apelido into cartao from cartoes where id = new.cartao_id;
    perform chat_evento('✓ Fatura ' || coalesce(cartao, 'do cartão') || ' paga' || coalesce(' por ' || quem, '') || '.', 'fatura-paga:' || new.id, 'ok');
  end if;
  return new;
end $$;
revoke execute on function public.chat_eventos_fatura() from public, anon, authenticated;
create trigger faturas_chat after update on public.faturas for each row execute function public.chat_eventos_fatura();

-- Relatório da semana: uma mensagem só, mesmo sendo enviado para cada membro.
create or replace function public.chat_eventos_aviso()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.tipo = 'relatorio' and new.titulo is not null then
    perform chat_evento('📊 ' || new.titulo || '. ' || coalesce(replace(new.corpo, ' Toque para ver.', ''), ''), 'relatorio:' || coalesce(new.chave, new.em::date::text));
  end if;
  return new;
end $$;
revoke execute on function public.chat_eventos_aviso() from public, anon, authenticated;
create trigger avisos_chat after insert on public.avisos_enviados for each row execute function public.chat_eventos_aviso();
