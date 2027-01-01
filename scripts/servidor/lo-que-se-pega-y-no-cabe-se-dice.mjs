#!/usr/bin/env node
/**
 * LO QUE SE PEGA Y NO CABE SE DICE (drenaje `:08` v3136)
 *
 * Lo que pasaba: un tutor pegaba en «qué hay que corregir» (500 caracteres) o en la descripción de un
 * documento (200) un texto más largo y el navegador tiraba el final sin decirlo; el colegio lo leía cortado.
 *
 * Qué protege: `frontend/src/lib/loQueNoCabe.js`, montado UNA vez en `WizardPage.jsx`, así que una
 * casilla nueva con tope nace cubierta. Cómo lo mide: ejecuta el oyente REAL con una ventana de mentira.
 *
 * Roturas demostradas: no cuenta lo seleccionado · avisa aunque lo recoja la pantalla · cuenta por dos el
 * salto de Windows · no se monta. Un renombre sale MEDICIÓN CIEGA.
 * Límite: que el aviso se VE no se mide aquí. El KMS lleva su copia y su propio control.
 *
 * Solo lee el repositorio.   node scripts/servidor/lo-que-se-pega-y-no-cabe-se-dice.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const LIB = 'frontend/src/lib/loQueNoCabe.js'
const AVISO = 'frontend/src/pages/WizardPage.jsx'
const TEXTOS = ['es', 'en'].map((l) => `frontend/public/locales/${l}/translation.json`)
const lee = (f) => fs.readFileSync(path.join(RAIZ, f), 'utf8')

class Ciega extends Error {}

/** Pega en una casilla de mentira y devuelve los avisos que salieron. */
function pegar(src, casilla, texto, recogeLaPantalla) {
  if (!/export function vigilarLoQueNoCabe\(/.test(src)) throw new Ciega(`${LIB} ya no exporta vigilarLoQueNoCabe`)
  const vigilar = new Function(`${src.replace('export function', 'function')}\nreturn vigilarLoQueNoCabe`)()
  const avisos = [], luego = []
  let oyente = null, quitado = false
  const soltar = vigilar({ setTimeout: (f) => luego.push(f), document: {
    addEventListener: (que, f) => { if (que === 'paste') oyente = f }, removeEventListener: (q, f) => { quitado = f === oyente } } },
  (sobran, tope) => avisos.push([sobran, tope]))
  if (!oyente) throw new Ciega('no se registró el oyente de lo que se pega')
  const e = { target: { selectionStart: 0, selectionEnd: 0, value: '', ...casilla }, clipboardData: { getData: () => texto }, defaultPrevented: false }
  oyente(e)
  e.defaultPrevented = !!recogeLaPantalla
  luego.forEach((f) => f())
  soltar()
  if (!quitado) avisos.push('NO SE SUELTA')
  return JSON.stringify(avisos)
}

function medir(f) {
  const fallos = []
  let n = 0
  const ok = (cond, texto) => { n++; if (!cond) fallos.push(texto) }

  const area = (mas) => ({ tagName: 'TEXTAREA', maxLength: 10, ...mas })
  const p = (c, t, r) => pegar(f[LIB], c, t, r)
  ok(p(area(), 'x'.repeat(10)) === '[]', 'avisa de lo que cabe justo')
  ok(p(area({ value: 'abc', selectionStart: 3, selectionEnd: 3 }), 'x'.repeat(9)) === '[[2,10]]', 'no dice cuántos se quedan fuera')
  ok(p(area({ value: 'abc', selectionEnd: 3 }), 'x'.repeat(10)) === '[]', 'no cuenta que lo seleccionado se sustituye')
  ok(p(area({ value: 'x'.repeat(10), selectionStart: 10, selectionEnd: 10 }), 'abc') === '[[3,10]]', 'con la casilla llena no dice que no entró nada')
  ok(p(area(), 'abcd\r\nefghi') === '[]', 'cuenta dos veces un salto de línea de Windows')
  ok(p({ tagName: 'INPUT', maxLength: 10 }, 'abcde\nfghij') === '[]', 'en una línea cuenta un salto que no entra')
  ok(p(area(), 'x'.repeat(20), true) === '[]', 'avisa aunque la pantalla haya recogido ella lo pegado')
  ok(p(area({ maxLength: -1 }), 'x'.repeat(20)) === '[]', 'avisa en una casilla sin tope')
  ok(p(area({ tagName: 'DIV' }), 'x'.repeat(20)) === '[]', 'avisa fuera de una casilla')
  ok(p({ tagName: 'INPUT', maxLength: 10, selectionStart: null, selectionEnd: null }, 'x'.repeat(20)) === '[]', 'adivina en una casilla de correo')

  ok(/useEffect\(\(\) => vigilarLoQueNoCabe\(window,/.test(f[AVISO]), `${AVISO} no lo monta`)
  for (const l of TEXTOS) for (const k of ['one', 'other'])
    ok(/\{\{tope\}\}/.test(JSON.parse(f[l])[`wizard.no_cabe_${k}`] || ''), `falta el texto en ${l} (${k})`)
  return { fallos, n }
}

try {
  const f = Object.fromEntries([LIB, AVISO, ...TEXTOS].map((x) => [x, lee(x)]))
  const con = (fich, de, a) => {
    if (!f[fich].includes(de)) throw new Ciega(`no encuentro el trozo que se rompe a propósito: ${de}`)
    return medir({ ...f, [fich]: f[fich].replace(de, a) })
  }
  const { fallos, n } = medir(f)
  fallos.forEach((x) => console.log(`✗ ${x}`))

  const roturas = [
    ['no cuenta lo seleccionado', () => con(LIB, 'c.value.length - seleccionado', 'c.value.length'), /seleccionado/],
    ['avisa aunque lo recoja la pantalla', () => con(LIB, 'if (!e.defaultPrevented) ', ''), /recogido ella/],
    ['cuenta por dos el salto de Windows', () => con(LIB, ".replace(/\\r\\n?/g, '\\n')", ''), /salto de línea de Windows/],
    ['no se monta', () => con(AVISO, 'useEffect(() => vigilarLoQueNoCabe(window,', 'useEffect(() => nada(window,'), /no lo monta/],
  ]
  for (const [nombre, romper, re] of roturas) {
    const visto = romper().fallos.some((x) => re.test(x))
    console.log(`${visto ? '✓' : '✗'} rotura «${nombre}»`)
    if (!visto) fallos.push(`la rotura «${nombre}» pasa sin que se note`)
  }
  let ciega = false
  try { con(LIB, 'function vigilarLoQueNoCabe(', 'function otroNombre(') } catch (x) { ciega = x instanceof Ciega }
  console.log(`${ciega ? '✓' : '✗'} un renombre sale MEDICIÓN CIEGA`)
  if (!ciega) fallos.push('un renombre no sale MEDICIÓN CIEGA')

  if (fallos.length) { console.log(`VEREDICTO: ROJO — ${fallos[0]}`); process.exit(1) }
  console.log(`VEREDICTO: VERDE — ${n} afirmaciones y ${roturas.length + 1} roturas demostradas`)
} catch (e) {
  console.log(`VEREDICTO: ROJO — ${e instanceof Ciega ? 'MEDICIÓN CIEGA: ' : ''}${e.message}`)
  process.exit(1)
}
