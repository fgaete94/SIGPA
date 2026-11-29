import test from 'node:test';
import assert from 'node:assert/strict';
import { aplicarCola, encolar, esSinConexion, guardarCola, guardarRuta, leerCola, leerRutaGuardada, quitarDeCola } from './sinConexion.js';
import { paradaMarcada } from './reparto.js';

const memoria = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }; };

test('esSinConexion distingue la falta de señal de un rechazo del servidor', () => {
  assert.equal(esSinConexion(new Error('No se pudo conectar con SIGPA. Revisa la conexión y la URL del backend.')), true);
  const rechazo = Object.assign(new Error('Esta parada no está en tu ruta.'), { status: 403 });
  assert.equal(esSinConexion(rechazo), false);
  assert.equal(esSinConexion(new Error('Tu sesión terminó. Vuelve a ingresar.')), false);
});

test('encolar: la última marca de una parada reemplaza a la anterior y guarda cómo venía del servidor', () => {
  const p = { id: 7, estado: 'en_despacho' };
  let cola = encolar([], p, { resultado: 'entregado', medio_pago: 'efectivo' }, new Date('2026-11-29T15:00:00Z'));
  cola = encolar(cola, { ...p, estado: 'entregado' }, { resultado: 'no_entregado' }, new Date('2026-11-29T15:05:00Z'));
  assert.equal(cola.length, 1);
  assert.deepEqual(cola[0].cuerpo, { resultado: 'no_entregado' });
  assert.equal(cola[0].anterior.estado, 'en_despacho', 'se conserva la parada original');
});

test('encolar: Corregir una marca que nunca se envió la descarta', () => {
  const p = { id: 7, estado: 'en_despacho' };
  const cola = encolar([], p, { resultado: 'entregado', medio_pago: 'efectivo' });
  assert.deepEqual(encolar(cola, { ...p, estado: 'entregado' }, { resultado: null }), []);
});

test('aplicarCola muestra las marcas sin enviar sobre la ruta del servidor', () => {
  const datos = { paradas: [{ id: 1, estado: 'en_despacho' }, { id: 2, estado: 'confirmado' }] };
  const cola = encolar([], datos.paradas[1], { resultado: 'entregado', medio_pago: 'transferencia' }, new Date('2026-11-29T15:00:00Z'));
  const vista = aplicarCola(datos, cola, paradaMarcada);
  assert.equal(vista.paradas[0].estado, 'en_despacho');
  assert.deepEqual([vista.paradas[1].estado, vista.paradas[1].medio_pago, vista.paradas[1].pendiente], ['entregado', 'transferencia', true]);
  assert.equal(aplicarCola(datos, [], paradaMarcada), datos);
  assert.deepEqual(quitarDeCola(cola, 2), []);
});

test('la cola y la ruta se guardan por usuario y sobreviven a cerrar la app', () => {
  const almacen = memoria();
  const cola = encolar([], { id: 3, estado: 'en_despacho' }, { resultado: 'no_entregado' });
  guardarCola('renzo@x', cola, almacen);
  assert.deepEqual(leerCola('renzo@x', almacen), cola);
  assert.deepEqual(leerCola('otro@x', almacen), [], 'otro usuario no ve la cola');
  guardarCola('renzo@x', [], almacen);
  assert.deepEqual(leerCola('renzo@x', almacen), []);
  guardarRuta('renzo@x', { paradas: [{ id: 3 }] }, almacen);
  assert.deepEqual(leerRutaGuardada('renzo@x', almacen).datos, { paradas: [{ id: 3 }] });
  const roto = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
  assert.deepEqual(leerCola('renzo@x', roto), [], 'sin almacenamiento no falla');
  guardarCola('renzo@x', cola, roto);
});
