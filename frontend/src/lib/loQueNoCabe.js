// LO QUE SE PEGA Y NO CABE SE DICE — para toda casilla con tope del asistente (drenaje `:08` v3136).
// Al teclear, una casilla llena deja de escribir y se ve. Al PEGAR, el navegador mete lo que cabe y tira el
// resto sin decir nada: la explicación de un tutor llegaba al colegio con la última frase a medias.
// ⛔ Solo MIRA: no toca la casilla ni impide pegar.
// El KMS lleva la suya: `kis-app frontend/src/lib/loQueNoCabe.js`.
// Red: `scripts/servidor/lo-que-se-pega-y-no-cabe-se-dice.mjs`.

/**
 * @param {Window} ventana
 * @param {(sobran:number, tope:number) => void} avisar
 * @returns {() => void} deja de mirar
 */
export function vigilarLoQueNoCabe(ventana, avisar) {
  const alPegar = (e) => {
    const c = e.target
    const unaLinea = c?.tagName === 'INPUT'
    if (!(unaLinea || c?.tagName === 'TEXTAREA') || !(c.maxLength > 0)) return
    if (typeof c.selectionStart !== 'number') return   // una casilla de correo no dice qué hay seleccionado
    const crudo = e.clipboardData?.getData('text') || ''
    // Como lo cuenta el navegador: una línea no lleva saltos, y en un texto largo cada salto es uno.
    const pegado = unaLinea ? crudo.replace(/[\r\n]/g, '') : crudo.replace(/\r\n?/g, '\n')
    const seleccionado = c.selectionEnd - c.selectionStart
    const sobran = c.value.length - seleccionado + pegado.length - c.maxLength
    const tope = c.maxLength
    if (sobran <= 0) return
    // Una pantalla que recoge ella lo pegado (`preventDefault`) no ha perdido nada.
    ventana.setTimeout(() => { if (!e.defaultPrevented) avisar(Math.min(sobran, pegado.length), tope) }, 0)
  }
  ventana.document.addEventListener('paste', alPegar, true)
  return () => ventana.document.removeEventListener('paste', alPegar, true)
}
