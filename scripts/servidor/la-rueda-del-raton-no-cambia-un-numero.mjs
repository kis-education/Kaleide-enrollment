#!/usr/bin/env node
/**
 * LA RUEDA DEL RATÓN NO CAMBIA UN NÚMERO YA TECLEADO (drenaje `:08` v3100)
 *
 * Lo que pasaba: con el cursor dentro de una casilla de número (el reparto
 * de pagos o una respuesta con número), bajar por la ventana con la rueda del ratón CAMBIABA el
 * número —60 pasaba a 59— y se guardaba así sin que nadie lo viera. Lo hace el navegador solo.
 *
 * Qué protege: `frontend/src/lib/ruedaEnUnNumero.js`, montado UNA vez en el arranque
 * (`src/main.jsx`), así que una casilla nueva nace protegida.
 *
 * Cómo lo mide: ejecuta el oyente REAL con un navegador de mentira que respeta el orden de verdad,
 * medido en Chromium: primero el aviso de la rueda, después el cambio del número —que no ocurre si
 * la casilla es de solo lectura— y al final las tareas aplazadas.
 *
 * Roturas demostradas: no poner la casilla en solo lectura · devolverla en el mismo aviso y no en una
 * tarea aparte · no devolverla nunca · no montarlo. Un renombre sale MEDICIÓN CIEGA.
 *
 * Límite: que Chromium se comporta así se midió aparte; aquí se imita su orden.
 * El KMS lleva su copia y su propio control en su repositorio.
 *
 * Solo lee el repositorio.   node scripts/servidor/la-rueda-del-raton-no-cambia-un-numero.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const LIB = 'frontend/src/lib/ruedaEnUnNumero.js'
const ARRANQUES = ['frontend/src/main.jsx']
const lee = (f) => fs.readFileSync(path.join(RAIZ, f), 'utf8')

class Ciega extends Error {}

function cargar(src) {
  if (!/export function protegerDeLaRueda\(/.test(src)) throw new Ciega(`${LIB} ya no exporta protegerDeLaRueda`)
  const tareas = []
  const fn = new Function('setTimeout', `${src.replace('export function', 'function')}\nreturn protegerDeLaRueda`)((f) => { tareas.push(f) })
  return { fn, tareas }
}

/** Gira la rueda una vez con `casilla` enfocada, en el orden del navegador. */
function girar(src, casilla) {
  const { fn, tareas } = cargar(src)
  const oyentes = []
  fn({ activeElement: casilla, addEventListener: (que, f, op) => oyentes.push({ que, f, op }) })
  if (oyentes.length !== 1 || oyentes[0].que !== 'wheel') throw new Ciega('no se registró un único oyente de la rueda')
  oyentes[0].f({})
  if (casilla && casilla.type === 'number' && !casilla.readOnly) casilla.value -= 0.01
  tareas.forEach((t) => t())
  return oyentes[0].op || {}
}

const numero = (mas = {}) => ({ tagName: 'INPUT', type: 'number', value: 150, readOnly: false, ...mas })

function medir(src, arranques) {
  const fallos = []
  let n = 0
  const ok = (cond, texto) => { n++; if (!cond) fallos.push(texto) }

  const importe = numero()
  const op = girar(src, importe)
  ok(importe.value === 150, `la rueda cambió el número: 150 → ${importe.value}`)
  ok(importe.readOnly === false, 'la casilla se queda sin poder escribirse después de girar la rueda')
  ok(op.capture === true && op.passive === true, 'el oyente no es de captura y pasivo: frenaría el desplazamiento de la página')

  const fija = numero({ readOnly: true })
  girar(src, fija)
  ok(fija.readOnly === true, 'una casilla que era de solo lectura deja de serlo')

  for (const [tagName, type] of [['INPUT', 'text'], ['INPUT', 'range'], ['SELECT', 'select-one'], ['TEXTAREA', 'textarea']]) {
    let tocada = false
    const otra = { tagName, type, get readOnly() { return false }, set readOnly(_) { tocada = true } }
    girar(src, otra)
    ok(!tocada, `toca una casilla que no es de número (${tagName} ${type})`)
  }
  girar(src, null); n++

  for (const f of ARRANQUES) ok(/^protegerDeLaRueda\(document\)/m.test(arranques[f]), `${f} no lo monta`)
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
    ['no la pone en solo lectura', () => medir(cambia(src, 'casilla.readOnly = true', ''), arranques), /150 →/],
    ['la devuelve en el mismo aviso', () => medir(cambia(src, 'setTimeout(() => { casilla.readOnly = false }, 0)', 'casilla.readOnly = false'), arranques), /150 →/],
    ['no la devuelve nunca', () => medir(cambia(src, 'setTimeout(() => { casilla.readOnly = false }, 0)', ''), arranques), /sin poder escribirse/],
    ...ARRANQUES.map((f) => [`no se monta en ${f}`,
      () => medir(src, { ...arranques, [f]: cambia(arranques[f], '\nprotegerDeLaRueda(document)', '\n') }), /no lo monta/]),
  ]
  for (const [nombre, f, re] of roturas) {
    const visto = f().fallos.some((x) => re.test(x))
    console.log(`${visto ? '✓' : '✗'} rotura «${nombre}»`)
    if (!visto) fallos.push(`la rotura «${nombre}» pasa sin que se note`)
  }
  let ciega = false
  try { medir(src.replace('protegerDeLaRueda', 'otroNombre'), arranques) } catch (e) { ciega = e instanceof Ciega }
  console.log(`${ciega ? '✓' : '✗'} un renombre sale MEDICIÓN CIEGA`)
  if (!ciega) fallos.push('un renombre no sale MEDICIÓN CIEGA')

  if (fallos.length) { console.log(`VEREDICTO: ROJO — ${fallos[0]}`); process.exit(1) }
  console.log(`VEREDICTO: VERDE — ${n} afirmaciones y ${roturas.length + 1} roturas demostradas`)
} catch (e) {
  console.log(`VEREDICTO: ROJO — ${e instanceof Ciega ? 'MEDICIÓN CIEGA: ' : ''}${e.message}`)
  process.exit(1)
}
