import React from 'react';
import { ATAJOS_NOTA, NOTA_MAX, agregarAtajo } from './pedidos';

// Comentario del pedido: lo que pide el cliente (bidón con manilla, dejar de poli, horario).
// Lo ven el panel y el repartidor en su parada.
export default function NotaPedido({ value, onChange }) {
  return <div className="nota-pedido">
    <label>Comentario <small className="muted">(opcional)</small>
      <textarea rows={2} maxLength={NOTA_MAX} value={value} onChange={e => onChange(e.target.value)} placeholder="Ej.: bidón con manilla, dejar de poli, después de las 15 hrs"/>
    </label>
    <div className="atajos-nota" role="group" aria-label="Agregar al comentario">
      {ATAJOS_NOTA.map(a => <button type="button" key={a} onClick={() => onChange(agregarAtajo(value, a))}>+ {a}</button>)}
    </div>
  </div>;
}
