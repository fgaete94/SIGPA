// Condiciones de las empresas: precio propio por producto y bidones de 20 L prestados.

export const esEmpresa = nombreTipo => /^empresa/i.test(nombreTipo || '');

// Formulario de precios: una fila por producto del catálogo, con el precio pactado si lo tiene ('' = normal).
export function formPrecios(productos, precios) {
  const pactado = new Map((precios || []).map(p => [p.producto_id, p.precio]));
  return (productos || []).map(p => ({
    productoId: p.id,
    nombre: p.nombre,
    normal: Number(p.precio_unitario),
    precio: pactado.has(p.id) ? String(pactado.get(p.id)) : '',
  }));
}

// Lo que se envía a PUT /empresas/{id}/precios. Vacío = precio normal; algo inválido devuelve error.
export function cuerpoPrecios(form) {
  const precios = [];
  for (const f of form) {
    const texto = String(f.precio).trim().replace(/[$.\s]/g, '');
    if (!texto) continue;
    if (!/^\d{1,7}$/.test(texto)) return { error: `Revisa el precio de ${f.nombre}: solo números, sin decimales.` };
    precios.push({ producto_id: f.productoId, precio: Number(texto) });
  }
  return { precios };
}

export function textoSaldo(saldo) {
  if (saldo > 0) return `Tiene ${saldo} ${saldo === 1 ? 'bidón nuestro' : 'bidones nuestros'}`;
  if (saldo < 0) return `Nos entregó ${-saldo} ${saldo === -1 ? 'vacío' : 'vacíos'} de más`;
  return 'Sin bidones prestados';
}
