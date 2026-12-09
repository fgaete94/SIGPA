import React, { useEffect, useMemo, useState } from 'react';
import { asignacionesPorRepartidor, nombreRutas } from './asignacionRutas';
import { DIAS_REPARTO } from './clientes';
import { SIN_DIA, diaHoy } from './agrupacionDespacho';
import { api } from './api';
import { confirmar as pedirConfirmacion } from './confirmar';
import { ETIQUETA_ESTADO } from './estados';
import { fechaCorta as fecha } from './fechas';
import { RUTA_MAX_PEDIDOS, alternarSeleccion, detallesErrorRuta, enlaceMapa, leerCoordenadas } from './planificacion';
import { datosConfirmar, estadoVistaPrevia } from './vistaPrevia';
import { LIMITE_SIN_UBICACION, desmarcarVisibles, enriquecerPendientes, filtrarPendientes, marcarVisibles, opcionesSeleccion, sinUbicacionEn } from './seleccionRuta';
import { CAPACIDAD_KG, MAX_VIAJES, kilos, pesoLibre, resumenPeso } from './viajes';
import VistaPreviaRuta from './VistaPreviaRuta';

// Pestaña Rutas: elegir pedidos (máx. RUTA_MAX_PEDIDOS), corregir la ubicación de los que n8n no pudo
// ubicar (#107, #113) y calcular la ruta con POST /rutas/planificar en vista previa: se revisa y se guarda con
// POST /rutas/confirmar (#87). El orden guardado se ve en RutaEnCurso (#85).
const nombreDia = d => (d === SIN_DIA ? 'Sin día de reparto' : DIAS_REPARTO.find(([v]) => v === d)?.[1] || d);

export default function Rutas({ pendientes, clientes = [], busy, onActualizar, onPlanificando }) {
  // #81: armar la ruta por día de reparto y comuna del cliente.
  const [dia, setDia] = useState('');
  const [comuna, setComuna] = useState('');
  const lista = useMemo(() => enriquecerPendientes(pendientes, clientes), [pendientes, clientes]);
  const { dias, comunas } = opcionesSeleccion(lista, dia);
  const visibles = filtrarPendientes(lista, { dia, comuna });
  const hoy = diaHoy();
  const [selected, setSelected] = useState([]);
  const [result, setResult] = useState(null);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState(null);
  const [corrigiendo, setCorrigiendo] = useState(null);
  const [aviso, setAviso] = useState('');
  const [vista, setVista] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [errorVista, setErrorVista] = useState(null);
  // Excepción: confirmar una ruta que se pasa del peso o de las vueltas máximas.
  const [forzar, setForzar] = useState(false);
  // A quién se le asigna cada ruta al confirmarla ({ [número de ruta]: repartidorId }). Es opcional:
  // también se puede asignar en "Ruta en curso".
  const [repartidores, setRepartidores] = useState([]);
  const [eleccion, setEleccion] = useState({});
  // Dejar pedidos fuera de la ruta sin borrarlos: pasan a "No entregados" y se reagendan desde Pedidos.
  const [apartando, setApartando] = useState(false);
  // Se pregunta antes de calcular: si la última ruta termina en la casa del chofer, n8n la ordena hacia allá.
  const [casa, setCasa] = useState(null);
  async function apartar(ids) {
    if (!ids.length) return;
    const texto = ids.length === 1 ? `el pedido #${ids[0]}` : `los ${ids.length} pedidos marcados`;
    if (!(await pedirConfirmacion(`¿Dejar ${texto} para después? Sale de "Preparar ruta" y queda en Pedidos › No entregados, donde lo puedes reagendar cuando quieras.`, { titulo: 'Dejar para después', aceptar: 'Sí, dejar para después' }))) return;
    setApartando(true); setError(null); setAviso('');
    try {
      await api('/pedidos/apartar', { method: 'POST', body: JSON.stringify({ ids }) });
      setSelected(s => s.filter(id => !ids.includes(id)));
      setAviso(ids.length === 1 ? `Pedido #${ids[0]} pasó a No entregados.` : `${ids.length} pedidos pasaron a No entregados.`);
      onActualizar();
    } catch (e) { setError(`No se pudo dejar para después: ${e.message}`); }
    finally { setApartando(false); }
  }
  useEffect(() => { api('/repartidores').then(setRepartidores).catch(() => setRepartidores([])); }, []);
  // Al actualizar la lista se descartan los pedidos seleccionados que ya no son planificables.
  useEffect(() => { setSelected(ids => ids.filter(id => pendientes.some(p => p.pedido_id === id))); }, [pendientes]);

  const lleno = selected.length >= RUTA_MAX_PEDIDOS;
  const porRevisar = pendientes.filter(p => p.motivo_revision_direccion).length;
  const sinUbicacionElegidos = sinUbicacionEn(lista, selected);
  // EP-04: el peso de lo marcado dice cuántos viajes hará el camión como mínimo (lo reparte n8n).
  const conPesos = lista.some(p => 'peso_kg' in p);
  const peso = resumenPeso(lista.filter(p => selected.includes(p.pedido_id)));
  // Solo se puede marcar lo que el cálculo puede repartir: hasta RUTA_MAX_PEDIDOS y lo que cabe en las vueltas del día.
  const libre = conPesos ? pesoLibre(peso.total) : Infinity;
  const noCabe = p => conPesos && Number.isFinite(p.peso_kg) && p.peso_kg > libre;
  function marcar() {
    const r = marcarVisibles(selected, visibles, RUTA_MAX_PEDIDOS, libre);
    setSelected(r.ids);
    setAviso([
      r.agregados === 1 ? 'Se marcó 1 pedido.' : `Se marcaron ${r.agregados} pedidos.`,
      r.sinCupo ? `${r.sinCupo} no caben: el máximo por planificación es ${RUTA_MAX_PEDIDOS}.` : '',
      r.sinCarga ? `${r.sinCarga} no ${r.sinCarga === 1 ? 'cabe' : 'caben'} en el camión: ya se llenan las ${MAX_VIAJES} rutas del día (${kilos(CAPACIDAD_KG * MAX_VIAJES)}).` : '',
      r.porRevisar ? `${r.porRevisar} con la dirección por revisar ${r.porRevisar === 1 ? 'quedó' : 'quedaron'} fuera: corrige su ubicación primero.` : '',
      r.sinPeso ? `${r.sinPeso} sin peso calculable ${r.sinPeso === 1 ? 'quedó' : 'quedaron'} fuera: no se pueden planificar hasta que sus productos tengan peso.` : '',
    ].filter(Boolean).join(' '));
  }

  // #87: calcular no guarda nada; la ruta se revisa en la vista previa y se guarda al confirmar.
  async function calcular() {
    setPlanning(true); onPlanificando(true); setError(null); setAviso(''); setResult(null); setVista(null); setErrorVista(null);
    const pesos = Object.fromEntries(pendientes.map(p => [p.pedido_id, p.peso_kg]));
    try { setVista({ ...estadoVistaPrevia(await api('/rutas/planificar', { method: 'POST', body: JSON.stringify({ pedido_ids: selected, vista_previa: true, termina_en_casa: casa }) }), pesos), casa }); }
    catch (e) { setError({ mensaje: e.message, detalles: detallesErrorRuta(e) }); onPlanificando(false); }
    finally { setPlanning(false); }
  }
  function cerrarVista() { setVista(null); setErrorVista(null); setForzar(false); onPlanificando(false); }
  async function confirmar() {
    setGuardando(true); setErrorVista(null);
    try {
      const datos = datosConfirmar(vista, forzar);
      const respuesta = await api('/rutas/confirmar', { method: 'POST', body: JSON.stringify(datos) });
      // La ruta ya quedó guardada: si falla una asignación se avisa, sin volver atrás.
      const asignadas = [], sinAsignar = [];
      // El backend numera a continuación de las rutas que siguen en curso: las asignaciones usan esos números.
      const desde = (respuesta.vueltas_desde ?? 1) - 1;
      for (const a of asignacionesPorRepartidor(datos.paradas, eleccion)) {
        const nombre = repartidores.find(r => r.id === a.repartidor_id)?.nombre || `repartidor ${a.repartidor_id}`;
        const texto = `${nombreRutas(a.rutas.map(n => (n == null ? n : n + desde)))} a ${nombre}`;
        try { await api('/rutas/asignar', { method: 'POST', body: JSON.stringify({ repartidor_id: a.repartidor_id, pedido_ids: a.pedido_ids }) }); asignadas.push(texto); }
        catch { sinAsignar.push(texto); }
      }
      setResult({ ...respuesta, asignadas, sinAsignar, desde });
      setEleccion({});
      setSelected([]); cerrarVista(); onActualizar();
    } catch (e) { setErrorVista({ mensaje: e.message, detalles: detallesErrorRuta(e), permiteExcepcion: !!e.detalle?.permite_excepcion }); }
    finally { setGuardando(false); }
  }

  return <>
    <section className="no-print preparar-vista">
      <div className="title"><h2>Preparar ruta</h2><span className={`contador${lleno ? ' lleno' : ''}`} aria-live="polite">{selected.length} / {RUTA_MAX_PEDIDOS} pedidos</span></div>
      <p className="preparar-ayuda">Marca los pedidos que van en la ruta y calcúlala. Antes de guardarla puedes revisar y cambiar el orden.</p>
      {porRevisar > 0 && <p className="notice">{porRevisar === 1 ? 'Hay 1 pedido' : `Hay ${porRevisar} pedidos`} con la dirección por revisar: corrige su ubicación para que entren a la próxima ruta.</p>}
      <div className="filters filtros-ruta">
        <select aria-label="Día de reparto" value={dia} onChange={e => { setDia(e.target.value); setComuna(''); }}>
          <option value="">Todos los días ({lista.length})</option>
          {dias.map(([d, n]) => <option key={d} value={d}>{nombreDia(d)}{d === hoy ? ' · hoy' : ''} ({n})</option>)}
        </select>
        <select aria-label="Comuna" value={comuna} onChange={e => setComuna(e.target.value)}>
          <option value="">Todas las comunas{dia ? ' del día' : ''}</option>
          {comunas.map(([c, n]) => <option key={c} value={c}>{c} ({n})</option>)}
        </select>
        <button disabled={planning || !visibles.length} onClick={marcar}>Marcar los {visibles.length} visibles</button>
        <button disabled={planning || !visibles.some(p => selected.includes(p.pedido_id))} onClick={() => { setSelected(ids => desmarcarVisibles(ids, visibles)); setAviso(''); }}>Desmarcar visibles</button>
        <button disabled={planning || apartando || !selected.length} title="Pasan a Pedidos › No entregados, para reagendarlos después" onClick={() => apartar(selected)}>{apartando ? 'Guardando…' : `Dejar marcados para después${selected.length ? ` (${selected.length})` : ''}`}</button>
      </div>
      {aviso && <p role="status" className="ok">{aviso}</p>}
      {conPesos && peso.excedido && <p className="notice">Lo marcado supera el máximo por planificación ({kilos(CAPACIDAD_KG * MAX_VIAJES)}, {MAX_VIAJES} rutas): desmarca pedidos y déjalos para otra planificación.</p>}
      {peso.sobreCapacidad.length > 0 && <p className="notice">{peso.sobreCapacidad.map(p => `#${p.pedido_id}`).join(', ')} {peso.sobreCapacidad.length === 1 ? 'pesa' : 'pesan'} más de lo que carga el camión ({kilos(CAPACIDAD_KG)}) por sí {peso.sobreCapacidad.length === 1 ? 'solo' : 'solos'}: no se puede planificar así.</p>}
      {conPesos && peso.sinPeso.length > 0 && selected.length > 0 && <p className="notice">{peso.sinPeso.map(p => `#${p.pedido_id}`).join(', ')} no {peso.sinPeso.length === 1 ? 'tiene' : 'tienen'} peso calculable (algún producto sin peso registrado): {peso.sinPeso.length === 1 ? 'desmárcalo' : 'desmárcalos'} o la ruta no se podrá calcular.</p>}
      {sinUbicacionElegidos > LIMITE_SIN_UBICACION && <p className="notice">{sinUbicacionElegidos} de los pedidos marcados no tienen ubicación: el servicio de rutas tendría que buscarlos todos y podría no alcanzar a responder. Calcula en dos tandas o corrige primero algunas ubicaciones.</p>}
      {visibles.map(p => <div className="parada" key={p.pedido_id}>
        <div className="stop">
          <input id={`pedido-${p.pedido_id}`} type="checkbox" disabled={planning || (!selected.includes(p.pedido_id) && (lleno || noCabe(p)))} title={!selected.includes(p.pedido_id) && noCabe(p) ? `No cabe: quedan ${kilos(Math.max(0, libre))} en las ${MAX_VIAJES} rutas del día` : undefined} checked={selected.includes(p.pedido_id)} onChange={e => setSelected(ids => alternarSeleccion(ids, p.pedido_id, e.target.checked))}/>
          <label htmlFor={`pedido-${p.pedido_id}`}>
            <strong>#{p.pedido_id} · {p.cliente_nombre}</strong>
            <span className="etiquetas"><span className={`badge ${p.estado}`}>{ETIQUETA_ESTADO[p.estado] || p.estado}</span>{p.requiere_revision && <span className="badge requiere-revision" title={p.motivo_revision || undefined}>Requiere revisión</span>}{p.motivo_revision_direccion ? <span className="badge revisar">Dirección por revisar</span> : p.sinUbicacion && <span className="badge sin-ubicacion" title="Al calcular, el servicio de rutas buscará la dirección en el mapa">Sin ubicación</span>}{p.peso_kg === null && <span className="badge revisar" title="Algún producto del pedido no tiene peso registrado">Sin peso</span>}</span>
            <small>{p.direccion_texto || 'Sin dirección'} · {p.comuna} · {nombreDia(p.dia)} · {fecha(p.creado_en)}{Number.isFinite(p.peso_kg) && ` · ${kilos(p.peso_kg)}`}</small>
            {p.motivo_revision_direccion && <small className="motivo">Motivo: {p.motivo_revision_direccion}</small>}
          </label>
          <button className="boton-apartar" disabled={planning || apartando} title="Pasa a Pedidos › No entregados" onClick={() => apartar([p.pedido_id])}>Dejar para después</button>
          {p.motivo_revision_direccion && corrigiendo !== p.pedido_id && <button onClick={() => { setCorrigiendo(p.pedido_id); setAviso(''); }}>Corregir ubicación</button>}
        </div>
        {corrigiendo === p.pedido_id && <CorregirUbicacion pedido={p} onCancelar={() => setCorrigiendo(null)} onGuardado={() => { setCorrigiendo(null); setAviso(`Ubicación del pedido #${p.pedido_id} guardada. Ya puede entrar en la próxima ruta.`); onActualizar(); }}/>}
      </div>)}
      {!pendientes.length && <p>No hay pedidos pendientes.</p>}
      {pendientes.length > 0 && !visibles.length && <p>No hay pedidos pendientes con estos filtros.</p>}
      {lleno && <p className="muted">Llegaste al máximo de {RUTA_MAX_PEDIDOS} pedidos por planificación. Desmarca alguno para elegir otro.</p>}
      {error && <div role="alert" className="error"><strong>{error.mensaje}</strong><ul>{error.detalles.map(d => <li key={d}>{d}</li>)}</ul></div>}
      {/* La carga del camión: cuántos pedidos y kilos van marcados, y cuántas cargas (rutas) llenan. */}
      <div className="carga-camion" aria-live="polite">
        <p className="carga-datos"><b>{selected.length}</b> de {RUTA_MAX_PEDIDOS} pedidos{conPesos && <> · <b>{kilos(peso.total)}</b></>}</p>
        {conPesos && <div className={`carga-medidor${peso.excedido ? ' excedido' : ''}`} role="img" aria-label={peso.excedido ? `Lo marcado supera ${MAX_VIAJES} cargas del camión` : `Lo marcado llena ${selected.length ? peso.viajes : 0} de ${MAX_VIAJES} cargas del camión`}>
          {Array.from({ length: MAX_VIAJES }, (_, n) => {
            const lleno = Math.max(0, Math.min(1, (peso.total - n * CAPACIDAD_KG) / CAPACIDAD_KG));
            return <span key={n} className={`carga-tramo${lleno > 0 ? ' con-carga' : ''}`}><i style={{ width: `${lleno * 100}%` }}/><small>Ruta {n + 1}</small></span>;
          })}
        </div>}
        <fieldset className="pregunta-casa" disabled={planning || !!vista}>
          <legend>¿La última ruta termina en la casa del chofer?</legend>
          <label><input type="radio" name="termina-casa" checked={casa === true} onChange={() => setCasa(true)}/> Sí, ordenarla hacia su casa</label>
          <label><input type="radio" name="termina-casa" checked={casa === false} onChange={() => setCasa(false)}/> No, vuelve a la planta</label>
        </fieldset>
        <button className="primary" disabled={!selected.length || planning || busy || !!vista || casa === null} title={casa === null ? 'Responde primero si la última ruta termina en la casa del chofer' : undefined} onClick={calcular}>{planning ? 'Calculando… (puede tardar hasta 2 minutos)' : `Calcular ruta (${selected.length})`}</button>
      </div>
    </section>
    {vista && <VistaPreviaRuta estado={vista} pendientes={lista} forzar={forzar} onForzar={setForzar} onCambiar={setVista} onCancelar={cerrarVista} onConfirmar={confirmar} onRecalcular={calcular} guardando={guardando} error={errorVista} repartidores={repartidores} eleccion={eleccion} onRepartidor={(clave, valor) => setEleccion(e => ({ ...e, [clave]: valor }))}/>}
    {result && <section className="no-print">
      <div className="title"><h2>Última planificación</h2><button onClick={() => setResult(null)}>Ocultar</button></div>
      <p role="status" className="ok">Se confirmaron {result.pedidos_confirmados} pedidos: {result.ruta.length}{result.viajes?.length > 1 ? ` en ${result.viajes.length} rutas` : ' en la ruta'}{result.sin_resolver?.length ? ` y ${result.sin_resolver.length} sin ubicación` : ''}.{result.ruta.length ? ' El orden quedó guardado y se ve en "Ruta en curso".' : ' Ninguno entró a la ruta: quedaron marcados para revisar su dirección.'}</p>
      {result.desde > 0 && <p role="status" className="ok">Como ya había rutas en curso, estas quedaron a continuación: desde la Ruta {result.desde + 1}.</p>}
      {result.excepciones?.length > 0 && <p role="status" className="notice">Confirmada como excepción: {result.excepciones.join(' ')}</p>}
      {result.asignadas?.length > 0 && <p role="status" className="ok">Asignada: {result.asignadas.join('; ')}. Cada repartidor ya ve su ruta en el celular.</p>}
      {result.sinAsignar?.length > 0 && <p role="alert" className="notice">La ruta quedó guardada, pero no se pudo asignar: {result.sinAsignar.join('; ')}. Asígnala en "Ruta en curso".</p>}
      {result.sin_resolver?.length > 0 && <div className="error"><h3>Pedidos sin ubicación resuelta</h3>{result.sin_resolver.map(p => <p key={p.pedido_id}>#{p.pedido_id} · {p.cliente_nombre}: {p.motivo}</p>)}<p>Quedaron confirmados pero fuera de la ruta. Aparecen en "Preparar ruta" como "Dirección por revisar": corrige su ubicación y vuelve a planificar.</p></div>}
      {result.confirmados_con_orden_fuera_de_solicitud?.length > 0 && <p className="notice">Hay {result.confirmados_con_orden_fuera_de_solicitud.length} pedidos confirmados con orden de otras planificaciones: aparecen mezclados en "Ruta en curso".</p>}
    </section>}
  </>;
}

// Historia #113: la ejecutiva busca la dirección en Google Maps, copia las coordenadas y las pega aquí.
function CorregirUbicacion({ pedido, onCancelar, onGuardado }) {
  const [texto, setTexto] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function guardar(e) {
    e.preventDefault();
    const coordenadas = leerCoordenadas(texto);
    if (coordenadas.error) return setError(coordenadas.error);
    setBusy(true); setError('');
    try { await api(`/pedidos/${pedido.pedido_id}/coordenadas`, { method: 'POST', body: JSON.stringify(coordenadas) }); onGuardado(); }
    catch (e) { setError(e.message); setBusy(false); }
  }
  return <form className="coordenadas" onSubmit={guardar}>
    <ol>
      <li>Abre la dirección en <a href={enlaceMapa(pedido.direccion_texto || pedido.cliente_nombre || '')} target="_blank" rel="noopener noreferrer">Google Maps</a> y ubica la casa.</li>
      <li>Haz clic derecho sobre ella (en el celular, mantenla presionada): las coordenadas aparecen arriba del menú y se copian al hacerles clic.</li>
      <li>Pégalas aquí y guarda.</li>
    </ol>
    <label>Coordenadas (latitud, longitud)<input autoFocus inputMode="decimal" placeholder="-33.0458, -71.6197" value={texto} onChange={e => setTexto(e.target.value)} disabled={busy}/></label>
    {error && <p role="alert" className="error">{error}</p>}
    <div className="actions"><button type="button" onClick={onCancelar} disabled={busy}>Cancelar</button><button className="primary" disabled={busy || !texto.trim()}>{busy ? 'Guardando…' : 'Guardar ubicación'}</button></div>
  </form>;
}
