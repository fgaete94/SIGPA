// Registro de cada entrega (comentario, hora del celular y GPS) y la carga de cada vuelta.
// Lo puro va primero (con pruebas en registroEntrega.test.js); lo del navegador, al final.

// Formatos del bidón de 20 L (se elige en la ficha del cliente): PET el normal, Torre y POLI el de constructoras.
export const FORMATOS_BIDON = [['pet', 'PET (normal)'], ['torre', 'Torre'], ['poli', 'POLI (constructoras)']];
const ETIQUETA_FORMATO = { pet: 'PET', torre: 'Torre', poli: 'POLI' };

// Cuántos bidones de 20 L trae una línea: los "20L" y los de las promos ("+ 1 Bidón", "+ 2 Bidones").
export function bidones20(nombre) {
  if (/20\s*l\b/i.test(nombre)) return 1;
  const promo = /\+\s*(\d+)\s*bid[oó]n/i.exec(nombre);
  return promo ? Number(promo[1]) : 0;
}
const corto = nombre => nombre.replace(/^Bid[oó]n\s+/i, '').replace(/^Promo\s+/i, '');

// "15 PET · 10 POLI · 3 Torre · 4 × 12L Recarga": lo que hay que cargar para una vuelta (lo pedido). Los bidones
// de 20 L se cuentan por el formato del cliente (parada.formato_bidon, PET si no tiene); el resto, por producto.
export function cargaPorProducto(paradas) {
  const formatos = new Map();
  const otros = new Map();
  for (const p of paradas || []) {
    const formato = ETIQUETA_FORMATO[p.formato_bidon] || 'PET';
    for (const l of p.lineas ?? p.lineas_resumen ?? []) {
      const n = Number(l.cantidad_solicitada) || 0;
      const nombre = l.producto_nombre || `Producto ${l.producto_id}`;
      const b = bidones20(nombre);
      if (b) formatos.set(formato, (formatos.get(formato) || 0) + b * n);
      // Las promos además llevan el dispensador.
      if (!b || !/20\s*l\b/i.test(nombre)) {
        const otro = b ? nombre.replace(/\s*\+.*$/, '') : nombre;
        otros.set(corto(otro), (otros.get(corto(otro)) || 0) + n);
      }
    }
  }
  const orden = ['PET', 'POLI', 'Torre'];
  const textoFormatos = [...formatos].filter(([, n]) => n > 0).sort((a, b) => orden.indexOf(a[0]) - orden.indexOf(b[0])).map(([f, n]) => `${n} ${f}`);
  const textoOtros = [...otros].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([nombre, n]) => `${n} × ${nombre}`);
  return [...textoFormatos, ...textoOtros].join(' · ');
}

// Distancia en metros entre dos puntos {latitud, longitud} (fórmula del haversine).
export function distanciaMetros(a, b) {
  if (![a?.latitud, a?.longitud, b?.latitud, b?.longitud].every(v => v != null && Number.isFinite(Number(v)))) return null;
  const rad = g => (Number(g) * Math.PI) / 180;
  const dLat = rad(b.latitud - a.latitud);
  const dLon = rad(b.longitud - a.longitud);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitud)) * Math.cos(rad(b.latitud)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.sqrt(h)));
}

export const textoDistancia = m => (m == null ? '' : m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`);

// Desde cuántos metros la marca queda lejos del punto del cliente y conviene revisar sus coordenadas.
export const DISTANCIA_LEJOS_M = 150;

// Lo que se agrega al cuerpo al marcar: hora en que se apretó el botón, comentario y GPS (si hay).
export function datosRegistro({ comentario = '', gps = null, ahora = new Date() } = {}) {
  const texto = comentario.trim().slice(0, 300);
  return {
    marcado_en: ahora.toISOString(),
    ...(texto ? { comentario: texto } : {}),
    ...(gps ? { latitud: gps.latitud, longitud: gps.longitud, precision_m: gps.precision_m } : {}),
  };
}

// Minutos entre que se apretó el botón y llegó al servidor (si llegó tarde por falta de señal).
export function retrasoMinutos(marcado_en, resultado_en) {
  if (!marcado_en || !resultado_en) return 0;
  return Math.max(0, Math.round((new Date(resultado_en) - new Date(marcado_en)) / 60000));
}

const hora = iso => new Date(iso).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
// "Marcado 14:05 · llegó 14:40" (solo se muestra la llegada si fue más de 2 minutos después).
export function textoHoras(p) {
  if (!p.marcado_en && !p.resultado_en) return '';
  if (!p.marcado_en) return `Marcado ${hora(p.resultado_en)}`;
  return retrasoMinutos(p.marcado_en, p.resultado_en) > 2 ? `Marcado ${hora(p.marcado_en)} · llegó ${hora(p.resultado_en)} (sin señal)` : `Marcado ${hora(p.marcado_en)}`;
}

// ---- Navegador ----

// Posición actual del celular, o null si no hay permiso, no hay GPS o tarda más de esperaMs.
export function leerGps(esperaMs = 8000) {
  return new Promise(resolve => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return resolve(null);
    const listo = setTimeout(() => resolve(null), esperaMs + 500);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => { clearTimeout(listo); resolve({ latitud: Number(coords.latitude.toFixed(6)), longitud: Number(coords.longitude.toFixed(6)), precision_m: Math.round(coords.accuracy) }); },
      () => { clearTimeout(listo); resolve(null); },
      { enableHighAccuracy: true, timeout: esperaMs, maximumAge: 60000 },
    );
  });
}

// Achica la foto de la boleta (lado mayor 1280 px y bajando la calidad) hasta ~200 KB. Devuelve base64 JPEG.
export async function comprimirFoto(archivo, maxBytes = 200 * 1024) {
  const url = URL.createObjectURL(archivo);
  try {
    const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error('No se pudo leer la foto.')); i.src = url; });
    let lado = 1280;
    for (let intento = 0; intento < 6; intento++) {
      const escala = Math.min(1, lado / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * escala);
      canvas.height = Math.round(img.height * escala);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      for (const calidad of [0.75, 0.6, 0.45]) {
        const datos = canvas.toDataURL('image/jpeg', calidad).split(',')[1];
        if (datos.length * 0.75 <= maxBytes) return datos;
      }
      lado = Math.round(lado * 0.75);
    }
    throw new Error('La foto es demasiado grande. Prueba de nuevo más cerca de la boleta.');
  } finally { URL.revokeObjectURL(url); }
}

// Detalle corto de lo que pidió (o recibió) el cliente: "2x20L 1x12L 1 Usb 2 Disp. Básico".
// Las promos se separan en su dispensador y sus bidones de 20 L.
// usarEntregado=false (pedido no entregado): muestra lo pedido.
export function textoDetalle(lineas, usarEntregado = true) {
  const cuenta = new Map();
  const sumar = (clave, n) => { if (n > 0) cuenta.set(clave, (cuenta.get(clave) || 0) + n); };
  for (const l of lineas || []) {
    const n = Number((usarEntregado ? l.cantidad_entregada : null) ?? l.cantidad_solicitada) || 0;
    const nombre = l.producto_nombre || `Producto ${l.producto_id}`;
    const litros = /(\d+)\s*l\b/i.exec(nombre);
    if (/^bid[oó]n/i.test(nombre) && litros) { sumar(`${litros[1]}L${/nuevo/i.test(nombre) ? ' nuevo' : ''}`, n); continue; }
    const usb = /usb/i.test(nombre);
    const dispensador = /dispensador/i.test(nombre);
    if (dispensador) sumar(usb ? 'Usb' : 'Disp. Básico', n);
    const promo = /\+\s*(\d+)\s*bid[oó]n/i.exec(nombre);
    if (promo) sumar('20L', n * Number(promo[1]));
    if (!dispensador && !promo) sumar(nombre, n);
  }
  return [...cuenta].map(([clave, n]) => (/^\d+L/.test(clave) ? `${n}x${clave}` : `${n} ${clave}`)).join(' ');
}

// Bidones de 20 L que quedan en la entrega según el formulario del repartidor (empresas: control de vacíos).
export function llenosDelForm(form) {
  return (form || []).reduce((suma, l) => {
    const n = /^\d{1,4}$/.test(String(l.entregada ?? '').trim()) ? Number(l.entregada) : 0;
    return suma + n * bidones20(l.producto || '');
  }, 0);
}
