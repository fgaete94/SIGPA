import test from 'node:test';
import assert from 'node:assert/strict';
import { agruparPorCliente, filtrarCobros } from './cobros.js';

test('agrupa por cliente y ordena por deuda', () => {
  const g = agruparPorCliente([
    { id: 1, cliente_id: 5, cliente_nombre: 'Ana', total: 3000 },
    { id: 2, cliente_id: 6, cliente_nombre: 'Beto', total: 10000 },
    { id: 3, cliente_id: 5, cliente_nombre: 'Ana', total: 4000, cliente_telefono: '569111' },
  ]);
  assert.deepEqual(g.map(x => [x.nombre, x.total, x.pedidos.length]), [['Beto', 10000, 1], ['Ana', 7000, 2]]);
  assert.equal(filtrarCobros(g, 'an').length, 1);
  assert.equal(filtrarCobros(g, '').length, 2);
});
