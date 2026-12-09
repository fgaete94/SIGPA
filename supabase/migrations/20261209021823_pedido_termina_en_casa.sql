-- Al preparar la ruta, la administración elige si la última vuelta termina en la casa del chofer.
-- Se guarda en los pedidos de esa ruta para mostrarlo en Ruta en curso y en la hoja (NULL = regla del peso).
-- Solo agrega una columna opcional; idempotente.
alter table public.pedido add column if not exists termina_en_casa boolean;
