// LA RUEDA DEL RATÓN NO CAMBIA EL NÚMERO QUE SE ACABA DE ESCRIBIR — para TODA casilla de número del asistente,
// sin que ningún paso se acuerde (drenaje `:08` v3100).
// El navegador suma o resta un paso a la casilla que tiene el cursor cuando se mueve la rueda encima:
// quien pone que paga el 50 % y baja por el paso para continuar lo deja en 49 sin enterarse.
// ⛔ La casilla se pone de SOLO LECTURA lo que dura ese movimiento, y se repone después: el navegador
// entonces desplaza la página, que es lo que se quería, y el cursor sigue en la casilla. Anular la
// rueda dejaría la página parada.
// El KMS lleva la suya (`kis-app frontend/src/lib/ruedaEnUnNumero.js`).
// Red: `scripts/servidor/la-rueda-del-raton-no-cambia-un-numero.mjs`.

/** @param {Document} doc */
export function protegerDeLaRueda(doc) {
  doc.addEventListener('wheel', () => {
    const casilla = doc.activeElement
    if (!casilla || casilla.tagName !== 'INPUT' || casilla.type !== 'number' || casilla.readOnly) return
    casilla.readOnly = true
    // ⛔ En una tarea aparte: el navegador cambia el número DESPUÉS de este aviso.
    setTimeout(() => { casilla.readOnly = false }, 0)
  }, { capture: true, passive: true })
}
