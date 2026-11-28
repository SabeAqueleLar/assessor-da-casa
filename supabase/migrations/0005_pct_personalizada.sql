alter table public.grupos add column pct_personalizada numeric(5,2);
update public.grupos set pct_personalizada = pct_principal;
