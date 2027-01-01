// UNA COMA EN UNA CASILLA DE NÚMERO ES EL DECIMAL — para TODA casilla `<input type="number">` del asistente,
// sin que ningún paso se acuerde (drenaje `:08` v3110).
// El navegador lee ahí como quiere, y sin avisar: con Chrome en inglés se COME la coma («12,5» → 125), y en
// cualquier idioma «1.234,56» se queda en 1,23456. Lo tecleado y lo pegado pasan antes por aquí: el ÚLTIMO
// separador es el decimal, los de antes eran de miles, y queda a la vista en la casilla.
// El KMS lleva la suya: `kis-app frontend/src/lib/comaEnUnNumero.js`.
// Red: `scripts/servidor/una-coma-en-una-casilla-de-numero-es-el-decimal.mjs`.

/**
 * Lo que hay que escribir en la casilla para un texto con sus separadores, con el punto como decimal.
 * «1.234,56» y «1,234.56» → «1234.56» · «12,5» → «12.5» · «1.234.567» → «1234567» (repetido = de miles) · «12 €» → «12».
 * Lo que repite separador sin ser grupos de tres («12,,5») vuelve como estaba: no se sabe qué es.
 * @param {string} texto
 */
export function conPuntoDecimal(texto) {
  const s = String(texto ?? '').replace(/[\s\p{Sc}]/gu, '')
  const seps = s.match(/[.,]/g) || []
  if (!seps.length) return s
  const ultimo = seps[seps.length - 1]
  const veces = seps.filter((c) => c === ultimo).length
  if (veces > 1) return /^-?\d{1,3}([.,]\d{3})+$/.test(s) ? s.replace(/[.,]/g, '') : s
  const i = s.lastIndexOf(ultimo)
  return s.slice(0, i).replace(/[.,]/g, '') + '.' + s.slice(i + 1)
}

const esDeNumero = (el) => !!el && el.tagName === 'INPUT' && el.type === 'number' && !el.readOnly && !el.disabled

/** @param {Window} win */
export function leerLaComaComoDecimal(win) {
  const doc = win.document
  let propio = false   // lo que escribe esta pieza no vuelve a pasar por ella
  const escribir = (texto) => {
    propio = true
    // `execCommand` respeta el cursor y lo marcado, y avisa a la pantalla como si se hubiera tecleado.
    try { doc.execCommand('insertText', false, texto) } finally { propio = false }
  }

  doc.addEventListener('beforeinput', (e) => {
    if (propio || e.inputType !== 'insertText' || !esDeNumero(e.target)) return
    if (e.data !== ',' && e.data !== '.') return
    const yaEscrito = String(e.target.value || '')
    const habiaDecimal = yaEscrito.includes('.')
    if (e.data === '.' && !habiaDecimal) return
    e.preventDefault()
    if (!habiaDecimal) { escribir('.'); return }
    // Un segundo separador: el de antes era de miles. Se reescribe entero («1.234» + «,» → «1234.»).
    e.target.select()
    escribir(yaEscrito.replace(/\./g, '') + '.')
  }, true)

  // Lo pegado se sabe entero antes de ponerlo. Un número con separadores que no se entiende NO se pega: el
  // navegador se comería la coma y pondría otro. Lo demás (un texto cualquiera) se deja como siempre.
  doc.addEventListener('paste', (e) => {
    if (e.defaultPrevented || !esDeNumero(e.target)) return
    const pegado = e.clipboardData ? e.clipboardData.getData('text') : ''
    const limpio = conPuntoDecimal(pegado)
    if (/^[-\d.,]*[.,][-\d.,]*[.,][-\d.,]*$/.test(limpio)) { e.preventDefault(); return }
    if (!/^-?\d*\.?\d+$/.test(limpio) || limpio === pegado) return
    e.preventDefault()
    escribir(limpio)
  }, true)
}
