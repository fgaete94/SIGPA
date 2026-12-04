from datetime import datetime

from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.models.enums import DiaSemana, EstadoPedido

class TipoClienteOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    nombre: str

class ComunaOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    nombre: str

class SectorOut(BaseModel):
    id: int
    nombre: str
    comuna_id: int
    comuna_nombre: str

FormatoBidon = Literal["pet", "torre", "poli"]


class ClienteOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    nombre: str
    apellido_paterno: str | None = None
    apellido_materno: str | None = None
    telefono: str | None = None
    direccion: str | None = None
    sector_id: int | None = None
    comuna_id: int | None = None
    comuna_nombre: str | None = None
    tipo_cliente_id: int | None = None
    tipo_cliente_nombre: str | None = None
    dia_reparto: DiaSemana | None = None
    activo: bool
    opt_out_whatsapp: bool
    formato_bidon: FormatoBidon = "pet"
    latitud: float | None = None
    longitud: float | None = None

class PedidoHistorialOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    estado: EstadoPedido
    total: float
    creado_en: datetime


class ClienteDetalleOut(ClienteOut):
    pedidos: list[PedidoHistorialOut]

class ClienteCreate(BaseModel):
    nombre: str
    apellido_paterno: str | None = None
    apellido_materno: str | None = None
    telefono: str
    direccion: str | None = None
    sector_id: int | None = None
    comuna_id: int | None = None
    tipo_cliente_id: int | None = None
    dia_reparto: DiaSemana | None = None
    activo: bool = True
    opt_out_whatsapp: bool = False
    formato_bidon: FormatoBidon = "pet"
    latitud: float | None = None
    longitud: float | None = None


class ClienteUpdate(BaseModel):
    nombre: str | None = None
    apellido_paterno: str | None = None
    apellido_materno: str | None = None
    telefono: str | None = None
    direccion: str | None = None
    sector_id: int | None = None
    comuna_id: int | None = None
    tipo_cliente_id: int | None = None
    dia_reparto: DiaSemana | None = None
    activo: bool | None = None
    opt_out_whatsapp: bool | None = None
    formato_bidon: FormatoBidon | None = None
    latitud: float | None = None
    longitud: float | None = None



# Historia #93: día de reparto sugerido para un cliente según su sector o,
# si no tiene sector, según su comuna. "base" indica de dónde salió.
class SugerenciaDiaOut(BaseModel):
    base: Literal["sector", "comuna"]
    base_id: int
    base_nombre: str
    dia_reparto: DiaSemana | None
    clientes_con_ese_dia: int
    clientes_con_dia: int