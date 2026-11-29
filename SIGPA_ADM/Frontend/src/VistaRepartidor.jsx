import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api';
import { logout } from './auth';
import { siguienteParada } from './capasMapa';
import { MEDIOS_COMBUSTIBLE, etiquetaCombustible, leerMonto, resumenCombustible, textoCarga } from './combustible';
import { agregarCatalogo, ajustarEntregada, datosEntrega, formEntrega, resumenEntrega } from './entregas';
import { resuelta } from './estados';
import { enlaceComoLlegar, estadoRuta, guardarEnCamino, leerEnCamino, paradaEnCamino, paradaMarcada, reemplazarParada, textoResultado } from './reparto';
import { agruparPorViaje } from './viajes';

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
  // Parada a la que fue con "Cómo llegar" y cuántas veces volvió al panel (para llevarlo de nuevo a ella).
  const [enCamino, setEnCamino] = useState(leerEnCamino);
  const [vueltas, setVueltas] = useState(0);

  const cargar = useCallback(() => (guardandoRef.current > 0 ? Promise.resolve() : api('/repartidor/ruta').then(d => { if (guardandoRef.current === 0) { setDatos(d); setError(''); } }).catch(e => setError(e.message))), []);
  useEffect(() => { cargar(); }, [cargar]);
  const cargarCombustible = useCallback(() => api('/repartidor/combustible').then(setCombustible).catch(e => setError(e.message)), []);
  useEffect(() => { cargarCombustible(); }, [cargarCombustible]);
  // Catálogo para dejar productos que el cliente no pidió. Si no carga, solo se ajusta lo pedido.
  const [productos, setProductos] = useState([]);
  useEffect(() => { api('/productos').then(p => setProductos(Array.isArray(p) ? p : [])).catch(() => {}); }, []);
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) cargar(); }, RECARGA_MS);
    return () => clearInterval(timer);
  }, [cargar]);
  // Al volver desde Google Maps: datos frescos y la parada a la vista.
  useEffect(() => {
    const alVolver = () => { if (!document.hidden) { cargar(); setVueltas(v => v + 1); } };
    document.addEventListener('visibilitychange', alVolver);
    return () => document.removeEventListener('visibilitychange', alVolver);
  }, [cargar]);

  // Respuesta inmediata: la parada se ve marcada al tocar el botón y se guarda por detrás. Mientras haya
  // guardados en curso no se recarga la ruta, para que una recarga no muestre un estado anterior.
  async function marcar(id, cuerpo) {
    const anterior = datos?.paradas.find(p => p.id === id);
    if (!anterior) return;
    setError('');
    setDatos(d => reemplazarParada(d, paradaMarcada(anterior, cuerpo)));
    setGuardando(g => new Set(g).add(id));
    guardandoRef.current += 1;
    try {
      const guardada = await api(`/repartidor/paradas/${id}/resultado`, { method: 'POST', body: JSON.stringify(cuerpo) });
      setDatos(d => reemplazarParada(d, guardada));
    } catch (e) {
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
      <button onClick={async () => { await logout(); onLogout(); }}>Salir</button>
    </header>
    <main>
      {error && <p role="alert" className="error">{error}</p>}
      {!datos && !error && <p className="muted">Cargando tu ruta…</p>}
      {datos && !paradas.length && <p className="notice">No tienes una ruta asignada para hoy. Avísale a la administración si deberías tenerla.</p>}
      {paradas.length > 0 && <>
        <div className="repartidor-avance" aria-live="polite">
          <div className="avance-fila">
            <p className="avance-cifra" aria-label={`${listas} de ${paradas.length} paradas listas`}>{listas}<span>/{paradas.length}</span></p>
            <div className="avance-texto">
              <h1>Ruta de hoy</h1>
              <p>{listas === 1 ? 'parada lista' : 'paradas listas'} · {entregadas} {entregadas === 1 ? 'entregada' : 'entregadas'}</p>
            </div>
          </div>
          <div className="barra-avance"><span style={{ width: `${(listas / paradas.length) * 100}%` }}/></div>
          {/* Sin mapa: en el celular basta "Cómo llegar" de cada parada, que abre la navegación. */}
          <div className="mapa-filtros">{botonCombustible}</div>
        </div>
        {listas === paradas.length && <p role="status" className="ok">¡Ruta terminada! Marcaste todas las paradas.</p>}
        {grupos.map(g => {
          const varias = grupos.length > 1 && g.viaje != null;
          const estado = estadoRuta(g.paradas, siguiente);
          return <div role="group" key={g.viaje ?? 'sin-viaje'} className={`ruta-repartidor${varias ? ` con-encabezado ${estado.clase}` : ''}`} aria-label={varias ? `Ruta ${g.viaje}` : undefined}>
            {varias && <header className="ruta-encabezado" style={{ '--avance': `${estado.total ? (estado.listas / estado.total) * 100 : 0}%` }}>
              {/* El avance se ve como agua que llena la franja a medida que se marcan las paradas. */}
              <span className="ruta-agua" aria-hidden="true"/>
              <h2>Ruta {g.viaje}</h2>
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
    {verCombustible && <VentanaCombustible registros={combustible} onCambio={cargarCombustible} onCerrar={() => setVerCombustible(false)}/>}
  </div>;
}

// Si cargó combustible, cuánto y cómo pagó. Se pueden registrar varias cargas en el día.
function VentanaCombustible({ registros, onCambio, onCerrar }) {
  const [cargando, setCargando] = useState(false);
  const [monto, setMonto] = useState('');
  const [medio, setMedio] = useState('');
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
    if (await enviar('/repartidor/combustible', { method: 'POST', body: JSON.stringify({ cargo: true, monto: valor, medio_pago: medio }) })) onCerrar();
  }
  return createPortal(<div className="modal" role="dialog" aria-modal="true" aria-labelledby="combustible-titulo"><section className="ventana-combustible">
    <h2 id="combustible-titulo">Combustible de hoy</h2>
    {cargas.length > 0 && <ul className="cargas">{cargas.map(r => <li key={r.id}><span>{textoCarga(r)}</span><button type="button" className="enlace" disabled={ocupado} onClick={() => enviar(`/repartidor/combustible/${r.id}`, { method: 'DELETE' })}>Quitar</button></li>)}</ul>}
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

function TarjetaParada({ parada: p, productos, numero, siguiente, enCamino, onComoLlegar, enviando, onMarcar }) {
  // paso: null (botones), 'total' (¿se entregó todo?), 'ajustar' (cuánto entregó), 'pago' (elegir el método) o 'no' (confirmar que no se pudo entregar).
  const [paso, cambiarPaso] = useState(null);
  const [form, setForm] = useState([]);
  // Al cambiar de paso (o marcar) la tarjeta cambia de alto y el resto de la lista se corre: se vuelve a
  // mostrar esta tarjeta para no quedar mirando otra parada. Solo cuando lo hizo el repartidor.
  const tarjeta = useRef(null);
  const volver = useRef(false);
  const setPaso = valor => { volver.current = true; cambiarPaso(valor); };
  const marcar = cuerpo => { volver.current = true; onMarcar(cuerpo); };
  useEffect(() => {
    if (!volver.current || !tarjeta.current) return;
    volver.current = false;
    const { top } = tarjeta.current.getBoundingClientRect();
    if (top < 140 || top > window.innerHeight * 0.55) tarjeta.current.scrollIntoView({ block: 'start' });
  });
  const resumen = resumenEntrega(form);
  const empezarEntrega = () => { setForm(formEntrega(p.lineas)); setPaso('total'); };
  const entregoTodo = () => { setForm(formEntrega(p.lineas)); setPaso('pago'); };
  const pagar = medio_pago => marcar({ resultado: 'entregado', medio_pago, ...datosEntrega(form) });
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
        {!lista && paso === null && <p className="por-cobrar">Por cobrar: <b>{dinero(p.total)}</b></p>}
      </div>
    </div>
    {lista ? <div className="tarjeta-resultado">
      <strong>{textoResultado(p)}</strong>
      {!enviando && <button type="button" className="enlace" onClick={() => marcar({ resultado: null })}>Corregir</button>}
    </div> : <>
      {paso === null && <>
        <div className="tarjeta-contacto">
          {enlace && <a className="boton" href={enlace} target="_blank" rel="noopener noreferrer" onClick={onComoLlegar}>Cómo llegar</a>}
          {p.cliente_telefono && <a className="boton" href={`tel:+${p.cliente_telefono}`}>Llamar</a>}
        </div>
        <div className="tarjeta-acciones">
          <button type="button" className="boton-entregado" disabled={enviando} onClick={empezarEntrega}>Entregado</button>
          <button type="button" className="boton-no-entregado" disabled={enviando} onClick={() => setPaso('no')}>No entregado</button>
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
        <p className="total-parada"><strong>¿Cómo pagó?</strong></p>
        <div className="tarjeta-acciones">
          <button type="button" className="boton-pago" disabled={enviando} onClick={() => pagar('efectivo')}>Efectivo</button>
          <button type="button" className="boton-pago" disabled={enviando} onClick={() => pagar('transferencia')}>Transferencia</button>
        </div>
        <button type="button" className="enlace" disabled={enviando} onClick={() => setPaso('total')}>Volver</button>
      </div>}
      {paso === 'no' && <div className="tarjeta-paso">
        <p><strong>¿Confirmas que no se pudo entregar?</strong></p>
        <div className="tarjeta-acciones">
          <button type="button" className="boton-no-entregado" disabled={enviando} onClick={() => marcar({ resultado: 'no_entregado' })}>Sí</button>
          <button type="button" disabled={enviando} onClick={() => setPaso(null)}>Volver</button>
        </div>
      </div>}
    </>}
  </article>;
}
