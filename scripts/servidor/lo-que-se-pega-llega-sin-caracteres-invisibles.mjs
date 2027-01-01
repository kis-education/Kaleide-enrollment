#!/usr/bin/env node
/**
 * LO QUE SE PEGA EN UNA CASILLA LLEGA SIN LOS CARACTERES QUE NO SE VEN (drenaje `:08` v3108)
 *
 * Lo que pasaba: un correo copiado de Contactos, de WhatsApp o de un Word trae a veces un carácter
 * invisible pegado. Se leía perfecto y la comprobación lo daba por bueno, pero no es el mismo correo:
 * el aviso no llega a nadie y esa persona no puede entrar.
 *
 * Qué protege: `frontend/src/lib/textoPegado.js`, montado UNA vez en cada arranque.
 *
 * Cómo lo mide: ejecuta el oyente REAL con casillas de mentira cuyo valor vive en el cajón del
 * navegador, y exige que se escriba por ahí (si no, React no se entera del cambio).
 *
 * Roturas demostradas: escribir con `c.value` · sin captura · mover el cursor de un correo · limpiar la contraseña ·
 * cambiar el espacio fijo de un texto largo · perder un emoji de familia · no montarlo. Un renombre sale MEDICIÓN CIEGA.
 *
 * Límite: el orden con React se midió en Chromium al construirlo, no aquí; y un editor de texto con
 * formato no es una casilla, así que no pasa por esto.
 * El KMS lleva su copia y su propio control en su repositorio.
 *
 * Solo lee el repositorio.   node scripts/servidor/lo-que-se-pega-llega-sin-caracteres-invisibles.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const LIB = 'frontend/src/lib/textoPegado.js'
const ARRANQUES = ['frontend/src/main.jsx']
const lee = (f) => fs.readFileSync(path.join(RAIZ, f), 'utf8')

class Ciega extends Error {}

function cargar(src) {
  if (!/export function limpiarLoPegado\(/.test(src)) throw new Ciega(`${LIB} ya no exporta limpiarLoPegado`)
  return new Function(`${src.replace('export function', 'function')}\nreturn limpiarLoPegado`)()
}

/** Una ventana de mentira: el valor de una casilla vive en el prototipo, como en el navegador. */
function escribir(src, tagName, type, texto, mas = {}) {
  class Input { get value() { return this.v } set value(x) { this.v = x; this.porElCajon = true } }
  class Area { get value() { return this.v } set value(x) { this.v = x; this.porElCajon = true } }
  let oyente = null
  const ventana = { HTMLInputElement: Input, HTMLTextAreaElement: Area,
    document: { addEventListener: (que, f, captura) => { oyente = { que, f, captura } } } }
  cargar(src)(ventana)
  if (oyente?.que !== 'input') throw new Ciega('no se registró el oyente de lo que se escribe')
  const c = tagName === 'TEXTAREA' ? new Area() : new Input()
  Object.assign(c, { tagName, type, v: texto, selectionStart: type === 'email' ? null : (mas.cursor ?? texto.length),
    setSelectionRange(a) { if (type === 'email') throw new Error('una casilla de correo no tiene cursor'); this.selectionStart = a } })
  // React pone su propio `value` en la casilla y lo usa para saber si alguien la cambió.
  Object.defineProperty(c, 'value', { get() { return this.v }, set(x) { this.v = x; this.porReact = true }, configurable: true })
  oyente.f({ target: c, isComposing: !!mas.componiendo })
  return { c, captura: oyente.captura }
}

function medir(src, arranques) {
  const fallos = []
  let n = 0
  const ok = (cond, texto) => { n++; if (!cond) fallos.push(texto) }
  const e = (...a) => escribir(src, ...a)

  const correo = e('INPUT', 'email', '\u202aana@x.invalid\u202c')
  ok(correo.c.v === 'ana@x.invalid', 'un correo pegado de Contactos conserva sus marcas invisibles')
  ok(correo.c.porElCajon && !correo.c.porReact, 'no escribe por el cajón del navegador: React no se entera')
  ok(correo.captura === true, 'el oyente no es de captura: la pantalla leería antes el texto sin limpiar')
  for (const malo of ['\u200b', '\u200e', '\u00ad', '\u2060', '\ufeff', '\u0007'])
    ok(e('INPUT', 'text', `a${malo}b`).c.v === 'ab', `deja pasar U+${malo.charCodeAt(0).toString(16)}`)
  ok(e('INPUT', 'text', 'Ana\u00a0López').c.v === 'Ana López', 'en una línea, el espacio que no se parte no se cambia por uno normal')
  ok(e('TEXTAREA', 'textarea', 'a\u200b\n\t10\u00a0€').c.v === 'a\n\t10\u00a0€', 'un texto largo pierde sus líneas, su tabulador o su espacio fijo, o conserva el invisible')
  ok(e('INPUT', 'text', 'a\u200bb\u200bc', { cursor: 2 }).c.selectionStart === 1, 'el cursor salta de sitio')
  for (const bien of ['👨\u200d👩\u200d👧', 'می\u200cخواهم', 'José Ñ', '❤\ufe0f'])
    ok(!e('INPUT', 'text', bien).c.porElCajon, `toca un texto legítimo: ${bien}`)
  ok(!e('INPUT', 'password', 'a\u200bb').c.porElCajon, 'toca una contraseña')
  ok(!e('INPUT', 'number', '5').c.porElCajon && !e('INPUT', 'checkbox', 'a\u200b').c.porElCajon, 'toca una casilla que no es de texto')
  ok(!e('INPUT', 'text', 'a\u200b', { componiendo: true }).c.porElCajon, 'interrumpe a quien compone con otro teclado')
  for (const f of ARRANQUES) ok(/^limpiarLoPegado\(window\)/m.test(arranques[f]), `${f} no lo monta`)
  return { fallos, n }
}

const cambia = (txt, de, a) => {
  if (!txt.includes(de)) throw new Ciega(`no encuentro el trozo que se rompe a propósito: ${de}`)
  return txt.replace(de, a)
}

try {
  const src = lee(LIB)
  const arranques = Object.fromEntries(ARRANQUES.map((f) => [f, lee(f)]))
  const con = (s, a = arranques) => medir(s, a)
  const { fallos, n } = con(src)
  fallos.forEach((f) => console.log(`✗ ${f}`))

  const roturas = [
    ['escribe con c.value', () => con(cambia(src, "Object.getOwnPropertyDescriptor(clase.prototype, 'value').set.call(c, queda)", 'c.value = queda')), /React no se entera/],
    ['oyente sin captura', () => con(cambia(src, '}, true)', '}, false)')), /no es de captura/],
    ['mueve el cursor de un correo', () => con(cambia(src, 'if (cursor !== null) ', '')), /LANZA/],
    ['limpia la contraseña', () => con(cambia(src, "'text', 'email'", "'password', 'text', 'email'")), /contraseña/],
    ['cambia el espacio fijo de un texto largo', () => con(cambia(src, 'const limpio = (s) => (unaLinea', 'const limpio = (s) => (true')), /texto largo/],
    ['pierde un emoji de familia', () => con(cambia(src, '\\u200b', '\\u200b\\u200d')), /texto legítimo/],
    ...ARRANQUES.map((f) => [`no se monta en ${f}`,
      () => con(src, { ...arranques, [f]: cambia(arranques[f], '\nlimpiarLoPegado(window)', '\n') }), /no lo monta/]),
  ]
  for (const [nombre, f, re] of roturas) {
    let salen
    try { salen = f().fallos } catch (x) { if (x instanceof Ciega) throw x; salen = [`LANZA ${x.message}`] }
    const visto = salen.some((x) => re.test(x))
    console.log(`${visto ? '✓' : '✗'} rotura «${nombre}»`)
    if (!visto) fallos.push(`la rotura «${nombre}» pasa sin que se note`)
  }
  let ciega = false
  try { con(src.replace('limpiarLoPegado', 'otroNombre')) } catch (x) { ciega = x instanceof Ciega }
  console.log(`${ciega ? '✓' : '✗'} un renombre sale MEDICIÓN CIEGA`)
  if (!ciega) fallos.push('un renombre no sale MEDICIÓN CIEGA')

  if (fallos.length) { console.log(`VEREDICTO: ROJO — ${fallos[0]}`); process.exit(1) }
  console.log(`VEREDICTO: VERDE — ${n} afirmaciones y ${roturas.length + 1} roturas demostradas`)
} catch (e) {
  console.log(`VEREDICTO: ROJO — ${e instanceof Ciega ? 'MEDICIÓN CIEGA: ' : ''}${e.message}`)
  process.exit(1)
}
