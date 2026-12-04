import test from 'node:test';
import assert from 'node:assert/strict';
import { cuerpoPrecios, esEmpresa, formPrecios, textoSaldo } from './empresas.js';

const productos = [{ id: 4, nombre: 'Bidón 20L Recarga', precio_unitario: '2500.00' }, { id: 2, nombre: 'Bidón 12L Recarga', precio_unitario: '2000.00' }];

test('formulario de precios parte con lo pactado y el resto vacío', () => {
  const form = formPrecios(productos, [{ producto_id: 4, precio: 2142 }]);
  assert.deepEqual(form.map(f => f.precio), ['2142', '']);
  assert.equal(form[1].normal, 2000);
});

test('solo se envían los precios escritos; acepta $ y puntos', () => {
  const form = formPrecios(productos, []);
  form[0].precio = '$2.142';
  assert.deepEqual(cuerpoPrecios(form), { precios: [{ producto_id: 4, precio: 2142 }] });
  form[1].precio = '20,5';
  assert.match(cuerpoPrecios(form).error, /12L/);
});

test('tipo empresa y texto del saldo', () => {
  assert.equal(esEmpresa('Empresa'), true);
  assert.equal(esEmpresa('Particular'), false);
  assert.equal(textoSaldo(3), 'Tiene 3 bidones nuestros');
  assert.equal(textoSaldo(-1), 'Nos entregó 1 vacío de más');
  assert.equal(textoSaldo(0), 'Sin bidones prestados');
});
