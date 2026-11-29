-- Mensagens do Assessor ligadas a um cartão de lançamento: somem junto quando o cartão é apagado.
alter table public.chat_mensagens add column if not exists ref bigint;
create index if not exists chat_mensagens_ref on public.chat_mensagens (ref) where ref is not null;
