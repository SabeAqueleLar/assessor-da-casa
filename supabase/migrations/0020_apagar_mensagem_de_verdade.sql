-- Mensagem apagada no chat não fica guardada: ao marcar como apagada, o conteúdo é removido no próprio banco.
create or replace function public.chat_apagar_conteudo()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.excluido_em is not null and old.excluido_em is null then
    new.texto := null; new.anexo_path := null; new.anexo_nome := null; new.lanc := null; new.botoes := null;
  end if;
  return new;
end $$;
revoke execute on function public.chat_apagar_conteudo() from public, anon, authenticated;
create trigger chat_apagar_conteudo before update on public.chat_mensagens for each row execute function public.chat_apagar_conteudo();
-- Limpa o que já tinha sido apagado antes desta regra.
update public.chat_mensagens set texto = null, anexo_path = null, anexo_nome = null, lanc = null, botoes = null where excluido_em is not null;
