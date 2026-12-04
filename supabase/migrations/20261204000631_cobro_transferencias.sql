-- Transferencias por cobrar: el administrador marca a mano cuándo el cliente pagó.
alter table public.pedido
  add column if not exists pagado_en timestamp without time zone,
  add column if not exists pagado_por varchar(255);

create index if not exists pedido_por_cobrar_idx
  on public.pedido (cliente_id)
  where estado = 'entregado' and medio_pago = 'transferencia' and pagado_en is null;
