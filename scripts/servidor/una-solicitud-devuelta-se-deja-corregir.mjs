#!/usr/bin/env node
/**
 * CUANDO EL COLEGIO DEVUELVE UNA SOLICITUD PARA QUE SE CORRIJA, EL TUTOR LA PUEDE CORREGIR YA (① admisión).
 *
 * El defecto que lo trajo (2026-12-30): la puerta del enlace se copia 30 minutos y dentro lleva «ya
 * enviada». El aviso del colegio rehacía los datos, no esa copia ⇒ quien la tuviera abierta recibía
 * «no editable» al guardar hasta media hora después de que se la devolvieran.
 *
 * Qué afirma, EJECUTANDO `backend/Code.js` REAL con dobles (sin red ni datos reales):
 *   (A) con la puerta copiada como enviada, tras el aviso firmado del colegio el guardado entra;
 *   (B) sin ese aviso todo sigue igual: enviada ⇒ no editable, y sin preguntar otra vez al KMS;
 *   (C) lo que manda el propio tutor (su guardado, su tramo de firma) no cuesta un viaje;
 *   (D) una solicitud SIN enviar no paga nada por el aviso;
 *   (E) si el colegio la toca y sigue enviada, sigue cerrada, y la pregunta nueva vale para las siguientes;
 *   (F) mover la copia al renovar el enlace no la rejuvenece;
 *   (G) la copia que rehace el repaso de fondo con datos viejos tampoco cuela;
 *   (H) un aviso sin firma no apunta nada.
 * ⚠️ NO AFIRMA que el KMS avise al devolverla: eso es suyo (`kis-app kms-server/sys/transition-engine.gs`).
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createHash, createHmac } from 'node:crypto'
import vm from 'node:vm'

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const GID = '11111111-1111-4111-8111-111111111111'
const TOK = '22222222-2222-4222-8222-222222222222'
const TOK2 = '33333333-3333-4333-8333-333333333333'
const N = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SECRETO = 'secreto-de-arnes'
const bytes = (b) => Array.from(b).map((x) => (x > 127 ? x - 256 : x))

/** El mundo que persiste entre ejecuciones: la caché, el reloj y lo que hay guardado en el KMS. */
const mundo = () => ({ cache: new Map(), ahora: Date.parse('2026-06-01T10:00:00Z'), enviada: true, viajes: 0, nonce: 0 })

/** Una EJECUCIÓN de Apps Script (memoria limpia) sobre ese mundo. */
function ejecucion (fuente, m) {
  class Reloj extends Date { constructor (...a) { if (a.length) super(...a); else super(m.ahora) } static now () { return m.ahora } }
  const ctx = {
    Date: Reloj, console: { log () {}, error () {} }, Logger: { log () {} },
    CacheService: { getScriptCache: () => ({
      get: (k) => (m.cache.has(k) ? m.cache.get(k) : null), put: (k, v) => { m.cache.set(k, String(v)) },
      putAll: (o) => { Object.keys(o).forEach((k) => m.cache.set(k, String(o[k]))) },
      getAll: (ks) => { const r = {}; ks.forEach((k) => { if (m.cache.has(k)) r[k] = m.cache.get(k) }); return r },
      remove: (k) => { m.cache.delete(k) }, removeAll: (ks) => { ks.forEach((k) => m.cache.delete(k)) } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k === 'NOTIFY_HMAC_SECRET' ? SECRETO : null), setProperty () {} }) },
    UrlFetchApp: { fetch () { throw new Error('el arnés no sale a la red') } },
    ScriptApp: { getOAuthToken: () => 'x', getService: () => ({ getUrl: () => 'https://x/exec' }), getProjectTriggers: () => [] },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock () {}, releaseLock () {} }) },
    Utilities: { getUuid: () => '44444444-4444-4444-8444-444444444444', sleep () {}, formatDate: () => '2026-06-01',
      base64EncodeWebSafe: (s) => Buffer.from(s).toString('base64url'),
      computeDigest: (_a, s) => bytes(createHash('sha256').update(String(s)).digest()),
      computeHmacSha256Signature: (s, k) => bytes(createHmac('sha256', k).update(String(s)).digest()),
      DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 },
      newBlob: (s) => ({ getBytes: () => Array.from(Buffer.from(String(s))) }) },
    Session: { getActiveUser: () => ({ getEmail: () => '' }), getScriptTimeZone: () => 'UTC' },
  }
  vm.createContext(ctx)
  vm.runInContext(fuente, ctx, { filename: 'backend/Code.js' })
  ctx.kmsProxy_ = (accion) => {
    if (accion !== 'enr.expedienteDelToken') return {}
    m.viajes++
    const foto = m.enviada
    if (m.durante) { const f = m.durante; m.durante = null; f() }
    return { expediente: fila(m, foto) }
  }
  return ctx
}
const fila = (m, enviada) => ({ enrollment_group_id: GID, resume_token: TOK, primary_email: 'a@example.invalid', requester_person_id: 'p',
  created_at: new Date(m.ahora - 3600e3).toISOString(), submitted_at: enviada ? '2026-05-31T10:00:00Z' : null, abandoned_at: null, school_id: 'KIS' })

const CONDUCE = ['requireResumeToken_', 'assertGroupEditable_', 'notifyLiveStateChange_', '_moverLaCopiaDeLaPuerta_', '_espejoCalentarLaPuerta_']

/** Lo que hace todo guardado antes de escribir: la puerta y, detrás, «¿se puede editar?». */
function guardar (fuente, m, tok = TOK) {
  m.ahora += 1000
  const c = ejecucion(fuente, m)
  try { c.assertGroupEditable_(c.requireResumeToken_({ resume_token: tok })); return 'entra' } catch (e) { return e.code || e.message }
}
function avisar (fuente, m, reason, firma) {
  m.ahora += 1000
  const nonce = '55555555-5555-4555-8555-' + String(++m.nonce).padStart(12, '0')
  const event = { enrollment_group_id: GID, reason }
  const timestamp = new Date(m.ahora).toISOString()
  const canonico = 'notifyLiveStateChange\nwizard\n' + JSON.stringify(event) + '\n' + nonce + '\n' + timestamp
  return ejecucion(fuente, m).notifyLiveStateChange_({ event, nonce, timestamp, signature: firma || createHmac('sha256', SECRETO).update(canonico).digest('hex') })
}

function medir (fuente) {
  const fallos = []; let n = 0
  const afirmar = (ok, que) => { n++; if (!ok) fallos.push(que) }
  const faltan = CONDUCE.filter((f) => typeof ejecucion(fuente, mundo())[f] !== 'function')
  if (faltan.length) return { ciego: faltan.join(', '), fallos: [], n: 0 }
  const abierta = () => { const m = mundo(); m.previo = guardar(fuente, m); return m }

  { const m = abierta()
    if (m.previo !== 'NOT_EDITABLE' || m.viajes !== 1) return { ciego: 'la solicitud enviada no parte cerrada (' + m.previo + ', ' + m.viajes + ' viajes)', fallos: [], n: 0 }
    m.enviada = false
    if (avisar(fuente, m, 'STATE:IN').ok !== true) return { ciego: 'el aviso firmado no pasa la puerta', fallos: [], n: 0 }
    const r = guardar(fuente, m)
    afirmar(r === 'entra', '(A) el colegio devuelve la solicitud y el tutor no la puede corregir: ' + r)
    const v = m.viajes
    afirmar(guardar(fuente, m) === 'entra' && m.viajes === v, '(A) y cada guardado siguiente vuelve a preguntar') }

  { const m = abierta()
    afirmar(guardar(fuente, m) === 'NOT_EDITABLE' && m.viajes === 1, '(B) sin aviso, una enviada se abre o paga otro viaje') }

  for (const motivo of ['SAVE_OK', 'SAVE_FAILED', 'BILLING', 'GDPR', 'REVIEW', 'SIGNING']) {
    const m = abierta(); avisar(fuente, m, motivo); guardar(fuente, m)
    afirmar(m.viajes === 1, '(C) «' + motivo + '», que es del propio tutor, le cuesta un viaje')
  }

  { const m = mundo(); m.enviada = false; guardar(fuente, m); avisar(fuente, m, 'STATE:XX')
    afirmar(guardar(fuente, m) === 'entra' && m.viajes === 1, '(D) una solicitud sin enviar paga un viaje por el aviso') }

  { const m = abierta(); avisar(fuente, m, 'STATE:XX')
    afirmar(guardar(fuente, m) === 'NOT_EDITABLE', '(E) una enviada que el colegio toca se abre sola')
    guardar(fuente, m); afirmar(m.viajes === 2, '(E) lo recién preguntado no vale para la siguiente (' + m.viajes + ' viajes)') }
  { const m = mundo(); m.durante = () => { avisar(fuente, m, 'STATE:IN') }; guardar(fuente, m); m.enviada = false
    afirmar(guardar(fuente, m) === 'entra', '(E) un aviso que llega MIENTRAS se pregunta no cuenta') }

  { const m = abierta(); m.enviada = false; avisar(fuente, m, 'STATE:IN'); m.ahora += 1000
    const c = ejecucion(fuente, m)
    c._moverLaCopiaDeLaPuerta_(TOK, TOK2, GID)
    m.cache.set(c._claveBuzones_(TOK2), '-')   // ya se sabe de quién es: si no, la puerta pregunta y la copia no se usa
    afirmar(guardar(fuente, m, TOK2) === 'entra', '(F) renovar el enlace da por buena la copia vieja') }

  for (const [calculada, espera, que] of [
    [-5000, 'entra', 'el repaso cuela unos datos de antes del aviso'],
    [+5000, 'NOT_EDITABLE', 'el repaso con datos de después del aviso deja de servir'],
    [null, 'entra', 'el repaso sin fecha se da por bueno']]) {
    const m = abierta(); avisar(fuente, m, 'STATE:XX'); const toque = m.ahora; m.enviada = false; m.ahora += 10000
    const c = ejecucion(fuente, m)
    c._espejoCalentarLaPuerta_(c.CacheService.getScriptCache(), { enrollment_group_id: GID, n: N, payload: { group: fila(m, true), persons: [], emails: [] },
      ...(calculada === null ? {} : { calculada_en: new Date(toque + calculada).toISOString() }) })
    const puesta = [...m.cache].find(([k]) => k.startsWith('rtmemo_'))
    if (!puesta || JSON.parse(puesta[1]).exp !== m.ahora + 1800e3) return { ciego: 'el repaso no deja copia de la puerta', fallos: [], n: 0 }
    afirmar(guardar(fuente, m) === espera, '(G) ' + que)
  }

  { const m = abierta(); m.enviada = false; avisar(fuente, m, 'STATE:IN', 'f'.repeat(64)); guardar(fuente, m)
    afirmar(m.viajes === 1, '(H) un aviso sin firma buena mueve la puerta') }
  return { fallos, n }
}

const REAL = readFileSync(join(RAIZ, 'backend/Code.js'), 'utf8')
const ROTURAS = [
  ['el defecto: la copia de enviada vale siempre', ["if (_copiaDeEnviadaCaducada_(parsed)) return null;", '']],
  ['el aviso no apunta el toque', ['  _apuntarToqueDelColegio_(groupId, v.event.reason);\n', '']],
  ['lo del propio tutor también cuenta', ["if (MOTIVOS_QUE_NO_REABREN_.indexOf(String(motivo || '')) !== -1) return;", '']],
  ['se mira también lo no enviado', ['if (!fila.submitted_at) return false;', '']],
  ['la fecha se toma después de preguntar', ['leida: preguntadoEn,', 'leida: Date.now() + 1500,']],
  ['mover la copia la rejuvenece', ['leida: entrada.leida,', 'leida: Date.now(),']],
  ['el repaso pone la fecha de ahora', ["leida: Date.parse(copia.calculada_en || '') || 0,", 'leida: Date.now(),']],
  ['una copia sin fecha se da por buena', ['!(Number(entrada.leida) > Number(toque))', '(Number(entrada.leida || 9e15) <= Number(toque))']],
]
let rojo = null; let n = 0
try {
  const r = medir(REAL); n = r.n
  if (r.ciego) rojo = 'MEDICIÓN CIEGA: ' + r.ciego
  else if (r.fallos.length) rojo = r.fallos.join(' | ')
  if (!rojo) for (const [que, [a, b]] of ROTURAS) {
    if (!REAL.includes(a)) { rojo = 'MEDICIÓN CIEGA: la rotura «' + que + '» no encuentra su ancla'; break }
    const x = medir(REAL.replace(a, () => b))
    console.log((x.fallos.length ? '✓' : '✗') + ' rotura «' + que + '»' + (x.fallos.length ? ' ⇒ ' + x.fallos[0] : ''))
    if (!x.fallos.length) { rojo = 'la rotura «' + que + '» no se caza' + (x.ciego ? ' (' + x.ciego + ')' : ''); break }
  }
  if (!rojo && !medir(REAL.split('notifyLiveStateChange_').join('renombrada_')).ciego) rojo = 'un renombrado no sale MEDICIÓN CIEGA'
} catch (e) { rojo = 'el control no pudo medir: ' + (e.stack || e.message) }
console.log(rojo ? `VEREDICTO: ROJO — ${rojo}` : `VEREDICTO: VERDE — ${n} afirmaciones, ${ROTURAS.length} roturas`)
process.exit(rojo ? 1 : 0)
