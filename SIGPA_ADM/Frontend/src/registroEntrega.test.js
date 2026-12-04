import test from 'node:test';
import assert from 'node:assert/strict';
import { cargaPorProducto, datosRegistro, distanciaMetros, retrasoMinutos, textoDistancia } from './registroEntrega.js';

test('carga por vuelta: bidones de 20 L por formato del cliente y el resto por producto', () => {
  const paradas = [
    { formato_bidon: 'pet', lineas: [{ producto_nombre: 'Bidón 20L Recarga', cantidad_solicitada: 3 }, { producto_nombre: 'Bidón 12L Recarga', cantidad_solicitada: 1 }] },
    { formato_bidon: 'poli', lineas: [{ producto_nombre: 'Bidón 20L Recarga', cantidad_solicitada: 10 }] },
    { formato_bidon: 'torre', lineas: [{ producto_nombre: 'Bidón 20L Nuevo', cantidad_solicitada: 3 }] },
    { lineas: [{ producto_nombre: 'Promo Dispensador USB + 2 Bidones', cantidad_solicitada: 1 }] },
  ];
  assert.equal(cargaPorProducto(paradas), '5 PET · 10 POLI · 3 Torre · 1 × 12L Recarga · 1 × Dispensador USB');
  assert.equal(cargaPorProducto([]), '');
});

test('distancia entre dos puntos', () => {
  assert.equal(distanciaMetros({ latitud: -33, longitud: -71.5 }, { latitud: -33, longitud: -71.5 }), 0);
  const d = distanciaMetros({ latitud: -33.0, longitud: -71.5 }, { latitud: -33.001, longitud: -71.5 });
  assert.ok(d > 105 && d < 117);
  assert.equal(distanciaMetros({ latitud: null, longitud: 1 }, { latitud: 1, longitud: 1 }), null);
  assert.equal(textoDistancia(85), '85 m');
  assert.equal(textoDistancia(1530), '1,5 km');
});

test('datos de registro: hora, comentario recortado y gps opcional', () => {
  const ahora = new Date('2026-12-04T15:00:00Z');
  assert.deepEqual(datosRegistro({ ahora }), { marcado_en: ahora.toISOString() });
  const r = datosRegistro({ comentario: '  dejé en conserjería ', gps: { latitud: -33, longitud: -71, precision_m: 12 }, ahora });
  assert.equal(r.comentario, 'dejé en conserjería');
  assert.equal(r.precision_m, 12);
  assert.equal(datosRegistro({ comentario: 'x'.repeat(400), ahora }).comentario.length, 300);
});

test('retraso entre marcado y recibido', () => {
  assert.equal(retrasoMinutos('2026-12-04T15:00:00Z', '2026-12-04T15:30:00Z'), 30);
  assert.equal(retrasoMinutos(null, '2026-12-04T15:30:00Z'), 0);
});

test('misma dirección del cliente (para "Usar esta ubicación")', async () => {
  const { mismaDireccion } = await import('./reparto.js');
  assert.equal(mismaDireccion(null, 'Av. Borgoño 123'), true);
  assert.equal(mismaDireccion('av borgoño 123', 'Av. Borgoño 123'), true);
  assert.equal(mismaDireccion('Libertad 900, oficina', 'Av. Borgoño 123'), false);
});

test('detalle corto del pedido para Despachos', async () => {
  const { textoDetalle } = await import('./registroEntrega.js');
  assert.equal(textoDetalle([
    { producto_nombre: 'Bidón 20L Recarga', cantidad_solicitada: 1 },
    { producto_nombre: 'Bidón 12L Recarga', cantidad_solicitada: 1 },
    { producto_nombre: 'Dispensador USB', cantidad_solicitada: 1 },
    { producto_nombre: 'Dispensador Básico', cantidad_solicitada: 2 },
  ]), '1x20L 1x12L 1 Usb 2 Disp. Básico');
  assert.equal(textoDetalle([{ producto_nombre: 'Promo Dispensador USB + 2 Bidones', cantidad_solicitada: 1 }, { producto_nombre: 'Bidón 20L Recarga', cantidad_solicitada: 3, cantidad_entregada: 2 }]), '1 Usb 4x20L');
  assert.equal(textoDetalle([{ producto_nombre: 'Bidón 20L Nuevo', cantidad_solicitada: 2 }]), '2x20L nuevo');
});

test('la carga por vuelta del panel usa lineas_resumen del listado', async () => {
  const { cargaPorProducto } = await import('./registroEntrega.js');
  assert.match(cargaPorProducto([{ formato_bidon: 'poli', lineas_resumen: [{ producto_nombre: 'Bidón 20L Recarga', cantidad_solicitada: 3 }] }]), /3 POLI/);
});

test('pedido no entregado: el detalle muestra lo pedido', async () => {
  const { textoDetalle } = await import('./registroEntrega.js');
  assert.equal(textoDetalle([{ producto_nombre: 'Bidón 20L Recarga', cantidad_solicitada: 2, cantidad_entregada: 0 }], false), '2x20L');
});
