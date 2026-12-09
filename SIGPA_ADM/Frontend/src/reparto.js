// Historia #85: la ruta en curso son los pedidos confirmados o en despacho que tienen orden_entrega
// (el backend no guarda una tabla de rutas: el orden y el viaje viven en cada pedido).
// Para seguir el avance, los pedidos resueltos hoy (entregados o no) siguen en la ruta, en su lugar y marcados.
import { resuelta } from './estados.js';
import { aFecha, diaChile, horaCorta, hoyChile } from './fechas.js';
import { agruparPorViaje, ordenViaje } from './viajes.js';

const EN_CURSO = ['confirmado', 'en_despacho'];

// Como usa_direccion_del_cliente del backend: sin dirección propia, o la misma que la del cliente.
const normalizar = d => String(d || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const mismaDireccion = (despacho, delCliente) => !despacho || normalizar(despacho) === normalizar(delCliente);

export function rutaEnCurso(pedidos, clientes = [], hoy = hoyChile()) {
  const direccionCliente = new Map(clientes.map(c => [c.id, c.direccion]));
  const formatoCliente = new Map(clientes.map(c => [c.id, c.formato_bidon]));
  const activos = pedidos.filter(p => EN_CURSO.includes(p.estado) && p.orden_entrega != null);
  // Sin id de ruta, lo resuelto hoy es lo que se considera de esta ruta. Si ya se planificó otra el mismo día, su parada con ese número manda.
  const lugar = p => `${p.viaje ?? ''}|${p.orden_entrega}`;
  const ocupados = new Set(activos.map(lugar));
  const momento = p => p.resultado_en ?? p.actualizado_en;
  const resueltosHoy = pedidos.filter(p => resuelta(p) && p.orden_entrega != null && momento(p) && diaChile(momento(p)) === hoy && !ocupados.has(lugar(p)));
  const paradas = [...activos, ...resueltosHoy]
    // Igual que el backend al planificar: la dirección del pedido y, si no tiene, la del cliente.
    .map(p => ({ ...p, direccion: p.direccion_despacho || direccionCliente.get(p.cliente_id) || null, usaDireccionCliente: mismaDireccion(p.direccion_despacho, direccionCliente.get(p.cliente_id)), formato_bidon: formatoCliente.get(p.cliente_id) || 'pet' }))
    .sort((a, b) => ordenViaje(a, b) || a.id - b.id);
  // Cada planificación numera desde 1 en cada viaje: un número repetido dentro de un viaje indica pedidos de más de una ruta.
  const repetidos = agruparPorViaje(paradas.filter(p => !resuelta(p))).flatMap(({ viaje, paradas: delViaje }) => {
    const numeros = delViaje.map(p => p.orden_entrega);
    const r = [...new Set(numeros.filter((n, i) => numeros.indexOf(n) !== i))];
    return r.length ? [{ viaje, numeros: r }] : [];
  });
  const sinUbicacion = pedidos.filter(p => p.estado === 'confirmado' && p.orden_entrega == null && p.motivo_revision_direccion).length;
  return { paradas, repetidos, sinUbicacion };
}

// Lo que se puede eliminar desde la ruta en curso: lo entregado y lo que va en el camión no (igual que el backend).
export const eliminableEnRuta = p => p.estado === 'confirmado' || p.estado === 'no_entregado';

// Clientes que aparecen más de una vez entre lo que falta entregar: suele ser un pedido reagendado
// más otro creado de nuevo para lo mismo. Devuelve [{ cliente_id, nombre, ids }] con los ids de menor a mayor.
export function clientesRepetidos(paradas) {
  const porCliente = new Map();
  for (const p of paradas) {
    if (resuelta(p) || p.cliente_id == null) continue;
    const g = porCliente.get(p.cliente_id) ?? { cliente_id: p.cliente_id, nombre: p.cliente_nombre || `Cliente ${p.cliente_id}`, ids: [] };
    g.ids.push(p.id); porCliente.set(p.cliente_id, g);
  }
  return [...porCliente.values()].filter(g => g.ids.length > 1).map(g => ({ ...g, ids: g.ids.sort((a, b) => a - b) }));
}

// Otros pedidos abiertos del mismo cliente (pendientes, confirmados o en despacho): antes de reagendar
// un no entregado conviene saberlo, porque reagendarlo lo deja dos veces en la ruta.
export function otrosAbiertosDelCliente(pedido, pedidos) {
  return pedidos.filter(x => x.id !== pedido.id && x.cliente_id === pedido.cliente_id && ['pendiente', 'confirmado', 'en_despacho'].includes(x.estado));
}

// Avance de la ruta: cuántas paradas van en cada estado y los montos entregado y por entregar.
export function resumenEntregas(paradas) {
  const suma = lista => lista.reduce((t, p) => t + (Number(p.total) || 0), 0);
  const entregadas = paradas.filter(p => p.estado === 'entregado');
  const porEntregar = paradas.filter(p => !resuelta(p));
  return { total: paradas.length, entregadas: entregadas.length, noEntregadas: paradas.length - entregadas.length - porEntregar.length, porEntregar: porEntregar.length, montoEntregado: suma(entregadas), montoPorEntregar: suma(porEntregar) };
}

const METODO_PAGO = { efectivo: 'Efectivo', transferencia: 'Transferencia' };
const dinero = n => new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }).format(n);

// "✓ Entregado · Efectivo · 14:32", "✓ Entrega ajustada · $5.000 · Efectivo · 14:32" o "✗ No entregado · 15:10". null si la parada sigue pendiente.
export function textoResultado(p) {
  if (!resuelta(p)) return null;
  const momento = p.resultado_en ?? p.actualizado_en;
  const hora = momento && horaCorta(aFecha(momento));
  return (p.estado === 'entregado' ? [p.entrega_ajustada ? `✓ Entrega ajustada · ${dinero(p.total)}` : '✓ Entregado', METODO_PAGO[p.medio_pago], hora] : ['✗ No entregado', hora]).filter(Boolean).join(' · ');
}

const tieneCoordenadas = p => p.latitud != null && p.longitud != null;

// Indicaciones en Google Maps desde la ubicación actual del repartidor hasta la parada.
export function enlaceComoLlegar(parada) {
  const destino = tieneCoordenadas(parada) ? `${parada.latitud},${parada.longitud}` : parada.direccion ? `${parada.direccion}, Chile` : null;
  return destino && `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destino)}`;
}

// "Cómo llegar" abre Google Maps y el repartidor sale del panel. Se recuerda a qué parada fue para
// mostrársela destacada al volver. sessionStorage: dura mientras la pestaña siga abierta.
const CLAVE_EN_CAMINO = 'sigpa.repartidor.enCamino';

export function leerEnCamino(almacen = globalThis.sessionStorage) {
  try { const id = Number(almacen?.getItem(CLAVE_EN_CAMINO)); return id > 0 ? id : null; } catch { return null; }
}

export function guardarEnCamino(id, almacen = globalThis.sessionStorage) {
  try { id ? almacen?.setItem(CLAVE_EN_CAMINO, String(id)) : almacen?.removeItem(CLAVE_EN_CAMINO); } catch { /* sin almacenamiento: solo no se recuerda */ }
}

// La parada a la que fue, mientras siga en la ruta y sin marcar. Ya marcada (o fuera de la ruta), null.
export function paradaEnCamino(paradas, id) {
  const p = id ? paradas.find(x => x.id === id) : null;
  return p && !resuelta(p) ? p : null;
}

// Estado de una ruta (viaje) en la vista del repartidor, para su encabezado: terminada, en curso (tiene
// la siguiente parada) o por hacer.
export function estadoRuta(paradas, siguiente) {
  const listas = paradas.filter(resuelta).length;
  const total = paradas.length;
  if (total && listas === total) return { listas, total, clase: 'terminada', texto: 'Terminada' };
  if (siguiente && paradas.some(p => p.id === siguiente.id)) return { listas, total, clase: 'en-curso', texto: 'En curso' };
  return { listas, total, clase: 'por-hacer', texto: 'Por hacer' };
}

// Respuesta inmediata en la vista del repartidor: la parada se muestra marcada al tocar el botón y se
// guarda por detrás. Si el guardado falla, se vuelve a la parada como estaba.
// cuerpo: lo que se envía a POST /repartidor/paradas/{id}/resultado ({ resultado, medio_pago, lineas }).
export function paradaMarcada(parada, cuerpo, ahora = new Date()) {
  if (cuerpo.resultado === 'entregado') {
    return { ...parada, estado: 'entregado', medio_pago: cuerpo.medio_pago ?? null, resultado_en: ahora.toISOString(), ...(cuerpo.vacios_devueltos != null ? { bidones_vacios: cuerpo.vacios_devueltos } : {}), ...(cuerpo.comentario ? { comentario_entrega: cuerpo.comentario } : {}) };
  }
  if (cuerpo.resultado === 'no_entregado') {
    return { ...parada, estado: 'no_entregado', medio_pago: null, resultado_en: ahora.toISOString(), ...(cuerpo.comentario ? { comentario_entrega: cuerpo.comentario } : {}) };
  }
  // Corregir: vuelve a estar por entregar, como lo deja el backend.
  return { ...parada, estado: 'en_despacho', medio_pago: null, resultado_en: null, entrega_ajustada: false };
}

// Reemplaza una parada de la ruta (por id) sin tocar las demás.
export const reemplazarParada = (datos, parada) => (datos ? { ...datos, paradas: datos.paradas.map(p => (p.id === parada.id ? parada : p)) } : datos);

// Ruta en curso: ver las paradas en el orden en que se resolvieron. Dentro de cada viaje van primero las
// resueltas, por hora del resultado; después las pendientes, en el orden en que estaban.
export function ordenarPorEntrega(paradas) {
  const momento = p => (p.resultado_en ? aFecha(p.resultado_en).getTime() : Infinity);
  const viajes = [...new Set(paradas.map(p => p.viaje ?? null))];
  return viajes.flatMap(v => {
    const del = paradas.filter(p => (p.viaje ?? null) === v);
    const listas = del.filter(resuelta).sort((a, b) => momento(a) - momento(b));
    return [...listas, ...del.filter(p => !resuelta(p))];
  });
}
