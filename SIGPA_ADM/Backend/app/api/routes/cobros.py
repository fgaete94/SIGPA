"""Transferencias por cobrar.

Pedidos entregados que el cliente pagó (o pagará) por transferencia. El
administrador revisa su cuenta y marca a mano cada pedido como pagado; queda
quién y cuándo, y se puede deshacer.
"""

from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.core.database import SessionLocal
from app.core.security import require_admin
from app.models.detalle_pedido import DetallePedido
from app.models.enums import EstadoPedido
from app.models.pedido import Pedido
from app.schemas.pedido import LineaResumenOut
from app.services.auditoria_service import construir_snapshot, registrar_auditoria

router = APIRouter(dependencies=[Depends(require_admin)])


class CobroOut(BaseModel):
    id: int
    cliente_id: int
    cliente_nombre: str
    cliente_telefono: str | None
    total: float
    entregado_en: datetime | None
    pagado_en: datetime | None
    pagado_por: str | None
    # Lo que se está cobrando, para mostrarlo en corto (1x20L 1 Usb...).
    lineas_resumen: list[LineaResumenOut] = []


class MarcarPagoRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pedido_ids: list[int] = Field(min_length=1, max_length=500)
    pagado: bool


def _nombre(cliente) -> str:
    return " ".join(x for x in [cliente.nombre, cliente.apellido_paterno, cliente.apellido_materno] if x)


def _cobro_out(p: Pedido) -> CobroOut:
    return CobroOut(
        id=p.id,
        cliente_id=p.cliente_id,
        cliente_nombre=_nombre(p.cliente),
        cliente_telefono=p.cliente.telefono,
        total=p.total,
        entregado_en=p.resultado_en,
        pagado_en=p.pagado_en,
        pagado_por=p.pagado_por,
        lineas_resumen=[
            LineaResumenOut(
                producto_nombre=d.producto.nombre,
                cantidad_solicitada=d.cantidad_solicitada,
                cantidad_entregada=d.cantidad_entregada,
            )
            for d in p.detalles
        ],
    )


def _por_transferencia():
    return select(Pedido).where(
        Pedido.estado == EstadoPedido.ENTREGADO, Pedido.medio_pago == "transferencia"
    )


@router.get("", response_model=list[CobroOut])
async def listar_cobros(estado: Literal["pendientes", "pagados"] = Query("pendientes")):
    consulta = _por_transferencia().options(
        selectinload(Pedido.cliente),
        selectinload(Pedido.detalles).selectinload(DetallePedido.producto),
    )
    if estado == "pendientes":
        consulta = consulta.where(Pedido.pagado_en.is_(None)).order_by(Pedido.resultado_en)
    else:
        consulta = consulta.where(Pedido.pagado_en.is_not(None)).order_by(Pedido.pagado_en.desc()).limit(500)
    async with SessionLocal() as session:
        pedidos = (await session.execute(consulta)).scalars().all()
    return [_cobro_out(p) for p in pedidos]


@router.post("/marcar", response_model=list[CobroOut])
async def marcar_pago(datos: MarcarPagoRequest, current_user: dict = Depends(require_admin)):
    ids = sorted(set(datos.pedido_ids))
    usuario = current_user.get("email")
    async with SessionLocal() as session:
        pedidos = (await session.execute(
            _por_transferencia().where(Pedido.id.in_(ids)).options(selectinload(Pedido.cliente), selectinload(Pedido.detalles).selectinload(DetallePedido.producto)).with_for_update(of=Pedido)
        )).scalars().all()
        faltan = sorted(set(ids) - {p.id for p in pedidos})
        if faltan:
            raise HTTPException(status_code=409, detail=f"Estos pedidos ya no son transferencias entregadas: {', '.join(map(str, faltan))}. Actualiza la lista.")
        antes = {p.id: construir_snapshot(p) for p in pedidos}
        ahora = datetime.utcnow()
        cambiados = []
        for p in pedidos:
            if datos.pagado and p.pagado_en is None:
                p.pagado_en, p.pagado_por = ahora, usuario
                cambiados.append(p)
            elif not datos.pagado and p.pagado_en is not None:
                p.pagado_en, p.pagado_por = None, None
                cambiados.append(p)
        await session.commit()
        salida = [_cobro_out(p) for p in pedidos]
        despues = {p.id: construir_snapshot(p) for p in cambiados}
    for p in cambiados:
        await registrar_auditoria(
            usuario=usuario, entidad="pedido", entidad_id=p.id,
            accion="marcar_pagado" if datos.pagado else "deshacer_pagado",
            antes=antes[p.id], despues=despues[p.id],
        )
    return salida
