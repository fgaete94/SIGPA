"""Vista del repartidor en el celular y lo que la administración necesita para
asignarle la ruta y ver el combustible. El repartidor solo llega a /repartidor/*:
el resto de la API exige el rol admin (ver app/core/security.py)."""

import base64
import binascii
import logging
from datetime import date, datetime, timedelta, timezone
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.config import settings
from app.core.database import SessionLocal
from app.core.security import require_admin, require_repartidor
from app.models.cliente import Cliente
from app.models.detalle_pedido import DetallePedido
from app.models.enums import EstadoPedido
from app.models.pedido import Pedido
from app.models.producto import Producto
from app.models.repartidor import CargaCombustible, CierreRuta, GastoOperacional, IntentoNoEntregado, Repartidor
from app.schemas.pedido import DetallePedidoLineaOut, LineaEntregaRequest
from app.services.auditoria_service import construir_snapshot, registrar_auditoria
from app.services.empresas import ids_tipo_empresa, llenos_entregados, precios_del_cliente
from app.services.entrega import ZONA_HORARIA, cerrar_entrega, dia_chile, hoy_chile, total_pedido

logger = logging.getLogger(__name__)

router_repartidor = APIRouter(prefix="/repartidor", tags=["repartidor"])
router_admin = APIRouter(tags=["repartidor"], dependencies=[Depends(require_admin)])

ESTADOS_POR_ENTREGAR = (EstadoPedido.CONFIRMADO, EstadoPedido.EN_DESPACHO)
ESTADOS_RESUELTOS = (EstadoPedido.ENTREGADO, EstadoPedido.NO_ENTREGADO)


class RepartidorOut(BaseModel):
    id: int
    nombre: str


class AsignarRutaRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # null quita la asignación
    repartidor_id: int | None
    pedido_ids: list[int]


class ParadaOut(BaseModel):
    id: int
    viaje: int | None
    orden_entrega: int | None
    estado: EstadoPedido
    cliente_nombre: str | None
    cliente_telefono: str | None
    # Formato del bidón de 20 L del cliente (pet, torre, poli): para saber qué cargar.
    formato_bidon: str = "pet"
    # Empresa: al entregar se informan los bidones vacíos recibidos.
    es_empresa: bool = False
    bidones_llenos: int | None = None
    bidones_vacios: int | None = None
    direccion: str | None
    latitud: float | None
    longitud: float | None
    total: float
    medio_pago: str | None
    resultado_en: datetime | None
    marcado_en: datetime | None = None
    comentario_entrega: str | None = None
    # Indicación del cliente al pedir (manilla, horario...).
    nota: str | None = None
    entrega_ajustada: bool
    lineas: list[DetallePedidoLineaOut]


class RepartidorNombreOut(BaseModel):
    nombre: str


class RutaRepartidorOut(BaseModel):
    repartidor: RepartidorNombreOut
    paradas: list[ParadaOut]
    viajes: list[dict] = []


class ResultadoParadaRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # null deshace lo marcado hoy (botón "Corregir")
    resultado: Literal["entregado", "no_entregado"] | None
    medio_pago: Literal["efectivo", "transferencia"] | None = None
    # Sin líneas se entiende que entregó todo lo pedido.
    lineas: list[LineaEntregaRequest] | None = None
    # Productos que el cliente no pidió y se le dejaron igual, al precio del catálogo.
    extras: list["ProductoExtraRequest"] | None = None
    # Comentario corto opcional del repartidor.
    comentario: str | None = Field(default=None, max_length=300)
    # Empresas: bidones vacíos de 20 L recibidos. Sin dato se asume uno por cada lleno dejado.
    vacios_devueltos: int | None = Field(default=None, ge=0, le=1000)
    # Cuándo apretó el botón según el celular (puede llegar más tarde si no había señal).
    marcado_en: datetime | None = None
    # Dónde estaba el celular al marcar (GPS), si dio permiso.
    latitud: float | None = Field(default=None, ge=-90, le=90)
    longitud: float | None = Field(default=None, ge=-180, le=180)
    precision_m: float | None = Field(default=None, ge=0, le=100_000)


class ProductoExtraRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    producto_id: int
    cantidad: int = Field(gt=0, le=9999)


ResultadoParadaRequest.model_rebuild()


class CargaCombustibleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    cargo: bool
    monto: int | None = Field(default=None, gt=0, le=9_999_999)
    medio_pago: Literal["efectivo", "tarjeta"] | None = None
    # Foto de la boleta en base64 (sin "data:"), opcional.
    foto_base64: str | None = None
    foto_tipo: Literal["image/jpeg", "image/png", "image/webp"] | None = None


class CargaCombustibleOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    repartidor_id: int
    cargo: bool
    monto: float | None
    medio_pago: str | None
    tiene_foto: bool = False
    creado_en: datetime
    # Si la foto no se pudo guardar, la carga queda igual y se avisa.
    aviso: str | None = None


def _carga_out(carga: CargaCombustible, aviso: str | None = None) -> CargaCombustibleOut:
    return CargaCombustibleOut(
        id=carga.id,
        repartidor_id=carga.repartidor_id,
        cargo=carga.cargo,
        monto=carga.monto,
        medio_pago=carga.medio_pago,
        tiene_foto=bool(carga.foto_path),
        creado_en=carga.creado_en,
        aviso=aviso,
    )


class CombustibleRepartidorOut(BaseModel):
    repartidor: str
    registros: list[CargaCombustibleOut]


def _dia_chile_python(momento_utc: datetime) -> date:
    return momento_utc.replace(tzinfo=timezone.utc).astimezone(ZoneInfo(ZONA_HORARIA)).date()


def _nombre_cliente(cliente: Cliente | None) -> str | None:
    if cliente is None:
        return None
    return " ".join(p for p in (cliente.nombre, cliente.apellido_paterno, cliente.apellido_materno) if p)


def _parada_out(pedido: Pedido, empresas: set[int] | frozenset = frozenset()) -> ParadaOut:
    cliente = pedido.cliente
    return ParadaOut(
        id=pedido.id,
        viaje=pedido.viaje,
        orden_entrega=pedido.orden_entrega,
        estado=pedido.estado,
        cliente_nombre=_nombre_cliente(cliente),
        cliente_telefono=cliente.telefono if cliente else None,
        formato_bidon=(cliente.formato_bidon if cliente else None) or "pet",
        es_empresa=bool(cliente and cliente.tipo_cliente_id in empresas),
        bidones_llenos=pedido.bidones_llenos,
        bidones_vacios=pedido.bidones_vacios,
        direccion=pedido.direccion_despacho or (cliente.direccion if cliente else None),
        latitud=pedido.latitud,
        longitud=pedido.longitud,
        total=pedido.total,
        medio_pago=pedido.medio_pago,
        resultado_en=pedido.resultado_en,
        marcado_en=pedido.marcado_en,
        comentario_entrega=pedido.comentario_entrega,
        nota=pedido.nota,
        entrega_ajustada=pedido.entrega_ajustada,
        lineas=[
            DetallePedidoLineaOut(
                id=d.id,
                producto_id=d.producto_id,
                cantidad_solicitada=d.cantidad_solicitada,
                cantidad_entregada=d.cantidad_entregada,
                precio_unitario=d.precio_unitario,
                producto_nombre=d.producto.nombre,
            )
            for d in sorted(pedido.detalles, key=lambda d: d.id)
        ],
    )


async def _repartidor_actual(session: AsyncSession, current_user: dict) -> Repartidor:
    """El repartidor de la cuenta con sesión. El rol solo no basta: sin su fila no tiene ruta."""
    try:
        auth_user_id = UUID(str(current_user.get("user_id")))
    except ValueError:
        auth_user_id = None
    repartidor = None
    if auth_user_id is not None:
        result = await session.execute(
            select(Repartidor).where(Repartidor.auth_user_id == auth_user_id, Repartidor.activo.is_(True))
        )
        repartidor = result.scalar_one_or_none()
    if repartidor is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Tu cuenta no está registrada como repartidor. Avísale a la administración.",
        )
    return repartidor


# ---------- Administración ----------


@router_admin.get("/repartidores", response_model=list[RepartidorOut])
async def listar_repartidores():
    async with SessionLocal() as session:
        result = await session.execute(
            select(Repartidor).where(Repartidor.activo.is_(True)).order_by(Repartidor.nombre)
        )
        return [RepartidorOut(id=r.id, nombre=r.nombre) for r in result.scalars()]


@router_admin.post("/rutas/asignar")
async def asignar_ruta(datos: AsignarRutaRequest, current_user: dict = Depends(require_admin)):
    """Asigna las paradas por entregar a un repartidor, que las verá en su celular."""
    if not datos.pedido_ids:
        return {"asignados": 0}
    async with SessionLocal() as session:
        if datos.repartidor_id is not None:
            repartidor = await session.get(Repartidor, datos.repartidor_id)
            if repartidor is None or not repartidor.activo:
                raise HTTPException(status_code=404, detail="Repartidor no encontrado")

        result = await session.execute(
            select(Pedido).where(Pedido.id.in_(datos.pedido_ids)).with_for_update()
        )
        pedidos = result.scalars().all()
        faltantes = sorted(set(datos.pedido_ids) - {p.id for p in pedidos})
        if faltantes:
            raise HTTPException(status_code=404, detail=f"Pedido(s) no encontrado(s): {faltantes}")
        fuera = sorted(p.id for p in pedidos if p.estado not in ESTADOS_POR_ENTREGAR)
        if fuera:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Solo se asignan pedidos confirmados o en despacho. No se pudo con: {fuera}",
            )

        cambios = []
        for pedido in pedidos:
            antes = construir_snapshot(pedido)
            pedido.repartidor_id = datos.repartidor_id
            pedido.actualizado_en = datetime.utcnow()
            cambios.append((pedido, antes))
        await session.commit()

        for pedido, antes in cambios:
            await registrar_auditoria(
                usuario=current_user.get("email"),
                entidad="pedido",
                entidad_id=pedido.id,
                accion="asignar_repartidor",
                antes=antes,
                despues=construir_snapshot(pedido),
            )
    return {"asignados": len(cambios)}


@router_admin.get("/combustible", response_model=list[CargaCombustibleOut])
async def combustible_del_periodo(desde: date = Query(...), hasta: date = Query(...)):
    if desde > hasta:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="La fecha 'desde' no puede ser posterior a 'hasta'",
        )
    dia = dia_chile(CargaCombustible.creado_en)
    async with SessionLocal() as session:
        result = await session.execute(
            select(CargaCombustible)
            .where(dia >= desde, dia <= hasta)
            .order_by(CargaCombustible.creado_en, CargaCombustible.id)
        )
        return [_carga_out(c) for c in result.scalars()]


@router_admin.get("/rutas/combustible", response_model=list[CombustibleRepartidorOut])
async def combustible_de_hoy():
    """Lo informado hoy por cada repartidor; los que no han informado no aparecen."""
    async with SessionLocal() as session:
        result = await session.execute(
            select(CargaCombustible, Repartidor.nombre)
            .join(Repartidor, Repartidor.id == CargaCombustible.repartidor_id)
            .where(dia_chile(CargaCombustible.creado_en) == hoy_chile())
            .order_by(Repartidor.nombre, CargaCombustible.creado_en, CargaCombustible.id)
        )
        por_repartidor: dict[str, list[CargaCombustible]] = {}
        for carga, nombre in result.all():
            por_repartidor.setdefault(nombre, []).append(carga)
    return [
        CombustibleRepartidorOut(
            repartidor=nombre,
            registros=[_carga_out(c) for c in cargas],
        )
        for nombre, cargas in por_repartidor.items()
    ]


# ---------- Repartidor ----------


@router_repartidor.get("/ruta", response_model=RutaRepartidorOut)
async def ruta_del_repartidor(current_user: dict = Depends(require_repartidor)):
    """Sus paradas por entregar y las que ya resolvió hoy, en el orden de la ruta."""
    async with SessionLocal() as session:
        repartidor = await _repartidor_actual(session, current_user)
        result = await session.execute(
            select(Pedido)
            .where(
                Pedido.repartidor_id == repartidor.id,
                Pedido.orden_entrega.is_not(None),
                or_(
                    Pedido.estado.in_(ESTADOS_POR_ENTREGAR),
                    and_(
                        Pedido.estado.in_(ESTADOS_RESUELTOS),
                        dia_chile(Pedido.resultado_en) == hoy_chile(),
                    ),
                ),
            )
            .options(
                selectinload(Pedido.cliente),
                selectinload(Pedido.detalles).selectinload(DetallePedido.producto),
            )
            .order_by(Pedido.viaje.asc().nulls_last(), Pedido.orden_entrega, Pedido.id)
        )
        empresas = await ids_tipo_empresa(session)
        paradas = [_parada_out(p, empresas) for p in result.scalars()]
    return RutaRepartidorOut(repartidor=RepartidorNombreOut(nombre=repartidor.nombre), paradas=paradas)


async def _agregar_extras(session: AsyncSession, pedido: Pedido, extras: list[ProductoExtraRequest]) -> None:
    """Agrega como líneas nuevas (cantidad_solicitada = 0) lo que el cliente no pidió."""
    ids = [e.producto_id for e in extras]
    if len(ids) != len(set(ids)):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Un producto agregado aparece más de una vez.",
        )
    ya_en_pedido = sorted(set(ids) & {d.producto_id for d in pedido.detalles})
    if ya_en_pedido:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Producto(s) que ya están en el pedido: {ya_en_pedido}. Ajusta su cantidad.",
        )
    result = await session.execute(select(Producto).where(Producto.id.in_(ids)))
    productos = {p.id: p for p in result.scalars()}
    faltantes = sorted(set(ids) - set(productos))
    if faltantes:
        raise HTTPException(status_code=404, detail=f"Producto(s) no encontrado(s): {faltantes}")
    pactados = await precios_del_cliente(session, pedido.cliente_id)
    for extra in extras:
        producto = productos[extra.producto_id]
        pedido.detalles.append(
            DetallePedido(
                producto_id=producto.id,
                producto=producto,
                cantidad_solicitada=0,
                cantidad_entregada=extra.cantidad,
                precio_unitario=pactados.get(producto.id, producto.precio_unitario),
            )
        )


async def _marcar_entregado(
    session: AsyncSession, pedido: Pedido, datos: ResultadoParadaRequest, es_empresa: bool = False
) -> None:
    if datos.medio_pago is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Falta el método de pago.")
    detalles = {d.id: d for d in pedido.detalles}
    enviadas = {l.detalle_id: l.cantidad_entregada for l in datos.lineas or []}
    ajenas = sorted(set(enviadas) - set(detalles))
    if ajenas:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Detalle(s) que no son de este pedido: {ajenas}",
        )
    cantidades = {i: enviadas.get(i, d.cantidad_solicitada) for i, d in detalles.items()}
    if not any(cantidades.values()) and not datos.extras:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="No se entregó ninguna unidad: marca No entregado.",
        )
    if datos.extras:
        await _agregar_extras(session, pedido, datos.extras)
    for i, cantidad in cantidades.items():
        detalles[i].cantidad_entregada = cantidad
    cerrar_entrega(pedido)
    pedido.medio_pago = datos.medio_pago
    if es_empresa:
        pedido.bidones_llenos = llenos_entregados(pedido)
        pedido.bidones_vacios = pedido.bidones_llenos if datos.vacios_devueltos is None else datos.vacios_devueltos


def _marcar_no_entregado(session: AsyncSession, pedido: Pedido, repartidor: Repartidor) -> None:
    ahora = datetime.utcnow()
    pedido.estado = EstadoPedido.NO_ENTREGADO
    pedido.medio_pago = None
    pedido.resultado_en = ahora
    pedido.actualizado_en = ahora
    session.add(
        IntentoNoEntregado(
            pedido_id=pedido.id,
            repartidor_id=repartidor.id,
            viaje=pedido.viaje,
            orden_entrega=pedido.orden_entrega,
            total=pedido.total,
            creado_en=ahora,
        )
    )


async def _deshacer_resultado(session: AsyncSession, pedido: Pedido) -> None:
    if pedido.estado == EstadoPedido.NO_ENTREGADO:
        result = await session.execute(
            select(IntentoNoEntregado)
            .where(IntentoNoEntregado.pedido_id == pedido.id)
            .order_by(IntentoNoEntregado.id.desc())
            .limit(1)
        )
        intento = result.scalar_one_or_none()
        if intento is not None:
            await session.delete(intento)
    # Lo que se agregó al entregar no era parte del pedido: se quita.
    for detalle in [d for d in pedido.detalles if d.cantidad_solicitada == 0]:
        pedido.detalles.remove(detalle)
    for detalle in pedido.detalles:
        detalle.cantidad_entregada = None
    pedido.total = total_pedido(pedido)
    pedido.estado = EstadoPedido.EN_DESPACHO
    pedido.medio_pago = None
    pedido.resultado_en = None
    pedido.entrega_ajustada = False
    pedido.bidones_llenos = None
    pedido.bidones_vacios = None
    _limpiar_registro(pedido)
    # Si ya se había marcado como pagada, el nuevo resultado hay que cobrarlo de nuevo.
    pedido.pagado_en = None
    pedido.pagado_por = None
    pedido.actualizado_en = datetime.utcnow()


# Una hora del celular fuera de este margen (reloj mal puesto) no se usa: queda la del servidor.
MARGEN_FUTURO = timedelta(minutes=5)
MARGEN_PASADO = timedelta(days=2)


def _hora_del_celular(marcado_en: datetime | None, recibido: datetime) -> datetime:
    """marcado_en en UTC sin zona, como el resto de las fechas. Si no viene o no es creíble, la del servidor."""
    if marcado_en is None:
        return recibido
    utc = marcado_en.astimezone(timezone.utc).replace(tzinfo=None) if marcado_en.tzinfo else marcado_en
    if utc > recibido + MARGEN_FUTURO or utc < recibido - MARGEN_PASADO:
        return recibido
    return min(utc, recibido)


def _guardar_registro(pedido: Pedido, datos: ResultadoParadaRequest) -> None:
    comentario = (datos.comentario or "").strip()
    pedido.comentario_entrega = comentario or None
    pedido.marcado_en = _hora_del_celular(datos.marcado_en, pedido.resultado_en or datetime.utcnow())
    if datos.latitud is not None and datos.longitud is not None:
        pedido.entrega_latitud = datos.latitud
        pedido.entrega_longitud = datos.longitud
        pedido.entrega_precision_m = round(datos.precision_m) if datos.precision_m is not None else None
    else:
        pedido.entrega_latitud = pedido.entrega_longitud = pedido.entrega_precision_m = None


def _limpiar_registro(pedido: Pedido) -> None:
    pedido.comentario_entrega = None
    pedido.marcado_en = None
    pedido.entrega_latitud = pedido.entrega_longitud = pedido.entrega_precision_m = None


@router_repartidor.post("/paradas/{id}/resultado", response_model=ParadaOut)
async def registrar_resultado(
    id: int, datos: ResultadoParadaRequest, current_user: dict = Depends(require_repartidor)
):
    async with SessionLocal() as session:
        repartidor = await _repartidor_actual(session, current_user)
        # with_for_update: dos toques seguidos no registran dos veces.
        result = await session.execute(
            select(Pedido)
            .where(Pedido.id == id)
            .options(
                selectinload(Pedido.cliente),
                selectinload(Pedido.detalles).selectinload(DetallePedido.producto),
            )
            .with_for_update(of=Pedido)
        )
        pedido = result.scalar_one_or_none()
        if pedido is None or pedido.repartidor_id != repartidor.id or pedido.orden_entrega is None:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Esta parada no está en tu ruta.")

        snapshot_antes = construir_snapshot(pedido)
        empresas = await ids_tipo_empresa(session)
        es_empresa = bool(pedido.cliente and pedido.cliente.tipo_cliente_id in empresas)
        if datos.resultado is None:
            marcado_hoy = (
                pedido.estado in ESTADOS_RESUELTOS
                and pedido.resultado_en is not None
                and _dia_chile_python(pedido.resultado_en) == hoy_chile()
            )
            if not marcado_hoy:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Solo se puede corregir lo que marcaste hoy en esta parada.",
                )
            await _deshacer_resultado(session, pedido)
        elif pedido.estado not in ESTADOS_POR_ENTREGAR:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Esta parada ya está marcada. Usa Corregir si fue un error.",
            )
        elif datos.resultado == "entregado":
            await _marcar_entregado(session, pedido, datos, es_empresa)
            _guardar_registro(pedido, datos)
        else:
            _marcar_no_entregado(session, pedido, repartidor)
            _guardar_registro(pedido, datos)

        await session.commit()

        await registrar_auditoria(
            usuario=current_user.get("email"),
            entidad="pedido",
            entidad_id=pedido.id,
            accion="corregir_resultado" if datos.resultado is None else "registrar_resultado",
            antes=snapshot_antes,
            despues=construir_snapshot(pedido),
        )
        return _parada_out(pedido, empresas)


@router_repartidor.get("/combustible", response_model=list[CargaCombustibleOut])
async def mi_combustible_de_hoy(current_user: dict = Depends(require_repartidor)):
    async with SessionLocal() as session:
        repartidor = await _repartidor_actual(session, current_user)
        result = await session.execute(
            select(CargaCombustible)
            .where(
                CargaCombustible.repartidor_id == repartidor.id,
                dia_chile(CargaCombustible.creado_en) == hoy_chile(),
            )
            .order_by(CargaCombustible.creado_en, CargaCombustible.id)
        )
        return [_carga_out(c) for c in result.scalars()]


@router_repartidor.post("/combustible", response_model=CargaCombustibleOut, status_code=status.HTTP_201_CREATED)
async def informar_combustible(
    datos: CargaCombustibleIn,
    current_user: dict = Depends(require_repartidor),
    authorization: str | None = Header(None),
):
    if datos.cargo and (datos.monto is None or datos.medio_pago is None):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Falta el monto o el método de pago.",
        )
    if not datos.cargo and (datos.monto is not None or datos.medio_pago is not None):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Si no cargaste, no corresponde informar monto ni método de pago.",
        )
    foto = _leer_foto(datos) if datos.cargo else None
    async with SessionLocal() as session:
        repartidor = await _repartidor_actual(session, current_user)
        ahora = datetime.utcnow()
        ruta_foto, aviso = None, None
        if foto is not None:
            contenido, tipo = foto
            ruta_foto = f"{repartidor.id}/combustible-{ahora:%Y%m%d-%H%M%S}-{ahora.microsecond:06d}.{TIPOS_FOTO[tipo]}"
            try:
                await _subir_foto(authorization, ruta_foto, contenido, tipo)
            except HTTPException:
                ruta_foto = None
                aviso = "La carga quedó guardada, pero la foto de la boleta no se pudo subir."
        carga = CargaCombustible(
            repartidor_id=repartidor.id,
            cargo=datos.cargo,
            monto=datos.monto,
            medio_pago=datos.medio_pago,
            foto_path=ruta_foto,
            creado_en=ahora,
        )
        session.add(carga)
        await session.commit()
        return _carga_out(carga, aviso)


@router_repartidor.delete("/combustible/{id}", status_code=status.HTTP_204_NO_CONTENT)
async def quitar_combustible(id: int, current_user: dict = Depends(require_repartidor)):
    """Solo lo que informó él mismo hoy: los días anteriores ya son parte de los reportes."""
    async with SessionLocal() as session:
        repartidor = await _repartidor_actual(session, current_user)
        result = await session.execute(
            select(CargaCombustible).where(
                CargaCombustible.id == id,
                CargaCombustible.repartidor_id == repartidor.id,
                dia_chile(CargaCombustible.creado_en) == hoy_chile(),
            )
        )
        carga = result.scalar_one_or_none()
        if carga is None:
            raise HTTPException(status_code=404, detail="Carga no encontrada")
        await session.delete(carga)
        await session.commit()


# ---------- Cierre de ruta y gastos operacionales ----------

BUCKET_BOLETAS = "boletas"
TIPOS_FOTO = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}
# La app achica la foto a ~200 KB antes de enviarla; esto es solo un tope de seguridad.
MAX_FOTO_BYTES = 2 * 1024 * 1024


class CierreIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    comentario: str = Field(min_length=1, max_length=1000)


class CierreOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    repartidor_id: int
    comentario: str
    creado_en: datetime


class GastoIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    monto: int = Field(gt=0, le=9_999_999)
    motivo: str = Field(min_length=1, max_length=200)
    # Foto de la boleta en base64 (sin el prefijo "data:"), opcional.
    foto_base64: str | None = None
    foto_tipo: Literal["image/jpeg", "image/png", "image/webp"] | None = None


class GastoOut(BaseModel):
    id: int
    repartidor_id: int
    repartidor: str | None = None
    monto: float
    motivo: str
    tiene_foto: bool
    creado_en: datetime
    # Si la foto no se pudo guardar, el gasto queda igual y se avisa.
    aviso: str | None = None


class CierreAdminOut(CierreOut):
    repartidor: str


def _gasto_out(gasto: GastoOperacional, nombre: str | None = None) -> GastoOut:
    return GastoOut(
        id=gasto.id,
        repartidor_id=gasto.repartidor_id,
        repartidor=nombre,
        monto=gasto.monto,
        motivo=gasto.motivo,
        tiene_foto=bool(gasto.foto_path),
        creado_en=gasto.creado_en,
    )


def _cliente_storage() -> httpx.AsyncClient:
    """Cliente HTTP para Supabase Storage (se reemplaza en las pruebas)."""
    return httpx.AsyncClient(timeout=20)


def _headers_storage(authorization: str | None) -> dict:
    # Con el token del propio usuario: las policies del bucket deciden por su rol.
    return {"apikey": settings.SUPABASE_ANON_KEY, "Authorization": authorization or ""}


async def _subir_foto(authorization: str | None, ruta: str, contenido: bytes, tipo: str) -> None:
    url = f"{settings.SUPABASE_URL}/storage/v1/object/{BUCKET_BOLETAS}/{ruta}"
    try:
        async with _cliente_storage() as cliente:
            respuesta = await cliente.post(
                url, content=contenido, headers={**_headers_storage(authorization), "Content-Type": tipo}
            )
    except httpx.HTTPError as exc:
        logger.warning("[gastos] No se pudo subir la boleta: %r", exc)
        respuesta = None
    if respuesta is None or respuesta.status_code >= 300:
        if respuesta is not None:
            logger.warning("[gastos] Storage respondió %s: %s", respuesta.status_code, respuesta.text[:300])
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="No se pudo guardar la foto de la boleta. Intenta de nuevo o guarda el gasto sin foto.",
        )


def _leer_foto(datos: GastoIn) -> tuple[bytes, str] | None:
    if not datos.foto_base64:
        return None
    if datos.foto_tipo is None:
        raise HTTPException(status_code=422, detail="Falta el tipo de la foto.")
    try:
        contenido = base64.b64decode(datos.foto_base64, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(status_code=422, detail="La foto no se pudo leer.")
    if not contenido or len(contenido) > MAX_FOTO_BYTES:
        raise HTTPException(status_code=422, detail="La foto es demasiado grande (máximo 2 MB).")
    return contenido, datos.foto_tipo


@router_repartidor.get("/cierre", response_model=list[CierreOut])
async def mi_cierre_de_hoy(current_user: dict = Depends(require_repartidor)):
    async with SessionLocal() as session:
        repartidor = await _repartidor_actual(session, current_user)
        result = await session.execute(
            select(CierreRuta)
            .where(CierreRuta.repartidor_id == repartidor.id, dia_chile(CierreRuta.creado_en) == hoy_chile())
            .order_by(CierreRuta.creado_en, CierreRuta.id)
        )
        return result.scalars().all()


@router_repartidor.post("/cierre", response_model=CierreOut, status_code=status.HTTP_201_CREATED)
async def cerrar_ruta(datos: CierreIn, current_user: dict = Depends(require_repartidor)):
    async with SessionLocal() as session:
        repartidor = await _repartidor_actual(session, current_user)
        cierre = CierreRuta(repartidor_id=repartidor.id, comentario=datos.comentario.strip(), creado_en=datetime.utcnow())
        session.add(cierre)
        await session.commit()
        return cierre


@router_repartidor.get("/gastos", response_model=list[GastoOut])
async def mis_gastos_de_hoy(current_user: dict = Depends(require_repartidor)):
    async with SessionLocal() as session:
        repartidor = await _repartidor_actual(session, current_user)
        result = await session.execute(
            select(GastoOperacional)
            .where(
                GastoOperacional.repartidor_id == repartidor.id,
                dia_chile(GastoOperacional.creado_en) == hoy_chile(),
            )
            .order_by(GastoOperacional.creado_en, GastoOperacional.id)
        )
        return [_gasto_out(g) for g in result.scalars()]


@router_repartidor.post("/gastos", response_model=GastoOut, status_code=status.HTTP_201_CREATED)
async def registrar_gasto(
    datos: GastoIn,
    current_user: dict = Depends(require_repartidor),
    authorization: str | None = Header(None),
):
    foto = _leer_foto(datos)
    async with SessionLocal() as session:
        repartidor = await _repartidor_actual(session, current_user)
        ahora = datetime.utcnow()
        ruta_foto = None
        aviso = None
        if foto is not None:
            contenido, tipo = foto
            ruta_foto = f"{repartidor.id}/{ahora:%Y%m%d-%H%M%S}-{ahora.microsecond:06d}.{TIPOS_FOTO[tipo]}"
            try:
                await _subir_foto(authorization, ruta_foto, contenido, tipo)
            except HTTPException:
                ruta_foto = None
                aviso = "El gasto quedó guardado, pero la foto de la boleta no se pudo subir."
        gasto = GastoOperacional(
            repartidor_id=repartidor.id,
            monto=datos.monto,
            motivo=datos.motivo.strip(),
            foto_path=ruta_foto,
            creado_en=ahora,
        )
        session.add(gasto)
        await session.commit()
        return _gasto_out(gasto).model_copy(update={"aviso": aviso})


@router_repartidor.delete("/gastos/{id}", status_code=status.HTTP_204_NO_CONTENT)
async def quitar_gasto(id: int, current_user: dict = Depends(require_repartidor), authorization: str | None = Header(None)):
    """Solo lo que registró él mismo hoy."""
    async with SessionLocal() as session:
        repartidor = await _repartidor_actual(session, current_user)
        result = await session.execute(
            select(GastoOperacional).where(
                GastoOperacional.id == id,
                GastoOperacional.repartidor_id == repartidor.id,
                dia_chile(GastoOperacional.creado_en) == hoy_chile(),
            )
        )
        gasto = result.scalar_one_or_none()
        if gasto is None:
            raise HTTPException(status_code=404, detail="Gasto no encontrado")
        ruta_foto = gasto.foto_path
        await session.delete(gasto)
        await session.commit()
    if ruta_foto:
        try:
            async with _cliente_storage() as cliente:
                await cliente.delete(
                    f"{settings.SUPABASE_URL}/storage/v1/object/{BUCKET_BOLETAS}/{ruta_foto}",
                    headers=_headers_storage(authorization),
                )
        except httpx.HTTPError as exc:
            # El gasto ya se quitó: una foto huérfana no le molesta a nadie.
            logger.warning("[gastos] No se pudo borrar la boleta %s: %r", ruta_foto, exc)


@router_admin.get("/rutas/gastos", response_model=list[GastoOut])
async def gastos_del_periodo(desde: date = Query(...), hasta: date = Query(...)):
    if desde > hasta:
        raise HTTPException(status_code=422, detail="La fecha 'desde' no puede ser posterior a 'hasta'")
    dia = dia_chile(GastoOperacional.creado_en)
    async with SessionLocal() as session:
        result = await session.execute(
            select(GastoOperacional, Repartidor.nombre)
            .join(Repartidor, Repartidor.id == GastoOperacional.repartidor_id)
            .where(dia >= desde, dia <= hasta)
            .order_by(GastoOperacional.creado_en, GastoOperacional.id)
        )
        return [_gasto_out(g, nombre) for g, nombre in result.all()]


@router_admin.get("/rutas/cierres", response_model=list[CierreAdminOut])
async def cierres_del_periodo(desde: date = Query(...), hasta: date = Query(...)):
    if desde > hasta:
        raise HTTPException(status_code=422, detail="La fecha 'desde' no puede ser posterior a 'hasta'")
    dia = dia_chile(CierreRuta.creado_en)
    async with SessionLocal() as session:
        result = await session.execute(
            select(CierreRuta, Repartidor.nombre)
            .join(Repartidor, Repartidor.id == CierreRuta.repartidor_id)
            .where(dia >= desde, dia <= hasta)
            .order_by(CierreRuta.creado_en, CierreRuta.id)
        )
        return [
            CierreAdminOut(**CierreOut.model_validate(c).model_dump(), repartidor=nombre) for c, nombre in result.all()
        ]


@router_admin.get("/rutas/gastos/{id}/foto")
async def foto_del_gasto(id: int, authorization: str | None = Header(None)):
    async with SessionLocal() as session:
        gasto = await session.get(GastoOperacional, id)
    if gasto is None or not gasto.foto_path:
        raise HTTPException(status_code=404, detail="Este gasto no tiene foto")
    return await _foto_de_storage(gasto.foto_path, authorization)


@router_admin.get("/rutas/combustible/{id}/foto")
async def foto_del_combustible(id: int, authorization: str | None = Header(None)):
    async with SessionLocal() as session:
        carga = await session.get(CargaCombustible, id)
    if carga is None or not carga.foto_path:
        raise HTTPException(status_code=404, detail="Esta carga no tiene foto")
    return await _foto_de_storage(carga.foto_path, authorization)


async def _foto_de_storage(ruta: str, authorization: str | None) -> Response:
    try:
        async with _cliente_storage() as cliente:
            respuesta = await cliente.get(
                f"{settings.SUPABASE_URL}/storage/v1/object/authenticated/{BUCKET_BOLETAS}/{ruta}",
                headers=_headers_storage(authorization),
            )
    except httpx.HTTPError:
        respuesta = None
    if respuesta is None or respuesta.status_code != 200:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="No se pudo descargar la foto")
    return Response(
        content=respuesta.content,
        media_type=respuesta.headers.get("content-type", "image/jpeg"),
        headers={"Cache-Control": "private, max-age=3600"},
    )


# ---------- Venta en la calle ----------

NOMBRE_VENTA_CALLE = "Venta en la calle"


class LineaVentaIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    producto_id: int
    cantidad: int = Field(gt=0, le=999)


class VentaCalleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lineas: list[LineaVentaIn] = Field(min_length=1, max_length=30)
    medio_pago: Literal["efectivo", "transferencia"]
    # Opcionales: con teléfono se asocia al cliente que ya lo tenga, o se crea uno nuevo.
    nombre: str | None = Field(default=None, max_length=150)
    telefono: str | None = Field(default=None, max_length=30)
    comentario: str | None = Field(default=None, max_length=250)
    marcado_en: datetime | None = None
    latitud: float | None = Field(default=None, ge=-90, le=90)
    longitud: float | None = Field(default=None, ge=-180, le=180)
    precision_m: float | None = Field(default=None, ge=0, le=100_000)


class VentaCalleOut(BaseModel):
    pedido_id: int
    cliente_id: int
    cliente_nombre: str
    cliente_nuevo: bool
    total: float


async def _cliente_de_la_venta(session: AsyncSession, datos: VentaCalleIn) -> tuple[Cliente, bool]:
    from app.services.cliente_lookup import buscar_clientes_por_telefono, normalizar_telefono

    nombre = (datos.nombre or "").strip()
    telefono = normalizar_telefono(datos.telefono)
    if telefono:
        existentes = await buscar_clientes_por_telefono(session, telefono)
        if existentes:
            return existentes[0], False
        cliente = Cliente(nombre=nombre or "Cliente venta en la calle", telefono=telefono)
        session.add(cliente)
        await session.flush()
        return cliente, True
    if nombre:
        cliente = Cliente(nombre=nombre)
        session.add(cliente)
        await session.flush()
        return cliente, True
    # Sin datos: todo va a un cliente genérico.
    generico = (
        await session.execute(
            select(Cliente).where(Cliente.nombre == NOMBRE_VENTA_CALLE, Cliente.telefono.is_(None)).order_by(Cliente.id).limit(1)
        )
    ).scalar_one_or_none()
    if generico is None:
        generico = Cliente(nombre=NOMBRE_VENTA_CALLE)
        session.add(generico)
        await session.flush()
        return generico, True
    return generico, False


@router_repartidor.post("/venta", response_model=VentaCalleOut, status_code=status.HTTP_201_CREATED)
async def venta_en_la_calle(datos: VentaCalleIn, current_user: dict = Depends(require_repartidor)):
    """Una venta que salió en la calle: queda como pedido ya entregado del repartidor, con su
    hora, GPS y medio de pago (suma en la venta del día y, si es transferencia, en Por cobrar)."""
    ids = [l.producto_id for l in datos.lineas]
    if len(ids) != len(set(ids)):
        raise HTTPException(status_code=422, detail="Un producto aparece más de una vez.")
    async with SessionLocal() as session:
        repartidor = await _repartidor_actual(session, current_user)
        productos = {p.id: p for p in (await session.execute(select(Producto).where(Producto.id.in_(ids)))).scalars()}
        faltan = sorted(set(ids) - set(productos))
        if faltan:
            raise HTTPException(status_code=404, detail=f"Producto(s) no encontrado(s): {faltan}")
        cliente, nuevo = await _cliente_de_la_venta(session, datos)
        pactados = await precios_del_cliente(session, cliente.id) if not nuevo else {}
        detalles = [
            DetallePedido(
                producto_id=l.producto_id,
                cantidad_solicitada=l.cantidad,
                cantidad_entregada=l.cantidad,
                precio_unitario=pactados.get(l.producto_id, float(productos[l.producto_id].precio_unitario)),
            )
            for l in datos.lineas
        ]
        pedido = Pedido(
            cliente_id=cliente.id,
            estado=EstadoPedido.ENTREGADO,
            total=0,
            repartidor_id=repartidor.id,
            detalles=detalles,
            latitud=datos.latitud,
            longitud=datos.longitud,
        )
        cerrar_entrega(pedido)
        pedido.medio_pago = datos.medio_pago
        texto = (datos.comentario or "").strip()
        _guardar_registro(
            pedido,
            ResultadoParadaRequest(
                resultado="entregado",
                medio_pago=datos.medio_pago,
                comentario=f"{NOMBRE_VENTA_CALLE}: {texto}" if texto else NOMBRE_VENTA_CALLE,
                marcado_en=datos.marcado_en,
                latitud=datos.latitud,
                longitud=datos.longitud,
                precision_m=datos.precision_m,
            ),
        )
        session.add(pedido)
        await session.commit()
        salida = VentaCalleOut(
            pedido_id=pedido.id, cliente_id=cliente.id, cliente_nombre=cliente.nombre, cliente_nuevo=nuevo, total=pedido.total
        )
    await registrar_auditoria(
        usuario=current_user.get("email"),
        entidad="pedido",
        entidad_id=salida.pedido_id,
        accion="venta_en_la_calle",
        antes=None,
        despues={"cliente_id": salida.cliente_id, "total": salida.total, "medio_pago": datos.medio_pago},
    )
    return salida
