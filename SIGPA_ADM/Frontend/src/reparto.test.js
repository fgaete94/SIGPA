import test from 'node:test';
import assert from 'node:assert/strict';
import { clientesRepetidos, eliminableEnRuta, otrosAbiertosDelCliente, enlaceComoLlegar, estadoRuta, guardarEnCamino, ordenarPorEntrega, paradaMarcada, reemplazarParada, leerEnCamino, paradaEnCamino, resumenEntregas, rutaEnCurso, textoResultado } from './reparto.js';

const pedido = (id, estado, orden_entrega, extra = {}) => ({ id, cliente_id: id, cliente_nombre: `Cliente ${id}`, estado, orden_entrega, direccion_despacho: null, latitud: null, longitud: null, motivo_revision_direccion: null, ...extra });

test('la ruta en curso son los confirmados o en despacho con orden, ordenados por parada', () => {
  const pedidos = [
    pedido(1, 'confirmado', 2, { direccion_despacho: 'Av. Libertad 100' }),
    pedido(2, 'en_despacho', 1),
    pedido(3, 'entregado', 3),
    pedido(4, 'pendiente', null),
    pedido(5, 'confirmado', null, { motivo_revision_direccion: 'No se encontró' }),
  ];
  const { paradas, repetidos, sinUbicacion } = rutaEnCurso(pedidos, [{ id: 2, direccion: 'Los Carrera 1200' }]);
  assert.deepEqual(paradas.map(p => [p.id, p.direccion]), [[2, 'Los Carrera 1200'], [1, 'Av. Libertad 100']]);
  assert.deepEqual(repetidos, []);
  assert.equal(sinUbicacion, 1);
  // Dos planificaciones distintas: ambas empiezan en 1.
  assert.deepEqual(rutaEnCurso([pedido(7, 'confirmado', 1), pedido(6, 'confirmado', 1), pedido(8, 'confirmado', 2)]).repetidos, [{ viaje: null, numeros: [1] }]);
  assert.deepEqual(rutaEnCurso([pedido(7, 'confirmado', 1), pedido(6, 'confirmado', 1)]).paradas.map(p => p.id), [6, 7]);
});

test('lo entregado hoy sigue en la ruta, en su lugar; lo de otro día no', () => {
  const hoy = '2026-11-06';
  const pedidos = [
    pedido(1, 'entregado', 1, { actualizado_en: '2026-11-06T15:00:00' }),
    pedido(2, 'en_despacho', 2),
    pedido(3, 'entregado', 3, { actualizado_en: '2026-11-05T15:00:00' }),
    pedido(4, 'entregado', null, { actualizado_en: '2026-11-06T15:00:00' }),
  ];
  assert.deepEqual(rutaEnCurso(pedidos, [], hoy).paradas.map(p => p.id), [1, 2]);
});

test('el día de la entrega se cuenta en hora de Chile', () => {
  // 01:00 UTC del 7/11 sigue siendo el 6/11 en Chile.
  const pedidos = [pedido(1, 'entregado', 1, { actualizado_en: '2026-11-07T01:00:00' })];
  assert.equal(rutaEnCurso(pedidos, [], '2026-11-06').paradas.length, 1);
  assert.equal(rutaEnCurso(pedidos, [], '2026-11-07').paradas.length, 0);
});

test('una ruta nueva del mismo día manda sobre lo entregado con el mismo número y no se avisa como repetido', () => {
  const pedidos = [
    pedido(1, 'entregado', 1, { viaje: 1, actualizado_en: '2026-11-06T15:00:00' }),
    pedido(2, 'entregado', 2, { viaje: 1, actualizado_en: '2026-11-06T15:00:00' }),
    pedido(3, 'confirmado', 1, { viaje: 1 }),
  ];
  const { paradas, repetidos } = rutaEnCurso(pedidos, [], '2026-11-06');
  assert.deepEqual(paradas.map(p => p.id), [3, 2]);
  assert.deepEqual(repetidos, []);
});

test('lo no entregado hoy sigue en la ruta, marcado', () => {
  const pedidos = [pedido(1, 'no_entregado', 1, { resultado_en: '2026-11-06T15:00:00' }), pedido(2, 'no_entregado', 2, { resultado_en: '2026-11-05T15:00:00' })];
  assert.deepEqual(rutaEnCurso(pedidos, [], '2026-11-06').paradas.map(p => p.id), [1]);
});

test('textoResultado dice el resultado, el método de pago y la hora de Chile', () => {
  assert.equal(textoResultado({ estado: 'entregado', medio_pago: 'efectivo', resultado_en: '2026-11-06T17:32:00' }), '✓ Entregado · Efectivo · 14:32');
  assert.equal(textoResultado({ estado: 'entregado', resultado_en: '2026-11-06T17:32:00' }), '✓ Entregado · 14:32');
  assert.equal(textoResultado({ estado: 'no_entregado', resultado_en: '2026-11-06T18:10:00' }), '✗ No entregado · 15:10');
  assert.equal(textoResultado({ estado: 'entregado', entrega_ajustada: true, total: 5000, medio_pago: 'efectivo', resultado_en: '2026-11-06T17:32:00' }), '✓ Entrega ajustada · $5.000 · Efectivo · 14:32');
  assert.equal(textoResultado({ estado: 'confirmado' }), null);
});

test('resumenEntregas cuenta las paradas por estado y suma lo entregado y lo que falta', () => {
  const paradas = [pedido(1, 'entregado', 1, { total: 5000 }), pedido(2, 'no_entregado', 2, { total: 9000 }), pedido(3, 'confirmado', 3, { total: 3000 }), pedido(4, 'en_despacho', 4, { total: 2000 })];
  assert.deepEqual(resumenEntregas(paradas), { total: 4, entregadas: 1, noEntregadas: 1, porEntregar: 2, montoEntregado: 5000, montoPorEntregar: 5000 });
  assert.deepEqual(resumenEntregas([]), { total: 0, entregadas: 0, noEntregadas: 0, porEntregar: 0, montoEntregado: 0, montoPorEntregar: 0 });
});

test('al volver de Cómo llegar se recuerda la parada mientras siga sin marcar', () => {
  const datos = new Map();
  const almacen = { getItem: k => datos.get(k) ?? null, setItem: (k, v) => datos.set(k, v), removeItem: k => datos.delete(k) };
  assert.equal(leerEnCamino(almacen), null);
  guardarEnCamino(7, almacen);
  assert.equal(leerEnCamino(almacen), 7);
  const paradas = [{ id: 7, estado: 'en_despacho' }, { id: 8, estado: 'entregado' }];
  assert.equal(paradaEnCamino(paradas, 7)?.id, 7);
  assert.equal(paradaEnCamino(paradas, 8), null, 'ya marcada: no se destaca');
  assert.equal(paradaEnCamino(paradas, 9), null, 'fuera de la ruta');
  guardarEnCamino(null, almacen);
  assert.equal(leerEnCamino(almacen), null);
  const roto = { getItem() { throw new Error('bloqueado'); }, setItem() { throw new Error('bloqueado'); } };
  assert.equal(leerEnCamino(roto), null, 'sin almacenamiento no falla');
  guardarEnCamino(3, roto);
});

test('estadoRuta: terminada, en curso (tiene la siguiente) o por hacer', () => {
  const ruta1 = [{ id: 1, estado: 'entregado' }, { id: 2, estado: 'no_entregado' }];
  const ruta2 = [{ id: 3, estado: 'entregado' }, { id: 4, estado: 'en_despacho' }];
  const ruta3 = [{ id: 5, estado: 'confirmado' }];
  assert.deepEqual(estadoRuta(ruta1, { id: 4 }), { listas: 2, total: 2, clase: 'terminada', texto: 'Terminada' });
  assert.deepEqual(estadoRuta(ruta2, { id: 4 }), { listas: 1, total: 2, clase: 'en-curso', texto: 'En curso' });
  assert.deepEqual(estadoRuta(ruta3, { id: 4 }), { listas: 0, total: 1, clase: 'por-hacer', texto: 'Por hacer' });
});

test('paradaMarcada muestra el resultado al instante; reemplazarParada cambia solo esa parada', () => {
  const ahora = new Date('2026-11-26T18:30:00Z');
  const p = { id: 7, estado: 'en_despacho', total: 5000 };
  assert.deepEqual(paradaMarcada(p, { resultado: 'entregado', medio_pago: 'efectivo' }, ahora), { ...p, estado: 'entregado', medio_pago: 'efectivo', resultado_en: '2026-11-26T18:30:00.000Z' });
  assert.equal(paradaMarcada(p, { resultado: 'no_entregado' }, ahora).estado, 'no_entregado');
  const corregida = paradaMarcada({ ...p, estado: 'entregado', medio_pago: 'efectivo', resultado_en: 'x' }, { resultado: null });
  assert.deepEqual([corregida.estado, corregida.medio_pago, corregida.resultado_en], ['en_despacho', null, null]);
  const datos = { repartidor: { nombre: 'R' }, paradas: [p, { id: 8, estado: 'confirmado' }] };
  const nuevos = reemplazarParada(datos, { id: 7, estado: 'entregado' });
  assert.deepEqual(nuevos.paradas.map(x => x.estado), ['entregado', 'confirmado']);
  assert.equal(datos.paradas[0].estado, 'en_despacho', 'no modifica el original');
  assert.equal(reemplazarParada(null, p), null);
});

test('ordenarPorEntrega: por viaje, primero lo resuelto por hora y luego lo pendiente', () => {
  const paradas = [
    { id: 1, viaje: 1, estado: 'entregado', resultado_en: '2026-11-26T15:30:00' },
    { id: 2, viaje: 1, estado: 'en_despacho' },
    { id: 3, viaje: 1, estado: 'no_entregado', resultado_en: '2026-11-26T15:10:00' },
    { id: 4, viaje: 2, estado: 'confirmado' },
    { id: 5, viaje: 2, estado: 'entregado', resultado_en: '2026-11-26T16:00:00' },
  ];
  assert.deepEqual(ordenarPorEntrega(paradas).map(p => p.id), [3, 1, 2, 5, 4]);
});

test('clientesRepetidos: el mismo cliente dos veces entre lo que falta entregar', () => {
  const p = (id, cliente_id, estado = 'confirmado') => ({ id, cliente_id, cliente_nombre: `C${cliente_id}`, estado, orden_entrega: 1 });
  // #1872 creado de nuevo y #1824 reagendado, del mismo cliente; lo ya entregado no cuenta.
  assert.deepEqual(clientesRepetidos([p(1872, 3447), p(1824, 3447), p(1, 9), p(2, 8), p(3, 8, 'entregado')]), [{ cliente_id: 3447, nombre: 'C3447', ids: [1824, 1872] }]);
  assert.deepEqual(clientesRepetidos([p(1, 1), p(2, 2)]), []);
});

test('eliminableEnRuta y otrosAbiertosDelCliente', () => {
  assert.deepEqual(['confirmado', 'no_entregado', 'en_despacho', 'entregado'].map(estado => eliminableEnRuta({ estado })), [true, true, false, false]);
  const pedidos = [{ id: 1, cliente_id: 5, estado: 'no_entregado' }, { id: 2, cliente_id: 5, estado: 'pendiente' }, { id: 3, cliente_id: 5, estado: 'entregado' }, { id: 4, cliente_id: 6, estado: 'confirmado' }];
  assert.deepEqual(otrosAbiertosDelCliente(pedidos[0], pedidos).map(p => p.id), [2]);
});
