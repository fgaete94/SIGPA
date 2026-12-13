import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api';
import { confirmar } from './confirmar';
import { logout } from './auth';
import { siguienteParada } from './capasMapa';
import MapaRuta from './MapaRuta';
import { MEDIOS_COMBUSTIBLE, etiquetaCombustible, leerMonto, resumenCombustible, textoCarga } from './combustible';
import { agregarCatalogo, ajustarEntregada, datosEntrega, formEntrega, resumenEntrega } from './entregas';
import { resuelta } from './estados';
import { enlaceComoLlegar, estadoRuta, guardarEnCamino, leerEnCamino, paradaEnCamino, paradaMarcada, reemplazarParada, textoResultado } from './reparto';
import { agruparPorViaje } from './viajes';
import { cargaPorProducto, comprimirFoto, datosRegistro, leerGps, llenosDelForm } from './registroEntrega';
import { aplicarCola, encolar, esSinConexion, guardarCola, guardarRuta, leerCola, leerRutaGuardada, quitarDeCola } from './sinConexion';

const dinero = n => new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }).format(n);
const RECARGA_MS = 30000;

// Interfaz del repartidor en el celular: es lo único que ve al entrar con su cuenta. Muestra la ruta que tiene
// asignada hoy y en cada parada marca Entregado (con la cantidad y el método de pago) o No entregado.
export default function VistaRepartidor({ session, onLogout }) {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');
  // Paradas que se están guardando (la pantalla ya las muestra marcadas).
  const [guardando, setGuardando] = useState(() => new Set());
  const guardandoRef = useRef(0);
  const [combustible, setCombustible] = useState([]);
  const [verCombustible, setVerCombustible] = useState(false);
  const [verCierre, setVerCierre] = useState(false);
  const [verVenta, setVerVenta] = useState(false);
  // El mapa se abre y se cierra con el mismo botón; cerrado no estorba (ni descarga Leaflet).
  const [verMapa, setVerMapa] = useState(false);
  // Parada a la que fue con "Cómo llegar" y cuántas veces volvió al panel (para llevarlo de nuevo a ella).
  const [enCamino, setEnCamino] = useState(leerEnCamino);
  const [vueltas, setVueltas] = useState(0);

  // Sin señal: lo marcado queda en una cola en el celular y se envía solo al volver la conexión (ver sinConexion.js).
  const usuario = session.user.email;
  const [cola, setColaEstado] = useState(() => leerCola(usuario));
  const colaRef = useRef(cola);
  const actualizarCola = useCallback(nueva => { colaRef.current = nueva; setColaEstado(nueva); guardarCola(usuario, nueva); }, [usuario]);
  const [sinSenal, setSinSenal] = useState(false);
  const [rutaGuardadaEn, setRutaGuardadaEn] = useState(null);
  // Lo marcado sin señal que el servidor rechazó al enviarlo. Queda a la vista hasta que el repartidor lo cierre
  // (una recarga no lo borra, a diferencia de los demás errores).
  const [rechazo, setRechazo] = useState('');

  const cargar = useCallback(() => (guardandoRef.current > 0 ? Promise.resolve() : api('/repartidor/ruta').then(d => {
    if (guardandoRef.current > 0) return;
    guardarRuta(usuario, d);
    setDatos(aplicarCola(d, colaRef.current, paradaMarcada)); setError(''); setSinSenal(false); setRutaGuardadaEn(null);
  }).catch(e => {
    if (!esSinConexion(e)) return setError(e.message);
    setSinSenal(true);
    // Sin señal y sin ruta en pantalla (por ejemplo, abrió la app sin señal): se muestra la última descargada.
    setDatos(actual => {
      if (actual) return actual;
      const guardada = leerRutaGuardada(usuario);
      if (!guardada) return actual;
      setRutaGuardadaEn(guardada.guardada_en);
      return aplicarCola(guardada.datos, colaRef.current, paradaMarcada);
    });
  })), [usuario]);

  // Envía la cola en el orden en que se marcó. Si sigue sin señal, se detiene y lo intenta más tarde; si el
  // servidor rechaza una parada, se saca de la cola, vuelve a como estaba y se avisa para revisarla.
  const enviandoCola = useRef(false);
  const enviarCola = useCallback(async () => {
    if (enviandoCola.current || !colaRef.current.length) return;
    enviandoCola.current = true;
    const rechazadas = [];
    try {
      for (const pendiente of [...colaRef.current]) {
        try {
          const guardada = await api(`/repartidor/paradas/${pendiente.id}/resultado`, { method: 'POST', body: JSON.stringify(pendiente.cuerpo) });
          actualizarCola(quitarDeCola(colaRef.current, pendiente.id));
          setDatos(d => reemplazarParada(d, guardada));
        } catch (e) {
          if (esSinConexion(e)) { setSinSenal(true); return; }
          actualizarCola(quitarDeCola(colaRef.current, pendiente.id));
          setDatos(d => reemplazarParada(d, pendiente.anterior));
          rechazadas.push(`${pendiente.anterior?.cliente_nombre || `pedido ${pendiente.id}`} (${String(e.message).replace(/\.+$/, '')})`);
        }
      }
      setSinSenal(false);
    } finally {
      enviandoCola.current = false;
      if (rechazadas.length) setRechazo(`No se pudo guardar lo que marcaste sin señal en: ${rechazadas.join('; ')}. Revisa esas paradas y márcalas de nuevo.`);
    }
    if (!colaRef.current.length) cargar();
  }, [actualizarCola, cargar]);
  // Primero se envía lo pendiente y después se trae la ruta, para que la recarga no lo pise.
  const sincronizar = useCallback(async () => { await enviarCola(); if (!colaRef.current.length) await cargar(); }, [enviarCola, cargar]);
  useEffect(() => { sincronizar(); }, [sincronizar]);
  useEffect(() => {
    const alVolverSenal = () => sincronizar();
    window.addEventListener('online', alVolverSenal);
    return () => window.removeEventListener('online', alVolverSenal);
  }, [sincronizar]);
  const cargarCombustible = useCallback(() => api('/repartidor/combustible').then(setCombustible).catch(e => setError(e.message)), []);
  useEffect(() => { cargarCombustible(); }, [cargarCombustible]);
  // Catálogo para dejar productos que el cliente no pidió. Si no carga, solo se ajusta lo pedido.
  const [productos, setProductos] = useState([]);
  useEffect(() => { api('/productos').then(p => setProductos(Array.isArray(p) ? p : [])).catch(() => {}); }, []);
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) sincronizar(); }, RECARGA_MS);
    return () => clearInterval(timer);
  }, [sincronizar]);
  // Al volver desde Google Maps: datos frescos y la parada a la vista.
  useEffect(() => {
    const alVolver = () => { if (!document.hidden) { sincronizar(); setVueltas(v => v + 1); } };
    document.addEventListener('visibilitychange', alVolver);
    return () => document.removeEventListener('visibilitychange', alVolver);
  }, [sincronizar]);

  // Respuesta inmediata: la parada se ve marcada al tocar el botón y se guarda por detrás. Mientras haya
  // guardados en curso no se recarga la ruta, para que una recarga no muestre un estado anterior.
  // Deja la marca en la cola: la parada se ve marcada como "pendiente de enviar" (o, si se corrige una marca que
  // nunca se envió, vuelve a como venía del servidor).
  function dejarEnCola(parada, cuerpo) {
    const previa = colaRef.current.find(x => x.id === parada.id);
    const nueva = encolar(colaRef.current, previa ? previa.anterior : parada, cuerpo);
    actualizarCola(nueva);
    const enCola = nueva.find(x => x.id === parada.id);
    setDatos(d => reemplazarParada(d, enCola ? { ...paradaMarcada(enCola.anterior, cuerpo), pendiente: true } : previa.anterior));
    setSinSenal(true);
  }

  async function marcar(id, cuerpo) {
    const anterior = datos?.paradas.find(p => p.id === id);
    if (!anterior) return;
    setError('');
    // Sin señal, o con marcas de esta parada todavía sin enviar: directo a la cola, para no desordenarlas.
    if (anterior.pendiente || navigator.onLine === false) return dejarEnCola(anterior, cuerpo);
    setDatos(d => reemplazarParada(d, paradaMarcada(anterior, cuerpo)));
    setGuardando(g => new Set(g).add(id));
    guardandoRef.current += 1;
    try {
      const guardada = await api(`/repartidor/paradas/${id}/resultado`, { method: 'POST', body: JSON.stringify(cuerpo) });
      setDatos(d => reemplazarParada(d, guardada));
    } catch (e) {
      if (esSinConexion(e)) return dejarEnCola(anterior, cuerpo);
      setDatos(d => reemplazarParada(d, anterior));
      setError(`No se pudo guardar la parada de ${anterior.cliente_nombre || `el pedido ${id}`}: ${String(e.message).replace(/\.+$/, '')}. Vuelve a marcarla.`);
      window.scrollTo({ top: 0 });
    } finally {
      guardandoRef.current -= 1;
      setGuardando(g => { const n = new Set(g); n.delete(id); return n; });
    }
  }

  const paradas = datos?.paradas || [];
  const grupos = agruparPorViaje(paradas, datos?.viajes || []);
  const siguiente = siguienteParada(grupos);
  const destino = paradaEnCamino(paradas, enCamino);
  const irA = id => { guardarEnCamino(id); setEnCamino(id); };
  useEffect(() => {
    if (destino) document.getElementById(`parada-${destino.id}`)?.scrollIntoView({ block: 'center' });
  }, [destino?.id, vueltas]);
  // Ya marcada o fuera de la ruta: se olvida (solo con la ruta cargada, para no borrarla mientras carga).
  useEffect(() => { if (datos && enCamino && !destino) { guardarEnCamino(null); setEnCamino(null); } }, [datos, enCamino, destino]);
  const listas = paradas.filter(resuelta).length;
  const entregadas = paradas.filter(p => p.estado === 'entregado').length;
  const hayCarga = resumenCombustible(combustible).cargas.length > 0;
  const botonCombustible = <button type="button" className={`boton-combustible${hayCarga ? ' con-carga' : ''}`} onClick={() => setVerCombustible(true)}>{etiquetaCombustible(combustible)}</button>;

  return <div className="repartidor">
    <header className="repartidor-cabecera">
      <img src="/marca/logo-blanco.svg" alt="Agua DM" width="2320" height="2280"/>
      <div><small>Repartidor</small><strong>{datos?.repartidor?.nombre || session.user.email}</strong></div>
      <button onClick={async () => { if (cola.length && !(await confirmar(`Tienes ${cola.length === 1 ? '1 parada' : `${cola.length} paradas`} sin enviar. Si sales ahora, quedan guardadas en este celular y se envían cuando vuelvas a entrar con señal. ¿Salir igual?`, { titulo: 'Paradas sin enviar', aceptar: 'Salir igual', peligro: true }))) return; await logout(); onLogout(); }}>Salir</button>
    </header>
    <main>
      {error && <p role="alert" className="error">{error}</p>}
      {!datos && !error && <p className="muted">Cargando tu ruta…</p>}
      {datos && !paradas.length && <p className="notice">No tienes una ruta asignada para hoy. Avísale a la administración si deberías tenerla.</p>}
      {paradas.length > 0 && <>
        {rechazo && <div role="alert" className="error aviso-rechazo"><p>{rechazo}</p><button type="button" className="enlace" onClick={() => setRechazo('')}>Entendido</button></div>}
        {(sinSenal || cola.length > 0) && <div className="aviso-sin-senal" role="status">
          <strong>{sinSenal ? 'Sin señal' : 'Enviando lo marcado sin señal…'}</strong>
          <span>{cola.length ? `${cola.length === 1 ? '1 parada' : `${cola.length} paradas`} por enviar. Se envían solas cuando vuelve la señal; no cierres sesión.` : 'Puedes seguir marcando: se envía solo cuando vuelve la señal.'}{rutaGuardadaEn && ` Ruta descargada a las ${new Date(rutaGuardadaEn).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}.`}</span>
        </div>}
        <div className="repartidor-avance" aria-live="polite">
          <div className="avance-fila">
            <p className="avance-cifra" aria-label={`${listas} de ${paradas.length} paradas listas`}>{listas}<span>/{paradas.length}</span></p>
            <div className="avance-texto">
              <h1>Ruta de hoy</h1>
              <p>{listas === 1 ? 'parada lista' : 'paradas listas'} · {entregadas} {entregadas === 1 ? 'entregada' : 'entregadas'}</p>
            </div>
          </div>
          {/* Con una sola ruta no hay encabezado por ruta: la carga va aquí. */}
          {grupos.length === 1 && cargaPorProducto(paradas) && <p className="carga-vuelta carga-unica">Cargar: {cargaPorProducto(paradas)}</p>}
          <div className="barra-avance"><span style={{ width: `${(listas / paradas.length) * 100}%` }}/></div>
          <div className="mapa-filtros"><button type="button" className={`boton-combustible boton-mapa${verMapa ? ' con-carga' : ''}`} aria-expanded={verMapa} onClick={() => setVerMapa(v => !v)}>{verMapa ? 'Ocultar mapa' : 'Ver mapa'}</button>{botonCombustible}<button type="button" className="boton-combustible" onClick={() => setVerCierre(true)}>Gastos y cierre</button><button type="button" className="boton-combustible" onClick={() => setVerVenta(true)}>Venta en la calle</button></div>
        </div>
        {verMapa && <MapaRuta grupos={grupos} avance numerado/>}
        {listas === paradas.length && <div role="status" className="ok">¡Ruta terminada! Marcaste todas las paradas. <button type="button" className="enlace" onClick={() => setVerCierre(true)}>Dejar comentario final y gastos</button></div>}
        {grupos.map(g => {
          const varias = grupos.length > 1 && g.viaje != null;
          const estado = estadoRuta(g.paradas, siguiente);
          return <div role="group" key={g.viaje ?? 'sin-viaje'} className={`ruta-repartidor${varias ? ` con-encabezado ${estado.clase}` : ''}`} aria-label={varias ? `Ruta ${g.viaje}` : undefined}>
            {varias && <header className="ruta-encabezado" style={{ '--avance': `${estado.total ? (estado.listas / estado.total) * 100 : 0}%` }}>
              {/* El avance se ve como agua que llena la franja a medida que se marcan las paradas. */}
              <span className="ruta-agua" aria-hidden="true"/>
              <h2>Ruta {g.viaje}{cargaPorProducto(g.paradas) && <small className="carga-vuelta">{cargaPorProducto(g.paradas)}</small>}</h2>
              <div className="ruta-info">
                <span className={`ruta-estado ${estado.clase}`}>{estado.texto}</span>
                <span><strong>{estado.listas} de {estado.total}</strong> {estado.total === 1 ? 'lista' : 'listas'}</span>
              </div>
            </header>}
            {g.paradas.map((p, i) => <TarjetaParada key={p.id} parada={p} productos={productos} numero={i + 1} siguiente={p.id === siguiente?.id} enCamino={p.id === destino?.id} onComoLlegar={() => irA(p.id)} enviando={guardando.has(p.id)} onMarcar={cuerpo => marcar(p.id, cuerpo)}/>)}
          </div>;
        })}
      </>}
    </main>
    {verCierre && <VentanaCierre onCerrar={() => setVerCierre(false)}/>}
    {verVenta && <VentanaVenta productos={productos.filter(p => p.activo !== false)} onCerrar={() => setVerVenta(false)}/>}
    {verCombustible && <VentanaCombustible registros={combustible} onCambio={cargarCombustible} onCerrar={() => setVerCombustible(false)}/>}
  </div>;
}

// Si cargó combustible, cuánto y cómo pagó. Se pueden registrar varias cargas en el día.
function VentanaCombustible({ registros, onCambio, onCerrar }) {
  const [cargando, setCargando] = useState(false);
  const [monto, setMonto] = useState('');
  const [medio, setMedio] = useState('');
  const [foto, setFoto] = useState(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const { cargas, noCargo } = resumenCombustible(registros);
  async function enviar(ruta, opciones) {
    setOcupado(true); setError('');
    try { await api(ruta, opciones); await onCambio(); return true; }
    catch (e) { setError(e.message); return false; }
    finally { setOcupado(false); }
  }
  const noCargue = async () => { if (await enviar('/repartidor/combustible', { method: 'POST', body: JSON.stringify({ cargo: false }) })) onCerrar(); };
  async function guardar(e) {
    e.preventDefault();
    const valor = leerMonto(monto);
    if (!valor) return setError('Escribe el monto en pesos. Ejemplo: 20000');
    if (!medio) return setError('Elige cómo pagaste.');
    let cuerpo = { cargo: true, monto: valor, medio_pago: medio };
    if (foto) {
      try { cuerpo = { ...cuerpo, foto_base64: await comprimirFoto(foto), foto_tipo: 'image/jpeg' }; }
      catch (e) { return setError(e.message); }
    }
    if (await enviar('/repartidor/combustible', { method: 'POST', body: JSON.stringify(cuerpo) })) onCerrar();
  }
  return createPortal(<div className="modal" role="dialog" aria-modal="true" aria-labelledby="combustible-titulo"><section className="ventana-combustible">
    <h2 id="combustible-titulo">Combustible de hoy</h2>
    {cargas.length > 0 && <ul className="cargas">{cargas.map(r => <li key={r.id}><span>{textoCarga(r)}{r.tiene_foto && ' · con boleta'}</span><button type="button" className="enlace" disabled={ocupado} onClick={() => enviar(`/repartidor/combustible/${r.id}`, { method: 'DELETE' })}>Quitar</button></li>)}</ul>}
    {noCargo && <p className="muted">Informaste que hoy no cargaste.</p>}
    {error && <p role="alert" className="error">{error}</p>}
    {!cargando ? <>
      <p><strong>{cargas.length ? '¿Cargaste de nuevo?' : '¿Cargaste combustible?'}</strong></p>
      <div className="tarjeta-acciones">
        <button type="button" className="boton-pago" disabled={ocupado} onClick={() => { setCargando(true); setError(''); }}>Sí, cargué</button>
        <button type="button" disabled={ocupado} onClick={cargas.length ? onCerrar : noCargue}>{cargas.length ? 'No, cerrar' : 'No cargué'}</button>
      </div>
      {!cargas.length && <button type="button" className="enlace cerrar-combustible" disabled={ocupado} onClick={onCerrar}>Cerrar</button>}
    </> : <form onSubmit={guardar}>
      <label>¿Cuánto cargaste?<input autoFocus inputMode="numeric" placeholder="20000" value={monto} disabled={ocupado} onChange={e => setMonto(e.target.value)}/></label>
      <p className="etiqueta-pago"><strong>¿Cómo pagaste?</strong></p>
      <div className="medios-combustible">{MEDIOS_COMBUSTIBLE.map(([clave, nombre]) => <button type="button" key={clave} aria-pressed={medio === clave} disabled={ocupado} onClick={() => setMedio(clave)}>{nombre}</button>)}</div>
      <label className="boton foto-boleta">{foto ? 'Foto lista ✓ (cambiar)' : 'Foto de la boleta (opcional)'}<input type="file" accept="image/*" capture="environment" hidden disabled={ocupado} onChange={e => setFoto(e.target.files?.[0] || null)}/></label>
      <div className="tarjeta-acciones">
        <button type="button" disabled={ocupado} onClick={() => setCargando(false)}>Volver</button>
        <button className="primary" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar'}</button>
      </div>
    </form>}
  </section></div>, document.body);
}

function FilaCantidad({ linea: l, detalle, enviando, onCambio }) {
  return <div className={`cantidad-parada${l.extra && l.entregada !== '0' ? ' con-extra' : ''}`}>
    <div><strong>{l.producto}</strong><small>{detalle}</small></div>
    <div className="selector-cantidad">
      <button type="button" aria-label={`Quitar una unidad de ${l.producto}`} disabled={enviando || l.entregada === '0'} onClick={() => onCambio(-1)}>−</button>
      <output aria-live="polite">{l.entregada}</output>
      <button type="button" aria-label={`Agregar una unidad de ${l.producto}`} disabled={enviando} onClick={() => onCambio(1)}>+</button>
    </div>
  </div>;
}

function TarjetaParada({ parada: p, productos, numero, siguiente, enCamino, onComoLlegar, enviando: guardandoParada, onMarcar }) {
  // Mientras espera el GPS (hasta 2,5 s) la tarjeta ya cuenta como enviando: un segundo toque no vuelve a enviar.
  const [esperandoGps, setEsperandoGps] = useState(false);
  const enviando = guardandoParada || esperandoGps;
  // paso: null (botones), 'total' (¿se entregó todo?), 'ajustar' (cuánto entregó), 'pago' (elegir el método) o 'no' (confirmar que no se pudo entregar).
  const [paso, cambiarPaso] = useState(null);
  const [form, setForm] = useState([]);
  // Comentario corto opcional y la posición del GPS, que se pide al empezar a marcar para que esté lista al final.
  const [comentario, setComentario] = useState('');
  // Empresas: vacíos de 20 L recibidos (null = uno por cada lleno dejado).
  const [vacios, setVacios] = useState(null);
  const gps = useRef(null);
  const pedirGps = () => { if (!gps.current) gps.current = leerGps(); };
  // Al cambiar de paso (o marcar) la tarjeta cambia de alto y el resto de la lista se corre: se vuelve a
  // mostrar esta tarjeta para no quedar mirando otra parada. Solo cuando lo hizo el repartidor.
  const tarjeta = useRef(null);
  const volver = useRef(false);
  const setPaso = valor => { volver.current = true; if (valor === null) gps.current = null; cambiarPaso(valor); };
  const marcar = async cuerpo => {
    volver.current = true;
    if (cuerpo.resultado === null) { gps.current = null; return onMarcar(cuerpo); }
    // La hora es la del momento en que apretó el botón, aunque se envíe más tarde.
    if (esperandoGps) return;
    const ahora = new Date();
    setEsperandoGps(true);
    const posicion = gps.current ? await Promise.race([gps.current, new Promise(r => setTimeout(() => r(null), 2500))]) : null;
    gps.current = null;
    setEsperandoGps(false);
    onMarcar({ ...cuerpo, ...datosRegistro({ comentario, gps: posicion, ahora }) });
    setComentario('');
  };
  useEffect(() => {
    if (!volver.current || !tarjeta.current) return;
    volver.current = false;
    const { top } = tarjeta.current.getBoundingClientRect();
    if (top < 140 || top > window.innerHeight * 0.55) tarjeta.current.scrollIntoView({ block: 'start' });
  });
  const resumen = resumenEntrega(form);
  const empezarEntrega = () => { pedirGps(); setForm(formEntrega(p.lineas)); setPaso('total'); };
  const entregoTodo = () => { setForm(formEntrega(p.lineas)); setPaso('pago'); };
  const llenos = llenosDelForm(form);
  const vaciosRecibidos = vacios ?? llenos;
  const pagar = medio_pago => { marcar({ resultado: 'entregado', medio_pago, ...datosEntrega(form), ...(p.es_empresa ? { vacios_devueltos: vaciosRecibidos } : {}) }); setVacios(null); };
  const lista = resuelta(p);
  const enlace = enlaceComoLlegar(p);
  const nombre = p.cliente_nombre || `Pedido ${p.id}`;
  useEffect(() => { cambiarPaso(null); }, [p.estado]);
  const clase = p.estado === 'entregado' ? ' entregada' : p.estado === 'no_entregado' ? ' no-entregada' : enCamino ? ' en-camino' : siguiente ? ' siguiente' : '';
  return <article id={`parada-${p.id}`} ref={tarjeta} className={`tarjeta-parada${clase}`}>
    {enviando && <span className="guardando-parada" role="status" aria-label="Guardando" title="Guardando"/>}
    <div className="tarjeta-datos">
      <b className="number">{numero}</b>
      <div>
        {enCamino ? <span className="badge en-camino">¿Llegaste? Marca cómo te fue</span> : siguiente && <span className="badge siguiente">Siguiente</span>}
        <h3>{nombre}</h3>
        <p>{p.direccion || 'Sin dirección registrada'}</p>
        {p.nota && <p className="nota-cliente">📝 {p.nota}</p>}
        {!lista && paso === null && <p className="por-cobrar">Por cobrar: <b>{dinero(p.total)}</b></p>}
      </div>
    </div>
    {lista ? <div className="tarjeta-resultado">
      <strong>{textoResultado(p)}{p.bidones_vacios != null && <small className="comentario-hecho">Vacíos recibidos: {p.bidones_vacios}{p.bidones_llenos != null && ` de ${p.bidones_llenos}`}</small>}{p.comentario_entrega && <small className="comentario-hecho">“{p.comentario_entrega}”</small>}{p.pendiente && <small className="por-enviar">Sin señal · por enviar</small>}</strong>
      {!enviando && <button type="button" className="enlace" onClick={() => marcar({ resultado: null })}>Corregir</button>}
    </div> : <>
      {paso === null && <>
        <div className="tarjeta-contacto">
          {enlace && <a className="boton" href={enlace} target="_blank" rel="noopener noreferrer" onClick={onComoLlegar}>Cómo llegar</a>}
          {p.cliente_telefono && <a className="boton" href={`tel:+${p.cliente_telefono}`}>Llamar</a>}
        </div>
        <div className="tarjeta-acciones">
          <button type="button" className="boton-entregado" disabled={enviando} onClick={empezarEntrega}>Entregado</button>
          <button type="button" className="boton-no-entregado" disabled={enviando} onClick={() => { pedirGps(); setPaso('no'); }}>No entregado</button>
        </div>
      </>}
      {paso === 'total' && <div className="tarjeta-paso">
        <p><strong>¿Se entregó todo el pedido?</strong></p>
        <ul className="lineas-parada">{form.filter(l => !l.extra).map(l => <li key={l.id}>{l.solicitada} × {l.producto}</li>)}</ul>
        <p>Total: <b>{dinero(resumen.totalPedido)}</b></p>
        <div className="tarjeta-acciones">
          <button type="button" className="boton-entregado" disabled={enviando} onClick={entregoTodo}>Sí</button>
          <button type="button" disabled={enviando} onClick={() => { setForm(agregarCatalogo(formEntrega(p.lineas), productos)); setPaso('ajustar'); }}>Otra cantidad</button>
        </div>
        <button type="button" className="enlace" disabled={enviando} onClick={() => setPaso(null)}>Volver</button>
      </div>}
      {paso === 'ajustar' && <div className="tarjeta-paso">
        <p><strong>¿Cuánto entregó?</strong></p>
        <div className="cantidades-parada">{form.filter(l => !l.extra).map(l => <FilaCantidad key={l.id} linea={l} detalle={`Pidió ${l.solicitada} · ${dinero(l.precio)} c/u`} enviando={enviando} onCambio={cambio => setForm(f => ajustarEntregada(f, l.id, cambio))}/>)}</div>
        {form.some(l => l.extra) && <>
          <p className="titulo-otros"><strong>Otros productos</strong><small>Si el cliente se quedó con algo que no pidió</small></p>
          <div className="cantidades-parada">{form.filter(l => l.extra).map(l => <FilaCantidad key={l.id} linea={l} detalle={`${dinero(l.precio)} c/u`} enviando={enviando} onCambio={cambio => setForm(f => ajustarEntregada(f, l.id, cambio))}/>)}</div>
        </>}
        <p className="total-parada">Por cobrar: <b>{dinero(resumen.total)}</b>{resumen.total !== resumen.totalPedido && <small> · era {dinero(resumen.totalPedido)}</small>}</p>
        {!resumen.unidades && <p className="notice">Si no dejó nada, vuelve y marca No entregado.</p>}
        <div className="tarjeta-acciones">
          <button type="button" disabled={enviando} onClick={() => setPaso('total')}>Volver</button>
          <button type="button" className="primary" disabled={enviando || !resumen.unidades} onClick={() => setPaso('pago')}>Continuar</button>
        </div>
      </div>}
      {paso === 'pago' && <div className="tarjeta-paso">
        <p>Por cobrar: <b>{dinero(resumen.total)}</b></p>
        {p.es_empresa && <div className="vacios-empresa">
          <p><strong>Bidones vacíos recibidos</strong><small>Dejaste {llenos} {llenos === 1 ? 'lleno' : 'llenos'} de 20 L</small></p>
          <div className="contador-vacios">
            <button type="button" aria-label="Uno menos" disabled={enviando || vaciosRecibidos <= 0} onClick={() => setVacios(Math.max(0, vaciosRecibidos - 1))}>−</button>
            <b aria-live="polite">{vaciosRecibidos}</b>
            <button type="button" aria-label="Uno más" disabled={enviando} onClick={() => setVacios(vaciosRecibidos + 1)}>+</button>
          </div>
        </div>}
        <p className="total-parada"><strong>¿Cómo pagó?</strong></p>
        <label className="comentario-entrega">Comentario (opcional)<input maxLength={300} placeholder="Ej: dejé en conserjería" value={comentario} disabled={enviando} onChange={e => setComentario(e.target.value)}/></label>
        <div className="tarjeta-acciones">
          <button type="button" className="boton-pago" disabled={enviando} onClick={() => pagar('efectivo')}>Efectivo</button>
          <button type="button" className="boton-pago" disabled={enviando} onClick={() => pagar('transferencia')}>Transferencia</button>
        </div>
        <button type="button" className="enlace" disabled={enviando} onClick={() => setPaso('total')}>Volver</button>
      </div>}
      {paso === 'no' && <div className="tarjeta-paso">
        <p><strong>¿Confirmas que no se pudo entregar?</strong></p>
        <label className="comentario-entrega">Comentario (opcional)<input maxLength={300} placeholder="Ej: no había nadie" value={comentario} disabled={enviando} onChange={e => setComentario(e.target.value)}/></label>
        <div className="tarjeta-acciones">
          <button type="button" className="boton-no-entregado" disabled={enviando} onClick={() => marcar({ resultado: 'no_entregado' })}>Sí</button>
          <button type="button" disabled={enviando} onClick={() => setPaso(null)}>Volver</button>
        </div>
      </div>}
    </>}
  </article>;
}

const dineroGasto = n => new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }).format(n);

// Al terminar: comentario final de la ruta y gastos del día (monto, motivo y foto de la boleta, opcional).
function VentanaCierre({ onCerrar }) {
  const [gastos, setGastos] = useState([]);
  const [cierres, setCierres] = useState([]);
  const [monto, setMonto] = useState('');
  const [motivo, setMotivo] = useState('');
  const [foto, setFoto] = useState(null);
  const [comentario, setComentario] = useState('');
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const cargar = useCallback(() => Promise.all([
    api('/repartidor/gastos').then(setGastos),
    api('/repartidor/cierre').then(setCierres),
  ]).catch(e => setError(e.message)), []);
  useEffect(() => { cargar(); }, [cargar]);
  async function enviar(fn) {
    setOcupado(true); setError(''); setAviso('');
    try { await fn(); await cargar(); return true; }
    catch (e) { setError(esSinConexion(e) ? 'Sin señal. Inténtalo de nuevo cuando vuelva la conexión.' : e.message); return false; }
    finally { setOcupado(false); }
  }
  async function guardarGasto(e) {
    e.preventDefault();
    let avisoGasto = '';
    const valor = leerMonto(monto);
    if (!valor) return setError('Escribe el monto en pesos. Ejemplo: 5000');
    if (!motivo.trim()) return setError('Escribe en qué se gastó.');
    const ok = await enviar(async () => {
      const cuerpo = { monto: valor, motivo: motivo.trim() };
      if (foto) { cuerpo.foto_base64 = await comprimirFoto(foto); cuerpo.foto_tipo = 'image/jpeg'; }
      const g = await api('/repartidor/gastos', { method: 'POST', body: JSON.stringify(cuerpo) });
      avisoGasto = g?.aviso || 'Gasto guardado.';
    });
    if (ok) { setMonto(''); setMotivo(''); setFoto(null); setAviso(avisoGasto); }
  }
  async function guardarComentario(e) {
    e.preventDefault();
    if (!comentario.trim()) return setError('Escribe el comentario.');
    if (await enviar(() => api('/repartidor/cierre', { method: 'POST', body: JSON.stringify({ comentario: comentario.trim() }) }))) { setComentario(''); setAviso('Comentario guardado.'); }
  }
  return createPortal(<div className="modal" role="dialog" aria-modal="true" aria-labelledby="cierre-titulo"><section className="ventana-combustible ventana-cierre">
    <h2 id="cierre-titulo">Gastos y cierre de hoy</h2>
    {error && <p role="alert" className="error">{error}</p>}
    {aviso && <p role="status" className="ok">{aviso}</p>}
    <h3>Gastos</h3>
    {gastos.length > 0 ? <ul className="cargas">{gastos.map(g => <li key={g.id}><span>{dineroGasto(g.monto)} · {g.motivo}{g.tiene_foto && ' · con boleta'}</span><button type="button" className="enlace" disabled={ocupado} onClick={() => enviar(() => api(`/repartidor/gastos/${g.id}`, { method: 'DELETE' }))}>Quitar</button></li>)}</ul> : <p className="muted">Sin gastos registrados hoy.</p>}
    <form onSubmit={guardarGasto} className="form-gasto">
      <label>Monto<input inputMode="numeric" placeholder="5000" value={monto} disabled={ocupado} onChange={e => setMonto(e.target.value)}/></label>
      <label>¿En qué se gastó?<input maxLength={200} placeholder="Ej: peaje, estacionamiento" value={motivo} disabled={ocupado} onChange={e => setMotivo(e.target.value)}/></label>
      <label className="boton foto-boleta">{foto ? 'Foto lista ✓ (cambiar)' : 'Foto de la boleta (opcional)'}<input type="file" accept="image/*" capture="environment" hidden disabled={ocupado} onChange={e => setFoto(e.target.files?.[0] || null)}/></label>
      <button className="primary" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Agregar gasto'}</button>
    </form>
    <h3>Comentario final de la ruta</h3>
    {cierres.map(c => <p key={c.id} className="muted">“{c.comentario}”</p>)}
    <form onSubmit={guardarComentario}>
      <textarea maxLength={1000} rows={3} placeholder="Cómo te fue, algo que la administración deba saber…" value={comentario} disabled={ocupado} onChange={e => setComentario(e.target.value)}/>
      <button className="primary" disabled={ocupado}>Guardar comentario</button>
    </form>
    <button type="button" className="enlace cerrar-combustible" disabled={ocupado} onClick={onCerrar}>Cerrar</button>
  </section></div>, document.body);
}

// Venta que sale en la calle: productos, cómo pagó y, si quiere, nombre y teléfono del cliente.
// Queda como pedido ya entregado (con la hora y el GPS de este momento). Necesita señal.
function VentanaVenta({ productos, onCerrar }) {
  const [cantidades, setCantidades] = useState({});
  const [medio, setMedio] = useState('');
  const [nombre, setNombre] = useState('');
  const [telefono, setTelefono] = useState('');
  const [comentario, setComentario] = useState('');
  const [error, setError] = useState('');
  const [listo, setListo] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const gps = useRef(null);
  useEffect(() => { gps.current = leerGps(); }, []);
  const lineas = productos.filter(p => cantidades[p.id] > 0).map(p => ({ producto_id: p.id, cantidad: cantidades[p.id] }));
  const total = productos.reduce((s, p) => s + (cantidades[p.id] || 0) * Number(p.precio_unitario), 0);
  const cambiar = (id, d) => setCantidades(c => ({ ...c, [id]: Math.max(0, (c[id] || 0) + d) }));
  async function guardar() {
    if (!lineas.length) return setError('Agrega al menos un producto.');
    if (!medio) return setError('Elige cómo pagó.');
    setOcupado(true); setError('');
    const ahora = new Date();
    const posicion = await Promise.race([gps.current, new Promise(r => setTimeout(() => r(null), 2500))]);
    try {
      const r = await api('/repartidor/venta', { method: 'POST', body: JSON.stringify({ lineas, medio_pago: medio, nombre: nombre.trim() || null, telefono: telefono.trim() || null, comentario: comentario.trim() || null, ...datosRegistro({ gps: posicion, ahora }) }) });
      setListo(r);
    } catch (e) { setError(esSinConexion(e) ? 'Sin señal: la venta no se guardó. Inténtalo cuando vuelva la conexión.' : e.message); }
    finally { setOcupado(false); }
  }
  return createPortal(<div className="modal" role="dialog" aria-modal="true" aria-labelledby="venta-titulo"><section className="ventana-combustible ventana-cierre">
    <h2 id="venta-titulo">Venta en la calle</h2>
    {listo ? <>
      <p role="status" className="ok">Venta guardada: {dineroGasto(listo.total)} · {listo.cliente_nombre}{listo.cliente_nuevo && listo.cliente_nombre !== 'Venta en la calle' ? ' (cliente nuevo)' : ''}.</p>
      <div className="tarjeta-acciones">
        <button type="button" onClick={() => { setListo(null); setCantidades({}); setMedio(''); setNombre(''); setTelefono(''); setComentario(''); gps.current = leerGps(); }}>Otra venta</button>
        <button type="button" className="primary" onClick={onCerrar}>Cerrar</button>
      </div>
    </> : <>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="cantidades-parada">{productos.map(p => <div key={p.id} className="cantidad-parada">
        <div><strong>{p.nombre}</strong><small>{dineroGasto(p.precio_unitario)} c/u</small></div>
        <div className="selector-cantidad">
          <button type="button" aria-label={`Quitar una unidad de ${p.nombre}`} disabled={ocupado || !cantidades[p.id]} onClick={() => cambiar(p.id, -1)}>−</button>
          <output aria-live="polite">{cantidades[p.id] || 0}</output>
          <button type="button" aria-label={`Agregar una unidad de ${p.nombre}`} disabled={ocupado} onClick={() => cambiar(p.id, 1)}>+</button>
        </div>
      </div>)}</div>
      {!productos.length && <p className="muted">No se pudo cargar el catálogo. Revisa la señal y vuelve a abrir.</p>}
      <p className="total-parada">Total: <b>{dineroGasto(total)}</b></p>
      <p className="etiqueta-pago"><strong>¿Cómo pagó?</strong></p>
      <div className="medios-combustible">{[['efectivo', 'Efectivo'], ['transferencia', 'Transferencia']].map(([clave, texto]) => <button type="button" key={clave} aria-pressed={medio === clave} disabled={ocupado} onClick={() => setMedio(clave)}>{texto}</button>)}</div>
      <h3>Cliente (opcional)</h3>
      <div className="form-gasto">
        <label>Nombre<input maxLength={150} value={nombre} disabled={ocupado} onChange={e => setNombre(e.target.value)}/></label>
        <label>Teléfono<input inputMode="tel" placeholder="9 1234 5678" maxLength={30} value={telefono} disabled={ocupado} onChange={e => setTelefono(e.target.value)}/></label>
        <label>Comentario<input maxLength={250} placeholder="Ej: frente al supermercado" value={comentario} disabled={ocupado} onChange={e => setComentario(e.target.value)}/></label>
      </div>
      <div className="tarjeta-acciones">
        <button type="button" disabled={ocupado} onClick={onCerrar}>Cancelar</button>
        <button type="button" className="primary" disabled={ocupado} onClick={guardar}>{ocupado ? 'Guardando…' : 'Guardar venta'}</button>
      </div>
    </>}
  </section></div>, document.body);
}
