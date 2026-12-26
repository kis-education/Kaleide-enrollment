#!/usr/bin/env node
/**
 * Qué protege: que un reparto de pagos DISTINTO por hijo se reconozca como tal al volver al paso 8 —se
 * enseñaba el del primero para todos y continuar lo escribía sobre los demás— y que uno que consta pero
 * no se pudo leer no se confunda con el valor de partida. Es dinero y se firma.
 *
 * EJECUTA `frontend/src/lib/repartoGuardado.js` REAL; que el paso 8 lo pida, por líneas. En pantalla lo
 * mide el recorrido `reparto-por-hijo-no-se-pisa` del muro. Sin red y sin navegador.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const leer = (r) => { try { return readFileSync(join(RAIZ, r), 'utf8') } catch { return '' } }
const lib = leer('frontend/src/lib/repartoGuardado.js')
const paso = leer('frontend/src/pages/steps/Step8Billing.jsx')
let afirmaciones = 0

const p = (id, n) => ({ payer_person_id: id, split_percentage: n })
const hijo = (id, ...payers) => ({ applicant_person_id: id, payers })

async function comprobarLib(fuente) {
  const malas = []
  const M = await import('data:text/javascript;base64,' + Buffer.from(fuente).toString('base64') + '#' + Math.random())
  for (const f of ['traeAlgunReparto', 'elRepartoEsPorHijo', 'repartoSinConocer']) {
    if (typeof M[f] !== 'function') return [`MEDICIÓN CIEGA: «${f}» ya no existe`]
  }
  const es = (que, hay, espero) => { afirmaciones++; if (hay !== espero) malas.push(`${que}: esperaba ${espero} y sale ${hay}`) }
  const por = (...h) => M.elRepartoEsPorHijo({ payers: [], per_participant: h })

  es('vacío no trae nada', M.traeAlgunReparto({ payers: [], per_participant: [] }), false)
  es('nada no trae nada', M.traeAlgunReparto(null), false)
  es('el de la solicitud cuenta', M.traeAlgunReparto({ payers: [p('a', 100)] }), true)
  es('el de un hijo cuenta', M.traeAlgunReparto({ per_participant: [hijo('h1', p('a', 100))] }), true)

  es('dos hijos distintos', por(hijo('h1', p('a', 60), p('b', 40)), hijo('h2', p('a', 20), p('b', 80))), true)
  es('dos hijos iguales es uno para todos', por(hijo('h1', p('a', 60), p('b', 40)), hijo('h2', p('a', 60), p('b', 40))), false)
  es('el orden de los pagadores no cuenta', por(hijo('h1', p('a', 60), p('b', 40)), hijo('h2', p('b', 40), p('a', 60))), false)
  es('quien paga cero no cuenta', por(hijo('h1', p('a', 100), p('b', 0)), hijo('h2', p('a', 100))), false)
  es('el porcentaje como texto vale', por(hijo('h1', p('a', '100')), hijo('h2', p('a', 100))), false)
  es('mismo porcentaje, otro pagador', por(hijo('h1', p('a', 100)), hijo('h2', p('b', 100))), true)
  es('un hijo sin reparto no lo vuelve distinto', por(hijo('h1', p('a', 100)), hijo('h2')), false)
  es('sin nada guardado', M.elRepartoEsPorHijo(null), false)

  const sin = (consta, variosPagadores, form) => M.repartoSinConocer({ consta, variosPagadores, form })
  es('consta y solo hay el de partida', sin(true, true, { touched: false }), true)
  es('consta y aún no hay formulario', sin(true, true, null), true)
  es('primera vez: no consta ninguno', sin(false, true, { touched: false }), false)
  es('un solo pagador', sin(true, false, { touched: false }), false)
  for (const k of ['touched', 'seededFromServer', 'enviado', 'baseline']) {
    es(`conocido por «${k}»`, sin(true, true, { [k]: true }), false)
  }
  return malas
}

function comprobarPaso(s) {
  const malas = []
  const exige = (que, re) => { afirmaciones++; if (!re.test(s)) malas.push(que) }
  exige('el paso 8 ya no abre el modo por hijo al sembrar', /perChild: applicants\.length > 1 && elRepartoEsPorHijo\(src\)/)
  exige('el paso 8 ya no se detiene sin conocer el reparto acordado', /if \(sinConocer\) \{ setErr\([^\n]+return; \}\n    const v = validate\(\)/)
  exige('bloqueado y sin conocerlo, vuelve a pintar un reparto', /\{!\(sinConocer && locked\) && \(/)
  exige('el paso 8 ya no dice que ese reparto no llegó', /<AvisoListasNoCargadas listas=\{avisoReparto\}/)
  return malas
}

const fallos = [...await comprobarLib(lib), ...comprobarPaso(paso)]
const propias = afirmaciones

const LIB = [
  ['los repartos dejan de compararse', 'return new Set(huellas).size > 1;', 'return false;'],
  ['llegar por hijo basta para decir distinto', 'return new Set(huellas).size > 1;', 'return huellas.length > 1;'],
  ['quien paga cero cuenta', '&& pct > 0', ''],
  ['el orden de los pagadores cuenta', '.sort()', ''],
  ['un reparto que consta sin leer no se nota', 'if (!consta || !variosPagadores) return false;', 'return false;'],
  ['la primera vez se queda parada', '!consta || ', ''],
]
const PASO = [
  ['vuelve siempre a uno para todos', 'applicants.length > 1 && elRepartoEsPorHijo(src)', 'false'],
  ['continuar pisa lo acordado', 'if (sinConocer) {', 'if (false) {'],
  ['bloqueado enseña uno inventado', '!(sinConocer && locked) && (', 'true && ('],
  ['el aviso desaparece', '<AvisoListasNoCargadas listas={avisoReparto}', '<Nada listas={avisoReparto}'],
]
const romper = async (tabla, texto, medir) => {
  for (const [nombre, a, b] of tabla) {
    if (texto.split(a).length !== 2) { fallos.push(`MEDICIÓN CIEGA: no encuentro dónde romper «${nombre}»`); continue }
    if (!(await medir(texto.replace(a, b))).length) fallos.push(`la rotura «${nombre}» no se nota`)
  }
}
await romper(LIB, lib, comprobarLib)
await romper(PASO, paso, comprobarPaso)

fallos.forEach(f => console.log('✗ ' + f))
console.log(fallos.length ? `VEREDICTO: ROJO — ${fallos[0]}`
  : `VEREDICTO: VERDE — ${propias} afirmaciones, ${LIB.length + PASO.length} roturas demostradas`)
process.exit(fallos.length ? 1 : 0)
