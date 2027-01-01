#!/usr/bin/env node
/**
 * EN UN iPHONE, PULSAR UNA CASILLA NO AGRANDA LA PANTALLA (drenaje `:08` v3132)
 *
 * Lo que pasaba: Safari del iPhone se acerca solo al pulsar una casilla cuya letra mide menos de 16 px, y no
 * vuelve. Medían 14 las de los pasos 2, 3, 4 y 7 (`form-control-sm`): quien rellenaba
 * la solicitud desde el móvil se quedaba viendo un trozo de la página.
 *
 * Qué protege: la regla única del final de `frontend/src/theme.css`, que vale para toda casilla —también la
 * que se cree mañana— sin que nadie se acuerde, solo en un aparato de mano.
 *
 * Cómo lo mide: lee la regla y la APLICA a una casilla de cada clase (selector, tamaño y prioridad), y exige
 * que la casilla del código, más grande, no encoja. Afirma también que nadie prohíbe agrandar con los dedos
 * (`maximum-scale`/`user-scalable=no`), que es el atajo que quita accesibilidad.
 *
 * Roturas demostradas (`roturas`): menos de 16 px · sin `!important` · sin los desplegables · fuera del
 * aparato de mano · el código encoge · la página prohíbe agrandarse. Sin regla, MEDICIÓN CIEGA.
 *
 * Límite: el salto de Safari no se puede provocar en Chromium; aquí se mide el tamaño, que es su causa.
 * El KMS lleva su copia y su propio control en su repositorio.
 *
 * Solo lee el repositorio.   node scripts/servidor/pulsar-una-casilla-no-agranda-la-pantalla.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const CSS = 'frontend/src/theme.css'
const PAGINAS = ['frontend/index.html']
const DE_MANO = '(pointer: coarse) and (hover: none)'
const lee = (f) => fs.readFileSync(path.join(RAIZ, f), 'utf8')

class Ciega extends Error {}

//        etiqueta    tipo        clase              su tamaño   ¿le toca?
const CASILLAS = [
  ['input', 'text', 'form-control form-control-sm', 14, true],
  ['input', 'email', 'form-control', 16, true],
  ['input', 'date', 'form-control form-control-sm', 14, true],
  ['input', 'number', 'form-control form-control-sm', 14, true],
  ['select', '', 'form-select form-select-sm', 14, true],
  ['textarea', '', 'form-control form-control-sm', 14, true],
  ['input', 'text', 'form-control', 18.4, false, 'one-time-code'],
  ['input', 'checkbox', 'form-check-input', 16, false],
  ['input', 'radio', 'form-check-input', 16, false],
]

/** ¿Casa este selector simple (etiqueta + `:not([type="…"])` / `:not([autocomplete="…"])`) con la casilla? */
function casa(sel, [etiqueta, tipo, , , , autocompletar]) {
  const m = /^([a-z]+)((?::not\(\[(?:type|autocomplete)="[\w-]+"\]\))*)$/.exec(sel)
  if (!m) throw new Ciega(`no sé leer el selector «${sel}»`)
  if (m[1] !== etiqueta) return false
  for (const [, que, v] of m[2].matchAll(/\[(type|autocomplete)="([\w-]+)"\]/g)) {
    if ((que === 'type' ? tipo : autocompletar) === v) return false
  }
  return true
}

function medir(css, paginas) {
  const m = /@media ([^{]+)\{\s*((?:input)[^{]*)\{\s*font-size:\s*([\d.]+)(px|rem)\s*(!important)?;\s*\}\s*\}/.exec(css.replace(/\/\*[\s\S]*?\*\//g, ''))
  if (!m) throw new Ciega(`${CSS} ya no lleva la regla del tamaño de las casillas`)
  const fallos = []
  let n = 0
  const ok = (cond, texto) => { n++; if (!cond) fallos.push(texto) }
  const sels = m[2].split(',').map((s) => s.trim())
  const px = m[4] === 'px' ? Number(m[3]) : 0   // en `rem` depende de lo que elija quien mira
  ok(m[1].trim() === DE_MANO, `la regla no es la de un aparato de mano: ${m[1].trim()}`)
  for (const c of CASILLAS) {
    const aplica = sels.some((s) => casa(s, c))
    const queda = aplica && (m[5] || false) ? px : c[3]
    const nombre = `${c[0]}${c[1] ? `[${c[1]}]` : ''}.${c[5] || c[2].split(' ').pop()}`
    if (c[4]) ok(queda >= 16, `${nombre} se queda en ${queda} px: el iPhone agranda la pantalla al pulsarla`)
    else ok(!aplica, `${nombre} cambia de tamaño y no le toca`)
  }
  for (const [f, html] of Object.entries(paginas)) {
    const v = /<meta name="viewport" content="([^"]*)"/.exec(html)
    if (!v) throw new Ciega(`${f} no declara su viewport`)
    ok(!/maximum-scale|user-scalable/.test(v[1]), `${f} prohíbe agrandar la página con los dedos`)
  }
  return { fallos, n }
}

const cambia = (txt, de, a) => {
  if (!txt.includes(de)) throw new Ciega(`no encuentro el trozo que se rompe a propósito: ${de}`)
  return txt.replace(de, a)
}

try {
  const css = lee(CSS)
  const paginas = Object.fromEntries(PAGINAS.map((f) => [f, lee(f)]))
  const { fallos, n } = medir(css, paginas)
  fallos.forEach((f) => console.log(`✗ ${f}`))

  const roturas = [
    ['menos de 16 px', () => medir(cambia(css, 'font-size: 16px !important', 'font-size: 15px !important'), paginas), /se queda en 15 px/],
    ['sin !important', () => medir(cambia(css, 'font-size: 16px !important', 'font-size: 16px'), paginas), /se queda en 14 px/],
    ['sin los desplegables', () => medir(cambia(css, ', select, textarea {', ', textarea {'), paginas), /select\.form-select-sm se queda/],
    ['fuera del aparato de mano', () => medir(cambia(css, `@media ${DE_MANO} {\n  input`, '@media (max-width: 400px) {\n  input'), paginas), /no es la de un aparato de mano/],
    ['el código encoge', () => medir(cambia(css, ':not([autocomplete="one-time-code"]), select', ', select'), paginas), /one-time-code cambia de tamaño/],
    ...PAGINAS.map((f) => [`${f} prohíbe agrandarse`,
      () => medir(css, { ...paginas, [f]: cambia(paginas[f], 'initial-scale=1.0', 'initial-scale=1.0, maximum-scale=1') }), /prohíbe agrandar/]),
  ]
  for (const [nombre, f, re] of roturas) {
    const visto = f().fallos.some((x) => re.test(x))
    console.log(`${visto ? '✓' : '✗'} rotura «${nombre}»`)
    if (!visto) fallos.push(`la rotura «${nombre}» pasa sin que se note`)
  }
  let ciega = false
  try { medir(cambia(css, 'font-size: 16px !important', 'line-height: 1'), paginas) } catch (e) { ciega = e instanceof Ciega }
  console.log(`${ciega ? '✓' : '✗'} sin la regla sale MEDICIÓN CIEGA`)
  if (!ciega) fallos.push('sin la regla no sale MEDICIÓN CIEGA')

  if (fallos.length) { console.log(`VEREDICTO: ROJO — ${fallos[0]}`); process.exit(1) }
  console.log(`VEREDICTO: VERDE — ${n} afirmaciones y ${roturas.length + 1} roturas demostradas`)
} catch (e) {
  console.log(`VEREDICTO: ROJO — ${e instanceof Ciega ? 'MEDICIÓN CIEGA: ' : ''}${e.message}`)
  process.exit(1)
}
