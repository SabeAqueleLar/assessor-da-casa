alter table public.chat_mensagens add column para text not null default 'assessor' check (para in ('assessor', 'conversa'));
comment on column public.chat_mensagens.para is 'assessor = o Assessor processa (lançamento/pergunta); conversa = recado entre os membros, o Assessor ignora.';

-- Recado entre os dois: avisa no celular de quem não mandou.
create or replace function public.chat_avisar_conversa()
returns trigger language plpgsql security definer set search_path = public, extensions, vault as $$
declare nome text;
begin
  if new.autor is not null and new.para = 'conversa' and coalesce(new.texto, '') <> '' then
    select m.nome into nome from membros m where m.user_id = new.autor;
    perform net.http_post(
      url := 'https://duzcyhprzlgjljeytgbf.supabase.co/functions/v1/avisos',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
      body := jsonb_build_object('acao', 'mensagem', 'autor', new.autor, 'titulo', coalesce(nome, 'Mensagem'), 'corpo', left(new.texto, 200)));
  end if;
  return new;
end $$;
revoke execute on function public.chat_avisar_conversa() from public, anon, authenticated;
create trigger chat_avisar after insert on public.chat_mensagens for each row execute function public.chat_avisar_conversa();
