-- Contas a pagar: forma de pagamento (boleto, Pix, dinheiro…) e, no Pix, a chave e o nome de quem recebe.
alter table public.contas_fixas drop constraint if exists contas_fixas_forma_check;
alter table public.contas_fixas add constraint contas_fixas_forma_check check (forma in ('boleto','pix','dinheiro','debito','cartao','outro'));
alter table public.contas_fixas add column if not exists pix_chave text, add column if not exists beneficiario text;
alter table public.vencimentos add column if not exists forma text check (forma in ('boleto','pix','dinheiro','debito','cartao','outro')),
  add column if not exists pix_chave text;
-- Vencimentos já gerados herdam a forma da conta fixa.
update public.vencimentos v set forma = f.forma from public.contas_fixas f where v.conta_fixa_id = f.id and v.forma is null;
