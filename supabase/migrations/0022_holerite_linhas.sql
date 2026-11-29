-- Linhas do holerite (provento/desconto, padrão CLT ou variável) lidas do PDF.
alter table holerites_recebidos
  add column if not exists itens jsonb not null default '[]'::jsonb,
  add column if not exists total_proventos numeric(12,2),
  add column if not exists total_descontos numeric(12,2);
alter table holerites
  add column if not exists detalhe jsonb not null default '[]'::jsonb;
