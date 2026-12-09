-- Nota del pedido: lo que pide el cliente al encargar (bidón con manilla, dejar de poli,
-- horario AM/PM o "15 hrs"). La ve el panel y el repartidor en su parada.
-- Solo agrega una columna opcional; idempotente.
alter table public.pedido add column if not exists nota varchar(300);
comment on column public.pedido.nota is 'Indicación del cliente para este pedido (manilla, horario, etc.).';
