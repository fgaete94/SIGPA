// Vista del repartidor sin señal: lo que marca se guarda en el celular (cola) y se envía solo cuando vuelve la
// conexión, en el orden en que lo marcó. La última ruta descargada también se guarda, para poder abrir la app
// sin señal. Todo va en localStorage, separado por usuario, y si el almacenamiento no está disponible solo no
// se guarda (la app sigue funcionando como antes).

const clave = (tipo, usuario) => `sigpa.repartidor.${tipo}.${usuario || 'anonimo'}`;

function leer(almacen, k, porDefecto) {
  try { const v = almacen?.getItem(k); return v ? JSON.parse(v) : porDefecto; } catch { return porDefecto; }
}
function escribir(almacen, k, valor) {
  try { if (valor == null) almacen?.removeItem(k); else almacen?.setItem(k, JSON.stringify(valor)); } catch { /* sin almacenamiento */ }
}

// Error por falta de conexión (fetch no llegó al servidor), a diferencia de un rechazo del servidor (4xx/5xx).
export const esSinConexion = e => !e?.status && /No se pudo conectar/.test(String(e?.message));

// Cola: [{ id, cuerpo, anterior, marcado_en }]. "anterior" es la parada tal como venía del servidor antes de
// la primera marca sin enviar, para poder volver a ella.
export const leerCola = (usuario, almacen = globalThis.localStorage) => leer(almacen, clave('cola', usuario), []);
export const guardarCola = (usuario, cola, almacen = globalThis.localStorage) => escribir(almacen, clave('cola', usuario), cola.length ? cola : null);

// Agrega una marca. Si la parada ya tenía una marca sin enviar, la reemplaza (vale la última); si la nueva es
// "Corregir" sobre una marca que nunca llegó al servidor, simplemente se descarta la marca.
export function encolar(cola, parada, cuerpo, ahora = new Date()) {
  const previa = cola.find(x => x.id === parada.id);
  const resto = cola.filter(x => x.id !== parada.id);
  if (previa && cuerpo.resultado === null) return resto;
  return [...resto, { id: parada.id, cuerpo, anterior: previa ? previa.anterior : parada, marcado_en: ahora.toISOString() }];
}

export const quitarDeCola = (cola, id) => cola.filter(x => x.id !== id);

// Muestra sobre la ruta del servidor lo que está en la cola, marcado como pendiente de enviar.
export function aplicarCola(datos, cola, marcarParada) {
  if (!datos || !cola.length) return datos;
  const porId = new Map(cola.map(x => [x.id, x]));
  return { ...datos, paradas: datos.paradas.map(p => (porId.has(p.id) ? { ...marcarParada(p, porId.get(p.id).cuerpo, new Date(porId.get(p.id).marcado_en)), pendiente: true } : p)) };
}

// Última ruta descargada, con la hora en que se descargó.
export const leerRutaGuardada = (usuario, almacen = globalThis.localStorage) => leer(almacen, clave('ruta', usuario), null);
export const guardarRuta = (usuario, datos, almacen = globalThis.localStorage) => escribir(almacen, clave('ruta', usuario), datos ? { datos, guardada_en: new Date().toISOString() } : null);
