import React, { useEffect, useState } from 'react';
import { api } from './api';
import { DIAS_REPARTO, cambiosCliente, clienteForm, elegirComuna, nuevoCliente, sectoresDeComuna } from './clientes';
import { enlaceMapa } from './planificacion';
import { FORMATOS_BIDON } from './registroEntrega';
import { rutaSugerencia, textoSugerencia } from './sugerenciaDia';

const nombreCompleto = c => [c.nombre, c.apellido_paterno, c.apellido_materno].filter(Boolean).join(' ');

// Crear (cliente = null) o editar un cliente. El bot de WhatsApp solo atiende a clientes ya registrados,
// así que este formulario es la forma de dar de alta a uno nuevo.
export default function FormCliente({ cliente, clientes, onClose, onSaved }) {
  const nuevo = !cliente;
  const [form, setForm] = useState(() => clienteForm(cliente || {}));
  const [tipos, setTipos] = useState([]);
  const [comunas, setComunas] = useState([]);
  const [sectores, setSectores] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sugerencia, setSugerencia] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const cargar = (ruta, guardar, que) => api(ruta, { signal: controller.signal }).then(guardar).catch(e => { if (e.name !== 'AbortError') setError(`No se pudieron cargar ${que}: ${e.message}`); });
    cargar('/tipos-cliente', setTipos, 'los tipos de cliente');
    cargar('/comunas', setComunas, 'las comunas');
    cargar('/sectores', setSectores, 'los sectores');
    return () => controller.abort();
  }, []);
  // Historia #93: al elegir comuna o sector se pide el día sugerido. Si falla, simplemente no se muestra.
  const rutaDia = rutaSugerencia(form, cliente?.id);
  useEffect(() => {
    setSugerencia(null);
    if (!rutaDia) return;
    const controller = new AbortController();
    api(rutaDia, { signal: controller.signal })
      .then(setSugerencia)
      .catch(() => {});
    return () => controller.abort();
  }, [rutaDia]);

  const resultado = nuevo ? nuevoCliente(form, clientes) : cambiosCliente(cliente, form, clientes);
  const set = (key, value) => setForm(f => ({ ...f, [key]: value }));
  const field = (key, label, props) => <label>{label}<input value={form[key]} onChange={e => set(key, e.target.value)} {...props}/></label>;
  const check = (key, label) => <label className="check"><input type="checkbox" checked={form[key]} onChange={e => set(key, e.target.checked)}/>{label}</label>;
  // Si el valor guardado ya no está en la lista (o la lista no cargó), se conserva como opción.
  const actual = (lista, id, texto) => id != null && !lista.some(x => x.id === id) && <option value={id}>{texto}</option>;

  async function submit(e) {
    e.preventDefault();
    if (resultado.error) return setError(resultado.error);
    if (!nuevo && !Object.keys(resultado.cambios).length) return onClose();
    setBusy(true); setError('');
    try {
      const guardado = nuevo
        ? await api('/clientes', { method: 'POST', body: JSON.stringify(resultado.datos) })
        : await api(`/clientes/${cliente.id}`, { method: 'PATCH', body: JSON.stringify(resultado.cambios) });
      onSaved(guardado);
    } catch (e) { setError(e.message); setBusy(false); }
  }

  return <div className="modal" role="dialog" aria-modal="true" aria-label={nuevo ? 'Nuevo cliente' : 'Editar cliente'}><section className="form-cliente"><form onSubmit={submit} noValidate>
    <header className="ficha-cabecera"><div><h2>{nuevo ? 'Nuevo cliente' : nombreCompleto(cliente)}</h2><p>{nuevo ? 'El bot de WhatsApp solo atiende a clientes registrados: desde que lo guardes, podrá pedir con este número.' : `Editar cliente #${cliente.id}`}</p></div></header>
    <h3 className="grupo-form">Contacto</h3>
    <div className="campos">
      {field('nombre', 'Nombre', { required: true, autoFocus: true })}{field('apellido_paterno', 'Apellido paterno')}{field('apellido_materno', 'Apellido materno')}
      {field('telefono', 'Teléfono (celular)', { required: true, inputMode: 'tel', placeholder: '9 1234 5678' })}
    </div>
    {resultado.aviso && <p className="notice">{resultado.aviso}</p>}
    <h3 className="grupo-form">Dirección</h3>
    {field('direccion', 'Dirección', { placeholder: 'Calle y número, depto o block' })}
    {field('coordenadas', 'Coordenadas (latitud, longitud)', { inputMode: 'decimal', placeholder: '-33.0458, -71.6197' })}
    <p className="muted ayuda-coordenadas">Opcional. Sin coordenadas, se busca por la dirección al calcular la ruta. {form.direccion.trim() && <a href={enlaceMapa(form.direccion.trim())} target="_blank" rel="noopener noreferrer">Buscar en Google Maps</a>}</p>
    <div className="campos">
      <label>Comuna<select value={form.comuna_id} required={nuevo} onChange={e => setForm(f => elegirComuna(f, e.target.value, sectores))}><option value="">{nuevo ? 'Elige una comuna' : 'Sin asignar'}</option>{actual(comunas, cliente?.comuna_id, cliente?.comuna_nombre || `Comuna ${cliente?.comuna_id}`)}{comunas.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}</select></label>
      <label>Sector (opcional)<select value={form.sector_id} disabled={!form.comuna_id} onChange={e => set('sector_id', e.target.value)}><option value="">{form.comuna_id ? 'Sin sector' : 'Elige primero la comuna'}</option>{form.sector_id && !sectoresDeComuna(sectores, form.comuna_id).some(s => String(s.id) === form.sector_id) && <option value={form.sector_id}>{`Sector ${form.sector_id}`}</option>}{sectoresDeComuna(sectores, form.comuna_id).map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}</select></label>
    </div>
    <h3 className="grupo-form">Reparto</h3>
    <div className="campos">
      <label>Día de reparto<select value={form.dia_reparto} onChange={e => set('dia_reparto', e.target.value)}><option value="">Sin asignar</option>{DIAS_REPARTO.map(([valor, texto]) => <option key={valor} value={valor}>{texto}</option>)}</select>
        {sugerencia && <span className="sugerencia-dia" role="status">
          {textoSugerencia(sugerencia)}
          {sugerencia.dia_reparto && sugerencia.dia_reparto !== form.dia_reparto && (
            <button type="button" onClick={() => set('dia_reparto', sugerencia.dia_reparto)}>Usar</button>
          )}
        </span>}
      </label>
      <label>Bidón de 20 L<select value={form.formato_bidon} onChange={e => set('formato_bidon', e.target.value)}>{FORMATOS_BIDON.map(([valor, texto]) => <option key={valor} value={valor}>{texto}</option>)}</select></label>
      <label>Tipo de cliente<select value={form.tipo_cliente_id} onChange={e => set('tipo_cliente_id', e.target.value)}><option value="">Sin asignar</option>{actual(tipos, cliente?.tipo_cliente_id, cliente?.tipo_cliente_nombre || `Tipo ${cliente?.tipo_cliente_id}`)}{tipos.map(t => <option key={t.id} value={t.id}>{t.nombre}</option>)}</select></label>
    </div>
    <h3 className="grupo-form">Estado y mensajes</h3>
    {check('activo', 'Cliente activo')}{check('opt_out_whatsapp', 'No desea recibir recordatorios por WhatsApp')}
    {!form.dia_reparto && form.activo && !form.opt_out_whatsapp && <p className="muted">Sin día de reparto no recibe el recordatorio del día anterior.</p>}
    {!nuevo && form.direccion.trim() !== (cliente.direccion || '') && !('latitud' in (resultado.cambios || {})) && cliente.latitud != null && <p className="notice">Al cambiar la dirección se borran las coordenadas guardadas, salvo que escribas las nuevas.</p>}
    {error && <p role="alert" className="error">{error}</p>}
    <div className="actions"><button type="button" onClick={onClose} disabled={busy}>Cancelar</button><button className="primary" disabled={busy}>{busy ? 'Guardando…' : nuevo ? 'Crear cliente' : 'Guardar cambios'}</button></div>
  </form></section></div>;
}
