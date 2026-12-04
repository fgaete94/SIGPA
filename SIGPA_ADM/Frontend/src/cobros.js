// Agrupa las transferencias por cobrar por cliente, con su total. Clientes con más deuda primero.
export function agruparPorCliente(cobros) {
  const grupos = new Map();
  for (const c of cobros || []) {
    if (!grupos.has(c.cliente_id)) grupos.set(c.cliente_id, { cliente_id: c.cliente_id, nombre: c.cliente_nombre, telefono: c.cliente_telefono, pedidos: [], total: 0 });
    const g = grupos.get(c.cliente_id);
    g.pedidos.push(c);
    g.total += Number(c.total) || 0;
  }
  return [...grupos.values()].sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre));
}

export const filtrarCobros = (grupos, texto) => {
  const t = (texto || '').trim().toLowerCase();
  return t ? grupos.filter(g => g.nombre.toLowerCase().includes(t) || (g.telefono || '').includes(t)) : grupos;
};
