"""División de una planificación grande en zonas (ver ruta_service._planificar).

El servicio de optimización de OpenRouteService acepta como máximo 50 puntos y
3 vehículos por llamada. Con más pedidos, la ruta se calcula por zonas: los
pedidos se ordenan por ángulo alrededor del centro de todos ellos (como las
agujas de un reloj) y se cortan en grupos contiguos de tamaño parejo. Así cada
grupo queda en un sector del mapa y sus vueltas no se cruzan con las de otro.

Entre todos los cortes posibles (se prueba cada punto de partida del giro) se
elige el que necesita menos vueltas en total y, a igualdad, el de grupos más
compactos. Los pedidos sin coordenadas (n8n los geocodifica) no tienen ángulo:
van al grupo con menos pedidos, sin pasar del máximo.

Todo aquí es puro (sin base ni red), para probarlo sin dependencias.
"""

import math


def vueltas_minimas(peso_kg: int, capacidad_kg: int) -> int:
    return max(1, math.ceil(peso_kg / capacidad_kg))


def _tamanos(total: int, grupos: int) -> list[int]:
    base, resto = divmod(total, grupos)
    return [base + 1 if i < resto else base for i in range(grupos)]


def _cortes(total: int, grupos: int, maximo: int) -> list[list[int]]:
    """Tamaños posibles de los grupos con coordenadas. Con dos grupos (el caso
    real: hasta 100 pedidos) se prueba cada punto de corte, para poder equilibrar
    por peso además de por cantidad; con más, solo el reparto parejo."""
    cortes = []
    if grupos == 2:
        cortes = [[a, total - a] for a in range(max(1, total - maximo), min(maximo, total - 1) + 1)]
    return cortes or [_tamanos(total, grupos)]


def _dispersion(puntos: list[dict]) -> float:
    """Suma de distancias al cuadrado al centro del grupo (en grados, basta para comparar)."""
    if not puntos:
        return 0.0
    lat = sum(p["latitud"] for p in puntos) / len(puntos)
    lon = sum(p["longitud"] for p in puntos) / len(puntos)
    return sum((p["latitud"] - lat) ** 2 + (p["longitud"] - lon) ** 2 for p in puntos)


def dividir_en_zonas(paradas: list[dict], max_por_grupo: int, capacidad_kg: int) -> list[list[dict]]:
    """Divide las paradas ({pedido_id, latitud, longitud, peso_kg}) en grupos
    de hasta max_por_grupo. Con max_por_grupo o menos devuelve un solo grupo."""
    if len(paradas) <= max_por_grupo:
        return [list(paradas)]
    grupos_n = math.ceil(len(paradas) / max_por_grupo)
    con = [p for p in paradas if p.get("latitud") is not None and p.get("longitud") is not None]
    sin = [p for p in paradas if p not in con]

    grupos: list[list[dict]] = [[] for _ in range(grupos_n)]
    if con:
        lat_c = sum(p["latitud"] for p in con) / len(con)
        lon_c = sum(p["longitud"] for p in con) / len(con)
        ordenados = sorted(
            con, key=lambda p: (math.atan2(p["latitud"] - lat_c, p["longitud"] - lon_c), p["pedido_id"])
        )
        mejor = None
        for inicio in range(len(ordenados)):
            giro = ordenados[inicio:] + ordenados[:inicio]
            for tamanos in _cortes(len(con), grupos_n, max_por_grupo):
                corte, i = [], 0
                for t in tamanos:
                    corte.append(giro[i:i + t])
                    i += t
                vueltas = sum(vueltas_minimas(sum(p["peso_kg"] for p in g), capacidad_kg) for g in corte if g)
                puntaje = (vueltas, sum(_dispersion(g) for g in corte))
                if mejor is None or puntaje < mejor[0]:
                    mejor = (puntaje, corte)
        grupos = [list(g) for g in mejor[1]]
    for p in sin:
        destino = min((g for g in grupos if len(g) < max_por_grupo), key=len)
        destino.append(p)
    return [g for g in grupos if g]


def repartir_vueltas(pesos_por_grupo: list[int], capacidad_kg: int, max_vueltas: int) -> list[int] | None:
    """Vueltas mínimas de cada grupo, o None si en total no caben en max_vueltas."""
    minimas = [vueltas_minimas(p, capacidad_kg) for p in pesos_por_grupo]
    return minimas if sum(minimas) <= max_vueltas else None
