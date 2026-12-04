-- Formato del bidón de 20 L que se le lleva a cada cliente (PET normal, Torre, POLI constructora)
-- y foto opcional de la boleta de combustible.
alter table public.cliente
  add column if not exists formato_bidon varchar(10) not null default 'pet'
  constraint cliente_formato_bidon_check check (formato_bidon in ('pet', 'torre', 'poli'));
alter table public.carga_combustible
  add column if not exists foto_path text;
