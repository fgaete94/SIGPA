-- Vista del repartidor: comentario y ubicación de cada entrega, la hora en que
-- se apretó el botón (aunque llegue después, sin señal), el cierre de la ruta
-- con un comentario y los gastos operacionales con foto opcional de la boleta.
-- RLS activado SIN policies, como el resto del esquema (el backend la omite).
-- Las fotos van al bucket privado "boletas" de Supabase Storage: el backend las
-- sube y las lee con el token del usuario, así que el bucket sí tiene policies
-- por rol (app_metadata.rol del token).
-- Solo agrega: el backend actual sigue funcionando con esta migración aplicada.
-- Idempotente: se puede aplicar más de una vez sin error.

alter table public.pedido
  add column if not exists comentario_entrega varchar(300),
  add column if not exists marcado_en timestamp,
  add column if not exists entrega_latitud numeric(9, 6),
  add column if not exists entrega_longitud numeric(9, 6),
  add column if not exists entrega_precision_m integer;

comment on column public.pedido.comentario_entrega is
  'Comentario opcional del repartidor al marcar la parada.';
comment on column public.pedido.marcado_en is
  'Cuándo el repartidor apretó el botón, según su celular (UTC). resultado_en es cuándo llegó al servidor.';
comment on column public.pedido.entrega_latitud is
  'Dónde estaba el celular al marcar la parada (GPS). NULL si no dio permiso o no había señal de GPS.';
comment on column public.pedido.entrega_precision_m is
  'Precisión del GPS al marcar, en metros.';

create table if not exists public.cierre_ruta (
  id            serial primary key,
  repartidor_id integer      not null references public.repartidor (id),
  comentario    varchar(1000) not null,
  creado_en     timestamp    not null default now()
);
alter table public.cierre_ruta enable row level security;
comment on table public.cierre_ruta is 'Comentario del repartidor al terminar la ruta del día.';

create table if not exists public.gasto_operacional (
  id            serial primary key,
  repartidor_id integer       not null references public.repartidor (id),
  monto         numeric(10, 2) not null check (monto > 0),
  motivo        varchar(200)  not null,
  foto_path     text,
  creado_en     timestamp     not null default now()
);
alter table public.gasto_operacional enable row level security;
create index if not exists gasto_operacional_creado_en_idx on public.gasto_operacional (creado_en);
comment on table public.gasto_operacional is
  'Gastos del repartidor durante la ruta (peaje, colación, etc.). foto_path: ruta de la boleta en el bucket "boletas".';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('boletas', 'boletas', false, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "boletas: el repartidor sube" on storage.objects;
create policy "boletas: el repartidor sube" on storage.objects for insert to authenticated
  with check (bucket_id = 'boletas' and (auth.jwt() -> 'app_metadata' ->> 'rol') = 'repartidor');

drop policy if exists "boletas: la administración y el repartidor leen" on storage.objects;
create policy "boletas: la administración y el repartidor leen" on storage.objects for select to authenticated
  using (bucket_id = 'boletas' and (auth.jwt() -> 'app_metadata' ->> 'rol') in ('admin', 'repartidor'));

drop policy if exists "boletas: el repartidor borra" on storage.objects;
create policy "boletas: el repartidor borra" on storage.objects for delete to authenticated
  using (bucket_id = 'boletas' and (auth.jwt() -> 'app_metadata' ->> 'rol') = 'repartidor');
