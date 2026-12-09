from datetime import datetime

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.core.security import get_current_user, require_admin
from app.services.ruta_service import (
    confirmar_ruta,
    listar_pendientes,
    planificar_ruta,
    insertar_parada,
    reordenar_paradas,
    reordenar_viajes,
    ruta_actual,
)

router = APIRouter(tags=["rutas"], dependencies=[Depends(require_admin)])


class PedidoPendienteOut(BaseModel):
    pedido_id: int
    cliente_id: int
    cliente_nombre: str | None = None
    cliente_telefono: str | None = None
    direccion_texto: str | None = None
    latitud: float | None = None
    longitud: float | None = None
    creado_en: datetime
    estado: str
    motivo_revision_direccion: str | None = None
    # Pedido grande del bot que la ejecutiva debe revisar (no bloquea planificar).
    requiere_revision: bool = False
    motivo_revision: str | None = None
    # Peso del pedido en kg (SUM(cantidad * peso_kg), redondeado hacia arriba);
    # null si no se puede calcular (sin ítems o con productos sin peso).
    peso_kg: int | None = None
    # actualizado_en, para agregarlo a mano a una vista previa (ver POST /rutas/confirmar).
    version: datetime | None = None


class PlanificarRutaRequest(BaseModel):
    pedido_ids: list[int] = Field(min_length=1)
    # Historia #87: solo calcula y devuelve la ruta propuesta, sin guardar nada.
    vista_previa: bool = False
    # La administración elige si la última vuelta termina en la casa del chofer
    # (n8n la ordena hacia allá). Sin dato, rige la regla del peso.
    termina_en_casa: bool | None = None


class ParadaConfirmadaIn(BaseModel):
    pedido_id: int
    # Viaje de la parada (el de la vista previa); sin él se asume el viaje 1.
    viaje: int = Field(default=1, ge=1)
    latitud: float = Field(ge=-90, le=90)
    longitud: float = Field(ge=-180, le=180)
    # actualizado_en del pedido tal como vino en la vista previa
    version: datetime


class SinResolverConfirmadoIn(BaseModel):
    pedido_id: int
    motivo: str = Field(min_length=1, max_length=300)
    version: datetime


class ConfirmarRutaRequest(BaseModel):
    # En el orden final de visita (la primera es la parada 1). Puede ir vacía si n8n no
    # ubicó ninguna dirección: igual se confirman los sin_resolver para revisarlos.
    paradas: list[ParadaConfirmadaIn] = []
    sin_resolver: list[SinResolverConfirmadoIn] = []
    # Excepción de la administración: confirma aunque se pase del peso o de las
    # vueltas máximas (queda registrado en auditoria con los problemas).
    forzar: bool = False
    # Lo elegido al calcular la vista previa (ver PlanificarRutaRequest).
    termina_en_casa: bool | None = None


class ReordenarViajesRequest(BaseModel):
    # Los números de vuelta actuales en el nuevo orden: [3, 1, 2] deja la 3 primero.
    orden: list[int] = Field(min_length=1)
    # Solo las vueltas de ese repartidor; sin él, las de la ruta guardada sin filtrar.
    repartidor_id: int | None = None


class ReordenarParadasRequest(BaseModel):
    viaje: int
    # Todas las paradas de la vuelta, en el orden nuevo (la primera es la parada 1).
    pedido_ids: list[int] = Field(min_length=1)


class InsertarParadaRequest(BaseModel):
    pedido_id: int
    viaje: int
    # 1 = primera parada de la vuelta; más que las que hay = al final.
    posicion: int = Field(ge=1)


class ParadaRutaOut(BaseModel):
    pedido_id: int
    viaje: int | None = None
    orden_entrega: int
    cliente_id: int
    cliente_nombre: str | None = None
    cliente_telefono: str | None = None
    direccion_texto: str | None = None
    latitud: float | None = None
    longitud: float | None = None
    estado: str


class ViajeOut(BaseModel):
    viaje: int
    peso_kg: int | None = None
    # Derivado, no se guarda: "casa" solo el último viaje, si hay al menos 2 y pesa menos que el umbral.
    termina_en: str
    total_paradas: int


class AdvertenciaRutaOut(BaseModel):
    tipo: str
    mensaje: str
    viaje: int | None = None
    orden_entrega: int
    pedido_ids: list[int]


class RutaActualOut(BaseModel):
    ruta: list[ParadaRutaOut]
    viajes: list[ViajeOut]
    total: int
    advertencias: list[AdvertenciaRutaOut]


@router.get("/pedidos-pendientes", response_model=list[PedidoPendienteOut])
async def pedidos_pendientes():
    """Pedidos planificables: todos los "pendiente" más los "confirmado" sin
    orden_entrega o con la dirección por revisar (ver listar_pendientes). La
    ejecutiva decide cuáles incluir en la ruta. No hay filtro por fecha
    porque pedido no tiene fecha_entrega."""
    return await listar_pendientes()


@router.get("/actual", response_model=RutaActualOut)
async def actual():
    """Ruta guardada: pedidos "confirmado" y "en_despacho" con orden_entrega,
    por viaje y parada, con el resumen "viajes" (peso y termina_en derivado).
    Sin filtro por fecha porque pedido no tiene fecha_entrega ni id de ruta;
    los (viaje, orden_entrega) repetidos (rutas mezcladas) vienen en "advertencias"."""
    return await ruta_actual()


@router.post("/planificar")
async def planificar(datos: PlanificarRutaRequest, current_user: dict = Depends(get_current_user)):
    """Genera la ruta con los pedidos indicados (ver ruta_service): llama a
    n8n y, si todo es válido, los confirma con su orden de entrega."""
    return await planificar_ruta(datos.pedido_ids, current_user.get("email"), datos.vista_previa, datos.termina_en_casa)


@router.post("/confirmar")
async def confirmar(datos: ConfirmarRutaRequest, current_user: dict = Depends(get_current_user)):
    """Historia #87: guarda la ruta revisada en la vista previa, en el orden
    recibido. Mismas reglas que planificar; 409 si algún pedido cambió desde
    que se calculó (hay que volver a calcular)."""
    return await confirmar_ruta(
        [p.model_dump() for p in datos.paradas],
        [s.model_dump() for s in datos.sin_resolver],
        current_user.get("email"),
        forzar=datos.forzar,
        casa=datos.termina_en_casa,
    )


@router.post("/reordenar-viajes")
async def reordenar(datos: ReordenarViajesRequest, current_user: dict = Depends(get_current_user)):
    """Cambia el orden de las vueltas de la ruta guardada (por ejemplo, que la
    del centro salga primero). Solo renumera las vueltas; las paradas dentro de
    cada una no cambian."""
    return await reordenar_viajes(datos.orden, datos.repartidor_id, current_user.get("email"))


@router.post("/reordenar-paradas")
async def reordenar_paradas_de_vuelta(datos: ReordenarParadasRequest, current_user: dict = Depends(get_current_user)):
    """Guarda el orden de las paradas de una vuelta (arrastradas en "Ruta en curso"):
    el repartidor lo ve al recargar su ruta."""
    return await reordenar_paradas(datos.viaje, datos.pedido_ids, current_user.get("email"))


@router.post("/insertar-parada")
async def insertar_parada_en_vuelta(datos: InsertarParadaRequest, current_user: dict = Depends(get_current_user)):
    """Agrega un pedido pendiente a una vuelta en curso, en la posición elegida."""
    return await insertar_parada(datos.pedido_id, datos.viaje, datos.posicion, current_user.get("email"))
