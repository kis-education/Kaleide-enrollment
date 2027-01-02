// EL CORRECTOR DEL TELÉFONO NO CAMBIA UN NOMBRE, UN DOCUMENTO NI UNA CALLE — para TODA casilla de una
// línea del asistente, sin que ninguna pantalla se acuerde (drenaje `:08` v3158).
// Un iPhone corrige solo lo que no está en su diccionario, y lo hace al PASAR a la casilla siguiente:
// un apellido poco corriente se guarda convertido en otra palabra y quien lo escribió ya no lo mira.
// ⛔ Se pone en la casilla en cuanto aparece, no al pulsarla: el teléfono decide su teclado al entrar.
// ⛔ Un texto LARGO (`textarea`) se queda como está: ahí el corrector ayuda.
// Una casilla que lo quiera lo declara con `autoCorrect="on"`.
// El KMS lleva la suya (`kis-app frontend/src/lib/correctorDelTelefono.js`).
// Red: `scripts/servidor/el-corrector-del-telefono-no-cambia-un-nombre.mjs`.

const DE_UNA_LINEA = new Set(['text', 'search', 'email', 'url', 'password'])

function sinCorrector(casilla) {
  if (DE_UNA_LINEA.has(casilla.type) && !casilla.hasAttribute('autocorrect')) casilla.setAttribute('autocorrect', 'off')
}

/** @param {Window} win */
export function apagarElCorrector(win) {
  const mirar = (nodo) => {
    if (nodo.nodeType !== 1) return
    if (nodo.tagName === 'INPUT') sinCorrector(nodo)
    else nodo.querySelectorAll('input').forEach(sinCorrector)
  }
  mirar(win.document.documentElement)
  new win.MutationObserver((cambios) => cambios.forEach((c) => c.addedNodes.forEach(mirar)))
    .observe(win.document.documentElement, { childList: true, subtree: true })
}
