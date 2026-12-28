#!/usr/bin/env node
/**
 * UNA LECTURA QUE NO LLEGA NO SE DA POR REGISTRADA (drenaje `:08` v2846).
 *
 * Confirmar el paso 10 guardaba la marca «lectura confirmada» antes de que el servidor la aceptara y no
 * la retiraba nunca: si no llegaba, el paso quedaba cerrado también tras recargar, el 11 prometía un
 * correo y el sobre de firma no salía jamás. Aquí se EJECUTA `frontend/src/lib/lecturaConfirmada.js` y se
 * comprueba, por líneas, que las pantallas la piden. En pantalla lo mide el recorrido
 * `la-lectura-que-no-llega-se-dice` de `npm run e2e:wizard`.
 *
 * Si falla DESPUÉS de aceptarse, con la página ya recargada, lo cuenta el pulso (`guardados_sin_aterrizar`
 * con `LECTURA`): la marca se retira y el paso 10 se reabre (v2938).
 *
 * LÍMITE: el pulso no dice de qué hijo era; se reabren los que él mismo no da por hechos.
 */
import { readFileSync } from 'node:fs'

const RAIZ = new URL('../../', import.meta.url)
const leer = (r) => readFileSync(new URL(r, RAIZ), 'utf8')
const LIB = 'frontend/src/lib/lecturaConfirmada.js'
const PASO10 = 'frontend/src/pages/steps/Step10Review.jsx'
const PASO11 = 'frontend/src/pages/steps/Step11Sign.jsx'
const PAGINA = 'frontend/src/pages/WizardPage.jsx'
const CTX = 'frontend/src/context/WizardContext.jsx'
const FUENTES = Object.fromEntries([LIB, PASO10, PASO11, PAGINA, CTX].map(r => [r, leer(r)]))

const NOMBRES = ['claveDeLectura', 'ponerMarca', 'paraGuardar', 'hayConfirmada', 'hayEnviando',
  'lecturasFallidas', 'guardadoDeLectura', 'sinLecturasFallidas', 'retirarLasQueSePerdieron']

async function medir(f) {
  const fallos = []; let n = 0
  const ok = (que, cond, visto) => { n++; if (!cond) fallos.push(`${que} (${JSON.stringify(visto)})`) }
  let L
  try { L = await import('data:text/javascript;base64,' + Buffer.from(f[LIB]).toString('base64')) } catch (e) { return { ciega: e.message } }
  const faltan = NOMBRES.filter(x => typeof L[x] !== 'function')
  if (faltan.length) return { ciega: `no existe ${faltan.join(', ')} en ${LIB}` }

  /** Un guardado con su almacén de marcas, y un `enviar` que se resuelve cuando se le dice. */
  const montar = () => {
    let marcas = {}; const intentos = {}; const pendientes = []
    return {
      ver: () => marcas,
      confirmar: (clave = 'h1') => L.guardadoDeLectura({
        clave, intentos, poner: (k, e) => { marcas = L.ponerMarca(marcas, k, e) },
        enviar: () => new Promise((si, no) => pendientes.push({ si, no })) }),
      acabar: async (i, bien, p) => { bien ? pendientes[i].si({ ok: 1 }) : pendientes[i].no(new Error('x')); return p.then(() => 'entró', () => 'falló') },
    }
  }
  const a = montar(); let g = a.confirmar()
  ok('al confirmar la lectura va de camino, no consta', a.ver().h1 === 'enviando', a.ver())
  ok('y no se guarda en la pestaña', !Object.keys(L.paraGuardar(a.ver())).length, L.paraGuardar(a.ver()))
  ok('pero cierra los pasos al instante', L.hayConfirmada(a.ver()) && L.hayEnviando(a.ver()), a.ver())
  ok('un fallo llega a la cola de guardado', await a.acabar(0, false, g()) === 'falló', a.ver())
  ok('y la marca se retira', a.ver().h1 === 'fallida' && !L.hayConfirmada(a.ver()) && L.lecturasFallidas(a.ver()).join() === 'h1', a.ver())
  await a.acabar(1, true, g())
  ok('el reintento que entra la registra', a.ver().h1 === true && L.paraGuardar(a.ver()).h1 === true, a.ver())
  g.alFallar()
  ok('y si después no se pudo escribir, se retira', a.ver().h1 === 'fallida', a.ver())

  const b = montar(); const vieja = b.confirmar(); const p1 = vieja(); const nueva = b.confirmar(); const p2 = nueva()
  await b.acabar(1, true, p2); await b.acabar(0, false, p1); vieja.alFallar()
  ok('la última confirmación manda sobre la anterior', b.ver().h1 === true, b.ver())

  const m = { h1: 'fallida', h2: true, '*': 'fallida' }
  const r = { s_gdpr: { h1: true }, s_review: { h1: true, h2: true } }
  const s = L.sinLecturasFallidas(r, m)
  ok('el hijo que falló vuelve a estar pendiente solo en su revisión, y el otro no', !s.s_review.h1 && s.s_review.h2 && s.s_gdpr.h1, s)
  ok('sin fallos no se toca nada', L.sinLecturasFallidas(r, { h1: true }) === r, null)
  ok('sin hijo elegido, la marca es de la solicitud', L.claveDeLectura(null) === '*' && L.claveDeLectura('h1') === 'h1', null)
  ok('una marca antigua sigue constando', L.hayConfirmada({ '*': true }) && L.paraGuardar({ '*': true })['*'] === true, null)

  const pasos = (h1, h2) => [{ enrollment_id: 'h1', pasos: { review_completed: h1 } }, { enrollment_id: 'h2', pasos: { review_completed: h2 } }]
  const v = { h1: true, h2: true }
  const perdidas = L.retirarLasQueSePerdieron(v, pasos(true, false))
  ok('una lectura perdida tras recargar se retira, y la que consta no', perdidas.h1 === true && perdidas.h2 === 'fallida', perdidas)
  ok('sin saber los pasos de cada hijo, se retiran todas', L.lecturasFallidas(L.retirarLasQueSePerdieron(v, null)).length === 2, null)
  ok('la que va de camino no se toca', L.retirarLasQueSePerdieron({ h1: 'enviando' }, null).h1 === 'enviando', null)
  ok('si constan todas, no cambia nada', L.retirarLasQueSePerdieron(v, pasos(true, true)) === v
    && L.retirarLasQueSePerdieron({ '*': true }, pasos(true, true))['*'] === true, null)
  ok('la marca de la solicitud entera cae si falta algún hijo', L.retirarLasQueSePerdieron({ '*': true }, pasos(true, false))['*'] === 'fallida', null)

  const linea = (que, r, re) => ok(que, re.test(f[r]), r)
  linea('el paso 10 confirma por ese guardado', PASO10, /enqueueSave\(guardadoDeLectura\(\{/)
  linea('el paso 10 dice el documento que no cargó', PASO10, /docsSinCargar\[current\.file_id\] \?/)
  linea('el paso 10 deja volver a pedir el paquete', PASO10, /setLoadErr\(''\); setAttempt\(0\); setReloadKey/)
  linea('en la pestaña solo se guarda lo que consta', CTX, /saveSession\(\{ reviewConfirmadosLocales: paraGuardar\(next\) \}\)/)
  linea('el trabajo que falla después lo retira', CTX, /apuntado\.envio\.fn\.alFallar\(\)/)
  linea('el pulso que trae una lectura perdida la retira', CTX, /includes\('LECTURA'\)\) \{\s*setReviewConfirmadosLocalesRaw\(\(prev\) => \{\s*const next = retirarLasQueSePerdieron\(/)
  linea('el paso 10 se reabre', PAGINA, /if \(lecturasSinLlegar\) removeCompletedStep\(/)
  linea('los hijos resueltos descuentan las que fallaron', PAGINA, /sinLecturasFallidas\(resueltosEnSesion, reviewConfirmadosLocales\)/)
  linea('el paso 11 lo dice', PASO11, /if \(sinLlegar\.length\) \{/)
  linea('el paso 11 pregunta con la identidad del enlace', PASO11, /initiateSigningRead\(\{[^}]*n: recoveryNonce/)
  ok('el paso 11 no enseña el mensaje del servidor', !/if \(initial\) setErr\(e\.message/.test(f[PASO11]), PASO11)
  return { fallos, n }
}

const cierra = (v) => { console.log(`VEREDICTO: ${v}`); process.exit(v.startsWith('VERDE') ? 0 : 1) }
const base = await medir(FUENTES)
if (base.ciega) cierra(`ROJO — MEDICIÓN CIEGA: ${base.ciega}`)
if (base.fallos.length) cierra(`ROJO — ${base.fallos.join(' · ')}`)

const ROTURAS = [
  ['marcarla como registrada antes de saberlo', LIB, "marcar(ENVIANDO);\n  const guardar", "marcar(REGISTRADA);\n  const guardar", 'va de camino'],
  ['guardar en la pestaña lo que no consta', LIB, 'filter(([, e]) => e === REGISTRADA)', 'filter(() => true)', 'no se guarda'],
  ['no retirarla al fallar', LIB, '(e) => { marcar(FALLIDA); throw e; }', '(e) => { throw e; }', 'la marca se retira'],
  ['tragarse el fallo', LIB, 'marcar(FALLIDA); throw e;', 'marcar(FALLIDA);', 'llega a la cola'],
  ['que una respuesta vieja mande', LIB, 'if (intentos[clave] === mio) poner', 'poner', 'la última confirmación'],
  ['no reabrir al hijo que falló', LIB, 'if (!fallidas.length) return resueltosLocales;', 'return resueltosLocales;', 'vuelve a estar pendiente'],
  ['volver a la marca directa en el paso 10', PASO10, 'enqueueSave(guardadoDeLectura({', 'enqueueSave(({', 'por ese guardado'],
  ['no reabrir el paso 10', PAGINA, 'if (lecturasSinLlegar) removeCompletedStep(', 'if (false) removeCompletedStep(', 'se reabre'],
  ['no retirar la que se perdió', LIB, 'reduce((m, k) => ponerMarca(m, k, FALLIDA), marcas)', 'reduce((m) => m, marcas)', 'tras recargar se retira'],
  ['retirar también la que consta', LIB, '&& !hechas.includes(k)', '', 'y la que consta no'],
  ['no hacer caso al pulso', CTX, "includes('LECTURA')", "includes('NADA')", 'el pulso que trae'],
  ['callarlo en el paso 11', PASO11, 'if (sinLlegar.length) {', 'if (false) {', 'el paso 11 lo dice'],
]
for (const [que, r, de, a, debe] of ROTURAS) {
  if (FUENTES[r].split(de).length !== 2) cierra(`ROJO — MEDICIÓN CIEGA: la rotura «${que}» no encuentra qué romper`)
  const x = await medir({ ...FUENTES, [r]: FUENTES[r].replace(de, () => a) })
  if (x.ciega || !x.fallos.some(t => t.includes(debe))) cierra(`ROJO — la rotura «${que}» no se ve: ${JSON.stringify(x)}`)
}
const renombrada = await medir({ ...FUENTES, [LIB]: FUENTES[LIB].replaceAll('guardadoDeLectura', 'otroNombre') })
if (!renombrada.ciega) cierra('ROJO — un renombre no sale como MEDICIÓN CIEGA')
cierra(`VERDE — ${base.n} afirmaciones, ${ROTURAS.length} roturas vistas y 1 medición ciega vista`)
