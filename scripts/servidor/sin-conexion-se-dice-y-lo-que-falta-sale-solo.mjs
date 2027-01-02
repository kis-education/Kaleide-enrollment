#!/usr/bin/env node
/**
 * SIN CONEXIÓN SE DICE, Y LO QUE FALTA SALE SOLO AL VOLVER (drenaje `:08` v3160).
 *
 * El asistente no escuchaba a la red. Con el teléfono sin conexión un guardado decía «No se ha podido
 * guardar», sin decir por qué, y no se volvía a mandar hasta que un tutor pulsara o guardara otra cosa; lo
 * que falta solo vive en la página (KAL-7), así que cerrarla lo perdía. La portada decía «te hemos enviado
 * un enlace» sin haber podido pedirlo, y otros pasos enseñaban el texto en inglés del navegador.
 * Aquí se EJECUTA `frontend/src/lib/sinConexion.js` con una red de mentira y se comprueba, por líneas, que
 * las pantallas lo piden. En pantalla lo mide `sin-conexion-se-dice` de `npm run e2e:wizard`.
 *
 * LÍMITE: con `navigator.onLine` en `true` y sin salida real (una wifi sin internet) no consta la falta de
 * red: sale el aviso de siempre, con su botón.
 */
import { readFileSync } from 'node:fs'

const RAIZ = new URL('../../', import.meta.url)
const S = 'frontend/src/'
const LIB = S + 'lib/sinConexion.js', CTX = S + 'context/WizardContext.jsx', AVISO = S + 'components/SaveIndicator.jsx'
const ENVIO = S + 'components/SubmitErrorBanner.jsx', VERJA = S + 'components/StepUpGate.jsx', OTRA = S + 'components/StepUpReverify.jsx'
const PORTADA = S + 'pages/LandingPage.jsx', P7 = S + 'pages/steps/Step7Review.jsx', P10 = S + 'pages/steps/Step10Review.jsx', P11 = S + 'pages/steps/Step11Sign.jsx'
const ES = 'frontend/public/locales/es/translation.json', EN = 'frontend/public/locales/en/translation.json'
const FUENTES = Object.fromEntries([LIB, CTX, AVISO, ENVIO, VERJA, OTRA, PORTADA, P7, P10, P11, ES, EN].map(r => [r, readFileSync(new URL(r, RAIZ), 'utf8')]))

const oyentes = {}
globalThis.window = {
  addEventListener: (e, f) => (oyentes[e] ||= new Set()).add(f),
  removeEventListener: (e, f) => oyentes[e]?.delete(f),
}
let onLine = true
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { get onLine() { return onLine } } })
const suena = (e) => [...(oyentes[e] || [])].forEach(f => f())
const IMPORTA = "import { useSyncExternalStore } from 'react';"

async function medir(f) {
  const fallos = []; let n = 0
  const ok = (que, cond, visto) => { n++; if (!cond) fallos.push(`${que} (${JSON.stringify(visto)})`) }
  if (!f[LIB].includes(IMPORTA)) return { ciega: `${LIB} ya no importa useSyncExternalStore` }
  let L
  const doble = f[LIB].replace(IMPORTA, 'const useSyncExternalStore = (s, g) => { s(() => { globalThis.__repintes++ }); return g(); };')
  try { L = await import('data:text/javascript;base64,' + Buffer.from(doble).toString('base64')) } catch (e) { return { ciega: e.message } }
  for (const x of ['sinConexion', 'alVolverLaConexion', 'useSinConexion', 'textoDelFallo']) if (typeof L[x] !== 'function') return { ciega: `no existe ${x} en ${LIB}` }

  const t = (k) => `<${k}>`
  const corte = Object.assign(new Error('Failed to fetch'), { transporte: true })
  onLine = true
  ok('con red no se afirma que falte', L.sinConexion() === false, null)
  ok('un corte no enseña el texto del navegador', L.textoDelFallo(corte, t, 'r') === '<r>', L.textoDelFallo(corte, t, 'r'))
  ok('lo que contesta el servidor sí se dice', L.textoDelFallo(new Error('motivo'), t, 'r') === 'motivo', null)
  ok('sin mensaje sale el respaldo', L.textoDelFallo(null, t, 'r') === '<r>', null)
  onLine = undefined
  ok('un navegador que no lo sabe no se da por desconectado', L.sinConexion() === false, null)
  onLine = false
  ok('sin red consta', L.sinConexion() === true, null)
  ok('y se dice esa causa', L.textoDelFallo(corte, t, 'r') === '<error.sin_conexion>', null)

  let veces = 0; globalThis.__repintes = 0
  const deja = L.alVolverLaConexion(() => { veces++ }); L.useSinConexion()
  suena('offline')
  ok('perder la red no reenvía, pero repinta', veces === 0 && globalThis.__repintes === 1, [veces, globalThis.__repintes])
  onLine = true; suena('online')
  ok('volver la red avisa una vez y repinta', veces === 1 && globalThis.__repintes === 2, [veces, globalThis.__repintes])
  deja(); suena('online')
  ok('dejar de escuchar deja de escuchar', veces === 1, veces)
  oyentes.online?.clear(); oyentes.offline?.clear()

  const linea = (que, r, re) => ok(que, re.test(f[r]), r)
  linea('al volver sale lo que no entró, sin enviar la solicitud', CTX, /alVolverLaConexion\(\(\) => \{\s+awaitPendingSave\(\)\.then\(\(\) => \{ if \(saveStateRef\.current === 'error'\) reenviarFallidos\(false\); \}\);/)
  linea('la barra lo dice antes que nada', AVISO, /gap: 6 \};[\s\S]{0,300}if \(sinRed\) \{[\s\S]{0,300}t\('wizard\.sin_conexion'\)/)
  linea('el envío que falla dice la causa', ENVIO, /sinRed \? 'wizard\.submit_failed\.sin_conexion'/)
  linea('no se pasa a la confirmación sin red', P7, /if \(sinConexion\(\)\) \{ setErr\(t\('error\.sin_conexion'\)\); return; \}/)
  linea('la portada no dice «enviado» sin red', PORTADA, /if \(sinConexion\(\)\) \{ setErr\(t\('error\.sin_conexion'\)\); return; \}[\s\S]{0,200}setSent\(true\)/)
  linea('la verja no dice «enviando» sin red', VERJA, /if \(sinConexion\(\)\) \{ setInfo\(''\); setErr\(t\('error\.sin_conexion'\)\); return; \}[\s\S]{0,900}setEnviando\(true\)/)
  for (const r of [VERJA, OTRA, P7, P10, P11]) linea('un fallo se dice por la pieza única', r, /textoDelFallo\(e, t, '/)
  for (const r of [ES, EN]) {
    const j = JSON.parse(f[r])
    ok('los tres textos existen', ['wizard.sin_conexion', 'wizard.submit_failed.sin_conexion', 'error.sin_conexion'].every(k => j[k]), r)
    ok('la barra pide no cerrar la página', /no cierres esta página|don't close this page/.test(j['wizard.sin_conexion'] || ''), j['wizard.sin_conexion'])
    ok('el aviso del envío nombra el botón que hay', (j['wizard.submit_failed.sin_conexion'] || '').includes(j['wizard.submit_retry']), j['wizard.submit_retry'])
  }
  return { fallos, n }
}

const cierra = (v) => { console.log(`VEREDICTO: ${v}`); process.exit(v.startsWith('VERDE') ? 0 : 1) }
const base = await medir(FUENTES)
if (base.ciega) cierra(`ROJO — MEDICIÓN CIEGA: ${base.ciega}`)
if (base.fallos.length) cierra(`ROJO — ${base.fallos.join(' · ')}`)

const ROTURAS = [
  ['dar por desconectado a quien no lo sabe', LIB, 'navigator.onLine === false', '!navigator.onLine', 'no lo sabe'],
  ['enseñar el texto del navegador', LIB, 'if (e && e.transporte === true) return t(respaldo);', '', 'texto del navegador'],
  ['escuchar la pérdida en vez de la vuelta', LIB, "  window.addEventListener('online', cb);\n  return () => window", "  window.addEventListener('offline', cb);\n  return () => window", 'no reenvía'],
  ['no reenviar al volver', CTX, 'useEffect(() => alVolverLaConexion(', 'useEffect(() => (() => undefined)(', 'al volver sale'],
  ['enviar la solicitud sola', CTX, "=== 'error') reenviarFallidos(false); });", "=== 'error') reenviarFallidos(true); });", 'sin enviar la solicitud'],
  ['callarlo en la barra', AVISO, 'if (sinRed) {', 'if (false) {', 'la barra lo dice'],
  ['pasar a la confirmación', P7, 'if (sinConexion()) {', 'if (false) {', 'confirmación sin red'],
  ['decir que el enlace se ha enviado', PORTADA, 'if (sinConexion()) {', 'if (false) {', 'la portada'],
]
for (const [que, r, de, a, debe] of ROTURAS) {
  if (FUENTES[r].split(de).length !== 2) cierra(`ROJO — MEDICIÓN CIEGA: la rotura «${que}» no encuentra qué romper`)
  const x = await medir({ ...FUENTES, [r]: FUENTES[r].replace(de, () => a) })
  if (x.ciega || !x.fallos.some(y => y.includes(debe))) cierra(`ROJO — la rotura «${que}» no se ve: ${JSON.stringify(x)}`)
}
const renombrada = await medir({ ...FUENTES, [LIB]: FUENTES[LIB].replaceAll('textoDelFallo', 'otroNombre') })
if (!renombrada.ciega) cierra('ROJO — un renombre no sale como MEDICIÓN CIEGA')
cierra(`VERDE — ${base.n} afirmaciones, ${ROTURAS.length} roturas vistas y 1 medición ciega vista`)
