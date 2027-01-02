#!/usr/bin/env node
/**
 * UN CORREO MAL ESCRITO SE DICE (drenaje `:08` v3148)
 *
 * Lo que pasaba: `gmial.com` o `hotmail.con` tienen forma de correo, así que se guardaban sin una palabra y a esa
 * persona no le llegaba nunca nada: la portada decía «te hemos enviado un enlace» y el tutor lo esperaba.
 *
 * Qué protege: que la casilla pregunte «¿Querías decir…?» con el correo arreglado y un botón que lo pone; que no
 * cambie nada sola ni impida seguir; y que un dominio propio o de otro país no saque ningún aviso. Los mismos
 * casos se miden en los dos repositorios, así que las dos cuentas no pueden separarse.
 *
 * Roturas demostradas: cada trozo de la cuenta · que el botón no ponga la propuesta · quitarlo de cada pantalla · sin
 * texto. Un renombre sale MEDICIÓN CIEGA.
 *
 * Límite: que el aviso se vea y el botón funcione lo mide el recorrido `alta-nueva` del muro, no esto. Solo conoce
 * los servicios de correo más usados: una errata en el dominio propio de alguien no se puede saber.
 *
 * Solo lee el repositorio.   node scripts/servidor/un-correo-mal-escrito-se-dice.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
class Ciega extends Error {}

// Los MISMOS casos en los dos repositorios. Direcciones inventadas: lo que se mide es el dominio.
const PROPONE = {
  'gmial.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gmaill.com': 'gmail.com', 'gnail.com': 'gmail.com', 'GMIAL.COM': 'gmail.com',
  'gmail.con': 'gmail.com', 'gmial.con': 'gmail.com', 'gmail.co': 'gmail.com', 'gmail.es': 'gmail.com', 'gmail.cm': 'gmail.com',
  'hotmial.com': 'hotmail.com', 'hotmal.es': 'hotmail.es', 'homail.com': 'hotmail.com', 'hotmail.co': 'hotmail.com', 'hotmail.cmo': 'hotmail.com',
  'outlok.es': 'outlook.es', 'yahooo.com': 'yahoo.com', 'yaho.es': 'yahoo.es', 'iclud.com': 'icloud.com', 'empresa-inventada.con': 'empresa-inventada.com',
}
const CALLA = ['gmail.com', 'Gmail.com', 'hotmail.com', 'hotmail.es', 'outlook.es', 'yahoo.es', 'icloud.com', 'mail.com', 'ymail.com', 'email.com',
  'cloud.com', 'hotmail.se', 'hotmail.fr', 'yahoo.fr', 'yahoo.co.uk', 'hotmail.co.uk', 'live.com', 'love.com', 'msn.com', 'gmx.es', 'kaleide.org',
  'empresa-inventada.com', 'empresa-inventada.co', 'ejemplo.invalid', 'googlemail.com', 'gmail', 'g']

const CUENTA = 'frontend/src/lib/correoMalEscrito.js'
const NOMBRE = 'correoMalEscrito'
const AVISO = 'frontend/src/components/AvisoDelCorreo.jsx'
const TEXTOS = ['es', 'en'].map((l) => `frontend/public/locales/${l}/translation.json`)
const CLAVE = 'field.email_did_you_mean'
const lee = (t) => JSON.parse(t)[CLAVE]
const SITIOS = [
  ['la portada', 'frontend/src/pages/LandingPage.jsx', '<AvisoDelCorreo correo={email} onCorregir={v => { setEmail(v); setEmailErr'],
  ['la pantalla de «enviado»', 'frontend/src/pages/LandingPage.jsx', '<AvisoDelCorreo correo={email} onCorregir={v => { setEmail(v); setSubmitting(false); setSent(false)'],
  ['el otro tutor del paso 2', 'frontend/src/pages/steps/Step2Persons.jsx', '<AvisoDelCorreo correo={email} onCorregir={setEmail}'],
  ['los correos del paso 2', 'frontend/src/pages/steps/Step2Persons.jsx', '<AvisoDelCorreo correo={em.email_address} onCorregir={v => updateEmail(i, { ...em, email_address: v })}'],
]
const FICHEROS = [...new Set([CUENTA, AVISO, ...TEXTOS, ...SITIOS.map((s) => s[1])])]

function medir(fuentes) {
  const fallos = []
  let n = 0
  const ok = (cond, texto) => { n++; if (!cond) fallos.push(texto) }
  const m = fuentes[CUENTA].match(new RegExp(`^(?:export )?(function ${NOMBRE}\\([\\s\\S]*?^})`, 'm'))
  if (!m) throw new Ciega(`no encuentro ${NOMBRE}`)
  const juzga = new Function(`${m[1]}\nreturn ${NOMBRE}`)()
  for (const [mal, bien] of Object.entries(PROPONE)) ok(juzga(`Ana.Perez@${mal}`) === `Ana.Perez@${bien}`, `${mal} propone «${juzga(`Ana.Perez@${mal}`)}»`)
  for (const d of CALLA) ok(juzga(`ana@${d}`) === '', `avisa de ${d}`)
  for (const v of ['', null, undefined, 'ana', 'ana@', '@gmial.com', 'a@b@gmial.com']) ok(juzga(v) === '', `avisa de «${v}»`)
  ok(juzga(' ana@gmial.com ') === 'ana@gmail.com', 'un espacio al lado lo calla')

  ok(fuentes[AVISO].includes(`${NOMBRE}(correo)`), 'el aviso no pide la cuenta')
  ok(fuentes[AVISO].includes('onClick={() => onCorregir(propuesto)}') && fuentes[AVISO].split('onCorregir(').length === 2, 'el botón no pone la propuesta, o se pone sola')
  ok(fuentes[AVISO].includes('type="button"'), 'el botón envía el formulario')
  for (const [sitio, f, pieza] of SITIOS) ok(fuentes[f].includes(pieza), `falta en ${sitio}`)
  for (const f of TEXTOS) ok(lee(fuentes[f]), `${f} no tiene el texto`)
  return { fallos, n }
}

const ROTURAS = [
  ['una letra por otra', CUENTA, 'return dominio.slice(i + 1) === b.slice(i + 1)', 'return false', /^gnail\.com/],
  ['falta una', CUENTA, '|| dominio.slice(i) === b.slice(i + 1)', '', /^gmal\.com/],
  ['sobra una', CUENTA, '|| dominio.slice(i + 1) === b.slice(i) ', '', /^gmaill\.com/],
  ['cambiadas de sitio', CUENTA, 'dominio[i] === b[i + 1]', 'false', /^gmial\.com/],
  ['una terminación que no existe', CUENTA, '(con|cmo|', '(cmo|', /^empresa-inventada\.con/],
  ['Gmail de otro país', CUENTA, "dominio = 'gmail.com';", ';', /^gmail\.es/],
  ['corrige un servicio que existe', CUENTA, "'ymail.com', ", '', /^avisa de ymail/],
  ['corrige el correo de otro país', CUENTA, ' && !deOtroPais', '', /^avisa de hotmail\.se/],
  ['el botón no pone nada', AVISO, 'onCorregir(propuesto)', 'undefined', /el botón/],
  ['el botón envía el formulario', AVISO, 'type="button"', 'type="submit"', /envía el formulario/],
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
