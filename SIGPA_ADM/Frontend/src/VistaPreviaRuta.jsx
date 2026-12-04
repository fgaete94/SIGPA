import React, { useEffect, useRef, useState } from 'react';
import { claveRuta } from './asignacionRutas';
import { createPortal } from 'react-dom';
import { useArrastre } from './Arrastre';
import MapaRuta, { NumeroParada } from './MapaRuta';
import { encabezadoViaje } from './viajes';
import { agregables, agregarPendiente, cambiada, cambiarViaje, enlacePunto, moverParada, puedeConfirmar, reponer, restablecer, sacar, viajeNuevo, viajesVista } from './vistaPrevia';

const paradasTexto = n => (n === 1 ? '1 parada' : `${n} paradas`);

// Historia #87: ruta propuesta por n8n, todavía sin guardar. Se puede reordenar o sacar paradas por
// factores que el cálculo no conoce (horarios, un accidente, una calle cortada) y recién después confirmar.
// Las paradas se reordenan arrastrándolas dentro de su viaje y se pueden pasar a otro viaje. Se muestra sobre toda la página (portal): cambiar de pestaña no la oculta.
export default function VistaPreviaRuta({ estado, onCambiar, onCancelar, onConfirmar, onRecalcular, guardando, error, repartidores = [], eleccion = {}, onRepartidor, pendientes = [], forzar = false, onForzar }) {
  const titulo = useRef(null);
  const [foco, setFoco] = useState(null);
  useEffect(() => { titulo.current?.focus(); }, []);
  const modificada = cambiada(estado);
  const { paradas, fuera, sinResolver } = estado;
  const { grupos: viajes, problemas } = viajesVista(estado);
  const conViajes = viajes.filter(v => v.viaje != null);
  const numeroDe = new Map(conViajes.map(v => [v.viaje, v.numero]));
  const nueva = viajeNuevo(estado);
  const paraAgregar = agregables(estado, pendientes);
  const [agregarId, setAgregarId] = useState('');
  const [agregarA, setAgregarA] = useState('');
  function agregar() {
    const pedido = paraAgregar.find(p => p.pedido_id === Number(agregarId));
    if (!pedido) return;
    onCambiar(agregarPendiente(estado, pedido, agregarA === '' ? (conViajes.at(-1)?.viaje ?? 1) : Number(agregarA)));
    setAgregarId('');
  }

  return createPortal(<div className="modal" role="dialog" aria-modal="true" aria-labelledby="vista-previa-titulo"><section className="vista-previa">
    <span className="eyebrow">Vista previa · todavía no se guarda nada</span>
    <h2 id="vista-previa-titulo" tabIndex={-1} ref={titulo}>Ruta propuesta</h2>
    <p>Orden calculado por el servicio de rutas. Ajústalo si hay algo que el cálculo no considera, como horarios del cliente, un accidente o una calle cortada: <strong>mantén presionada una parada y arrástrala</strong> a su nuevo lugar{conViajes.length > 1 && ' dentro de su ruta. Cada ruta es una carga del camión: para cambiar una parada de ruta, elígela en su lista'}. Después confirma para guardarlo.</p>
    {modificada && <p className="notice">Cambiaste la ruta propuesta. <button type="button" className="enlace" onClick={() => onCambiar(restablecer(estado))}>Volver al orden propuesto</button></p>}

    {paradas.length > 0 && <MapaRuta grupos={viajes} foco={foco}/>}

    <h3>{paradasTexto(paradas.length)}{viajes.length > 1 && ` en ${viajes.length} rutas`}</h3>
    {!paradas.length && <p className="muted">No queda ninguna parada en la ruta.</p>}
    {viajes.map(v => <ViajePrevia key={v.viaje ?? 'sin-viaje'} viaje={v} viajes={conViajes} nueva={nueva} guardando={guardando}
      onMover={(desde, hasta) => onCambiar(moverParada(estado, v.viaje, desde, hasta))} onSacar={id => onCambiar(sacar(estado, id))}
      onCambiarViaje={(id, viaje) => onCambiar(cambiarViaje(estado, id, viaje))} onVer={id => setFoco(f => ({ id, n: (f?.n ?? 0) + 1 }))}/>)}
    {problemas.length > 0 && <div role="alert" className={forzar ? 'notice' : 'error'}>
      <strong>{forzar ? 'Se confirmará como excepción:' : 'Esta ruta se sale de las reglas:'}</strong>
      <ul>{problemas.map(p => <li key={p}>{p}</li>)}</ul>
      <label className="excepcion"><input type="checkbox" checked={forzar} disabled={guardando} onChange={e => onForzar(e.target.checked)}/> Confirmar igual, como excepción (queda registrado)</label>
    </div>}

    {paraAgregar.length > 0 && <fieldset className="agregar-previa">
      <legend>Agregar un pedido pendiente sin recalcular</legend>
      <p className="muted">Solo pedidos con ubicación. Entra al final de la ruta que elijas; después puedes arrastrarlo a su lugar.</p>
      <div className="agregar-fila">
        <select aria-label="Pedido para agregar" value={agregarId} disabled={guardando} onChange={e => setAgregarId(e.target.value)}>
          <option value="">Elige un pedido…</option>
          {paraAgregar.map(p => <option key={p.pedido_id} value={p.pedido_id}>#{p.pedido_id} · {p.cliente_nombre} · {p.direccion_texto || 'sin dirección'}</option>)}
        </select>
        {conViajes.length > 0 && <select aria-label="Ruta donde agregarlo" value={agregarA} disabled={guardando} onChange={e => setAgregarA(e.target.value)}>
          <option value="">{`Ruta ${conViajes.at(-1).numero}`}</option>
          {conViajes.slice(0, -1).map(v => <option key={v.viaje} value={v.viaje}>Ruta {v.numero}</option>)}
          <option value={nueva}>Nueva ruta</option>
        </select>}
        <button type="button" disabled={guardando || !agregarId} onClick={agregar}>Agregar</button>
      </div>
    </fieldset>}

    {fuera.length > 0 && <>
      <h3>Fuera de esta ruta</h3>
      <p className="muted">No se guardan: siguen pendientes y vuelven a "Preparar ruta" para la próxima.</p>
      <ul className="paradas-previa fuera">
        {fuera.map(p => <li key={p.pedido_id}>
          <span><strong>{p.cliente_nombre || `Pedido #${p.pedido_id}`} · #{p.pedido_id}</strong><small>{p.direccion_texto || 'Sin dirección registrada'}</small></span>
          <span className="acciones-parada"><button type="button" disabled={guardando} onClick={() => onCambiar(reponer(estado, p.pedido_id))}>{numeroDe.has(p.viaje) ? `Volver a la ruta ${numeroDe.get(p.viaje)}` : 'Volver a la ruta'}</button></span>
        </li>)}
      </ul>
    </>}

    {sinResolver.length > 0 && <div className="error">
      <h3>{sinResolver.length === 1 ? '1 dirección no se pudo ubicar' : `${sinResolver.length} direcciones no se pudieron ubicar`}</h3>
      <ul>{sinResolver.map(p => <li key={p.pedido_id}>#{p.pedido_id} · {p.cliente_nombre}: {p.motivo}</li>)}</ul>
      <p>Al confirmar quedan confirmadas pero fuera de la ruta, marcadas "Dirección por revisar": corrige su ubicación y vuelve a calcular.</p>
    </div>}

    {repartidores.length > 0 && paradas.length > 0 && <fieldset className="asignar-previa">
      <legend>{viajes.length > 1 ? 'Asignar cada ruta a un repartidor' : 'Asignar la ruta a'}</legend>
      {viajes.length > 1 && <p className="muted">Puedes dar cada ruta a un repartidor distinto (un camión cada uno) o todas al mismo.</p>}
      <div className="asignar-rutas">{viajes.map(v => { const clave = claveRuta(v.numero); return <label key={clave}>{viajes.length > 1 ? (v.numero != null ? `Ruta ${v.numero}` : 'Sin ruta') : 'Repartidor'}<select value={eleccion[clave] || ''} disabled={guardando} onChange={e => onRepartidor(clave, e.target.value)}><option value="">Sin asignar</option>{repartidores.map(r => <option key={r.id} value={r.id}>{r.nombre}</option>)}</select></label>; })}</div>
    </fieldset>}
    {error && <div role="alert" className="error"><strong>{error.mensaje}</strong>{error.detalles?.length > 0 && <ul>{error.detalles.map(d => <li key={d}>{d}</li>)}</ul>}
      {error.permiteExcepcion && !problemas.length && <label className="excepcion"><input type="checkbox" checked={forzar} disabled={guardando} onChange={e => onForzar(e.target.checked)}/> Confirmar igual, como excepción (queda registrado)</label>}</div>}
    <div className="actions">
      <button type="button" onClick={onCancelar} disabled={guardando}>Cancelar</button>
      {error && <button type="button" onClick={onRecalcular} disabled={guardando}>Volver a calcular</button>}
      <button type="button" className="primary" disabled={guardando || !puedeConfirmar(estado, forzar)} onClick={onConfirmar}>
        {guardando ? 'Guardando…' : paradas.length ? `Confirmar ruta (${paradasTexto(paradas.length)})` : 'Confirmar y marcar para revisión'}
      </button>
    </div>
  </section></div>, document.body);
}

// Un viaje: su encabezado (número, peso y dónde termina) y sus paradas, que se ordenan arrastrando
// dentro del viaje. La numeración parte de 1 en cada viaje, como orden_entrega.
function ViajePrevia({ viaje, viajes, nueva, guardando, onMover, onSacar, onCambiarViaje, onVer }) {
  const { paradas } = viaje;
  const { propsFila, propsManilla } = useArrastre(paradas.length, onMover, { deshabilitado: guardando });
  const titulo = encabezadoViaje({ ...viaje, viaje: viaje.numero });
  const prefijo = viaje.numero != null ? `de la ruta ${viaje.numero} ` : '';
  return <>
    {titulo && <h4 className="viaje-titulo">{titulo}</h4>}
    <ol className="paradas-previa">
      {paradas.map((p, i) => <li key={p.pedido_id} {...propsFila(i)}>
        <button {...propsManilla(i, p.cliente_nombre || `pedido ${p.pedido_id}`)}>⠿</button>
        <NumeroParada numero={i + 1} parada={p} nombre={p.cliente_nombre || `pedido ${p.pedido_id}`} onVer={() => onVer(p.pedido_id)}/>
        <span><strong>{p.cliente_nombre || `Pedido #${p.pedido_id}`} · #{p.pedido_id}</strong><small>{p.direccion_texto || 'Sin dirección registrada'}{Number.isFinite(p.peso_kg) && ` · ${p.peso_kg} kg`}</small></span>
        <span className="acciones-parada">
          {viaje.viaje != null && <select aria-label={`Ruta del pedido ${p.pedido_id}`} value={viaje.viaje} disabled={guardando} onChange={e => onCambiarViaje(p.pedido_id, Number(e.target.value))}>
            {viajes.map(v => <option key={v.viaje} value={v.viaje}>Ruta {v.numero}</option>)}
            <option value={nueva}>Nueva ruta</option>
          </select>}
          <a className="boton" href={enlacePunto(p)} target="_blank" rel="noopener noreferrer" aria-label={`Abrir en Google Maps la parada ${i + 1} ${prefijo}`.trim()}>Google Maps</a>
          <button type="button" aria-label={`Sacar de la ruta el pedido ${p.pedido_id}`} disabled={guardando} onClick={() => onSacar(p.pedido_id)}>Sacar</button>
        </span>
      </li>)}
    </ol>
  </>;
}
