#!/usr/bin/env node
/**
 * Qué protege: que volver al paso 9 no retire los permisos que un tutor ya dio. El paso manda todas sus
 * casillas y en el registro legal vale la última respuesta, así que una que consta contestada y no se
 * conoce no se manda si el tutor no la toca, y se dice.
 *
 * EJECUTA `frontend/src/lib/consentimientosGuardados.js` y lee la lista REAL de
 * `signingConsentTexts.js`: el KMS contesta cada permiso de imagen con la clave `<tipo>_<uso>` y ésa
 * tiene que ser su casilla. Que el paso 9 lo pida, por líneas. En pantalla lo mide el recorrido
 * `permisos-ya-dados-no-se-retiran` del muro. Sin red y sin navegador.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const leer = (r) => { try { return readFileSync(join(RAIZ, r), 'utf8') } catch { return '' } }
const lib = leer('frontend/src/lib/consentimientosGuardados.js')
const lista = leer('frontend/src/signingConsentTexts.js')
const paso = leer('frontend/src/pages/steps/Step9Gdpr.jsx')
const contexto = leer('frontend/src/context/WizardContext.jsx')
let afirmaciones = 0
const importar = (f) => import('data:text/javascript;base64,' + Buffer.from(f).toString('base64') + '#' + Math.random())

async function comprobarLib(fuente) {
  const malas = []
  const M = await importar(fuente)
  for (const f of ['claveDeCasilla', 'delServidor', 'sinConocer', 'seManda']) {
    if (typeof M[f] !== 'function') return [`MEDICIÓN CIEGA: «${f}» ya no existe`]
  }
  const es = (que, hay, espero) => {
    afirmaciones++
    if (JSON.stringify(hay) !== JSON.stringify(espero)) malas.push(`${que}: esperaba ${JSON.stringify(espero)} y sale ${JSON.stringify(hay)}`)
  }
  const sin = (constaRespuesta, form) => M.sinConocer({ constaRespuesta, form, codigosDeImagen: ['IMAGE_RIGHTS'] })
  const NADA = { gen: false, img: false }, TODO = { gen: true, img: true }
  es('primera vez', sin(false, null), NADA)
  es('primera vez, ya marcando', sin(false, { gen: { A: true } }), NADA)
  es('consta y no llegó', sin(true, null), TODO)
  es('consta, no llegó y ha tocado algo', sin(true, { gen: { A: true }, tocados: { A: true } }), TODO)
  es('mandado entero en esta sesión', sin(true, { completo: true }), NADA)
  es('llegó, cada uso con su clave', sin(true, M.delServidor({ gen: {}, img: { n: { IMAGE_RIGHTS_NEWSLETTER: true } } })), NADA)
  es('llegó con los usos juntos', sin(true, M.delServidor({ gen: {}, img: { n: { IMAGE_RIGHTS: false } } })), { gen: false, img: true })
  es('llegó sin nada de imagen', sin(true, M.delServidor({ gen: {} })), NADA)

  const manda = (desconocido, tocados, clave) => M.seManda({ desconocido, tocados, clave })
  es('lo conocido se manda siempre', manda(false, {}, 'A'), true)
  es('lo desconocido sin tocar no se manda', manda(true, {}, 'A'), false)
  es('sin nada tocado tampoco', manda(true, undefined, 'A'), false)
  es('lo desconocido que se toca se manda', manda(true, { A: true }, 'A'), true)
  es('tocar el de un hijo no toca el del otro',
    manda(true, { [M.claveDeCasilla('X', 'n1')]: true }, M.claveDeCasilla('X', 'n2')), false)
  return malas
}

async function comprobarLista(fuente) {
  const { SIGNING_CONSENTS } = await importar(fuente)
  const imagen = (SIGNING_CONSENTS || []).filter(c => c.consent_use)
  if (imagen.length !== 4) return [`MEDICIÓN CIEGA: hay ${imagen.length} permisos de imagen y se esperaban 4`]
  afirmaciones += SIGNING_CONSENTS.length
  return SIGNING_CONSENTS.filter(c => c.id !== c.code + (c.consent_use ? '_' + c.consent_use : ''))
    .map(c => `la casilla «${c.id}» no se llama como la contesta el KMS`)
}

function comprobarPaso(s) {
  const malas = []
  const exige = (que, re) => { afirmaciones++; if (!re.test(s)) malas.push(que) }
  exige('las generales se mandan sin mirar si se conocen', /generalConsents\.filter\(c => manda\(c\)\)\.forEach/)
  exige('las de imagen se mandan sin mirar si se conocen', /imageConsents\.filter\(c => manda\(c, s\.id\)\)\.forEach/)
  exige('un envío a medias se da por completo', /if \(!sin\.gen && !sin\.img\) updateSigningForm\('gdpr', f => \(\{ \.\.\.\(f \|\| \{\}\), completo: true/)
  exige('sin nada que registrar se manda una lista vacía', /if \(!consents\.length\) \{ onAdvance\(\); return; \}/)
  exige('ya no se dice que faltan respuestas', /\(sin\.gen \|\| sin\.img\) && \(/)
  return malas
}
const comprobarContexto = (s) => {
  afirmaciones++
  return /gdpr: delServidor\(data\.gdpr_consents\)/.test(s) ? [] : ['lo que contesta el servidor ya no se marca como suyo']
}

const fallos = [...await comprobarLib(lib), ...await comprobarLista(lista), ...comprobarPaso(paso), ...comprobarContexto(contexto)]
const propias = afirmaciones

const ROTURAS = [
  [comprobarLib, lib, 'lo que consta y no llegó pasa por «no»', '{ gen: !!constaRespuesta, img: !!constaRespuesta }', '{ gen: false, img: false }'],
  [comprobarLib, lib, 'los usos juntos se dan por conocidos', 'img: juntos', 'img: false'],
  [comprobarLib, lib, 'lo desconocido se manda sin tocar', '!desconocido ||', 'true ||'],
  [comprobarLib, lib, 'lo que toca el tutor no se manda', '|| !!(tocados && tocados[clave])', ''],
  [comprobarLib, lib, 'la clave pierde de quién es', "sujeto + '|' + id", 'id'],
  [comprobarLista, lista, 'una casilla cambia de nombre', "id:   'IMAGE_RIGHTS_NEWSLETTER'", "id:   'IMAGEN_BOLETIN'"],
  [comprobarPaso, paso, 'las de imagen se mandan todas', 'imageConsents.filter(c => manda(c, s.id))', 'imageConsents'],
  [comprobarPaso, paso, 'el aviso desaparece', '(sin.gen || sin.img) && (', 'false && ('],
  [comprobarContexto, contexto, 'lo del servidor no se distingue', 'delServidor(data.gdpr_consents)', 'data.gdpr_consents'],
]
for (const [medir, texto, nombre, a, b] of ROTURAS) {
  if (texto.split(a).length !== 2) { fallos.push(`MEDICIÓN CIEGA: no encuentro dónde romper «${nombre}»`); continue }
  if (!(await medir(texto.replace(a, b))).length) fallos.push(`la rotura «${nombre}» no se nota`)
}

fallos.forEach(f => console.log('✗ ' + f))
console.log(fallos.length ? `VEREDICTO: ROJO — ${fallos[0]}`
  : `VEREDICTO: VERDE — ${propias} afirmaciones, ${ROTURAS.length} roturas demostradas`)
process.exit(fallos.length ? 1 : 0)
