#!/usr/bin/env node
/**
 * ⛔ TECLEAR UN CORREO NO DICE DE QUIÉN ES, NI SI TIENE SOLICITUD (auditoría de seguridad
 * 2026-12-27, C2c).
 *
 * Abrir una solicitud, reconocer a una persona por su correo y saber si ya tenía una eran acciones
 * públicas: con teclear un correo ajeno se contestaba su nombre. Hoy desde fuera solo existe
 * «mándame el enlace», que contesta siempre lo mismo.
 *
 * Qué afirma, EJECUTANDO el `doPost` REAL de `backend/Code.js` con dobles (sin red ni datos reales):
 *   (A) `initApplication`, `initEnrollmentSession` y `recognizeFamily` no existen, ni preguntan nada;
 *   (B) pedir el enlace contesta con los MISMOS campos con un correo nuevo, con una solicitud abierta,
 *       con una enviada, sin la comprobación de Google y con el KMS caído — y sin enlace, solicitud
 *       ni nombre dentro;
 *   (C) quien NO tiene solicitud SÍ la abre y SÍ recibe su correo, con un Google que —como el real—
 *       da por buena cada comprobación UNA sola vez; sin ella no se abre ni se manda nada, y lo
 *       comprobado no vale para otra petición;
 *   (D) al KMS no se le pregunta nunca de quién es un correo (`enr.reconocerFamilia`).
 * ⚠️ LO QUE NO AFIRMA: cuánto tarda en contestar (Diego lo descartó como hallazgo, D50).
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import vm from 'node:vm'

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const GID = '11111111-1111-4111-8111-111111111111'
const TOK = '22222222-2222-4222-8222-222222222222'
const TOK2 = '55555555-5555-4555-8555-555555555555'
const GID_NUEVO = '33333333-3333-4333-8333-333333333333'
const TOK_NUEVO = '66666666-6666-4666-8666-666666666666'
const ABIERTA = 'abierta@example.invalid', ENVIADA = 'enviada@example.invalid', NUEVO = 'nuevo@example.invalid'
const SECRETOS = [GID, TOK, TOK2, GID_NUEVO, TOK_NUEVO, 'NombreDeAlguien']

/** Google, como es: cada comprobación se da por buena una vez, entre todas las peticiones. */
const google = () => { const gastados = new Set(); return (t) => { const ok = String(t).startsWith('bueno') && !gastados.has(t); gastados.add(t); return ok } }

/** Una petición de internet = una ejecución nueva de Apps Script. */
function peticion (fuente, cuerpo, { cache = new Map(), siteverify = google(), kmsCaido = false } = {}) {
  const viajes = [], correos = [], comprobaciones = []
  const props = { RECAPTCHA_SECRET: 's', NOTIFY_HMAC_SECRET: 's' }
  const salida = (txt) => ({ txt, setMimeType () { return this }, setHeader () { return this }, getContent: () => txt })
  const ctx = {
    console: { log () {}, warn () {}, error () {} }, Logger: { log () {} },
    CacheService: { getScriptCache: () => ({
      get: (k) => (cache.has(k) ? cache.get(k) : null), put: (k, v) => { cache.set(k, String(v)) },
      putAll: (o) => { Object.keys(o).forEach((k) => cache.set(k, String(o[k]))) },
      getAll: (ks) => { const r = {}; ks.forEach((k) => { if (cache.has(k)) r[k] = cache.get(k) }); return r },
      remove: (k) => { cache.delete(k) }, removeAll: (ks) => { ks.forEach((k) => cache.delete(k)) } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty () {}, getProperties: () => props }) },
    UrlFetchApp: { fetch (url, o) {
      if (!String(url).includes('/recaptcha/api/siteverify')) throw new Error('el arnés no sale a la red: ' + url)
      const ok = siteverify(o.payload.response); comprobaciones.push(ok)
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(ok ? { success: true, score: 0.9 } : { success: false, 'error-codes': ['timeout-or-duplicate'] }) } } },
    ContentService: { createTextOutput: salida, MimeType: { JSON: 'json' } },
    ScriptApp: { getOAuthToken: () => 'x', getService: () => ({ getUrl: () => 'https://x/exec' }), getProjectTriggers: () => [{ getHandlerFunction: () => 'espejoRefrescarCopias' }] },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock () {}, releaseLock () {}, hasLock: () => true }) },
    Utilities: { getUuid: () => randomUUID(), sleep () {}, formatDate: () => '2026-01-01',
      base64Encode: (s) => Buffer.from(s).toString('base64'), base64EncodeWebSafe: (s) => Buffer.from(s).toString('base64url'),
      computeDigest: (_a, s) => Array.from(createHash('sha256').update(String(s)).digest()).map((b) => (b > 127 ? b - 256 : b)),
      computeHmacSha256Signature: () => [1, 2, 3], DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 },
      newBlob: (s) => ({ getBytes: () => Array.from(Buffer.from(String(s))) }) },
    Session: { getActiveUser: () => ({ getEmail: () => '' }), getScriptTimeZone: () => 'UTC' },
  }
  vm.createContext(ctx)
  vm.runInContext(fuente, ctx, { filename: 'backend/Code.js' })
  if (typeof ctx.kmsProxy_ !== 'function' || typeof ctx._kmsPideQueEnvie_ !== 'function') throw new Error('MEDICIÓN CIEGA: kmsProxy_ / _kmsPideQueEnvie_ ya no existen')
  const ficha = (enviada) => ({ enrollment_group_id: GID, resume_token: enviada ? TOK2 : TOK, primary_email: enviada ? ENVIADA : ABIERTA,
    created_at: new Date().toISOString(), submitted_at: enviada ? new Date().toISOString() : null, abandoned_at: null, school_id: 'KIS', preferred_language: 'es' })
  ctx.kmsProxy_ = (accion, c) => {
    viajes.push(accion)
    if (kmsCaido) throw new Error('KMS caído')
    if (accion === 'enr.recuperacionDelCorreo') {
      const f = c.email === ABIERTA ? [ficha(false)] : c.email === ENVIADA ? [ficha(true)] : []
      return { por_correo_principal: f, por_tutor: [], identificador_de_correo: {} }
    }
    if (accion === 'enr.reconocerFamilia') return { matched: true, persons: [{ first_name: 'NombreDeAlguien' }] }
    if (accion === 'enr.createApplicationSession') return { enrollment_group_id: GID_NUEVO, resume_token: TOK_NUEVO, created: true }
    if (accion === 'enr.renewApplicationSession') return { renewed: false, resume_token: c.resume_token }
    if (accion === 'enr.expedienteDelToken') return { expediente: ficha(c.resume_token === TOK2) }
    return {}
  }
  ctx._kmsPideQueEnvie_ = (_a, plantilla, destino) => { correos.push(plantilla + '→' + destino); return { sent: true } }
  const r = ctx.doPost({ postData: { contents: JSON.stringify(cuerpo) } })
  const txt = r && (r.txt || r.getContent())
  return { txt, json: JSON.parse(txt), viajes, correos, comprobaciones, cache, siteverify }
}

function medir (fuente) {
  const fallos = []; let n = 0
  const afirmar = (ok, que) => { n++; if (!ok) fallos.push(que) }

  // (A)
  for (const action of ['initApplication', 'initEnrollmentSession', 'recognizeFamily']) {
    const r = peticion(fuente, { action, primary_email: ABIERTA, recaptcha_token: 'bueno' })
    afirmar(r.json.ok === false && /Unknown action/.test(r.txt) && !r.viajes.length && !SECRETOS.some((s) => r.txt.includes(s)),
      `(A) «${action}» se puede llamar desde internet`)
  }

  // (B)
  const pide = (correo, op, token = 'bueno') => peticion(fuente, { action: 'sendMagicLink', primary_email: correo, preferred_language: 'es', recaptcha_token: token }, op)
  const casos = { nuevo: pide(NUEVO), abierta: pide(ABIERTA), enviada: pide(ENVIADA), 'sin Google': pide(NUEVO, {}, null), 'KMS caído': pide(ABIERTA, { kmsCaido: true }) }
  const forma = (r) => Object.keys(r.json).sort().join(',') + '|' + typeof r.json.warm_ticket + '|' + r.json.ok + '|' + r.json.sent
  for (const [q, r] of Object.entries(casos)) {
    afirmar(r.json.sent === true && forma(r) === forma(casos.abierta), `(B) la respuesta delata el caso «${q}»: ${forma(r)}`)
    afirmar(!SECRETOS.some((s) => r.txt.includes(s)), `(B) la respuesta de «${q}» lleva dentro el enlace, la solicitud o un nombre`)
  }
  if (!casos.abierta.correos.length || !casos.enviada.correos.length) return { ciego: 'a quien ya tiene solicitud no le sale el correo ni en el caso sano', fallos, n }

  // (C)
  const nuevo = casos.nuevo
  afirmar(nuevo.viajes.includes('enr.createApplicationSession'), '(C) quien no tiene solicitud ya no la abre (y la pantalla dice que sí)')
  afirmar(nuevo.correos.filter((c) => c.endsWith('→' + NUEVO)).length === 1, '(C) quien no tiene solicitud no recibe su correo')
  afirmar(nuevo.comprobaciones.length === 1, `(C) la comprobación de Google se gasta ${nuevo.comprobaciones.length} veces en una petición`)
  const sin = casos['sin Google']
  afirmar(!sin.viajes.length && !sin.correos.length, '(C) sin la comprobación de Google se abre una solicitud o se manda un correo')
  const otra = pide('otro@example.invalid', { cache: nuevo.cache, siteverify: nuevo.siteverify })
  afirmar(!otra.correos.length && !otra.viajes.includes('enr.createApplicationSession'), '(C) una comprobación ya gastada vale para otra petición')

  // (D)
  afirmar(!Object.values(casos).some((r) => r.viajes.includes('enr.reconocerFamilia')), '(D) se le pregunta al KMS de quién es un correo')
  return { fallos, n }
}

const cambia = (a, b) => (f) => f.replace(a, b)
const ROTURAS = [
  ['abrir una solicitud vuelve a ser pública', cambia("      case 'resumeApplication':       // legacy alias", "      case 'initEnrollmentSession': result = initEnrollmentSession_(payload); break;\n      case 'resumeApplication':"), '(A)'],
  ['la respuesta dice si la solicitud ya existía', cambia('return { sent: true, warm_ticket: t };', 'return ticket ? { sent: true, warm_ticket: t, existed: true } : { sent: true, warm_ticket: t };'), '(B)'],
  ['Google se pregunta dos veces', cambia('if (recordado) return recordado;', ''), '(C)'],
  ['lo comprobado se recuerda entre peticiones', cambia('if (recordado) return recordado;', "var _c = CacheService.getScriptCache(); if (recordado || _c.get('rc' + token)) return { success: true, score: 1, pass: true }; _c.put('rc' + token, '1', 60);"), '(C)'],
  ['la verja deja pasar sin comprobación', cambia('  if (!recaptchaToken) {', '  if (!recaptchaToken) return { ok: true };\n  if (false) {'), '(C)'],
  ['se vuelve a preguntar de quién es', cambia('  var r = kmsProxy_(\'enr.recuperacionDelCorreo\', { email: email }) || {};', "  kmsProxy_('enr.reconocerFamilia', { email: email });\n  var r = kmsProxy_('enr.recuperacionDelCorreo', { email: email }) || {};"), '(D)'],
]

let v
try {
  const fuente = readFileSync(join(RAIZ, 'backend/Code.js'), 'utf8')
  const base = medir(fuente)
  if (base.ciego) v = 'ROJO — MEDICIÓN CIEGA: ' + base.ciego
  else {
    const malas = [...base.fallos]
    for (const [que, romper, letra] of ROTURAS) {
      const roto = romper(fuente)
      if (roto === fuente) { malas.push('la rotura «' + que + '» no cambia el fuente'); continue }
      let r; try { r = medir(roto) } catch (e) { r = { fallos: ['excepción ' + e.message] } }
      if (!r.fallos.some((x) => x.startsWith(letra))) malas.push('rotura NO vista: ' + que + ' ' + (r.fallos[0] || r.ciego || ''))
      else console.log('  ✓ rotura vista: ' + que)
    }
    let ciega = false
    try { medir(fuente.split('_kmsPideQueEnvie_').join('_otroNombre_')) } catch (e) { ciega = /MEDICIÓN CIEGA/.test(e.message) }
    if (!ciega) malas.push('un renombrado no sale MEDICIÓN CIEGA')
    malas.forEach((m) => console.log('  ✗ ' + m))
    v = malas.length ? 'ROJO — ' + malas.length + ' fallo(s): ' + malas[0]
      : 'VERDE — ' + base.n + ' afirmaciones, ' + ROTURAS.length + ' roturas vistas y 1 medición ciega vista'
  }
} catch (e) { v = 'ROJO — error fatal: ' + e.message }
console.log('VEREDICTO: ' + v)
process.exitCode = v.startsWith('VERDE') ? 0 : 1
