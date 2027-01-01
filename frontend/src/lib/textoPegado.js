// LO QUE SE PEGA EN UNA CASILLA LLEGA SIN LOS CARACTERES QUE NO SE VEN — para TODA casilla de texto del
// asistente, sin que ningún paso se acuerde (drenaje `:08` v3108).
// Un correo copiado de Contactos, de WhatsApp o de un Word trae a menudo un carácter invisible pegado. La
// casilla lo enseña perfecto y la comprobación lo da por bueno, pero ya no es el mismo correo: el aviso no
// llega a nadie y esa persona no puede entrar. Un nombre o un código pegado así tampoco se encuentra.
// ⛔ Se limpia en el aviso del propio navegador, ANTES de que lo lea la pantalla, y vale también para lo que
// rellena el navegador solo. Lo que se quita es lo mismo que en el KMS (`sys_sinInvisibles_`).
// ⛔ Una contraseña no se toca, ni lo que se está componiendo con un teclado de otro alfabeto.
// El KMS lleva la suya: `kis-app/frontend/src/lib/textoPegado.js`.
// Red: `scripts/servidor/lo-que-se-pega-llega-sin-caracteres-invisibles.mjs`.
// ⛔ Los que UNEN letras (U+200C, U+200D) se quedan: sin ellos cambian un nombre persa y un emoji de familia.
// eslint-disable-next-line no-control-regex
const INVISIBLES = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g

const DE_TEXTO = new Set(['text', 'email', 'tel', 'url', 'search'])

/** @param {Window} ventana */
export function limpiarLoPegado(ventana) {
  ventana.document.addEventListener('input', (e) => {
    const c = e.target
    const unaLinea = c?.tagName === 'INPUT' && DE_TEXTO.has(c.type)
    if (e.isComposing || !(unaLinea || c?.tagName === 'TEXTAREA')) return
    // El espacio que no se parte solo se cambia en una casilla de una línea: en un texto largo puede ser a propósito.
    const limpio = (s) => (unaLinea ? s.replace(INVISIBLES, '').replace(/\u00a0/g, ' ') : s.replace(INVISIBLES, ''))
    const habia = c.value
    const queda = limpio(habia)
    if (queda === habia) return
    const cursor = c.selectionStart   // `null` en una casilla de correo
    // ⛔ Por el cajón del navegador y no `c.value = …`: React creería que nadie ha escrito nada.
    const clase = unaLinea ? ventana.HTMLInputElement : ventana.HTMLTextAreaElement
    Object.getOwnPropertyDescriptor(clase.prototype, 'value').set.call(c, queda)
    if (cursor !== null) { const n = limpio(habia.slice(0, cursor)).length; c.setSelectionRange(n, n) }
  }, true)
}
