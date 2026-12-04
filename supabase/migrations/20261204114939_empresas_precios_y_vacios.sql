-- Empresas: precio propio por producto y control de bidones vacíos.
-- * cliente_precio_especial: precio pactado con un cliente para un producto. Se usa al
--   crear sus pedidos (panel, bot, venta en la calle); sin fila, rige el precio normal.
-- * pedido.bidones_llenos / bidones_vacios: bidones de 20 L dejados y vacíos recibidos,
--   que el repartidor informa al entregar a una empresa. NULL en particulares.
-- * cliente.ajuste_bidones: corrección manual del saldo de bidones prestados.
--   Saldo = ajuste_bidones + suma(bidones_llenos - bidones_vacios).
-- RLS activado SIN policies, como el resto del esquema (el backend la omite).
-- Solo agrega: el backend actual sigue funcionando con esta migración aplicada.
-- Idempotente: se puede aplicar más de una vez sin error.

create table if not exists public.cliente_precio_especial (
  cliente_id    integer        not null references public.cliente (id) on delete cascade,
  producto_id   integer        not null references public.producto (id) on delete cascade,
  precio        numeric(10, 2) not null check (precio >= 0),
  actualizado_en timestamp     not null default now(),
  primary key (cliente_id, producto_id)
);
alter table public.cliente_precio_especial enable row level security;
comment on table public.cliente_precio_especial is
  'Precio pactado con un cliente (empresa) para un producto; reemplaza al precio normal en sus pedidos nuevos.';

alter table public.cliente
  add column if not exists ajuste_bidones integer not null default 0;
comment on column public.cliente.ajuste_bidones is
  'Corrección manual del saldo de bidones de 20 L prestados a la empresa.';

alter table public.pedido
  add column if not exists bidones_llenos integer check (bidones_llenos >= 0),
  add column if not exists bidones_vacios integer check (bidones_vacios >= 0);
comment on column public.pedido.bidones_llenos is
  'Bidones de 20 L dejados en la entrega a una empresa (NULL si no se controla).';
comment on column public.pedido.bidones_vacios is
  'Bidones vacíos de 20 L que la empresa devolvió en esa entrega (NULL si no se controla).';
