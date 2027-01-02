#!/usr/bin/env node
/**
 * EL CORRECTOR DEL TELÉFONO NO CAMBIA UN NOMBRE (drenaje `:08` v3158)
 *
 * Lo que pasaba: ninguna casilla decía que no quería corrector, así que un iPhone cambiaba por una
 * palabra de su diccionario un apellido poco corriente, un número de documento o una calle al pasar
 * a la casilla siguiente, y se guardaba así.
 *
 * Qué protege: `frontend/src/lib/correctorDelTelefono.js`, montado UNA vez en cada arranque, así que
 * una casilla nueva nace protegida.
 *
 * Cómo lo mide: ejecuta la pieza REAL con una página de mentira: lo que ya estaba, lo que aparece
 * después (suelto o dentro de un bloque) y lo que no debe tocar.
 *
 * Roturas demostradas: no mirar lo que aparece después · no mirar dentro de un bloque · pisar lo que
 * una casilla declara · no montarlo. Un renombre sale MEDICIÓN CIEGA.
 *
 * Límite: que un iPhone obedece a `autocorrect="off"` es cosa de Apple y aquí no se mide.
 * En pantalla lo mide el recorrido `volver-atras-no-pierde-lo-escrito`. El KMS lleva su copia y su control.
 *
 * Solo lee el repositorio.   node scripts/servidor/el-corrector-del-telefono-no-cambia-un-nombre.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const LIB = 'frontend/src/lib/correctorDelTelefono.js'
const ARRANQUES = ['frontend/src/main.jsx']
const lee = (f) => fs.readFileSync(path.join(RAIZ, f), 'utf8')

class Ciega extends Error {}

const casilla = (type, declarado) => {
  const at = declarado ? { autocorrect: declarado } : {}
  return { nodeType: 1, tagName: 'INPUT', type, at, hasAttribute: (k) => k in at, setAttribute: (k, v) => { at[k] = v } }
}
const bloque = (...dentro) => ({ nodeType: 1, tagName: 'DIV', querySelectorAll: (q) => {
  if (q !== 'input') throw new Ciega(`busca «${q}» y no las casillas`)
  return dentro
} })

function medir(src, arranques) {
  if (!/export function apagarElCorrector\(/.test(src)) throw new Ciega(`${LIB} ya no exporta apagarElCorrector`)
  const fn = new Function(`${src.replace('export function', 'function')}\nreturn apagarElCorrector`)()
  const fallos = []
  let n = 0
  const ok = (cond, texto) => { n++; if (!cond) fallos.push(texto) }

  let avisar = null
  let op = null
  const yaEstaba = casilla('text')
  fn({
    document: { documentElement: bloque(yaEstaba) },
    MutationObserver: class { constructor(f) { avisar = f } observe(_, o) { op = o } },
  })
  if (!avisar || !op) throw new Ciega('no se queda mirando la página')
  ok(yaEstaba.at.autocorrect === 'off', 'una casilla que ya estaba sigue con el corrector')
  ok(op.childList === true && op.subtree === true, 'no mira lo que aparece en toda la página')

  const suelta = casilla('text')
  const dentro = ['text', 'search', 'email'].map((t) => casilla(t))
  const ajenas = ['number', 'date', 'checkbox', 'file', 'tel'].map((t) => casilla(t))
  const loQuiere = casilla('text', 'on')
  avisar([{ addedNodes: [{ nodeType: 3 }, suelta] }, { addedNodes: [bloque(...dentro, ...ajenas, loQuiere)] }])
  ok(suelta.at.autocorrect === 'off', 'una casilla que aparece suelta nace con el corrector')
  ok(dentro.every((c) => c.at.autocorrect === 'off'), 'una casilla que aparece dentro de un bloque nace con el corrector')
  ok(ajenas.every((c) => !('autocorrect' in c.at)), 'toca una casilla que no es de texto')
  ok(loQuiere.at.autocorrect === 'on', 'pisa lo que la casilla declara')

  for (const f of ARRANQUES) ok(/^apagarElCorrector\(window\)/m.test(arranques[f]), `${f} no lo monta`)
  return { fallos, n }
}

const cambia = (txt, de, a) => {
  if (!txt.includes(de)) throw new Ciega(`no encuentro el trozo que se rompe a propósito: ${de}`)
  return txt.replace(de, a)
}

try {
  const src = lee(LIB)
  const arranques = Object.fromEntries(ARRANQUES.map((f) => [f, lee(f)]))
  const { fallos, n } = medir(src, arranques)
  fallos.forEach((f) => console.log(`✗ ${f}`))

  const roturas = [
    ['no mira lo que aparece después', () => medir(cambia(src, 'c.addedNodes.forEach(mirar)', 'c'), arranques), /nace con el corrector/],
    ['no mira dentro de un bloque', () => medir(cambia(src, "else nodo.querySelectorAll('input').forEach(sinCorrector)", ''), arranques), /dentro de un bloque/],
    ['pisa lo que declara una casilla', () => medir(cambia(src, " && !casilla.hasAttribute('autocorrect')", ''), arranques), /pisa lo que/],
    ...ARRANQUES.map((f) => [`no se monta en ${f}`,
      () => medir(src, { ...arranques, [f]: cambia(arranques[f], '\napagarElCorrector(window)', '\n') }), /no lo monta/]),
  ]
  for (const [nombre, f, re] of roturas) {
    const visto = f().fallos.some((x) => re.test(x))
    console.log(`${visto ? '✓' : '✗'} rotura «${nombre}»`)
    if (!visto) fallos.push(`la rotura «${nombre}» pasa sin que se note`)
  }
  let ciega = false
  try { medir(src.replace('apagarElCorrector', 'otroNombre'), arranques) } catch (e) { ciega = e instanceof Ciega }
  console.log(`${ciega ? '✓' : '✗'} un renombre sale MEDICIÓN CIEGA`)
  if (!ciega) fallos.push('un renombre no sale MEDICIÓN CIEGA')

  if (fallos.length) { console.log(`VEREDICTO: ROJO — ${fallos[0]}`); process.exit(1) }
  console.log(`VEREDICTO: VERDE — ${n} afirmaciones y ${roturas.length + 1} roturas demostradas`)
} catch (e) {
  console.log(`VEREDICTO: ROJO — ${e instanceof Ciega ? 'MEDICIÓN CIEGA: ' : ''}${e.message}`)
  process.exit(1)
}
