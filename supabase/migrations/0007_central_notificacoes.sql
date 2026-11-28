alter table public.avisos_enviados add column titulo text, add column corpo text, add column url text, add column lido_em timestamptz;
drop policy if exists avisos_ler on public.avisos_enviados;
create policy avisos_proprios_ler on public.avisos_enviados for select to authenticated using (user_id = auth.uid() and public.is_membro());
create policy avisos_proprios_marcar on public.avisos_enviados for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create index on public.avisos_enviados (user_id, em desc);
