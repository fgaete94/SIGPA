"""
Historia #159: las coordenadas de un pedido se guardan también en su
cliente, para que el siguiente pedido ya las traiga y la dirección no se
vuelva a geocodificar ni a corregir a mano.

Solo aplica cuando el pedido va a la dirección registrada del cliente. Un
pedido con otra dirección de despacho (por ejemplo, una oficina) no le
cambia la ubicación al cliente.
"""
import re
import unicodedata

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.auditoria import Auditoria
from app.models.cliente import Cliente
from app.models.pedido import Pedido
from app.services.auditoria_service import construir_snapshot


def _normalizar(direccion: str | None) -> str:
    # Ignora mayúsculas y espacios repetidos al comparar direcciones.
    return " ".join((direccion or "").split()).casefold()


def usa_direccion_del_cliente(pedido: Pedido) -> bool:
    """
    True si el pedido va a la dirección registrada del cliente: no tiene
    dirección de despacho propia (pedidos del panel) o es la misma que la
    del cliente (el bot copia la del cliente al crear el pedido).
    """
    if pedido.cliente is None:
        return False

    if not pedido.direccion_despacho:
        return True

    return _normalizar(pedido.direccion_despacho) == _normalizar(pedido.cliente.direccion)


def copiar_coordenadas_al_cliente(pedido: Pedido, sobrescribir: bool) -> bool:
    """
    Copia la latitud y longitud del pedido a su cliente. Devuelve True si
    el cliente cambió, para que quien llama registre la auditoría.

    sobrescribir=True: corrección manual de la ejecutiva, reemplaza lo que
    tenga el cliente.
    sobrescribir=False: coordenadas geocodificadas por n8n, solo completan
    un cliente sin coordenadas (no reemplazan una corrección manual).
    """
    if pedido.latitud is None or pedido.longitud is None:
        return False

    if not usa_direccion_del_cliente(pedido):
        return False

    cliente = pedido.cliente
    cliente_tiene_coordenadas = cliente.latitud is not None and cliente.longitud is not None

    if cliente_tiene_coordenadas and not sobrescribir:
        return False

    if cliente_tiene_coordenadas and (
        float(cliente.latitud) == float(pedido.latitud)
        and float(cliente.longitud) == float(pedido.longitud)
    ):
        return False

    cliente.latitud = pedido.latitud
    cliente.longitud = pedido.longitud
    return True

# ---------- Misma dirección, misma ubicación ----------

# Lo que viene después de calle y número no cambia el punto en el mapa: depto, casa, edificio, referencias.
_RESTO = re.compile(
    r"\s*(,|\b(DPTO|DEPTO|DEP|DPT|CASA|ED|EDIFICIO|ENTRE|ESQ|ESQUINA|TORRE|BLOCK|BLOQUE|OF|OFICINA|LOCAL|PISO)\b).*$"
)
# Puntos más separados que esto (unos 50 m) no son "el mismo lugar": no se copia.
_TOLERANCIA = 0.0005


def base_direccion(direccion: str | None) -> str:
    """Calle y número, en mayúsculas y sin depto/casa/edificio: "1 Norte 1481 dpto. 201" -> "1 NORTE 1481"."""
    sin_tildes = "".join(c for c in unicodedata.normalize("NFD", direccion or "") if unicodedata.category(c) != "Mn")
    texto = " ".join(sin_tildes.upper().replace(".", " ").split())
    base = _RESTO.sub("", texto).strip()
    # Sin número no es una dirección precisa (solo una calle): no sirve para copiar ubicación.
    return base if re.search(r"\d", base) and len(base) >= 5 else ""


async def ubicacion_por_direccion(session: AsyncSession, direccion: str | None, comuna_id: int | None, excluir_cliente_id: int | None = None):
    """(lat, lon) de otros clientes de la misma comuna con la misma calle y número, si todos están en el
    mismo punto; None si no hay o no coinciden."""
    base = base_direccion(direccion)
    if not base or comuna_id is None:
        return None
    # Para no recorrer todos los clientes: los que tienen el número de la dirección.
    numero = max(re.findall(r"\d+", base), key=len)
    result = await session.execute(
        select(Cliente.id, Cliente.direccion, Cliente.latitud, Cliente.longitud).where(
            Cliente.comuna_id == comuna_id,
            Cliente.latitud.is_not(None),
            Cliente.longitud.is_not(None),
            Cliente.direccion.like(f"%{numero}%"),
        )
    )
    puntos = [
        (float(lat), float(lon))
        for cid, dir_, lat, lon in result.all()
        if cid != excluir_cliente_id and base_direccion(dir_) == base
    ]
    if not puntos:
        return None
    lats, lons = [p[0] for p in puntos], [p[1] for p in puntos]
    if max(lats) - min(lats) > _TOLERANCIA or max(lons) - min(lons) > _TOLERANCIA:
        return None
    return round(sum(lats) / len(lats), 6), round(sum(lons) / len(lons), 6)


async def completar_por_direccion(session: AsyncSession, pedidos, usuario: str | None) -> int:
    """A los pedidos sin coordenadas les copia la ubicación de otro cliente con la misma dirección
    (y al cliente, si tampoco tenía). pedidos: con .cliente cargado. Agrega la auditoría a la sesión;
    quien llama hace commit. Devuelve cuántos pedidos se completaron."""
    completados = 0
    for pedido in pedidos:
        if pedido.latitud is not None and pedido.longitud is not None or pedido.cliente is None:
            continue
        cliente = pedido.cliente
        punto = await ubicacion_por_direccion(
            session, pedido.direccion_despacho or cliente.direccion, cliente.comuna_id, cliente.id
        )
        if punto is None:
            continue
        antes = construir_snapshot(pedido)
        pedido.latitud, pedido.longitud = punto
        pedido.motivo_revision_direccion = None
        session.add(Auditoria(usuario=usuario or "sistema", entidad="pedido", entidad_id=pedido.id,
                              accion="ubicacion_por_direccion", antes=antes, despues=construir_snapshot(pedido)))
        if usa_direccion_del_cliente(pedido) and (cliente.latitud is None or cliente.longitud is None):
            antes_cliente = construir_snapshot(cliente)
            cliente.latitud, cliente.longitud = punto
            session.add(Auditoria(usuario=usuario or "sistema", entidad="cliente", entidad_id=cliente.id,
                                  accion="ubicacion_por_direccion", antes=antes_cliente, despues=construir_snapshot(cliente)))
        completados += 1
    return completados
