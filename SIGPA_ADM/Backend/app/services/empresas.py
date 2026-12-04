"""Condiciones de las empresas: precio propio por producto y bidones de 20 L prestados.

* El precio pactado (cliente_precio_especial) se aplica al crear los pedidos del cliente;
  sin precio pactado rige el precio normal del producto.
* Al entregar a una empresa el repartidor informa los vacíos que recibió; el pedido guarda
  los llenos de 20 L dejados y esos vacíos. Saldo prestado = ajuste_bidones + Σ(llenos − vacíos).
"""

import re

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.cliente import Cliente
from app.models.cliente_precio_especial import ClientePrecioEspecial
from app.models.enums import EstadoPedido
from app.models.pedido import Pedido
from app.models.tipo_cliente import TipoCliente

_VEINTE = re.compile(r"20\s*l\b", re.IGNORECASE)
_PROMO = re.compile(r"\+\s*(\d+)\s*bid[oó]n", re.IGNORECASE)


def bidones_20(nombre_producto: str) -> int:
    """Bidones de 20 L que lleva una unidad del producto (las promos traen los suyos)."""
    promo = _PROMO.search(nombre_producto or "")
    if promo:
        return int(promo.group(1))
    return 1 if _VEINTE.search(nombre_producto or "") else 0


def llenos_entregados(pedido: Pedido) -> int:
    return sum((d.cantidad_entregada or 0) * bidones_20(d.producto.nombre) for d in pedido.detalles)


async def precios_del_cliente(session: AsyncSession, cliente_id: int | None) -> dict[int, float]:
    if cliente_id is None:
        return {}
    filas = await session.execute(
        select(ClientePrecioEspecial.producto_id, ClientePrecioEspecial.precio).where(
            ClientePrecioEspecial.cliente_id == cliente_id
        )
    )
    return {pid: float(precio) for pid, precio in filas.all()}


async def ids_tipo_empresa(session: AsyncSession) -> set[int]:
    filas = await session.execute(select(TipoCliente.id).where(TipoCliente.nombre.ilike("empresa%")))
    return set(filas.scalars().all())


async def saldos_bidones(session: AsyncSession, cliente_ids: list[int] | None = None) -> dict[int, int]:
    """Bidones de 20 L prestados por cliente (solo los que tienen movimientos o ajuste)."""
    movimientos = (
        select(
            Pedido.cliente_id,
            func.coalesce(func.sum(Pedido.bidones_llenos - Pedido.bidones_vacios), 0).label("neto"),
        )
        .where(
            Pedido.estado == EstadoPedido.ENTREGADO,
            Pedido.bidones_llenos.is_not(None),
            Pedido.bidones_vacios.is_not(None),
        )
        .group_by(Pedido.cliente_id)
    )
    ajustes = select(Cliente.id, Cliente.ajuste_bidones).where(Cliente.ajuste_bidones != 0)
    if cliente_ids is not None:
        movimientos = movimientos.where(Pedido.cliente_id.in_(cliente_ids))
        ajustes = ajustes.where(Cliente.id.in_(cliente_ids))
    saldos: dict[int, int] = {}
    for cid, neto in (await session.execute(movimientos)).all():
        saldos[cid] = saldos.get(cid, 0) + int(neto)
    for cid, ajuste in (await session.execute(ajustes)).all():
        saldos[cid] = saldos.get(cid, 0) + int(ajuste)
    return saldos
