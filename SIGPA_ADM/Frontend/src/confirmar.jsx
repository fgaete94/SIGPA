import React, { useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';

// Ventana de confirmación con el estilo de SIGPA, en vez del cuadro del navegador ("www.aguadm.cl dice…").
// Uso: if (!(await confirmar('¿Seguro?', { aceptar: 'Sí, cancelar', peligro: true }))) return;
export function confirmar(mensaje, { titulo = 'Confirmar', aceptar = 'Aceptar', cancelar = 'Volver', peligro = false } = {}) {
  return new Promise(resolve => {
    const nodo = document.createElement('div');
    document.body.appendChild(nodo);
    const raiz = createRoot(nodo);
    let cerrado = false;
    const cerrar = valor => { if (cerrado) return; cerrado = true; raiz.unmount(); nodo.remove(); resolve(valor); };
    raiz.render(<Confirmacion titulo={titulo} mensaje={mensaje} aceptar={aceptar} cancelar={cancelar} peligro={peligro} onRespuesta={cerrar}/>);
  });
}

function Confirmacion({ titulo, mensaje, aceptar, cancelar, peligro, onRespuesta }) {
  const boton = useRef(null);
  useEffect(() => {
    boton.current?.focus();
    const tecla = e => { if (e.key === 'Escape') onRespuesta(false); };
    document.addEventListener('keydown', tecla);
    return () => document.removeEventListener('keydown', tecla);
  }, [onRespuesta]);
  return <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="confirmar-titulo" aria-describedby="confirmar-texto" onClick={e => { if (e.target === e.currentTarget) onRespuesta(false); }}>
    <section className="ventana-confirmar">
      <h2 id="confirmar-titulo">{titulo}</h2>
      <p id="confirmar-texto">{mensaje}</p>
      <div className="actions">
        <button type="button" onClick={() => onRespuesta(false)}>{cancelar}</button>
        <button type="button" ref={boton} className={peligro ? 'peligro' : 'primary'} onClick={() => onRespuesta(true)}>{aceptar}</button>
      </div>
    </section>
  </div>;
}
