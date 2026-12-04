import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { agruparPorCliente, filtrarCobros } from './cobros';
import { textoDetalle } from './registroEntrega';
import { textoSaldo } from './empresas';
import { aFecha, fechaCorta, horaCorta } from './fechas';

const dinero = n => new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }).format(n);

// Transferencias por cobrar: pedidos entregados pagados por transferencia que aún no se confirman en la cuenta.
// El administrador los marca como pagados a mano (queda quién y cuándo) y puede deshacerlo.
export default function PorCobrar() {
  const [estado, setEstado] = useState('pendientes');
  const [cobros, setCobros] = useState(null);
  const [texto, setTexto] = useState('');
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [ocupado, setOcupado] = useState(null);
  const cargar = useCallback(() => api(`/cobros?estado=${estado}`).then(c => { setCobros(c); setError(''); }).catch(e => setError(e.message)), [estado]);
  useEffect(() => { setCobros(null); if (estado !== 'bidones') cargar(); }, [cargar, estado]);
  const grupos = useMemo(() => filtrarCobros(agruparPorCliente(cobros), texto), [cobros, texto]);
  const totalGeneral = grupos.reduce((s, g) => s + g.total, 0);

  async function marcar(clave, ids, pagado, nombre) {
    setOcupado(clave); setAviso(''); setError('');
    try {
      await api('/cobros/marcar', { method: 'POST', body: JSON.stringify({ pedido_ids: ids, pagado }) });
      setAviso(`${nombre}: ${ids.length === 1 ? 'pedido' : `${ids.length} pedidos`} ${pagado ? 'marcado(s) como pagado(s)' : 'de vuelta en por cobrar'}.`);
      await cargar();
    } catch (e) { setError(e.message); }
    finally { setOcupado(null); }
  }

  return <section className="por-cobrar-vista">
    <div className="filters">
      <div className="vistas-pedidos" role="group" aria-label="Qué cobros ver">
        <button type="button" aria-pressed={estado === 'pendientes'} onClick={() => setEstado('pendientes')}><span>Por cobrar</span></button>
        <button type="button" aria-pressed={estado === 'pagados'} onClick={() => setEstado('pagados')}><span>Pagados</span></button>
        <button type="button" aria-pressed={estado === 'bidones'} onClick={() => setEstado('bidones')}><span>Bidones prestados</span></button>
      </div>
      <input aria-label="Buscar cliente" placeholder="Buscar nombre o teléfono…" value={texto} onChange={e => setTexto(e.target.value)}/>
    </div>
    {estado === 'bidones' ? <BidonesPrestados texto={texto}/> : <>
    {error && <p role="alert" className="error">{error}</p>}
    {aviso && <p role="status" className="ok">{aviso}</p>}
    {!cobros && !error && <p role="status">Cargando…</p>}
    {cobros && !grupos.length && <p className="muted">{estado === 'pendientes' ? 'No hay transferencias por cobrar.' : 'No hay pagos registrados.'}</p>}
    {grupos.length > 0 && <p><strong>{grupos.length} {grupos.length === 1 ? 'cliente' : 'clientes'} · {dinero(totalGeneral)}</strong>{estado === 'pagados' && <small className="muted"> (últimos 500 pagos)</small>}</p>}
    {grupos.map(g => <article key={g.cliente_id} className="cobro-cliente">
      <header>
        <div><h3>{g.nombre}</h3>{g.telefono && <small>Tel: {g.telefono}</small>}</div>
        <strong>{dinero(g.total)}</strong>
        {estado === 'pendientes'
          ? <button className="primary" disabled={ocupado !== null} onClick={() => marcar(`c${g.cliente_id}`, g.pedidos.map(p => p.id), true, g.nombre)}>{ocupado === `c${g.cliente_id}` ? 'Guardando…' : g.pedidos.length > 1 ? `Marcar todo pagado (${g.pedidos.length})` : 'Marcar pagado'}</button>
          : <button disabled={ocupado !== null} onClick={() => marcar(`c${g.cliente_id}`, g.pedidos.map(p => p.id), false, g.nombre)}>{ocupado === `c${g.cliente_id}` ? 'Guardando…' : g.pedidos.length > 1 ? `Deshacer todos (${g.pedidos.length})` : 'Deshacer pago'}</button>}
      </header>
      <ul>{g.pedidos.map(p => <li key={p.id}>
        <span className="cobro-pedido">
          <span className="cobro-id">#{p.id}</span>
          <span>Entregado {p.entregado_en ? `${fechaCorta(p.entregado_en)} · ${horaCorta(aFecha(p.entregado_en))}` : '—'}</span>
          <strong className="cobro-monto">{dinero(p.total)}</strong>
          {textoDetalle(p.lineas_resumen) && <strong className="detalle-pedido">{textoDetalle(p.lineas_resumen)}</strong>}
          {p.pagado_en && <span className="muted">Pagado {fechaCorta(p.pagado_en)}{p.pagado_por ? ` por ${p.pagado_por}` : ''}</span>}
        </span>
        {g.pedidos.length > 1 && <button className="enlace" disabled={ocupado !== null} onClick={() => marcar(`p${p.id}`, [p.id], estado === 'pendientes', g.nombre)}>{ocupado === `p${p.id}` ? 'Guardando…' : estado === 'pendientes' ? 'Solo este' : 'Deshacer solo este'}</button>}
      </li>)}</ul>
    </article>)}
    </>}
  </section>;
}

// Empresas con bidones de 20 L nuestros (o con vacíos de más), según lo que informa el repartidor al entregar.
function BidonesPrestados({ texto }) {
  const [lista, setLista] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api('/empresas/bidones').then(setLista).catch(e => setError(e.message)); }, []);
  const filtro = texto.trim().toLowerCase();
  const visibles = (lista || []).filter(e => !filtro || e.nombre.toLowerCase().includes(filtro) || (e.telefono || '').includes(filtro));
  const total = visibles.reduce((s, e) => s + Math.max(0, e.saldo), 0);
  if (error) return <p role="alert" className="error">{error}</p>;
  if (!lista) return <p role="status">Cargando…</p>;
  if (!visibles.length) return <p className="muted">Ninguna empresa tiene bidones prestados. Se cuentan desde que el repartidor informa los vacíos al entregar.</p>;
  return <>
    <p><strong>{visibles.length} {visibles.length === 1 ? 'empresa' : 'empresas'} · {total} {total === 1 ? 'bidón prestado' : 'bidones prestados'}</strong></p>
    {visibles.map(e => <article key={e.cliente_id} className="cobro-cliente">
      <header>
        <div><h3>{e.nombre}</h3>{e.telefono && <small>Tel: {e.telefono}</small>}</div>
        <strong className="cobro-monto">{textoSaldo(e.saldo)}</strong>
      </header>
    </article>)}
    <p className="muted">Para ver el detalle o corregir el saldo, abre la ficha del cliente.</p>
  </>;
}
