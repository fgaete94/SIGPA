from __future__ import annotations

from datetime import date, datetime

from sqlalchemy import Boolean, Date, DateTime, ForeignKey, Integer, Numeric, SmallInteger, String, Text
from sqlalchemy import Enum as SAEnum
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from app.core.database import Base
from app.models.enums import EstadoPedido


class Pedido(Base):
    __tablename__ = "pedido"

    id: Mapped[int] = mapped_column(primary_key=True)
    cliente_id: Mapped[int] = mapped_column(ForeignKey("cliente.id"), nullable=False)
    estado: Mapped[EstadoPedido] = mapped_column(
        SAEnum(
            EstadoPedido,
            name="estado_pedido",
            values_callable=lambda enum_cls: [member.value for member in enum_cls],
        ),
        nullable=False,
        default=EstadoPedido.PENDIENTE,
        server_default=EstadoPedido.PENDIENTE.value,
    )
    direccion_despacho: Mapped[str | None] = mapped_column(String(255), nullable=True)
    total: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False, default=0)
    creado_en: Mapped[datetime] = mapped_column(
        DateTime(timezone=False), nullable=False, server_default=func.now()
    )
    actualizado_en: Mapped[datetime] = mapped_column(
        DateTime(timezone=False),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )
    latitud: Mapped[float | None] = mapped_column(Numeric(9, 6), nullable=True)
    longitud: Mapped[float | None] = mapped_column(Numeric(9, 6), nullable=True)
    # Posición en la ruta de reparto generada (1 = primera parada); NULL si no
    # está en una ruta o no se pudo ubicar (ver ruta_service).
    orden_entrega: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Viaje de la ruta al que pertenece (1 = primero); orden_entrega es la
    # posición dentro de ese viaje. NULL si no está en una ruta.
    viaje: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    motivo_revision_direccion: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Repartidor al que se asignó la parada; NULL si la ruta no está asignada.
    repartidor_id: Mapped[int | None] = mapped_column(ForeignKey("repartidor.id"), nullable=True)
    # Cómo pagó el cliente al recibir: efectivo o transferencia.
    medio_pago: Mapped[str | None] = mapped_column(String(20), nullable=True)
    # Cuándo se marcó el resultado de la parada (entregado o no entregado), en UTC.
    resultado_en: Mapped[datetime | None] = mapped_column(DateTime(timezone=False), nullable=True)
    reagendado_para: Mapped[date | None] = mapped_column(Date, nullable=True)
    # Registro de la entrega desde el celular: comentario opcional, cuándo se apretó el botón
    # (marcado_en, hora del celular; resultado_en es cuándo llegó al servidor) y dónde estaba (GPS).
    comentario_entrega: Mapped[str | None] = mapped_column(String(300), nullable=True)
    # Empresas: bidones de 20 L dejados y vacíos recibidos en la entrega (NULL si no se controla).
    bidones_llenos: Mapped[int | None] = mapped_column(Integer, nullable=True)
    bidones_vacios: Mapped[int | None] = mapped_column(Integer, nullable=True)
    marcado_en: Mapped[datetime | None] = mapped_column(DateTime(timezone=False), nullable=True)
    entrega_latitud: Mapped[float | None] = mapped_column(Numeric(9, 6), nullable=True)
    entrega_longitud: Mapped[float | None] = mapped_column(Numeric(9, 6), nullable=True)
    entrega_precision_m: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Transferencias por cobrar: cuándo y quién la marcó como pagada (a mano, desde "Por cobrar").
    pagado_en: Mapped[datetime | None] = mapped_column(DateTime(timezone=False), nullable=True)
    pagado_por: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # true si lo entregado difiere de lo pedido; el total ya considera lo entregado.
    entrega_ajustada: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    # Pedido grande tomado por el bot: la ejecutiva debe revisarlo (ver
    # order_flow.umbrales_superados). Ella lo limpia con PATCH /pedidos/{id}.
    requiere_revision: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    motivo_revision: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Indicación del cliente para este pedido (manilla, dejar de poli, horario AM/PM...).
    nota: Mapped[str | None] = mapped_column(String(300), nullable=True)
    # Al preparar la ruta: si la última vuelta termina en la casa del chofer (None = regla del peso).
    termina_en_casa: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    cliente: Mapped["Cliente"] = relationship("Cliente", back_populates="pedidos")
    detalles: Mapped[list["DetallePedido"]] = relationship(
        "DetallePedido", back_populates="pedido", cascade="all, delete-orphan"
    )
