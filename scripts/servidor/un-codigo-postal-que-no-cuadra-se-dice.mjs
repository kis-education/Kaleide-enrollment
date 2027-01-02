#!/usr/bin/env node
/**
 * UN CÓDIGO POSTAL QUE NO CUADRA SE DICE AL ESCRIBIRLO (drenaje `:08` v3150)
 *
 * Lo que pasaba: «8001» (le falta el cero) o «3500» se guardaban sin una palabra con España elegida, y salían así
 * impresos en las facturas de esa persona y en su factura electrónica.
 *
 * Qué protege: que se avise bajo la casilla del paso 2 del asistente, que NUNCA impida guardar, y que
 * calle con uno bueno, con la casilla vacía, sin país elegido o con otro país, donde son de otra forma.
 *
 * Roturas demostradas: dar por bueno uno de cuatro cifras · dar por buena una provincia que no existe · avisar sin
 * país o con otro · avisar con la casilla vacía · quitarlo de cada pantalla · sin texto. Un renombre sale MEDICIÓN CIEGA.
 *
 * Límite: que se vea y se vaya se miró en Chromium al construirlo; en la batería lo mide el recorrido `volver-atras-no-pierde-lo-escrito`.
 *
 * Solo lee el repositorio.   node scripts/servidor/un-codigo-postal-que-no-cuadra-se-dice.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
class Ciega extends Error {}

// Los MISMOS casos en los dos repositorios: así las dos cuentas no pueden separarse.
const NO_CUADRA = ['8001', '3500', '350011', '00123', '53001', '99999', '3500A', 'E-35001', 35]
const CALLA = ['', '  ', null, undefined, '35001', ' 35 001 ', '01001', '08001', '52001', 38001]

const CUENTA = 'frontend/src/lib/codigoPostalQueNoCuadra.js'
const NOMBRE = 'codigoPostalQueNoCuadra'
const AVISO = 'frontend/src/components/AvisoDelCodigoPostal.jsx'
const SITIOS = [
  ['la dirección del paso 2', 'frontend/src/components/AddressForm.jsx', '<AvisoDelCodigoPostal codigo={address.zip} pais={address.country_id}'],
]
const TEXTOS = ['frontend/public/locales/es/translation.json', 'frontend/public/locales/en/translation.json']
const CLAVE = 'field.zip_check'
const FICHEROS = [CUENTA, AVISO, ...SITIOS.map(([, f]) => f), ...TEXTOS]

function medir(fuentes) {
  const fallos = []
  let n = 0
  const ok = (cond, texto) => { n++; if (!cond) fallos.push(texto) }
  const m = fuentes[CUENTA].match(new RegExp(`^(?:export )?function ${NOMBRE}\\([\\s\\S]*?^}`, 'm'))
  if (!m) throw new Ciega(`no encuentro ${NOMBRE}`)
  const juzga = new Function(`${m[0].replace('export ', '')}\nreturn ${NOMBRE}`)()
  for (const v of NO_CUADRA) ok(juzga(v, 'ES') === true, `no avisa de ${v}`)
  for (const v of CALLA) ok(juzga(v, 'ES') === false, `avisa de «${v}»`)
  for (const p of ['', null, undefined, 'BE', 'PT']) ok(juzga('1000', p) === false, `avisa con el país «${p}»`)

  ok(fuentes[AVISO].includes('!useYaQuieto(codigo)') && fuentes[AVISO].includes(`!${NOMBRE}(codigo, pais)`), 'el aviso no pide la cuenta')
  for (const [sitio, f, pieza] of SITIOS) ok(fuentes[f].includes(pieza), `falta en ${sitio}`)
  for (const f of TEXTOS) ok(JSON.parse(fuentes[f])[CLAVE], `${f} no tiene el texto`)
  return { fallos, n }
}

const ROTURAS = [
  ['da por bueno uno de cuatro cifras', CUENTA, '[0-9]{3}$/', '[0-9]{2,3}$/', /no avisa de 3500$/],
  ['da por buena una provincia que no existe', CUENTA, '5[0-2]', '5[0-9]', /no avisa de 53001/],
  ['avisa sin país', CUENTA, "pais === 'ES' && ", '', /avisa con el país «»/],
  ['avisa con la casilla vacía', CUENTA, "v !== '' && ", '', /avisa de «»/],
  ...SITIOS.map(([sitio, f, pieza]) => [`falta en ${sitio}`, f, pieza, '<Otro', new RegExp(`falta en ${sitio}`)]),
  ['sin texto', TEXTOS[1], `"${CLAVE}"`, '"otra"', /no tiene el texto/],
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
