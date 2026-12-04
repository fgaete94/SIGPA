"""Condiciones de las empresas: precios pactados por producto y bidones de 20 L prestados."""

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import selectinload

from app.core.database import SessionLocal
from app.core.security import require_admin
from app.models.cliente import Cliente
from app.models.cliente_precio_especial import ClientePrecioEspecial
from app.models.enums import EstadoPedido
from app.models.pedido import Pedido
from app.models.producto import Producto
from app.services.auditoria_service import registrar_auditoria
from app.services.empresas import ids_tipo_empresa, saldos_bidones

router = APIRouter(prefix="/empresas", tags=["empresas"], dependencies=[Depends(require_admin)])


class PrecioEspecialOut(BaseModel):
    producto_id: int
    producto_nombre: str
    precio: float
    precio_normal: float


class MovimientoBidonesOut(BaseModel):
    pedido_id: int
    fecha: datetime | None
    llenos: int
    vacios: int


class CondicionesEmpresaOut(BaseModel):
    cliente_id: int
    es_empresa: bool
    precios: list[PrecioEspecialOut]
    saldo_bidones: int
    ajuste_bidones: int
    movimientos: list[MovimientoBidonesOut]


class PrecioEspecialIn(BaseModel):
    producto_id: int
    precio: float = Field(ge=0, le=10_000_000)


class PreciosIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    precios: list[PrecioEspecialIn] = Field(max_length=50)


class SaldoIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    saldo: int = Field(ge=-10_000, le=10_000)


class SaldoEmpresaOut(BaseModel):
    cliente_id: int
    nombre: str
    telefono: str | None
    saldo: int


def _nombre(c: Cliente) -> str:
    return " ".join(p for p in (c.nombre, c.apellido_paterno, c.apellido_materno) if p)


async def _condiciones(session, cliente: Cliente) -> CondicionesEmpresaOut:
    filas = (
        await session.execute(
            select(ClientePrecioEspecial)
            .where(ClientePrecioEspecial.cliente_id == cliente.id)
            .options(selectinload(ClientePrecioEspecial.producto))
        )
    ).scalars().all()
    movimientos = (
        await session.execute(
            select(Pedido)
            .where(
                Pedido.cliente_id == cliente.id,
                Pedido.estado == EstadoPedido.ENTREGADO,
                Pedido.bidones_llenos.is_not(None),
                Pedido.bidones_vacios.is_not(None),
            )
            .order_by(Pedido.resultado_en.desc().nulls_last())
            .limit(30)
        )
    ).scalars().all()
    saldo = (await saldos_bidones(session, [cliente.id])).get(cliente.id, 0)
    return CondicionesEmpresaOut(
        cliente_id=cliente.id,
        es_empresa=cliente.tipo_cliente_id in await ids_tipo_empresa(session),
        precios=[
            PrecioEspecialOut(
                producto_id=f.producto_id,
                producto_nombre=f.producto.nombre,
                precio=float(f.precio),
                precio_normal=float(f.producto.precio_unitario),
            )
            for f in sorted(filas, key=lambda f: f.producto_id)
        ],
        saldo_bidones=saldo,
        ajuste_bidones=cliente.ajuste_bidones,
        movimientos=[
            MovimientoBidonesOut(pedido_id=p.id, fecha=p.resultado_en, llenos=p.bidones_llenos, vacios=p.bidones_vacios)
            for p in movimientos
        ],
    )


async def _cliente(session, cliente_id: int) -> Cliente:
    cliente = await session.get(Cliente, cliente_id)
    if cliente is None:
        raise HTTPException(status_code=404, detail="Cliente no encontrado")
    return cliente


@router.get("/bidones", response_model=list[SaldoEmpresaOut])
async def empresas_con_bidones():
    """Clientes con bidones de 20 L prestados (o a favor), del mayor saldo al menor."""
    async with SessionLocal() as session:
        saldos = {cid: s for cid, s in (await saldos_bidones(session)).items() if s != 0}
        if not saldos:
            return []
        clientes = (await session.execute(select(Cliente).where(Cliente.id.in_(saldos)))).scalars().all()
    return sorted(
        (SaldoEmpresaOut(cliente_id=c.id, nombre=_nombre(c), telefono=c.telefono, saldo=saldos[c.id]) for c in clientes),
        key=lambda e: (-e.saldo, e.nombre),
    )


@router.get("/{cliente_id}", response_model=CondicionesEmpresaOut)
async def condiciones_empresa(cliente_id: int):
    async with SessionLocal() as session:
        return await _condiciones(session, await _cliente(session, cliente_id))


@router.put("/{cliente_id}/precios", response_model=CondicionesEmpresaOut)
async def guardar_precios(cliente_id: int, datos: PreciosIn, current_user: dict = Depends(require_admin)):
    """Reemplaza los precios pactados del cliente (lista vacía = vuelve a precios normales)."""
    ids = [p.producto_id for p in datos.precios]
    if len(ids) != len(set(ids)):
        raise HTTPException(status_code=422, detail="Un producto aparece más de una vez.")
    async with SessionLocal() as session:
        cliente = await _cliente(session, cliente_id)
        existentes = set((await session.execute(select(Producto.id).where(Producto.id.in_(ids)))).scalars().all())
        faltan = sorted(set(ids) - existentes)
        if faltan:
            raise HTTPException(status_code=404, detail=f"Producto(s) no encontrado(s): {faltan}")
        antes = (await _condiciones(session, cliente)).precios
        await session.execute(delete(ClientePrecioEspecial).where(ClientePrecioEspecial.cliente_id == cliente_id))
        session.add_all(
            ClientePrecioEspecial(cliente_id=cliente_id, producto_id=p.producto_id, precio=p.precio) for p in datos.precios
        )
        await session.commit()
        salida = await _condiciones(session, cliente)
    await registrar_auditoria(
        usuario=current_user.get("email"),
        entidad="cliente",
        entidad_id=cliente_id,
        accion="precios_especiales",
        antes={"precios": [p.model_dump() for p in antes]},
        despues={"precios": [p.model_dump() for p in salida.precios]},
    )
    return salida


@router.put("/{cliente_id}/saldo-bidones", response_model=CondicionesEmpresaOut)
async def corregir_saldo(cliente_id: int, datos: SaldoIn, current_user: dict = Depends(require_admin)):
    """Fija el saldo de bidones prestados (p. ej. tras contar en la empresa): ajusta la corrección manual."""
    async with SessionLocal() as session:
        cliente = await _cliente(session, cliente_id)
        saldo_actual = (await saldos_bidones(session, [cliente_id])).get(cliente_id, 0)
        antes = {"saldo_bidones": saldo_actual, "ajuste_bidones": cliente.ajuste_bidones}
        cliente.ajuste_bidones += datos.saldo - saldo_actual
        await session.commit()
        salida = await _condiciones(session, cliente)
    await registrar_auditoria(
        usuario=current_user.get("email"),
        entidad="cliente",
        entidad_id=cliente_id,
        accion="corregir_saldo_bidones",
        antes=antes,
        despues={"saldo_bidones": salida.saldo_bidones, "ajuste_bidones": salida.ajuste_bidones},
    )
    return salida
