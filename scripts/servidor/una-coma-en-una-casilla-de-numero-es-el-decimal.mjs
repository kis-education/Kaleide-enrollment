#!/usr/bin/env node
/**
 * UNA COMA EN UNA CASILLA DE NÚMERO ES EL DECIMAL (drenaje `:08` v3110)
 *
 * Lo que pasaba: en una casilla `<input type="number">` el navegador lee como quiere y sin avisar.
 * Medido en Chromium: en inglés se COME la coma («12,5» → 125) y en cualquier idioma «1.234,56» se
 * queda en 1,23456. Se guardaba así: el reparto de pagos, una respuesta con número.
 *
 * Qué protege: `frontend/src/lib/comaEnUnNumero.js`, montado UNA vez en el arranque (`src/main.jsx`),
 * así que una casilla nueva nace protegida.
 *
 * Cómo lo mide: ejecuta los oyentes REALES con una casilla de mentira que hace lo que hace Chromium en
 * inglés —tira la coma, admite un solo punto— y teclea y pega en ella.
 *
 * Roturas demostradas (`roturas`): la coma se deja al navegador · el segundo separador no reescribe · lo
 * pegado no se mira · «12,,5» se pega como 125 · toca una casilla que no es de número · no se monta. Un
 * renombre sale MEDICIÓN CIEGA.
 *
 * Límite: que Chromium se comporta así se midió aparte, en sus dos idiomas; en Firefox y Safari, no.
 * El KMS lleva su copia y su propio control en su repositorio.
 *
 * Solo lee el repositorio.   node scripts/servidor/una-coma-en-una-casilla-de-numero-es-el-decimal.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const LIB = 'frontend/src/lib/comaEnUnNumero.js'
const ARRANQUES = ['frontend/src/main.jsx']
const lee = (f) => fs.readFileSync(path.join(RAIZ, f), 'utf8')

class Ciega extends Error {}

/** Monta los oyentes REALES sobre una casilla de mentira y devuelve cómo teclear y pegar en ella. */
function montar(src, el) {
  if (!/export function leerLaComaComoDecimal\(/.test(src)) throw new Ciega(`${LIB} ya no exporta leerLaComaComoDecimal`)
  const monta = new Function(`${src.replace(/export function/g, 'function')}\nreturn leerLaComaComoDecimal`)()
  const oyentes = {}
  let marcada = false
  el.select = () => { marcada = true }
  // Chromium en inglés: la coma no entra, y un segundo punto tampoco.
  const entra = (txt) => {
    const base = marcada ? '' : el.value
    marcada = false
    let v = base
    for (const c of txt) if (/[-\d]/.test(c) || (c === '.' && !v.includes('.'))) v += c
    el.value = v
  }
  const avisa = (que, ev) => {
    let parado = false
    const e = { target: el, defaultPrevented: false, preventDefault: () => { parado = true }, ...ev }
    oyentes[que].f(e)
    return parado
  }
  const document = {
    addEventListener: (que, f, op) => { oyentes[que] = { f, op } },
    execCommand: (_, __, txt) => { if (!avisa('beforeinput', { inputType: 'insertText', data: txt })) entra(txt); return true },
  }
  monta({ document })
  for (const q of ['beforeinput', 'paste']) if (!oyentes[q]) throw new Ciega(`no se registró el oyente «${q}»`)
  return {
    teclea: (txt) => { for (const c of txt) if (!avisa('beforeinput', { inputType: 'insertText', data: c })) entra(c) },
    pega: (txt) => { if (!avisa('paste', { clipboardData: { getData: () => txt } })) entra(txt) },
    antes: oyentes.beforeinput.op === true && oyentes.paste.op === true,
  }
}

const casilla = (mas = {}) => ({ tagName: 'INPUT', type: 'number', value: '', readOnly: false, disabled: false, ...mas })

//           escrito        tecleado      pegado
const CASOS = [
  ['12,5', '12.5', '12.5'],
  ['12.5', '12.5', '12.5'],
  ['1.234,56', '1234.56', '1234.56'],
  ['1,234.56', '1234.56', '1234.56'],
  ['1.234.567,8', '1234567.8', '1234567.8'],
  ['-3,5', '-3.5', '-3.5'],
  ['1500', '1500', '1500'],
  ['1.234.567', null, '1234567'],   // tecleado no se puede saber hasta el final: queda a la vista
  ['12 €', null, '12'],
  ['12,,5', '12.5', ''],            // no se entiende: no se pega, antes que poner 125
]

function medir(src, arranques) {
  const fallos = []
  let n = 0
  const ok = (cond, texto) => { n++; if (!cond) fallos.push(texto) }

  for (const [txt, tecleado, pegado] of CASOS) {
    if (tecleado !== null) {
      const a = casilla(); montar(src, a).teclea(txt)
      ok(a.value === tecleado, `tecleado «${txt}» queda en «${a.value}», tenía que ser ${tecleado}`)
    }
    const b = casilla(); montar(src, b).pega(txt)
    ok(b.value === pegado, `pegado «${txt}» queda en «${b.value}», tenía que ser «${pegado}»`)
  }
  ok(montar(src, casilla()).antes, 'los oyentes no son de captura: la pantalla leería antes el número malo')

  for (const mas of [{ type: 'text' }, { tagName: 'TEXTAREA', type: 'textarea' }, { readOnly: true }]) {
    const otra = casilla(mas)
    let tocada = false
    const m = montar(src, otra)
    otra.select = () => { tocada = true }
    m.pega('1.234,56')
    ok(!tocada && otra.value === '1.23456', `toca una casilla que no le toca (${JSON.stringify(mas)})`)
  }

  for (const f of ARRANQUES) ok(/^leerLaComaComoDecimal\(window\)/m.test(arranques[f]), `${f} no lo monta`)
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
    ['la coma se deja al navegador', () => medir(cambia(src, "e.data !== ',' && e.data !== '.'", "e.data !== '.'"), arranques), /tecleado «12,5» queda en «125»/],
    ['el segundo separador no reescribe', () => medir(cambia(src, "escribir(yaEscrito.replace(/\\./g, '') + '.')", "escribir('')"), arranques), /tecleado «1\.234,56»/],
    ['lo pegado no se mira', () => medir(cambia(src, 'const limpio = conPuntoDecimal(pegado)', 'const limpio = pegado'), arranques), /pegado «12,5» queda en «125»/],
    ['«12,,5» se pega como 125', () => medir(cambia(src, '{ e.preventDefault(); return }', 'return'), arranques), /pegado «12,,5» queda en «125»/],
    ['toca una casilla que no es de número', () => medir(cambia(src, "el.type === 'number' && ", ''), arranques), /que no le toca/],
    ...ARRANQUES.map((f) => [`no se monta en ${f}`,
      () => medir(src, { ...arranques, [f]: cambia(arranques[f], '\nleerLaComaComoDecimal(window)', '\n') }), /no lo monta/]),
  ]
  for (const [nombre, f, re] of roturas) {
    const visto = f().fallos.some((x) => re.test(x))
    console.log(`${visto ? '✓' : '✗'} rotura «${nombre}»`)
    if (!visto) fallos.push(`la rotura «${nombre}» pasa sin que se note`)
  }
  let ciega = false
  try { medir(src.replace('leerLaComaComoDecimal', 'otroNombre'), arranques) } catch (e) { ciega = e instanceof Ciega }
  console.log(`${ciega ? '✓' : '✗'} un renombre sale MEDICIÓN CIEGA`)
  if (!ciega) fallos.push('un renombre no sale MEDICIÓN CIEGA')

  if (fallos.length) { console.log(`VEREDICTO: ROJO — ${fallos[0]}`); process.exit(1) }
  console.log(`VEREDICTO: VERDE — ${n} afirmaciones y ${roturas.length + 1} roturas demostradas`)
} catch (e) {
  console.log(`VEREDICTO: ROJO — ${e instanceof Ciega ? 'MEDICIÓN CIEGA: ' : ''}${e.message}`)
  process.exit(1)
}
