import React, { useEffect, useMemo, useState } from 'react';
import { useCerrarAlSalir } from './cerrarAlSalir';
import { api, apiBlob } from './api';
import { confirmar } from './confirmar';
import { DISTANCIA_LEJOS_M, cargaPorProducto, distanciaMetros, textoDistancia, textoHoras } from './registroEntrega';
import { hoyChile } from './fechas.js';
import { ETIQUETA_ESTADO, despachables, enDespacho, resuelta } from './estados';
import HojaDeRuta from './HojaDeRuta';
import MapaRuta, { NumeroParada } from './MapaRuta';
import { opcionesDescarga } from './hojaRuta';
import { clientesRepetidos, eliminableEnRuta, enlaceComoLlegar, ordenarPorEntrega, rutaEnCurso, textoResultado } from './reparto';
import { useArrastre } from './Arrastre';
import { moverA } from './route';
import { agruparPorViaje, contarViajes, reemplazarViaje, tituloGrupo, vueltasCambiadas } from './viajes';
import { claveRuta, repartidorDeRuta } from './asignacionRutas';
import { siguienteParada } from './capasMapa';
import { resumenCombustible, textoCarga } from './combustible';

const RECARGA_RUTA_MS = 15000;

// Historia #85: la ruta guardada en la base, para coordinar al repartidor (asignarla o descargar su hoja de ruta).
// Agrupada por viaje: cada viaje es una carga del camión y numera sus paradas desde 1. viajes: el peso y
// dónde termina cada viaje (GET /rutas/actual); sin esos datos el encabezado muestra solo el número.
export default function RutaEnCurso({ pedidos, clientes, productos, viajes = [], activa = true, onActualizar, onEntregar }) {
  const { paradas: guardadas, repetidos, sinUbicacion } = useMemo(() => rutaEnCurso(pedidos, clientes), [pedidos, clientes]);
  // Reordenar arrastrando cambia esta vista; "Guardar orden" lo deja en el servidor y el repartidor lo ve al recargar.
  const [paradas, setParadas] = useState(guardadas);
  // Copia de las paradas al abrir la hoja de ruta: una recarga de datos no la cambia mientras está abierta.
  const [hoja, setHoja] = useState(null);
  // El mapa se abre a pedido: la pestaña Rutas se monta oculta y no debe descargar el mapa sin que se use.
  const [verMapa, setVerMapa] = useState(false);
  const [foco, setFoco] = useState(null);
  function verParada(id) { setVerMapa(true); setFoco(f => ({ id, n: (f?.n ?? 0) + 1 })); }
  useEffect(() => setParadas(guardadas), [guardadas]);
  const manual = paradas.some((p, i) => p.id !== guardadas[i]?.id);
  // Lo entregado sigue en la lista para ver el avance, pero no va en la hoja de ruta.
  const porEntregar = paradas.filter(p => !resuelta(p));
  const entregadas = paradas.filter(p => p.estado === 'entregado').length;
  const noEntregadas = paradas.filter(p => p.estado === 'no_entregado').length;
  // "Ordenar por hora de entrega" es por ruta y solo cambia cómo se ve: sigue actualizándose y esa ruta no
  // se arrastra mientras tanto. Guarda las claves de las rutas ordenadas así.
  const [porEntrega, setPorEntrega] = useState(() => new Set());
  const alternarEntrega = clave => setPorEntrega(s => { const n = new Set(s); if (n.has(clave)) n.delete(clave); else n.add(clave); return n; });
  const grupos = agruparPorViaje(paradas, viajes).map(g => (porEntrega.has(g.viaje ?? 'sin-viaje') ? { ...g, paradas: ordenarPorEntrega(g.paradas) } : g));
  const siguiente = siguienteParada(grupos);
  // Seleccionar paradas para eliminarlas (por ejemplo, un pedido duplicado). Solo confirmados o no entregados:
  // lo entregado y lo que ya salió en el camión no se borra. Lo marcado que ya no está o cambió de estado no cuenta.
  const [seleccion, setSeleccion] = useState(() => new Set());
  const [eliminando, setEliminando] = useState(false);
  const [avisoEliminar, setAvisoEliminar] = useState(null);
  const seleccionadas = paradas.filter(p => seleccion.has(p.id) && eliminableEnRuta(p));
  const alternarSeleccion = id => setSeleccion(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // El mismo cliente más de una vez en lo que falta entregar: casi siempre un reagendado más uno creado de nuevo.
  const repetidosCliente = useMemo(() => clientesRepetidos(paradas), [paradas]);
  const idsRepetidos = new Set(repetidosCliente.flatMap(g => g.ids));
  // Marca el más nuevo de cada cliente repetido (el más antiguo guarda el intento fallido); se confirma antes de borrar.
  function marcarRepetidos() {
    const ids = repetidosCliente.flatMap(g => g.ids.slice(1)).filter(id => eliminableEnRuta(paradas.find(p => p.id === id)));
    setSeleccion(new Set(ids)); setAvisoEliminar(null);
  }
  async function eliminarSeleccion() {
    const lista = seleccionadas;
    if (!lista.length) return;
    const texto = lista.length === 1 ? `el pedido #${lista[0].id} de ${lista[0].cliente_nombre || 'el cliente'}` : `los ${lista.length} pedidos seleccionados (${lista.map(p => `#${p.id}`).join(', ')})`;
    if (!(await confirmar(`¿Eliminar ${texto}? Sale de la ruta y se borra junto con sus productos. No se puede deshacer (queda registrado en la auditoría).`, { titulo: 'Eliminar pedidos', aceptar: 'Sí, eliminar', peligro: true }))) return;
    setEliminando(true); setAvisoEliminar(null);
    try {
      const r = await api('/pedidos/eliminar', { method: 'POST', body: JSON.stringify({ ids: lista.map(p => p.id) }) });
      setAvisoEliminar({ ok: true, texto: r.eliminados === 1 ? `Pedido #${lista[0].id} eliminado.` : `${r.eliminados} pedidos eliminados.` });
      setSeleccion(new Set()); onActualizar();
    } catch (e) { setAvisoEliminar({ ok: false, texto: `No se pudo eliminar: ${e.message}` }); }
    finally { setEliminando(false); }
  }
  // Pedidos que se pueden agregar a una vuelta en curso: pendientes, o confirmados que quedaron fuera de la ruta.
  const candidatos = useMemo(() => pedidos.filter(p => p.estado === 'pendiente' || (p.estado === 'confirmado' && p.orden_entrega == null)).sort((a, b) => (a.cliente_nombre || '').localeCompare(b.cliente_nombre || '', 'es')), [pedidos]);
  // Mientras se ve esta pantalla, se recarga sola para mostrar lo que marca el repartidor, y de inmediato al volver a la pestaña.
  // Se pausa con la hoja abierta o el orden cambiado a mano, que una recarga perdería.
  useEffect(() => {
    if (!activa || hoja || manual) return undefined;
    const recargar = () => { if (!document.hidden) onActualizar(); };
    const timer = setInterval(recargar, RECARGA_RUTA_MS);
    document.addEventListener('visibilitychange', recargar);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', recargar); };
  }, [activa, hoja, manual, onActualizar]);
  // Guarda el orden de cada vuelta que cambió (POST /rutas/reordenar-paradas), con los números de parada que ya tenía.
  const [guardandoOrden, setGuardandoOrden] = useState(false);
  const [errorOrden, setErrorOrden] = useState('');
  async function guardarOrden() {
    setGuardandoOrden(true); setErrorOrden('');
    try {
      for (const v of vueltasCambiadas(paradas, guardadas)) await api('/rutas/reordenar-paradas', { method: 'POST', body: JSON.stringify(v) });
      onActualizar();
    } catch (e) { setErrorOrden(`No se pudo guardar el orden: ${e.message}`); }
    finally { setGuardandoOrden(false); }
  }
  const moverEnViaje = viaje => (desde, hasta) => setParadas(ps => reemplazarViaje(ps, viaje, moverA(ps.filter(p => (p.viaje ?? null) === viaje), desde, hasta)));

  // #70: cuando el camión sale con una ruta, sus confirmados pasan a "en despacho" (uno por uno en el backend).
  // Si se marcó por error, se puede volver a confirmado. despachando: "ruta:estado" de lo que se está marcando.
  const [despachando, setDespachando] = useState(null);
  const [resultado, setResultado] = useState(null);
  async function cambiarRuta(grupo, destino) {
    const sale = destino === 'en_despacho';
    const porDespachar = sale ? despachables(grupo.paradas) : enDespacho(grupo.paradas);
    const nombre = grupo.viaje != null ? `la Ruta ${grupo.viaje}` : 'la ruta';
    const cuales = porDespachar.length === 1 ? 'el pedido' : `los ${porDespachar.length} pedidos`;
    if (!(await confirmar(sale ? `¿Marcar ${cuales} de ${nombre} como "en despacho"?` : `¿Volver ${cuales} de ${nombre} a "confirmado"? Úsalo solo si el camión todavía no salió.`, sale ? { titulo: 'Salió a reparto', aceptar: 'Sí, salió' } : { titulo: 'Deshacer confirmación', aceptar: 'Sí, deshacer', peligro: true }))) return;
    setDespachando(`${grupo.viaje ?? 'sin-viaje'}:${destino}`); setResultado(null);
    const fallidos = [];
    for (const id of porDespachar) {
      try { await api(`/pedidos/${id}/estado`, { method: 'POST', body: JSON.stringify({ estado: destino }) }); }
      catch (e) { fallidos.push(`#${id}: ${e.message}`); }
    }
    setDespachando(null);
    setResultado({ listos: porDespachar.length - fallidos.length, fallidos, nombre, sale });
    onActualizar();
  }

  // Cambiar el orden de las vueltas (por ejemplo, que la del centro salga primero): se guarda en el servidor.
  const numeros = grupos.filter(g => g.viaje != null).map(g => g.viaje);
  const [moviendo, setMoviendo] = useState(false);
  async function moverVuelta(viaje, paso) {
    const i = numeros.indexOf(viaje);
    const orden = [...numeros];
    [orden[i], orden[i + paso]] = [orden[i + paso], orden[i]];
    setMoviendo(true); setResultado(null);
    try { await api('/rutas/reordenar-viajes', { method: 'POST', body: JSON.stringify({ orden }) }); onActualizar(); }
    catch (e) { setResultado({ listos: 0, fallidos: [e.message], nombre: 'las rutas', sale: false }); }
    finally { setMoviendo(false); }
  }

  return <section className="print-route curso-vista">
    <div className="title">
      <div><h2>Ruta en curso</h2><p className="muted">{paradas.length === 1 ? '1 parada' : `${paradas.length} paradas`}{contarViajes(grupos) > 1 && ` en ${contarViajes(grupos)} rutas`}{entregadas + noEntregadas > 0 && <strong aria-live="polite"> · {entregadas} {entregadas === 1 ? 'entregada' : 'entregadas'}{noEntregadas > 0 && `, ${noEntregadas} no ${noEntregadas === 1 ? 'entregada' : 'entregadas'}`}</strong>} · en el orden guardado al planificar</p></div>
    </div>
    {paradas.length > 0 && <div className="barra-ruta no-print">
      <AsignarRepartidor grupos={grupos} onAsignada={onActualizar}/>
      <div className="acciones">
        <button aria-expanded={verMapa} onClick={() => setVerMapa(v => !v)}>{verMapa ? 'Ocultar mapa' : 'Ver mapa'}</button>
        {porEntregar.length > 0 && <DescargarPdf opciones={opcionesDescarga(agruparPorViaje(porEntregar, viajes))} onElegir={o => setHoja({ paradas: o.paradas, viajes, ruta: o.ruta })}/>}
      </div>
    </div>}
    {paradas.length > 0 && <CombustibleDeHoy revision={pedidos}/>}
    {paradas.length > 0 && <GastosDeHoy revision={pedidos}/>}
    {resultado && <div role="status" className={`${resultado.fallidos.length ? 'error' : 'ok'} no-print`}>
      {resultado.listos > 0 && <p>{resultado.listos === 1 ? `1 pedido de ${resultado.nombre} quedó` : `${resultado.listos} pedidos de ${resultado.nombre} quedaron`} {resultado.sale ? 'en despacho' : resultado.listos === 1 ? 'confirmado' : 'confirmados'}.</p>}
      {resultado.fallidos.length > 0 && <><p>No se pudieron cambiar:</p><ul>{resultado.fallidos.map(f => <li key={f}>{f}</li>)}</ul></>}
    </div>}
    {repetidosCliente.length > 0 && <div className="notice no-print" role="status"><p>Hay clientes con más de un pedido en la ruta: {repetidosCliente.map(g => `${g.nombre} (${g.ids.map(id => `#${id}`).join(' y ')})`).join('; ')}. Si es el mismo pedido repetido, elimina uno.</p>
      <p className="acciones"><button onClick={marcarRepetidos}>Marcar los más nuevos para eliminar</button></p></div>}
    {seleccionadas.length > 0 && <div className="barra-seleccion no-print" role="status"><span><b>{seleccionadas.length}</b> {seleccionadas.length === 1 ? 'pedido seleccionado' : 'pedidos seleccionados'}</span><button className="peligro" disabled={eliminando} onClick={eliminarSeleccion}>{eliminando ? 'Eliminando…' : 'Eliminar'}</button><button disabled={eliminando} onClick={() => setSeleccion(new Set())}>Quitar selección</button></div>}
    {avisoEliminar && <p role={avisoEliminar.ok ? 'status' : 'alert'} className={`${avisoEliminar.ok ? 'ok' : 'error'} no-print`}>{avisoEliminar.texto}</p>}
    {repetidos.length > 0 && <p className="notice">Hay pedidos de más de una planificación con el mismo número de parada ({repetidos.map(r => (r.viaje != null ? `ruta ${r.viaje}: ${r.numeros.join(', ')}` : r.numeros.join(', '))).join('; ')}). Revisa el orden antes de entregarla al repartidor o vuelve a planificar esos pedidos.</p>}
    {manual && <div className="notice aviso-orden no-print" role="status"><p>Cambiaste el orden de las paradas. Guárdalo para que el repartidor lo vea al actualizar su ruta.</p>
      <p className="acciones"><button className="primary" disabled={guardandoOrden} onClick={guardarOrden}>{guardandoOrden ? 'Guardando…' : 'Guardar orden'}</button><button disabled={guardandoOrden} onClick={() => setParadas(guardadas)}>Descartar cambios</button></p></div>}
    {errorOrden && <p role="alert" className="error no-print">{errorOrden}</p>}
    {verMapa && paradas.length > 0 && <MapaRuta grupos={grupos} foco={foco} avance/>}
    {paradas.length > 0 && !porEntregar.length && <p role="status" className="ok">Ruta terminada: el repartidor marcó todas las paradas.</p>}
    {grupos.map(v => <ViajeEnCurso key={v.viaje ?? 'sin-viaje'} viaje={v} titulo={tituloGrupo(v, grupos)} onMover={porEntrega.has(v.viaje ?? 'sin-viaje') ? () => {} : moverEnViaje(v.viaje)} porEntrega={porEntrega.has(v.viaje ?? 'sin-viaje')} onPorEntrega={() => alternarEntrega(v.viaje ?? 'sin-viaje')} onEntregar={onEntregar} onVer={verParada} siguienteId={siguiente?.id} despachando={despachando} onCambiarRuta={destino => cambiarRuta(v, destino)} onActualizar={onActualizar} candidatos={candidatos} seleccion={seleccion} onSeleccionar={alternarSeleccion} repetidosIds={idsRepetidos}
      orden={numeros.length > 1 && v.viaje != null ? { primera: numeros[0] === v.viaje, ultima: numeros.at(-1) === v.viaje, moviendo, onSubir: () => moverVuelta(v.viaje, -1), onBajar: () => moverVuelta(v.viaje, 1) } : null}/>)}
    {!paradas.length && <p>No hay una ruta en curso. Selecciona pedidos en "Preparar ruta" y planifícala.</p>}
    {hoja && <HojaDeRuta paradas={hoja.paradas} viajes={hoja.viajes} ruta={hoja.ruta} clientes={clientes} productos={productos} onClose={() => setHoja(null)}/>}
    {sinUbicacion > 0 && <p className="notice no-print">{sinUbicacion === 1 ? '1 pedido confirmado quedó' : `${sinUbicacion} pedidos confirmados quedaron`} fuera de la ruta por dirección por revisar. Corrige su ubicación en "Preparar ruta" y vuelve a planificar.</p>}
  </section>;
}

// Lo que informó cada repartidor sobre el combustible de hoy. Se recarga junto con los pedidos (revision).
function CombustibleDeHoy({ revision }) {
  const [filas, setFilas] = useState([]);
  const [error, setError] = useState('');
  async function verBoleta(id) {
    const ventana = window.open('', '_blank');
    try { const blob = await apiBlob(`/rutas/combustible/${id}/foto`); ventana.location = URL.createObjectURL(blob); }
    catch (e) { ventana?.close(); setError(`No se pudo abrir la boleta: ${e.message}`); }
  }
  useEffect(() => { api('/rutas/combustible').then(setFilas).catch(() => setFilas([])); }, [revision]);
  if (!filas.length) return null;
  return <div className="combustible-admin no-print">{error && <p role="alert" className="error">{error}</p>}{filas.map(f => {
    const { cargas, total, noCargo } = resumenCombustible(f.registros);
    return <p key={f.repartidor}><strong>Combustible · {f.repartidor}:</strong> {noCargo ? 'no cargó hoy' : cargas.map((c, i) => <React.Fragment key={c.id}>{i > 0 && ' | '}{textoCarga(c)}{c.tiene_foto && <> · <button className="enlace" onClick={() => verBoleta(c.id)}>Ver boleta</button></>}</React.Fragment>)}{cargas.length > 1 && ` (total ${new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' }).format(total)})`}</p>;
  })}</div>;
}

// Lo que dejó el repartidor al marcar: comentario, hora (y si llegó tarde por falta de señal) y dónde estaba.
// Si marcó lejos del punto guardado, se ofrece usar esa ubicación como la del cliente.
function RegistroParada({ parada: p, onActualizar }) {
  const [paso, setPaso] = useState(null);
  const gps = p.entrega_latitud != null ? { latitud: p.entrega_latitud, longitud: p.entrega_longitud } : null;
  const distancia = gps ? distanciaMetros(gps, p) : null;
  const lejos = gps && (distancia == null || distancia > DISTANCIA_LEJOS_M);
  async function usar() {
    setPaso('guardando');
    try { await api(`/clientes/${p.cliente_id}`, { method: 'PATCH', body: JSON.stringify(gps) }); setPaso('listo'); onActualizar?.(); }
    catch (e) { setPaso(`error:${e.message}`); }
  }
  const horas = textoHoras(p);
  if (!horas && !p.comentario_entrega && !gps) return null;
  return <small className="registro-parada">
    {horas}
    {gps && <> · {distancia == null ? 'GPS registrado (el cliente no tiene punto)' : `a ${textoDistancia(distancia)} del punto del cliente`}{p.entrega_precision_m != null && ` (±${p.entrega_precision_m} m)`}</>}
    {p.comentario_entrega && <> · <em>“{p.comentario_entrega}”</em></>}
    {lejos && p.cliente_id && p.usaDireccionCliente && <span className="no-print"> · {paso === null ? <button className="enlace" onClick={() => setPaso('confirmar')}>Usar esta ubicación para el cliente</button>
      : paso === 'confirmar' ? <>¿Reemplazar las coordenadas del cliente? <button className="enlace" onClick={usar}>Sí</button> <button className="enlace" onClick={() => setPaso(null)}>No</button></>
      : paso === 'guardando' ? 'Guardando…' : paso === 'listo' ? 'Ubicación del cliente actualizada.' : paso.slice(6)}</span>}
  </small>;
}

// Gastos y comentarios de cierre que dejaron los repartidores hoy. La boleta se abre en otra pestaña.
function GastosDeHoy({ revision }) {
  const [gastos, setGastos] = useState([]);
  const [cierres, setCierres] = useState([]);
  const [error, setError] = useState('');
  useEffect(() => {
    const hoy = hoyChile();
    api(`/rutas/gastos?desde=${hoy}&hasta=${hoy}`).then(setGastos).catch(() => setGastos([]));
    api(`/rutas/cierres?desde=${hoy}&hasta=${hoy}`).then(setCierres).catch(() => setCierres([]));
  }, [revision]);
  async function verBoleta(id) {
    const ventana = window.open('', '_blank');
    try { const blob = await apiBlob(`/rutas/gastos/${id}/foto`); ventana.location = URL.createObjectURL(blob); }
    catch (e) { ventana?.close(); setError(`No se pudo abrir la boleta: ${e.message}`); }
  }
  if (!gastos.length && !cierres.length) return null;
  const peso = n => new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }).format(n);
  return <div className="combustible-admin no-print">
    {error && <p role="alert" className="error">{error}</p>}
    {gastos.map(g => <p key={`g${g.id}`}><strong>Gasto · {g.repartidor}:</strong> {peso(g.monto)} · {g.motivo}{g.tiene_foto && <> · <button className="enlace" onClick={() => verBoleta(g.id)}>Ver boleta</button></>}</p>)}
    {cierres.map(c => <p key={`c${c.id}`}><strong>Cierre · {c.repartidor}:</strong> “{c.comentario}”</p>)}
  </div>;
}

// Descargar la hoja de ruta: con una sola ruta va directo; con varias pregunta cuál.
function DescargarPdf({ opciones, onElegir }) {
  const [abierto, setAbierto] = useState(false);
  const caja = useCerrarAlSalir(abierto, () => setAbierto(false));
  if (opciones.length === 1) return <button onClick={() => onElegir(opciones[0])}>Descargar PDF</button>;
  return <div className="menu-pdf" ref={caja}>
    <button aria-haspopup="menu" aria-expanded={abierto} onClick={() => setAbierto(a => !a)}>Descargar PDF <span aria-hidden="true">▾</span></button>
    {abierto && <div className="menu-pdf-lista" role="menu">{opciones.map(o => <button key={o.texto} role="menuitem" onClick={() => { setAbierto(false); onElegir(o); }}>{o.texto}</button>)}</div>}
  </div>;
}

// Asignar cada ruta a un repartidor: desde ahí la ve en su celular y solo la suya. Con dos camiones,
// cada ruta puede ir a una persona distinta.
function AsignarRepartidor({ grupos, onAsignada }) {
  const [repartidores, setRepartidores] = useState(null);
  const [guardando, setGuardando] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api('/repartidores').then(setRepartidores).catch(() => setRepartidores([])); }, []);
  if (!repartidores?.length) return null;
  const varias = grupos.length > 1;
  // Elegir un repartidor asigna de inmediato lo que falta por entregar de esa ruta.
  async function asignar(grupo, valor) {
    const porEntregar = grupo.paradas.filter(p => !resuelta(p));
    setGuardando(claveRuta(grupo.viaje)); setError('');
    try { await api('/rutas/asignar', { method: 'POST', body: JSON.stringify({ repartidor_id: valor ? Number(valor) : null, pedido_ids: porEntregar.map(p => p.id) }) }); onAsignada(); }
    catch (e) { setError(e.message); }
    finally { setGuardando(null); }
  }
  return <div className="asignar-repartidor no-print">
    {grupos.map(g => {
      const clave = claveRuta(g.viaje);
      const pendientes = g.paradas.some(p => !resuelta(p));
      return <label key={clave}>{varias ? (g.viaje != null ? `Ruta ${g.viaje}` : 'Sin ruta') : 'Repartidor'}<select value={repartidorDeRuta(g.paradas, resuelta)} disabled={guardando !== null || !pendientes} onChange={e => asignar(g, e.target.value)}><option value="">Sin asignar</option>{repartidores.map(r => <option key={r.id} value={r.id}>{r.nombre}</option>)}</select></label>;
    })}
    {error && <p role="alert" className="error">{error}</p>}
  </div>;
}

// Un viaje de la ruta en curso: encabezado y paradas, que se pueden reordenar arrastrando dentro del viaje.
function ViajeEnCurso({ viaje, titulo, onMover, onEntregar, onVer, siguienteId, despachando, onCambiarRuta, porEntrega = false, onPorEntrega, orden = null, onActualizar, candidatos = [], seleccion = new Set(), onSeleccionar, repetidosIds = new Set() }) {
  const { paradas } = viaje;
  const { propsFila, propsManilla } = useArrastre(paradas.length, onMover);
  const porDespachar = despachables(paradas).length;
  const despachados = enDespacho(paradas).length;
  const clave = viaje.viaje ?? 'sin-viaje';
  const delViaje = viaje.viaje != null ? ` de la ruta ${viaje.viaje}` : '';
  const listas = paradas.filter(resuelta).length;
  const terminada = paradas.length > 0 && listas === paradas.length;
  return <>
    {(titulo || porDespachar > 0 || despachados > 0 || listas > 0) && <div className={`encabezado-ruta${titulo ? ' franja-curso' : ''}${terminada ? ' terminada' : ''}`} style={{ '--avance': `${paradas.length ? (listas / paradas.length) * 100 : 0}%` }}>
      {titulo && <span className="ruta-agua" aria-hidden="true"/>}
      {titulo && <h3 className="viaje-titulo">{titulo}<small>{listas} de {paradas.length} {paradas.length === 1 ? 'parada' : 'paradas'}{cargaPorProducto(paradas) && ` · Cargar: ${cargaPorProducto(paradas)}`}</small></h3>}
      {orden && <span className="orden-vuelta no-print">
        <button disabled={orden.moviendo || orden.primera} aria-label={`Subir la ruta ${viaje.viaje}: sale antes`} title="Que salga antes" onClick={orden.onSubir}>↑</button>
        <button disabled={orden.moviendo || orden.ultima} aria-label={`Bajar la ruta ${viaje.viaje}: sale después`} title="Que salga después" onClick={orden.onBajar}>↓</button>
      </span>}
      {listas > 0 && <button className="no-print" aria-pressed={porEntrega} aria-label={`${porEntrega ? 'Ver orden planificado' : 'Ordenar por hora de entrega'}${delViaje}`} onClick={onPorEntrega}>{porEntrega ? 'Ver orden planificado' : 'Ordenar por hora de entrega'}</button>}
      {despachados > 0 && <button className="no-print" disabled={despachando !== null} aria-label={`Deshacer confirmación${delViaje}: ${despachados} ${despachados === 1 ? 'pedido' : 'pedidos'}`} onClick={() => onCambiarRuta('confirmado')}>{despachando === `${clave}:confirmado` ? 'Marcando…' : 'Deshacer confirmación'}</button>}
      {porDespachar > 0 && <button className="primary no-print" disabled={despachando !== null} aria-label={`Salió a reparto${delViaje}: ${porDespachar} ${porDespachar === 1 ? 'pedido' : 'pedidos'}`} onClick={() => onCambiarRuta('en_despacho')}>{despachando === `${clave}:en_despacho` ? 'Marcando…' : `Salió a reparto (${porDespachar})`}</button>}
    </div>}
    {viaje.viaje != null && <AgregarParada viaje={viaje.viaje} paradas={paradas} candidatos={candidatos} onListo={onActualizar}/>}
    {paradas.map((p, i) => {
      const enlace = enlaceComoLlegar(p);
      const fila = propsFila(i);
      const lista = resuelta(p);
      const claseResultado = p.estado === 'entregado' ? ' parada-entregada' : p.estado === 'no_entregado' ? ' parada-no-entregada' : '';
      return <div key={p.id} {...fila} className={`stop ${fila.className}${claseResultado}${p.id === siguienteId ? ' parada-siguiente' : ''}${porEntrega ? ' orden-entrega' : ''}${seleccion.has(p.id) ? ' fila-seleccionada' : ''}`}>
        {eliminableEnRuta(p) ? <input type="checkbox" className="casilla-parada no-print" aria-label={`Seleccionar pedido ${p.id}`} checked={seleccion.has(p.id)} onChange={() => onSeleccionar?.(p.id)}/> : <span className="casilla-parada no-print" aria-hidden="true"/>}
        <button {...propsManilla(i, p.cliente_nombre || `pedido ${p.id}`)} className="manilla no-print">⠿</button>
        <NumeroParada numero={i + 1} parada={p} nombre={p.cliente_nombre || `pedido ${p.id}`} onVer={() => onVer(p.id)}/>
        <span>
          <strong>{p.cliente_nombre || `Cliente ${p.cliente_id}`} · #{p.id}</strong>
          <span className="etiquetas"><span className={`badge ${p.estado}`}>{lista ? textoResultado(p) : ETIQUETA_ESTADO[p.estado]}</span>{p.id === siguienteId && <span className="badge siguiente">Siguiente</span>}{repetidosIds.has(p.id) && <span className="badge repetido" title="Este cliente tiene otro pedido en la ruta">Cliente repetido</span>}</span>
          {lista && <RegistroParada parada={p} onActualizar={onActualizar}/>}
          <small>{p.direccion || 'Sin dirección registrada'}{p.comuna_nombre && !p.direccion?.includes(p.comuna_nombre) && ` · ${p.comuna_nombre}`}{p.cliente_telefono && ` · Tel: ${p.cliente_telefono}`}</small>
          {p.nota && <small className="nota-cliente">{p.nota}</small>}
        </span>
        <div className="no-print acciones-parada">
          {enlace && !lista && <a className="boton" href={enlace} target="_blank" rel="noopener noreferrer">Cómo llegar</a>}
          {!lista && <button aria-label={`Registrar entrega de la parada ${i + 1}${delViaje}`} onClick={() => onEntregar(p.id)}>Entregado</button>}
        </div>
      </div>;
    })}
  </>;
}

// Agregar un pedido pendiente a esta vuelta, en la posición que se elija (POST /rutas/insertar-parada).
// Se guarda al tiro: el repartidor lo ve al actualizar su ruta.
function AgregarParada({ viaje, paradas, candidatos, onListo }) {
  const [abierto, setAbierto] = useState(false);
  const [busqueda, setBusqueda] = useState('');
  const [pedidoId, setPedidoId] = useState('');
  const [posicion, setPosicion] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const q = busqueda.trim().toLowerCase();
  const opciones = candidatos.filter(p => !q || `${p.cliente_nombre || ''} ${p.direccion_despacho || ''} ${p.id}`.toLowerCase().includes(q)).slice(0, 50);
  const final = paradas.length + 1;
  function cerrar() { setAbierto(false); setBusqueda(''); setPedidoId(''); setPosicion(''); setError(''); }
  async function guardar() {
    if (!pedidoId) return setError('Elige el pedido.');
    setGuardando(true); setError('');
    try { await api('/rutas/insertar-parada', { method: 'POST', body: JSON.stringify({ pedido_id: Number(pedidoId), viaje, posicion: Number(posicion || final) }) }); cerrar(); onListo(); }
    catch (e) { setError(e.message); }
    finally { setGuardando(false); }
  }
  if (!abierto) return <p className="no-print agregar-parada"><button onClick={() => setAbierto(true)} disabled={!candidatos.length} title={candidatos.length ? undefined : 'No hay pedidos pendientes'}>+ Agregar pedido a la ruta {viaje}</button></p>;
  return <div className="no-print agregar-parada abierto" role="group" aria-label={`Agregar pedido a la ruta ${viaje}`}>
    <label>Buscar<input type="search" autoFocus value={busqueda} onChange={e => setBusqueda(e.target.value)} placeholder="Cliente, dirección o N° de pedido"/></label>
    <label>Pedido<select value={pedidoId} onChange={e => setPedidoId(e.target.value)}>
      <option value="">{opciones.length ? `Elige (${opciones.length})` : 'Ningún pedido pendiente coincide'}</option>
      {opciones.map(p => <option key={p.id} value={p.id}>#{p.id} · {p.cliente_nombre || `Cliente ${p.cliente_id}`}{p.comuna_nombre ? ` · ${p.comuna_nombre}` : ''}</option>)}
    </select></label>
    <label>Posición<select value={posicion} onChange={e => setPosicion(e.target.value)}>
      <option value="">Al final (parada {final})</option>
      {paradas.map((p, i) => <option key={p.id} value={i + 1}>Parada {i + 1}, antes de {p.cliente_nombre || `#${p.id}`}</option>)}
    </select></label>
    <p className="acciones"><button className="primary" disabled={guardando} onClick={guardar}>{guardando ? 'Agregando…' : 'Agregar'}</button><button disabled={guardando} onClick={cerrar}>Cancelar</button></p>
    {error && <p role="alert" className="error">{error}</p>}
  </div>;
}
