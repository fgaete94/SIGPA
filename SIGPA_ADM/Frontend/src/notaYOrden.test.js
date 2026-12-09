import test from 'node:test';
import assert from 'node:assert/strict';
import { agregarAtajo, datosEdicion, datosPedido, formEdicion, pedidoForm } from './pedidos.js';
import { vueltasCambiadas } from './viajes.js';

const productos = [{ id: 4, nombre: 'Bidón 20L Recarga', precio_unitario: '2500' }];

test('la nota va al crear solo si se escribió, sin espacios de más', () => {
  const base = { ...pedidoForm(), cliente_id: '7', lineas: [{ producto_id: '4', cantidad: '1' }] };
  assert.equal('nota' in datosPedido(base, productos).datos, false);
  assert.equal(datosPedido({ ...base, nota: '  con   manilla ' }, productos).datos.nota, 'con manilla');
});

test('los atajos se agregan a la nota sin repetirse', () => {
  assert.equal(agregarAtajo('', 'AM'), 'AM');
  assert.equal(agregarAtajo('AM', 'Dejar de poli'), 'AM · Dejar de poli');
  assert.equal(agregarAtajo('AM · Dejar de poli', 'AM'), 'AM · Dejar de poli');
});

test('editar solo la nota la guarda, y borrarla la deja en null', () => {
  const pedido = { direccion_despacho: null, nota: 'PM', lineas: [{ producto_id: 4, cantidad_solicitada: 1, precio_unitario: '2500' }] };
  const form = formEdicion(pedido);
  assert.equal(datosEdicion(form, pedido, productos).error, 'No hay cambios para guardar.');
  assert.deepEqual(datosEdicion({ ...form, nota: 'PM · 15 hrs' }, pedido, productos).datos, { nota: 'PM · 15 hrs' });
  assert.deepEqual(datosEdicion({ ...form, nota: ' ' }, pedido, productos).datos, { nota: null });
});

test('vueltasCambiadas: solo las vueltas reordenadas, en el orden nuevo', () => {
  const guardadas = [{ id: 1, viaje: 1 }, { id: 2, viaje: 1 }, { id: 3, viaje: 2 }, { id: 4, viaje: 2 }, { id: 5, viaje: null }];
  const nuevas = [{ id: 2, viaje: 1 }, { id: 1, viaje: 1 }, { id: 3, viaje: 2 }, { id: 4, viaje: 2 }, { id: 5, viaje: null }];
  assert.deepEqual(vueltasCambiadas(nuevas, guardadas), [{ viaje: 1, pedido_ids: [2, 1] }]);
  assert.deepEqual(vueltasCambiadas(guardadas, guardadas), []);
});

import { terminaEn } from './viajes.js';
test('terminaEn: la elección de la administración manda sobre el peso', () => {
  assert.deepEqual(terminaEn([1000]), ['planta']);
  assert.deepEqual(terminaEn([1000], true), ['casa']);
  assert.deepEqual(terminaEn([900, 300], false), ['planta', 'planta']);
  assert.deepEqual(terminaEn([900, 300]), ['planta', 'casa']);
  assert.deepEqual(terminaEn([900, 950], true), ['planta', 'casa']);
});
