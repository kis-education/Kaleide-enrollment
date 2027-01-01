#!/usr/bin/env node
/**
 * UN DNI QUE NO CUADRA SE DICE AL ESCRIBIRLO (drenaje `:08` v3146)
 *
 * Lo que pasaba: un DNI o un NIE con la letra equivocada, sin letra o con una cifra de menos se guardaba sin
 * una palabra, y se descubría meses después, cuando Hacienda rechazaba la factura de esa persona.
 *
 * Qué protege: que la casilla lo avise, que NUNCA impida seguir (un documento de otro país puede tener la misma
 * forma) y que un número bueno o un pasaporte no saquen ningún aviso. Es la
 * misma cuenta que lleva el KMS, medida con los mismos casos.
 *
 * Roturas demostradas: dar por buena cualquier letra · avisar de un NIE bueno · avisar de un pasaporte · no exigir la letra ·
 * no enseñarlo en el paso 2 · sin texto. Un renombre sale MEDICIÓN CIEGA.
 *
 * Límite: que el aviso se vea y se vaya se miró en Chromium al construirlo, no aquí.
 *
 * Solo lee el repositorio.   node scripts/servidor/un-dni-que-no-cuadra-se-dice-al-escribirlo.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
class Ciega extends Error {}

// Los MISMOS casos en los dos repositorios: así las dos cuentas no pueden separarse. Números inventados.
const NO_CUADRA = ['12345678A', '12345678', '1234567Z', '123456789Z', '12.345.678-a', 'X1234567A', 'X123456L', 'X1234567', 'K1234567A']
const CALLA = ['', null, undefined, '12345678Z', ' 12.345.678-z ', 'X1234567L', 'Y1234567X', 'Z1234567R', 'K1234567L', 'AAA123456', 'AB1234567', '123456789', 'PASAPORTE', '123']

const CUENTA = 'frontend/src/lib/documentoQueNoCuadra.js'
const NOMBRE = 'documentoQueNoCuadra'
const AVISO = 'frontend/src/components/AvisoDelDocumento.jsx'
const PASO = 'frontend/src/pages/steps/Step2Persons.jsx'
const TEXTOS = ['es', 'en'].map((l) => `frontend/public/locales/${l}/translation.json`)
const FICHEROS = [CUENTA, AVISO, PASO, ...TEXTOS]

function medir(fuentes) {
  const fallos = []
  let n = 0
  const ok = (cond, texto) => { n++; if (!cond) fallos.push(texto) }
  if (!fuentes[CUENTA].includes(`export function ${NOMBRE}(`)) throw new Ciega(`no encuentro ${NOMBRE}`)
  const juzga = new Function(`${fuentes[CUENTA].replace('export function', 'function')}\nreturn ${NOMBRE}`)()
  for (const v of NO_CUADRA) ok(juzga(v) === true, `no avisa de ${v}`)
  for (const v of CALLA) ok(juzga(v) === false, `avisa de ${v}`)
  ok(fuentes[AVISO].includes(`!${NOMBRE}(numero)`), 'el aviso no pide la cuenta')
  ok(fuentes[PASO].includes('<AvisoDelDocumento numero={person.id_number} />'), 'el paso 2 no lo enseña')
  for (const f of TEXTOS) ok(JSON.parse(fuentes[f])['field.id_number_check'], `${f} no tiene el texto`)
  return { fallos, n }
}

const ROTURAS = [
  ['da por buena cualquier letra', CUENTA, "return v[8] !== LETRAS[Number(cifras) % 23]", 'return false', /no avisa de 12345678A/],
  ['avisa de un NIE bueno', CUENTA, "Y: '1'", "Y: '7'", /^avisa de Y1234567X/],
  ['avisa de un pasaporte', CUENTA, '[XYZKLM]\\d{6,8}[A-Z]?)$/', '[XYZKLM]\\d{6,8}[A-Z]?|[A-Z]{3}\\d{6})$/', /avisa de AAA123456/],
  ['no exige la letra', CUENTA, '^(\\d{8}|', '^(', /no avisa de 12345678$/],
  ['el paso 2 no lo enseña', PASO, '<AvisoDelDocumento numero', '<Otro numero', /paso 2/],
  ['sin texto', TEXTOS[0], '"field.id_number_check"', '"otra"', /no tiene el texto/],
]

const cambia = (t, de, a) => {
  if (!t.includes(de)) throw new Ciega(`no encuentro el trozo que se rompe a propósito: ${de}`)
  return t.replace(de, a)
}

try {
  const fuentes = Object.fromEntries(FICHEROS.map((f) => [f, fs.readFileSync(path.join(RAIZ, f), 'utf8')]))
  const { fallos, n } = medir(fuentes)
  fallos.forEach((f) => console.log(`✗ ${f}`))
  for (const [nombre, f, de, a, re] of ROTURAS) {
    const visto = medir({ ...fuentes, [f]: cambia(fuentes[f], de, a) }).fallos.some((x) => re.test(x))
    console.log(`${visto ? '✓' : '✗'} rotura «${nombre}»`)
    if (!visto) fallos.push(`la rotura «${nombre}» pasa sin que se note`)
  }
  let ciega = false
  try { medir({ ...fuentes, [CUENTA]: fuentes[CUENTA].replaceAll(NOMBRE, 'otroNombre') }) } catch (x) { ciega = x instanceof Ciega }
  console.log(`${ciega ? '✓' : '✗'} un renombre sale MEDICIÓN CIEGA`)
  if (!ciega) fallos.push('un renombre no sale MEDICIÓN CIEGA')

  if (fallos.length) { console.log(`VEREDICTO: ROJO — ${fallos[0]}`); process.exit(1) }
  console.log(`VEREDICTO: VERDE — ${n} afirmaciones y ${ROTURAS.length + 1} roturas demostradas`)
} catch (e) {
  console.log(`VEREDICTO: ROJO — ${e instanceof Ciega ? 'MEDICIÓN CIEGA: ' : ''}${e.message}`)
  process.exit(1)
}
