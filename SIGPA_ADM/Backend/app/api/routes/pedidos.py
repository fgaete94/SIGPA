from datetime import date, datetime, time

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload

from app.core.database import SessionLocal
from app.core.security import get_current_user, require_admin
from app.models.cliente import Cliente
from app.models.auditoria import Auditoria
from app.models.detalle_pedido import DetallePedido
from app.models.enums import DiaSemana, EstadoPedido
from app.models.pedido import Pedido
from app.models.producto import Producto
from app.models.mensaje_whatsapp import MensajeWhatsApp
from app.models.repartidor import IntentoNoEntregado
from app.schemas.pedido import (
    LineaResumenOut,
    CambiarEstadoRequest,
    CorregirCoordenadasRequest,
    EliminarPedidosRequest,
    DetallePedidoLineaOut,
    HistorialEstadoOut,
    PedidoCreate,
    PedidoDetalleOut,
    PedidoOut,
    PedidoUpdate,
    ReagendarPedidoRequest,
    RegistrarEntregaRequest,
)
from app.services.auditoria_service import construir_snapshot, registrar_auditoria
from app.services.coordenadas_cliente import completar_por_direccion, copiar_coordenadas_al_cliente, usa_direccion_del_cliente
from app.services.empresas import precios_del_cliente
from app.services.entrega import cerrar_entrega, hoy_chile

router = APIRouter(tags=["pedidos"], dependencies=[Depends(require_admin)])

TRANSICIONES_DESPACHO = {
    EstadoPedido.CONFIRMADO: {EstadoPedido.EN_DESPACHO},
    EstadoPedido.EN_DESPACHO: {EstadoPedido.CONFIRMADO},
}

# Historia #99: estados desde los que se puede registrar la entrega
ESTADOS_ENTREGABLES = {EstadoPedido.CONFIRMADO, EstadoPedido.EN_DESPACHO}

# Historia #68: un pedido entregado o cancelado ya no se edita (cambiaría ventas ya cerradas)
ESTADOS_EDITABLES = {EstadoPedido.PENDIENTE, EstadoPedido.CONFIRMADO, EstadoPedido.EN_DESPACHO}

# Campos de la revisión de pedido grande (los limpia la ejecutiva).
CAMPOS_REVISION = {"requiere_revision", "motivo_revision"}
# Lo que se puede cambiar en cualquier estado sin tocar el pedido en sí.
CAMPOS_SIEMPRE = CAMPOS_REVISION | {"nota"}

# Se pueden eliminar: lo entregado (o en camino) queda, porque ya es venta o carga del camión.
ESTADOS_ELIMINABLES = {EstadoPedido.PENDIENTE, EstadoPedido.CONFIRMADO, EstadoPedido.CANCELADO, EstadoPedido.NO_ENTREGADO}


def _limpiar_nota(nota: str | None) -> str | None:
    return " ".join((nota or "").split()) or None


def _lineas_snapshot(pedido: Pedido) -> list[dict]:
    """Productos del pedido para la auditoría (construir_snapshot solo guarda las columnas del pedido)."""
    return [
        {
            "producto": detalle.producto.nombre,
            "cantidad": detalle.cantidad_solicitada,
            "precio_unitario": float(detalle.precio_unitario),
        }
        for detalle in sorted(pedido.detalles, key=lambda d: d.producto_id)
    ]


def _normalizar_direccion(direccion: str | None) -> str:
    return " ".join((direccion or "").split()).casefold()


def _resumen_edicion(antes: dict, despues: dict) -> str | None:
    """Historia #68: qué cambió en una edición, para el historial del pedido."""
    texto = lambda lineas: ", ".join(f"{l['cantidad']}× {l['producto']}" for l in lineas) or "sin productos"
    partes = []
    lineas_antes, lineas_despues = antes.get("lineas"), despues.get("lineas")
    clave = lambda lineas: [(l["producto"], l["cantidad"]) for l in lineas]
    if lineas_antes is not None and lineas_despues is not None and clave(lineas_antes) != clave(lineas_despues):
        partes.append(f"Productos: {texto(lineas_antes)} → {texto(lineas_despues)}")
    dir_antes, dir_despues = antes.get("direccion_despacho") or None, despues.get("direccion_despacho") or None
    if _normalizar_direccion(dir_antes) != _normalizar_direccion(dir_despues):
        partes.append(f"Dirección: {dir_antes or 'la del cliente'} → {dir_despues or 'la del cliente'}")
    return "; ".join(partes) or None

def _nombre_completo_cliente(cliente: Cliente) -> str:
    apellidos = " ".join(
        parte for parte in (cliente.apellido_paterno, cliente.apellido_materno) if parte
    )
    return f"{cliente.nombre} {apellidos}" if apellidos else cliente.nombre

def _pedido_a_out(pedido: Pedido) -> PedidoOut:
    return PedidoOut(
        id=pedido.id,
        cliente_id=pedido.cliente_id,
        cliente_nombre=_nombre_completo_cliente(pedido.cliente) if pedido.cliente else None,
        cliente_telefono=pedido.cliente.telefono if pedido.cliente else None,
        comuna_nombre=(
            pedido.cliente.comuna.nombre
            if pedido.cliente and pedido.cliente.comuna
            else None
        ),
        dia_reparto=pedido.cliente.dia_reparto if pedido.cliente else None,
        formato_bidon=(pedido.cliente.formato_bidon if pedido.cliente else None) or "pet",
        estado=pedido.estado,
        direccion_despacho=pedido.direccion_despacho,
        total=pedido.total,
        creado_en=pedido.creado_en,
        actualizado_en=pedido.actualizado_en,
        latitud=pedido.latitud,
        longitud=pedido.longitud,
        orden_entrega=pedido.orden_entrega,
        viaje=pedido.viaje,
        motivo_revision_direccion=pedido.motivo_revision_direccion,
        repartidor_id=pedido.repartidor_id,
        medio_pago=pedido.medio_pago,
        resultado_en=pedido.resultado_en,
        reagendado_para=pedido.reagendado_para,
        entrega_ajustada=pedido.entrega_ajustada,
        comentario_entrega=pedido.comentario_entrega,
        marcado_en=pedido.marcado_en,
        entrega_latitud=pedido.entrega_latitud,
        entrega_longitud=pedido.entrega_longitud,
        entrega_precision_m=pedido.entrega_precision_m,
        requiere_revision=pedido.requiere_revision,
        motivo_revision=pedido.motivo_revision,
        nota=pedido.nota,
    )


def _lineas_resumen(pedido: Pedido) -> list[LineaResumenOut]:
    return [
        LineaResumenOut(
            producto_nombre=d.producto.nombre,
            cantidad_solicitada=d.cantidad_solicitada,
            cantidad_entregada=d.cantidad_entregada,
        )
        for d in pedido.detalles
    ]


def _pedido_a_detalle_out(pedido: Pedido) -> PedidoDetalleOut:
    lineas = [
        DetallePedidoLineaOut(
            id=detalle.id,
            producto_id=detalle.producto_id,
            cantidad_solicitada=detalle.cantidad_solicitada,
            cantidad_entregada=detalle.cantidad_entregada,
            precio_unitario=detalle.precio_unitario,
            producto_nombre=detalle.producto.nombre,
        )
        for detalle in pedido.detalles
    ]
    return PedidoDetalleOut(**_pedido_a_out(pedido).model_dump(), lineas=lineas)


@router.get("/despacho", response_model=list[PedidoOut])
async def listar_pedidos_despacho(
    comuna_id: int | None = Query(None),
    dia_reparto: DiaSemana | None = Query(None),
):
    """
    Historia #67: listado de pedidos confirmados para organizar el despacho,
    agrupados por comuna y ordenados por día de reparto configurado.

    Solo incluye pedidos en estado confirmado, en_despacho o entregado
    (los "pendiente" de confirmación y los "cancelado" no forman parte
    de este listado, según la historia de usuario).

    Filtros opcionales por query params:
    - comuna_id: filtra a los pedidos de clientes en esa comuna
    - dia_reparto: filtra a los pedidos de clientes con ese día de reparto.
    """
    async with SessionLocal() as session:
        query = (
            select(Pedido)
            .join(Cliente, Pedido.cliente_id == Cliente.id)
            .options(selectinload(Pedido.cliente).selectinload(Cliente.comuna))
            .where(
                Pedido.estado.in_(
                    [EstadoPedido.CONFIRMADO, EstadoPedido.EN_DESPACHO, EstadoPedido.ENTREGADO]
                )
            )
        )

        if comuna_id is not None:
            query = query.where(Cliente.comuna_id == comuna_id)

        if dia_reparto is not None:
            query = query.where(Cliente.dia_reparto == dia_reparto)

        # Agrupado visualmente por día de reparto y comuna, y dentro de cada
        # grupo, los pedidos más recientes primero
        query = query.order_by(Cliente.dia_reparto, Cliente.comuna_id, Pedido.creado_en.desc())

        result = await session.execute(query)
        pedidos = result.scalars().all()

        return [_pedido_a_out(pedido) for pedido in pedidos]

    
@router.get("", response_model=list[PedidoOut])
async def listar_pedidos(
    estado: EstadoPedido | None = Query(None),
    fecha_desde: date | None = Query(None),
    fecha_hasta: date | None = Query(None),
    revision_direccion: bool | None = Query(None),
    requiere_revision: bool | None = Query(None),
):
    async with SessionLocal() as session:
        query = select(Pedido).options(
            selectinload(Pedido.cliente).selectinload(Cliente.comuna),
            selectinload(Pedido.detalles).selectinload(DetallePedido.producto),
            )

        if estado is not None:
            query = query.where(Pedido.estado == estado)
        if fecha_desde is not None:
            query = query.where(Pedido.creado_en >= datetime.combine(fecha_desde, time.min))
        if fecha_hasta is not None:
            query = query.where(Pedido.creado_en <= datetime.combine(fecha_hasta, time.max))
        # Historia #107: true = solo pedidos con dirección por revisar,
        # false = solo los que no tienen revisión pendiente
        if revision_direccion is True:
            query = query.where(Pedido.motivo_revision_direccion.is_not(None))
        elif revision_direccion is False:
            query = query.where(Pedido.motivo_revision_direccion.is_(None))
        # Pedidos grandes del bot por revisar (true) o ya revisados/normales (false).
        if requiere_revision is not None:
            query = query.where(Pedido.requiere_revision.is_(requiere_revision))

        result = await session.execute(query.order_by(Pedido.creado_en.desc()))
        pedidos = result.scalars().all()

        return [
            _pedido_a_out(pedido).model_copy(update={"lineas_resumen": _lineas_resumen(pedido)})
            for pedido in pedidos
        ]


@router.get("/no-entregados-anteriores", response_model=list[PedidoOut])
async def no_entregados_anteriores():
    """
    Intentos fallidos de pedidos que ya siguieron su camino (reagendados, cancelados o
    entregados después), tal como quedaron ese día: reagendar borra el lugar del pedido en la
    ruta, y sin esto Reportes y Despachos perderían esas paradas. El intento vigente de un
    pedido que sigue "no_entregado" no viene aquí: ya está en GET /pedidos.
    """
    async with SessionLocal() as session:
        result = await session.execute(
            select(IntentoNoEntregado)
            .options(
                selectinload(IntentoNoEntregado.pedido)
                .selectinload(Pedido.cliente)
                .selectinload(Cliente.comuna),
                selectinload(IntentoNoEntregado.pedido)
                .selectinload(Pedido.detalles)
                .selectinload(DetallePedido.producto),
            )
            .order_by(IntentoNoEntregado.id)
        )
        intentos = result.scalars().all()

        ultimo_por_pedido = {i.pedido_id: i.id for i in intentos}
        return [
            _pedido_a_out(i.pedido).model_copy(
                update={
                    "estado": EstadoPedido.NO_ENTREGADO,
                    "viaje": i.viaje,
                    "orden_entrega": i.orden_entrega,
                    "total": float(i.total),
                    "repartidor_id": i.repartidor_id,
                    "medio_pago": None,
                    "resultado_en": i.creado_en,
                    "reagendado_para": None,
                    "entrega_ajustada": False,
                    "lineas_resumen": _lineas_resumen(i.pedido),
                }
            )
            for i in intentos
            if not (i.pedido.estado == EstadoPedido.NO_ENTREGADO and ultimo_por_pedido[i.pedido_id] == i.id)
        ]


@router.get("/{id}", response_model=PedidoDetalleOut)
async def obtener_pedido(id: int):
    async with SessionLocal() as session:
        result = await session.execute(
            select(Pedido)
            .where(Pedido.id == id)
            .options(
                selectinload(Pedido.cliente).selectinload(Cliente.comuna),
                selectinload(Pedido.detalles).selectinload(DetallePedido.producto),
            )
        )
        pedido = result.scalar_one_or_none()

        if pedido is None:
            raise HTTPException(status_code=404, detail="Pedido no encontrado")

        return _pedido_a_detalle_out(pedido)


@router.post("", response_model=PedidoDetalleOut, status_code=status.HTTP_201_CREATED)
async def crear_pedido(datos: PedidoCreate, current_user: dict = Depends(get_current_user)):
    async with SessionLocal() as session:
        cliente = await session.get(Cliente, datos.cliente_id)
        if cliente is None:
            raise HTTPException(status_code=404, detail="Cliente no encontrado")

        producto_ids = [linea.producto_id for linea in datos.lineas]
        result = await session.execute(
            select(Producto).where(Producto.id.in_(producto_ids))
            )
        productos_por_id = {producto.id: producto for producto in result.scalars().all()}

        faltantes = [pid for pid in producto_ids if pid not in productos_por_id]
        if faltantes:
            raise HTTPException(
                status_code=404,
                detail=f"Producto(s) no encontrado(s): {faltantes}",
            )

        pactados = await precios_del_cliente(session, cliente.id)
        detalles = []
        total = 0.0
        for linea in datos.lineas:
            precio_unitario = pactados.get(linea.producto_id, float(productos_por_id[linea.producto_id].precio_unitario))
            total += linea.cantidad_solicitada * precio_unitario
            detalles.append(
                DetallePedido(
                    producto_id=linea.producto_id,
                    cantidad_solicitada=linea.cantidad_solicitada,
                    precio_unitario=precio_unitario,
                )
            )

        pedido = Pedido(
            cliente_id=datos.cliente_id,
            estado=datos.estado,
            direccion_despacho=datos.direccion_despacho,
            total=total,
            latitud=datos.latitud,
            longitud=datos.longitud,
            nota=_limpiar_nota(datos.nota),
            detalles=detalles,
        )
        pedido.cliente = cliente 

        # Historia #159: sin coordenadas propias, el pedido que va a la
        # dirección del cliente toma las del cliente (igual que los pedidos
        # del bot), para no volver a geocodificar ni corregir la dirección.

        if (pedido.latitud is None or pedido.longitud is None) and usa_direccion_del_cliente(pedido):
            pedido.latitud = cliente.latitud
            pedido.longitud = cliente.longitud

        session.add(pedido)
        if pedido.latitud is None or pedido.longitud is None:
            await session.flush()
            await completar_por_direccion(session, [pedido], current_user.get("email"))
        try:
            await session.commit()
        except IntegrityError:
            await session.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="No se pudo crear el pedido por un conflicto de datos",
            )

        result = await session.execute(
            select(Pedido)
            .where(Pedido.id == pedido.id)
            .options(
                selectinload(Pedido.cliente).selectinload(Cliente.comuna),
                selectinload(Pedido.detalles).selectinload(DetallePedido.producto),
            )
        )
        pedido_completo = result.scalar_one()

        await registrar_auditoria(
            usuario=current_user.get("email"),
            entidad="pedido",
            entidad_id=pedido_completo.id,
            accion="crear",
            antes=None,
            despues=construir_snapshot(pedido_completo),
        )

        return _pedido_a_detalle_out(pedido_completo)


@router.post("/apartar")
async def apartar_pedidos(datos: EliminarPedidosRequest, current_user: dict = Depends(get_current_user)):
    """Saca pedidos de "Preparar ruta" sin borrarlos (por ejemplo, mañana no se va a esa comuna):
    pasan a "No entregados", desde donde se reagendan cuando convenga. Solo pendientes o
    confirmados que no estén en una ruta. Todo o nada; queda en la auditoría."""
    ids = sorted(set(datos.ids))
    async with SessionLocal() as session:
        result = await session.execute(select(Pedido).where(Pedido.id.in_(ids)).with_for_update())
        pedidos = result.scalars().all()
        faltantes = sorted(set(ids) - {p.id for p in pedidos})
        if faltantes:
            raise HTTPException(status_code=404, detail=f"Pedido(s) no encontrado(s): {faltantes}")
        bloqueados = sorted(
            p.id for p in pedidos
            if p.estado not in (EstadoPedido.PENDIENTE, EstadoPedido.CONFIRMADO) or p.orden_entrega is not None
        )
        if bloqueados:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Solo se apartan pedidos pendientes que no están en una ruta: {', '.join(f'#{i}' for i in bloqueados)}.",
            )
        ahora = datetime.utcnow()
        for pedido in pedidos:
            antes = construir_snapshot(pedido)
            pedido.estado = EstadoPedido.NO_ENTREGADO
            pedido.viaje = None
            pedido.repartidor_id = None
            pedido.reagendado_para = None
            pedido.actualizado_en = ahora
            await session.flush()
            session.add(Auditoria(
                usuario=current_user.get("email") or "desconocido",
                entidad="pedido",
                entidad_id=pedido.id,
                accion="apartar",
                antes=antes,
                despues=construir_snapshot(pedido),
            ))
        await session.commit()
    return {"apartados": len(ids)}


@router.post("/eliminar")
async def eliminar_pedidos(datos: EliminarPedidosRequest, current_user: dict = Depends(get_current_user)):
    """Elimina uno o varios pedidos (con sus productos). Solo pendientes, confirmados,
    cancelados o no entregados: lo entregado y lo que va en el camión no se borra.
    Todo o nada: si alguno no se puede, no se elimina ninguno. Queda en la auditoría."""
    ids = sorted(set(datos.ids))
    async with SessionLocal() as session:
        result = await session.execute(
            select(Pedido).where(Pedido.id.in_(ids))
            .options(selectinload(Pedido.detalles).selectinload(DetallePedido.producto))
            .with_for_update(of=Pedido)
        )
        pedidos = result.scalars().all()
        faltantes = sorted(set(ids) - {p.id for p in pedidos})
        if faltantes:
            raise HTTPException(status_code=404, detail=f"Pedido(s) no encontrado(s): {faltantes}")
        bloqueados = sorted(p.id for p in pedidos if p.estado not in ESTADOS_ELIMINABLES)
        if bloqueados:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"No se eliminan pedidos entregados ni en despacho: {', '.join(f'#{i}' for i in bloqueados)}. Quítalos de la selección.",
            )
        snapshots = {p.id: {**construir_snapshot(p), "lineas": _lineas_snapshot(p)} for p in pedidos}
        # Los mensajes de WhatsApp quedan, sin el vínculo al pedido.
        await session.execute(update(MensajeWhatsApp).where(MensajeWhatsApp.pedido_id.in_(ids)).values(pedido_id=None))
        for pedido in pedidos:
            await session.delete(pedido)
            session.add(Auditoria(
                usuario=current_user.get("email") or "desconocido",
                entidad="pedido",
                entidad_id=pedido.id,
                accion="eliminar",
                antes=snapshots[pedido.id],
                despues=None,
            ))
        await session.commit()
    return {"eliminados": len(ids)}


@router.patch("/{id}", response_model=PedidoDetalleOut)
async def actualizar_pedido(
    id: int, datos: PedidoUpdate, current_user: dict = Depends(get_current_user)
):
    """
    Edita un pedido. Historia #68: además de la dirección y las coordenadas,
    "lineas" reemplaza los productos y cantidades (agregar, quitar o cambiar).

    - Solo pedidos pendientes, confirmados o en despacho (409 si no).
    - Los productos que ya estaban conservan su precio unitario; los nuevos
      toman el precio vigente. El total se recalcula.
    - Si cambia la dirección y no vienen coordenadas nuevas, se toman las del
      cliente cuando vuelve a su dirección, o quedan vacías para ubicarla de
      nuevo; se limpia la marca de dirección por revisar y un pedido
      confirmado sale de la ruta guardada (vuelve a "Preparar ruta").
    - La auditoría guarda los productos antes y después (quién y cuándo).
    """
    cambios = datos.model_dump(exclude_unset=True)
    async with SessionLocal() as session:
        result = await session.execute(
            select(Pedido).where(Pedido.id == id)
            .options(
                selectinload(Pedido.cliente).selectinload(Cliente.comuna),
                selectinload(Pedido.detalles).selectinload(DetallePedido.producto),
            )
            .with_for_update(of=Pedido)
        )
        pedido = result.scalar_one_or_none()

        if pedido is None:
            raise HTTPException(status_code=404, detail="Pedido no encontrado")

        # Limpiar la revisión de un pedido grande no edita el pedido: se
        # permite en cualquier estado.
        solo_revision = set(cambios) <= CAMPOS_SIEMPRE
        if pedido.estado not in ESTADOS_EDITABLES and not solo_revision:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"No se puede editar un pedido '{pedido.estado.value}': "
                    "solo pedidos pendientes, confirmados o en despacho"
                ),
            )

        snapshot_antes = {**construir_snapshot(pedido), "lineas": _lineas_snapshot(pedido)}

        if "lineas" in cambios:
            producto_ids = [linea.producto_id for linea in datos.lineas]
            repetidos = sorted({pid for pid in producto_ids if producto_ids.count(pid) > 1})
            if repetidos:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=f"Producto(s) repetido(s) en el pedido: {repetidos}. Deja una línea por producto.",
                )
            result = await session.execute(select(Producto).where(Producto.id.in_(producto_ids)))
            productos_por_id = {producto.id: producto for producto in result.scalars().all()}
            faltantes = [pid for pid in producto_ids if pid not in productos_por_id]
            if faltantes:
                raise HTTPException(status_code=404, detail=f"Producto(s) no encontrado(s): {faltantes}")

            # Lo ya pactado en el pedido se respeta; un producto nuevo toma el precio del cliente
            # (si tiene uno propio) o el normal.
            precio_pactado = {
                **await precios_del_cliente(session, pedido.cliente_id),
                **{detalle.producto_id: float(detalle.precio_unitario) for detalle in pedido.detalles},
            }
            pedido.detalles = [
                DetallePedido(
                    producto_id=linea.producto_id,
                    cantidad_solicitada=linea.cantidad_solicitada,
                    precio_unitario=precio_pactado.get(
                        linea.producto_id, float(productos_por_id[linea.producto_id].precio_unitario)
                    ),
                )
                for linea in datos.lineas
            ]
            pedido.total = sum(d.cantidad_solicitada * float(d.precio_unitario) for d in pedido.detalles)

        direccion_cambia = "direccion_despacho" in cambios and (
            _normalizar_direccion(cambios["direccion_despacho"]) != _normalizar_direccion(pedido.direccion_despacho)
        )
        for campo in ("direccion_despacho", "latitud", "longitud"):
            if campo in cambios:
                setattr(pedido, campo, cambios[campo])

        if direccion_cambia:
            if not ("latitud" in cambios and "longitud" in cambios):
                vuelve_al_cliente = usa_direccion_del_cliente(pedido)
                pedido.latitud = pedido.cliente.latitud if vuelve_al_cliente else None
                pedido.longitud = pedido.cliente.longitud if vuelve_al_cliente else None
            pedido.motivo_revision_direccion = None
            if pedido.estado == EstadoPedido.CONFIRMADO:
                pedido.orden_entrega = None

        if "requiere_revision" in cambios and cambios["requiere_revision"] is not None:
            pedido.requiere_revision = cambios["requiere_revision"]
            if not pedido.requiere_revision:
                pedido.motivo_revision = None
        if "motivo_revision" in cambios and (pedido.requiere_revision or cambios["motivo_revision"] is None):
            pedido.motivo_revision = cambios["motivo_revision"]

        if "nota" in cambios:
            pedido.nota = _limpiar_nota(cambios["nota"])

        pedido.actualizado_en = datetime.utcnow()

        try:
            await session.commit()
        except IntegrityError:
            await session.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="No se pudo editar el pedido por un conflicto de datos",
            )

        result = await session.execute(
            select(Pedido)
            .where(Pedido.id == pedido.id)
            .options(
                selectinload(Pedido.cliente).selectinload(Cliente.comuna),
                selectinload(Pedido.detalles).selectinload(DetallePedido.producto),
            )
        )
        pedido_actualizado = result.scalar_one()

        await registrar_auditoria(
            usuario=current_user.get("email"),
            entidad="pedido",
            entidad_id=pedido_actualizado.id,
            accion="actualizar",
            antes=snapshot_antes,
            despues={**construir_snapshot(pedido_actualizado), "lineas": _lineas_snapshot(pedido_actualizado)},
        )

        return _pedido_a_detalle_out(pedido_actualizado)


@router.post("/{id}/entrega", response_model=PedidoDetalleOut)
async def registrar_entrega(
    id: int, datos: RegistrarEntregaRequest, current_user: dict = Depends(get_current_user)
):
    """
    Historia #99: registra lo entregado de cada línea (entregas parciales
    incluidas), recalcula el total con lo entregado y deja el pedido como
    "entregado". Solo desde confirmado o en_despacho: un pedido pendiente,
    cancelado o ya entregado responde 409. Queda en la auditoría para el
    historial de estados.
    """
    async with SessionLocal() as session:
        result = await session.execute(
            select(Pedido)
            .where(Pedido.id == id)
            .options(
                selectinload(Pedido.cliente).selectinload(Cliente.comuna),
                selectinload(Pedido.detalles).selectinload(DetallePedido.producto),
            )
            .with_for_update(of=Pedido)
        )
        pedido = result.scalar_one_or_none()

        if pedido is None:
            raise HTTPException(status_code=404, detail="Pedido no encontrado")

        if pedido.estado not in ESTADOS_ENTREGABLES:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"No se puede registrar la entrega de un pedido '{pedido.estado.value}': "
                    "solo de pedidos confirmados o en despacho"
                ),
            )

        snapshot_antes = construir_snapshot(pedido)

        detalles_por_id = {detalle.id: detalle for detalle in pedido.detalles}

        faltantes = [
            linea.detalle_id for linea in datos.lineas if linea.detalle_id not in detalles_por_id
        ]
        if faltantes:
            raise HTTPException(
                status_code=404,
                detail=f"Detalle(s) de pedido no encontrado(s) en este pedido: {faltantes}",
            )

        for linea in datos.lineas:
            detalles_por_id[linea.detalle_id].cantidad_entregada = linea.cantidad_entregada

        cerrar_entrega(pedido)

        try:
            await session.commit()
        except IntegrityError:
            await session.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="No se pudo registrar la entrega por un conflicto de datos",
            )

        # El snapshot de pedido no incluye las líneas: las cantidades quedan en detalle_pedido.
        await registrar_auditoria(
            usuario=current_user.get("email"),
            entidad="pedido",
            entidad_id=pedido.id,
            accion="registrar_entrega",
            antes=snapshot_antes,
            despues=construir_snapshot(pedido),
        )

        result = await session.execute(
            select(Pedido)
            .where(Pedido.id == pedido.id)
            .options(
                selectinload(Pedido.cliente).selectinload(Cliente.comuna),
                selectinload(Pedido.detalles).selectinload(DetallePedido.producto),
            )
        )
        pedido_actualizado = result.scalar_one()

        return _pedido_a_detalle_out(pedido_actualizado)


@router.post("/{id}/estado", response_model=PedidoOut)
async def cambiar_estado_pedido(
    id: int, datos: CambiarEstadoRequest, current_user: dict = Depends(get_current_user)
):
    async with SessionLocal() as session:
        # with_for_update bloquea la fila mientras se valida y cambia el estado,
        # para que dos clics simultáneos no se pisen
        result = await session.execute(
            select(Pedido)
            .where(Pedido.id == id)
            .options(
                selectinload(Pedido.cliente).selectinload(Cliente.comuna)
            )
            .with_for_update(of=Pedido)
        )
        pedido = result.scalar_one_or_none()

        if pedido is None:
            raise HTTPException(status_code=404, detail="Pedido no encontrado")

        # Si el estado actual no está en la tabla (pendiente, entregado, cancelado)
        # o el destino no está permitido, se rechaza con 409
        permitidos = TRANSICIONES_DESPACHO.get(pedido.estado, set())
        if datos.estado not in permitidos:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"No se puede cambiar un pedido de '{pedido.estado.value}' "
                    f"a '{datos.estado.value}' desde aquí"
                ),
            )

        snapshot_antes = construir_snapshot(pedido)

        pedido.estado = datos.estado
        pedido.actualizado_en = datetime.utcnow()

        await session.commit()

        # accion="cambiar_estado" la distingue del PATCH ("actualizar") para armar el historial
        await registrar_auditoria(
            usuario=current_user.get("email"),
            entidad="pedido",
            entidad_id=pedido.id,
            accion="cambiar_estado",
            antes=snapshot_antes,
            despues=construir_snapshot(pedido),
        )

        return _pedido_a_out(pedido)

async def _no_entregado_bloqueado(session, id: int) -> Pedido:
    """Un pedido no entregado, con la fila bloqueada, para decidir qué hacer con él."""
    result = await session.execute(
        select(Pedido)
        .where(Pedido.id == id)
        .options(selectinload(Pedido.cliente).selectinload(Cliente.comuna))
        .with_for_update(of=Pedido)
    )
    pedido = result.scalar_one_or_none()
    if pedido is None:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")
    if pedido.estado != EstadoPedido.NO_ENTREGADO:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Solo se puede decidir sobre un pedido no entregado.",
        )
    return pedido


@router.post("/{id}/reagendar", response_model=PedidoOut)
async def reagendar_pedido(
    id: int, datos: ReagendarPedidoRequest, current_user: dict = Depends(get_current_user)
):
    """Vuelve a Pendientes para entrar a una próxima ruta. El intento fallido queda en intento_no_entregado."""
    if datos.para < hoy_chile() or datos.para.weekday() >= 5:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="El reparto se reagenda para hoy o un día futuro, de lunes a viernes.",
        )
    async with SessionLocal() as session:
        pedido = await _no_entregado_bloqueado(session, id)
        snapshot_antes = construir_snapshot(pedido)
        pedido.estado = EstadoPedido.PENDIENTE
        pedido.orden_entrega = None
        pedido.viaje = None
        pedido.repartidor_id = None
        pedido.medio_pago = None
        pedido.resultado_en = None
        pedido.reagendado_para = datos.para
        pedido.actualizado_en = datetime.utcnow()
        await session.commit()
        await registrar_auditoria(
            usuario=current_user.get("email"),
            entidad="pedido",
            entidad_id=pedido.id,
            accion="reagendar",
            antes=snapshot_antes,
            despues=construir_snapshot(pedido),
        )
        return _pedido_a_out(pedido)


@router.post("/{id}/cancelar", response_model=PedidoOut)
async def cancelar_no_entregado(id: int, current_user: dict = Depends(get_current_user)):
    """La empresa decide no volver a despachar un pedido no entregado."""
    async with SessionLocal() as session:
        pedido = await _no_entregado_bloqueado(session, id)
        snapshot_antes = construir_snapshot(pedido)
        pedido.estado = EstadoPedido.CANCELADO
        pedido.actualizado_en = datetime.utcnow()
        await session.commit()
        await registrar_auditoria(
            usuario=current_user.get("email"),
            entidad="pedido",
            entidad_id=pedido.id,
            accion="cancelar",
            antes=snapshot_antes,
            despues=construir_snapshot(pedido),
        )
        return _pedido_a_out(pedido)


@router.post("/{id}/coordenadas", response_model=PedidoOut)
async def corregir_coordenadas_pedido(
    id: int, datos: CorregirCoordenadasRequest, current_user: dict = Depends(get_current_user)
):
    """
    Historia #113: corrige a mano las coordenadas de un pedido con dirección
    por revisar. Limpia la marca de revisión, y como el pedido ya trae
    latitud y longitud, n8n no lo vuelve a geocodificar en la próxima ruta.

    Historia #159: si el pedido va a la dirección del cliente, las
    coordenadas también se guardan en el cliente, para que su próximo
    pedido ya las traiga.
    """
    async with SessionLocal() as session:
        result = await session.execute(
            select(Pedido)
            .where(Pedido.id == id)
            .options(
                selectinload(Pedido.cliente).selectinload(Cliente.comuna)
            )
            .with_for_update(of=Pedido)
        )
        pedido = result.scalar_one_or_none()

        if pedido is None:
            raise HTTPException(status_code=404, detail="Pedido no encontrado")

        if pedido.motivo_revision_direccion is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="El pedido no tiene una dirección pendiente de revisión",
            )

        snapshot_antes = construir_snapshot(pedido)
        snapshot_cliente_antes = construir_snapshot(pedido.cliente) if pedido.cliente else None

        pedido.latitud = datos.latitud
        pedido.longitud = datos.longitud
        pedido.motivo_revision_direccion = None
        pedido.actualizado_en = datetime.utcnow()

        # Historia #159: la corrección manual reemplaza las coordenadas que
        # tenga el cliente.
        cliente_actualizado = copiar_coordenadas_al_cliente(pedido, sobrescribir=True)

        await session.commit()

        await registrar_auditoria(
            usuario=current_user.get("email"),
            entidad="pedido",
            entidad_id=pedido.id,
            accion="corregir_coordenadas",
            antes=snapshot_antes,
            despues=construir_snapshot(pedido),
        )

        if cliente_actualizado:
            await registrar_auditoria(
                usuario=current_user.get("email"),
                entidad="cliente",
                entidad_id=pedido.cliente.id,
                accion="corregir_coordenadas",
                antes=snapshot_cliente_antes,
                despues=construir_snapshot(pedido.cliente),
            )

        return _pedido_a_out(pedido)

@router.get("/{id}/historial", response_model=list[HistorialEstadoOut])
async def historial_estados_pedido(id: int):
    """
    Historia #70: historial de cambios de estado de un pedido, del más antiguo
    al más reciente. Se arma desde la tabla auditoria comparando el estado de
    la foto "antes" con la foto "despues" de cada registro.
    """
    async with SessionLocal() as session:
        pedido = await session.get(Pedido, id)
        if pedido is None:
            raise HTTPException(status_code=404, detail="Pedido no encontrado")

        result = await session.execute(
            select(Auditoria)
            .where(Auditoria.entidad == "pedido", Auditoria.entidad_id == id)
            .order_by(Auditoria.creado_en, Auditoria.id)
        )
        registros = result.scalars().all()

    historial = []
    for registro in registros:
        estado_anterior = (registro.antes or {}).get("estado")
        estado_nuevo = (registro.despues or {}).get("estado")

        # Historia #68: una edición (productos o dirección) aparece con su detalle
        # aunque el estado no cambie. Los demás registros sin cambio de estado se omiten.
        if estado_nuevo is not None and estado_anterior == estado_nuevo:
            detalle = _resumen_edicion(registro.antes or {}, registro.despues or {}) if registro.accion == "actualizar" else None
            if detalle:
                historial.append(
                    HistorialEstadoOut(
                        estado_anterior=estado_anterior,
                        estado_nuevo=estado_nuevo,
                        usuario=registro.usuario,
                        accion=registro.accion,
                        fecha=registro.creado_en,
                        detalle=detalle,
                    )
                )
            continue
        if estado_nuevo is None:
            continue

        historial.append(
            HistorialEstadoOut(
                estado_anterior=estado_anterior,
                estado_nuevo=estado_nuevo,
                usuario=registro.usuario,
                accion=registro.accion,
                fecha=registro.creado_en,
            )
        )

    return historial