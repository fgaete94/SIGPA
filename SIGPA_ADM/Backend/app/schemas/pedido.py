from datetime import date, datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import DiaSemana, EstadoPedido


class LineaResumenOut(BaseModel):
    producto_nombre: str
    cantidad_solicitada: int
    cantidad_entregada: int | None = None


class PedidoOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    cliente_id: int
    cliente_nombre: str | None = None
    cliente_telefono: str | None = None
    comuna_nombre: str | None = None
    dia_reparto: DiaSemana | None = None
    # Formato del bidón de 20 L del cliente (pet, poli, torre), para contar la carga.
    formato_bidon: str = "pet"
    estado: EstadoPedido
    direccion_despacho: str | None = None
    total: float
    creado_en: datetime
    actualizado_en: datetime
    latitud: float | None = None
    longitud: float | None = None
    orden_entrega: int | None = None
    viaje: int | None = None
    motivo_revision_direccion: str | None = None
    repartidor_id: int | None = None
    medio_pago: str | None = None
    resultado_en: datetime | None = None
    reagendado_para: date | None = None
    entrega_ajustada: bool = False
    # Registro de la entrega desde el celular (ver models/pedido.py).
    comentario_entrega: str | None = None
    marcado_en: datetime | None = None
    entrega_latitud: float | None = None
    entrega_longitud: float | None = None
    entrega_precision_m: int | None = None
    # Pedido grande del bot que la ejecutiva debe revisar, y por qué.
    requiere_revision: bool = False
    motivo_revision: str | None = None
    # Indicación del cliente (manilla, horario...).
    nota: str | None = None
    # Lo pedido, en corto, para la columna Detalle de Despachos (solo en el listado general).
    lineas_resumen: list[LineaResumenOut] = []


class DetallePedidoLineaOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    # Historia #99: id del detalle, que POST /pedidos/{id}/entrega recibe como detalle_id
    id: int
    # Historia #68: para editar las líneas del pedido desde el panel
    producto_id: int
    cantidad_solicitada: int
    cantidad_entregada: int | None = None
    precio_unitario: float
    producto_nombre: str


class PedidoDetalleOut(PedidoOut):
    lineas: list[DetallePedidoLineaOut]


class PedidoUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    direccion_despacho: str | None = None
    latitud: float | None = None
    longitud: float | None = None
    # Historia #68: reemplaza los productos del pedido (al menos uno, sin repetir producto)
    lineas: "list[LineaPedidoCreate] | None" = Field(default=None, min_length=1)
    # Revisión de pedido grande: la ejecutiva la limpia con requiere_revision
    # false (el motivo se borra solo). Se permite en cualquier estado.
    requiere_revision: bool | None = None
    motivo_revision: str | None = None
    nota: str | None = Field(default=None, max_length=300)


class LineaPedidoCreate(BaseModel):
    producto_id: int
    cantidad_solicitada: int = Field(gt=0)


PedidoUpdate.model_rebuild()


class PedidoCreate(BaseModel):
    cliente_id: int
    direccion_despacho: str | None = None
    latitud: float | None = None
    longitud: float | None = None
    estado: EstadoPedido = EstadoPedido.PENDIENTE
    lineas: list[LineaPedidoCreate] = Field(min_length=1)
    nota: str | None = Field(default=None, max_length=300)


class EliminarPedidosRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: list[int] = Field(min_length=1, max_length=500)


class LineaEntregaRequest(BaseModel):
    detalle_id: int
    cantidad_entregada: int = Field(ge=0)


class RegistrarEntregaRequest(BaseModel):
    lineas: list[LineaEntregaRequest] = Field(min_length=1)


class ReagendarPedidoRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    para: date


class CambiarEstadoRequest(BaseModel):
    estado: EstadoPedido

class CorregirCoordenadasRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Historia #113: rangos válidos de coordenadas geográficas
    latitud: float = Field(ge=-90, le=90)
    longitud: float = Field(ge=-180, le=180)

# Historia #70: un cambio de estado en GET /pedidos/{id}/historial
class HistorialEstadoOut(BaseModel):
    estado_anterior: EstadoPedido | None  # None cuando el pedido se creó con ese estado
    estado_nuevo: EstadoPedido
    usuario: str
    accion: str  # crear, cambiar_estado, actualizar, planificar_ruta
    fecha: datetime
    # Historia #68: qué cambió en una edición (productos o dirección); en los cambios de estado, None
    detalle: str | None = None
