import React, { useEffect, useState } from 'react';
import { api } from './api';
import { cuerpoPrecios, formPrecios, textoSaldo } from './empresas';
import { fechaCorta } from './fechas';

const dinero = n => new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }).format(n);

// Ficha del cliente (empresas): precio propio por producto y bidones de 20 L prestados.
export default function CondicionesEmpresa({ clienteId }) {
  const [datos, setDatos] = useState(null);
  const [productos, setProductos] = useState([]);
  const [form, setForm] = useState(null);
  const [saldo, setSaldo] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([api(`/empresas/${clienteId}`, { signal: controller.signal }), api('/productos', { signal: controller.signal })])
      .then(([d, p]) => { setDatos(d); setProductos(Array.isArray(p) ? p : []); })
      .catch(e => { if (e.name !== 'AbortError') setError(e.message); });
    return () => controller.abort();
  }, [clienteId]);

  async function guardar(accion, ok) {
    setOcupado(true); setError(''); setAviso('');
    try { setDatos(await accion()); setAviso(ok); return true; }
    catch (e) { setError(e.message); return false; }
    finally { setOcupado(false); }
  }

  async function guardarPrecios(e) {
    e.preventDefault();
    const cuerpo = cuerpoPrecios(form);
    if (cuerpo.error) return setError(cuerpo.error);
    if (await guardar(() => api(`/empresas/${clienteId}/precios`, { method: 'PUT', body: JSON.stringify(cuerpo) }), 'Precios guardados. Se aplican a los pedidos nuevos.')) setForm(null);
  }

  async function guardarSaldo(e) {
    e.preventDefault();
    const n = String(saldo).trim();
    if (!/^-?\d{1,5}$/.test(n)) return setError('Escribe el número de bidones que tiene la empresa.');
    if (await guardar(() => api(`/empresas/${clienteId}/saldo-bidones`, { method: 'PUT', body: JSON.stringify({ saldo: Number(n) }) }), 'Saldo corregido.')) setSaldo(null);
  }

  if (error && !datos) return <p role="alert" className="error">{error}</p>;
  if (!datos) return <p role="status">Cargando condiciones de la empresa…</p>;
  return <section className="condiciones-empresa">
    <h3>Precios de la empresa</h3>
    {form === null ? <>
      {datos.precios.length ? <ul className="precios-empresa">{datos.precios.map(p => <li key={p.producto_id}>
        <span>{p.producto_nombre}</span><strong>{dinero(p.precio)}</strong><small className="muted">normal {dinero(p.precio_normal)}</small>
      </li>)}</ul> : <p className="muted">Paga los precios normales.</p>}
      <button type="button" disabled={ocupado} onClick={() => { setAviso(''); setError(''); setForm(formPrecios(productos, datos.precios)); }}>Cambiar precios</button>
    </> : <form onSubmit={guardarPrecios} className="form-precios-empresa">
      <p className="muted">Deja vacío para cobrar el precio normal. Se aplica a los pedidos nuevos (panel, WhatsApp y repartidor).</p>
      {form.map((f, i) => <label key={f.productoId}>{f.nombre}<small className="muted">normal {dinero(f.normal)}</small>
        <input inputMode="numeric" placeholder={String(f.normal)} value={f.precio} disabled={ocupado} onChange={e => { const v = e.target.value; setForm(x => x.map((y, j) => (j === i ? { ...y, precio: v } : y))); }}/>
      </label>)}
      <div className="actions"><button type="button" disabled={ocupado} onClick={() => setForm(null)}>Cancelar</button><button className="primary" disabled={ocupado}>{ocupado ? 'Guardando…' : 'Guardar precios'}</button></div>
    </form>}

    <h3>Bidones de 20 L prestados</h3>
    <p className="saldo-bidones"><strong>{datos.saldo_bidones}</strong> {textoSaldo(datos.saldo_bidones)}</p>
    {saldo === null ? <button type="button" disabled={ocupado} onClick={() => { setAviso(''); setError(''); setSaldo(String(datos.saldo_bidones)); }}>Corregir saldo</button>
      : <form onSubmit={guardarSaldo} className="form-saldo">
        <label>Bidones que tiene la empresa ahora<input inputMode="numeric" value={saldo} disabled={ocupado} onChange={e => setSaldo(e.target.value)}/></label>
        <div className="actions"><button type="button" disabled={ocupado} onClick={() => setSaldo(null)}>Cancelar</button><button className="primary" disabled={ocupado}>Guardar saldo</button></div>
      </form>}
    {datos.movimientos.length > 0 && <div className="table"><table className="tabla-movil">
      <thead><tr><th>Pedido</th><th>Fecha</th><th className="num">Llenos dejados</th><th className="num">Vacíos recibidos</th></tr></thead>
      <tbody>{datos.movimientos.map(m => <tr key={m.pedido_id}>
        <td data-label="Pedido">#{m.pedido_id}</td>
        <td data-label="Fecha">{m.fecha ? fechaCorta(m.fecha) : '—'}</td>
        <td data-label="Llenos" className="num">{m.llenos}</td>
        <td data-label="Vacíos" className={`num${m.vacios < m.llenos ? ' falta' : ''}`}>{m.vacios}</td>
      </tr>)}</tbody>
    </table></div>}
    {aviso && <p role="status" className="ok">{aviso}</p>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}
