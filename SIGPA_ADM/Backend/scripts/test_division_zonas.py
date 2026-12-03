"""
Pruebas de la planificación por zonas (más de 50 pedidos): division_zonas y
ruta_service._calcular_por_zonas con n8n SIMULADO. No usa la base de datos
ni la red, así que se puede correr sin tocar producción.

Uso: python -m scripts.test_division_zonas
"""

import asyncio
import math
import random

import app.services.ruta_service as ruta_service
from app.core.config import settings
from app.services.division_zonas import dividir_en_zonas, repartir_vueltas

CAPACIDAD = 1100
fallos = 0


def revisar(condicion: bool, mensaje: str) -> None:
    global fallos
    print(("OK   " if condicion else "FALLA ") + mensaje)
    if not condicion:
        fallos += 1


def paradas_en_dos_barrios(n_centro: int, n_norte: int, peso: int = 40) -> list[dict]:
    """Centro de Viña y Concón, con algo de ruido."""
    rnd = random.Random(7)
    paradas = []
    for i in range(n_centro):
        paradas.append({"pedido_id": 1000 + i, "latitud": -33.02 + rnd.uniform(-0.01, 0.01),
                        "longitud": -71.55 + rnd.uniform(-0.01, 0.01), "peso_kg": peso})
    for i in range(n_norte):
        paradas.append({"pedido_id": 2000 + i, "latitud": -32.93 + rnd.uniform(-0.01, 0.01),
                        "longitud": -71.52 + rnd.uniform(-0.01, 0.01), "peso_kg": peso})
    return paradas


def probar_division() -> None:
    chica = paradas_en_dos_barrios(20, 20)
    revisar(len(dividir_en_zonas(chica, 50, CAPACIDAD)) == 1, "40 pedidos: un solo grupo")

    paradas = paradas_en_dos_barrios(45, 25)
    grupos = dividir_en_zonas(paradas, 50, CAPACIDAD)
    ids = [p["pedido_id"] for g in grupos for p in g]
    revisar(len(grupos) == 2, "70 pedidos: dos grupos")
    revisar(all(len(g) <= 50 for g in grupos), "ningún grupo pasa de 50")
    revisar(sorted(ids) == sorted(p["pedido_id"] for p in paradas), "cada pedido está en un solo grupo")
    mezclados = [g for g in grupos if {p["pedido_id"] // 1000 for p in g} == {1, 2}]
    revisar(len(mezclados) <= 1, "los barrios no quedan repartidos en ambos grupos")

    sin = paradas + [{"pedido_id": 9000 + i, "latitud": None, "longitud": None, "peso_kg": 40} for i in range(10)]
    grupos = dividir_en_zonas(sin, 50, CAPACIDAD)
    revisar(sum(len(g) for g in grupos) == 80 and all(len(g) <= 50 for g in grupos),
            "los sin coordenadas se reparten sin pasar de 50")

    # 2.400 kg en dos grupos: con corte parejo serían 2 + 2 = 4 vueltas; el corte por peso deja 3.
    pesadas = paradas_en_dos_barrios(30, 30, peso=40)
    grupos = dividir_en_zonas(pesadas, 50, CAPACIDAD)
    pesos = [sum(p["peso_kg"] for p in g) for g in grupos]
    revisar(repartir_vueltas(pesos, CAPACIDAD, 3) is not None, f"2.400 kg caben en 3 vueltas ({pesos})")
    revisar(repartir_vueltas([1200, 1200], CAPACIDAD, 3) is None, "1.200 + 1.200 kg no caben en 3 vueltas")


def n8n_simulado(llamadas: list[dict]):
    """Responde como n8n: reparte en ceil(peso/capacidad) viajes, el más liviano al final."""
    async def responder(paradas, reglas):
        llamadas.append({"ids": [p["pedido_id"] for p in paradas], "reglas": reglas})
        k = max(1, math.ceil(sum(p["peso_kg"] for p in paradas) / reglas["capacidad_kg"]))
        viajes = [[] for _ in range(k)]
        for p in sorted(paradas, key=lambda p: p["pedido_id"]):
            destino = next(v for v in viajes if sum(x["peso_kg"] for x in v) + p["peso_kg"] <= reglas["capacidad_kg"])
            destino.append(p)
        viajes.sort(key=lambda v: -sum(x["peso_kg"] for x in v))
        ruta, resumen = [], []
        for n, v in enumerate(viajes, start=1):
            peso = sum(x["peso_kg"] for x in v)
            casa = n == len(viajes) and len(viajes) >= 2 and peso < reglas["umbral_casa_kg"]
            resumen.append({"viaje": n, "peso_kg": peso, "termina_en": "casa" if casa else "planta", "total_paradas": len(v)})
            ruta += [{"pedido_id": x["pedido_id"], "viaje": n, "orden_entrega": i, "latitud": x["latitud"],
                      "longitud": x["longitud"]} for i, x in enumerate(v, start=1)]
        return {"ruta": ruta, "viajes": resumen, "sin_resolver": []}
    return responder


async def probar_calculo_por_zonas() -> None:
    settings.RUTA_CAPACIDAD_KG = CAPACIDAD
    settings.RUTA_UMBRAL_CASA_KG = 800
    settings.RUTA_MAX_VIAJES = 3
    paradas = paradas_en_dos_barrios(45, 23, peso=40)  # 68 pedidos, 2.720 kg: como el 03-12
    pesos = {p["pedido_id"]: p["peso_kg"] for p in paradas}
    grupos = dividir_en_zonas(paradas, 50, CAPACIDAD)
    llamadas: list[dict] = []
    original = ruta_service._llamar_n8n
    ruta_service._llamar_n8n = n8n_simulado(llamadas)
    try:
        reglas = {"capacidad_kg": CAPACIDAD, "umbral_casa_kg": 800, "max_viajes": 3}
        ruta, sin_resolver, viajes = await ruta_service._calcular_por_zonas(grupos, pesos, reglas)
    finally:
        ruta_service._llamar_n8n = original
    revisar(len(llamadas) == 2 and all(len(l["ids"]) <= 50 for l in llamadas), "dos llamadas a n8n de hasta 50 puntos")
    revisar(llamadas[0]["reglas"]["umbral_casa_kg"] == 1, "solo la última zona puede terminar en la casa")
    revisar(sum(l["reglas"]["max_viajes"] for l in llamadas) >= 3, "cada zona recibe su cupo de vueltas")
    numeros = [v["viaje"] for v in viajes]
    revisar(numeros == list(range(1, len(numeros) + 1)) and len(numeros) <= 3, f"vueltas seguidas 1..N ({numeros})")
    revisar(sorted(p["pedido_id"] for p in ruta) == sorted(pesos), "todos los pedidos quedan en la ruta")
    por_vuelta = {}
    for p in ruta:
        por_vuelta.setdefault(p["viaje"], set()).add(next(i for i, g in enumerate(grupos) if p["pedido_id"] in {x["pedido_id"] for x in g}))
    revisar(all(len(z) == 1 for z in por_vuelta.values()), "cada vuelta es de una sola zona")
    revisar(not sin_resolver, "sin pedidos sin resolver")


if __name__ == "__main__":
    probar_division()
    asyncio.run(probar_calculo_por_zonas())
    print(f"\n{'Todo bien' if not fallos else f'{fallos} fallas'}")
    raise SystemExit(1 if fallos else 0)
