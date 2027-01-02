#!/usr/bin/env node
/**
 * QUE EL ENLACE DE LA PORTADA SALGA POR LA PUERTA PROPIA CUANDO ESTÁ ENCENDIDA, Y NADA CAMBIE SI NO LO ESTÁ.
 *
 * Carga `backend/Code.js` ENTERO en un `vm` y ejecuta los dos transportes, la portada (`sendMagicLink_`) y la
 * señal (`doGet?senal=puerta`), con un `UrlFetchApp` en memoria. Sin red; todo sintético (`.invalid`); la
 * llave de firma se acuña aquí.
 *
 * QUÉ AFIRMA:
 *  · APAGADA (sin las dos propiedades): cada petición sale IGUAL que siempre —dirección, cabecera, cuerpo,
 *    tres intentos con el mismo `requestId`— por los dos transportes;
 *  · ENCENDIDA: solo las acciones de la lista van a la puerta, con un testigo bien firmado y para ella, que
 *    se pide UNA vez; las demás siguen por donde siempre;
 *  · si la puerta falla NO se cae a la otra dirección, y un testigo rechazado no se vuelve a presentar;
 *  · con una sola propiedad puesta no sale ninguna petición y se dice;
 *  · el correo se pide aunque la dirección de siempre rechace todo, y la portada contesta lo mismo con la
 *    puerta apagada, encendida y caída;
 *  · un tutor que pide su enlace, entra, teclea su código, ve su solicitud y guarda los pasos 1 a 5 recibe
 *    LO MISMO por los dos lados —también un rechazo—, y con la puerta encendida nada de eso sale por la otra
 *    dirección; si la puerta no puede guardar, no se dice «guardado»;
 *  · y lo mismo del paso 6 al final —ver las cuotas, quitar, avisar a otro tutor, enviar, pedir ayuda, elegir
 *    cómo se paga, los permisos, la lectura, empezar la firma y cerrar—: por la otra solo sale lo de Drive;
 *  · la señal distingue apagada · llega · y por qué no llega, en una lista cerrada, una vez por minuto;
 *  · ni la llave ni el testigo salen en un registro, en un error ni en la señal; y el manifiesto no gana permisos.
 *
 * ⚠️ NO AFIRMA que el otro lado atienda: eso es `kis-app scripts/servidor/el-enlace-del-asistente-sale-por-su-puerta.mjs`.
 * Veredicto: ÚLTIMA línea, SIEMPRE impresa.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import crypto from 'node:crypto'
import vm from 'node:vm'

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const FUENTE = readFileSync(join(RAIZ, 'backend/Code.js'), 'utf8')
const PERMISOS = JSON.parse(readFileSync(join(RAIZ, 'backend/appsscript.json'), 'utf8')).oauthScopes

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
const SIEMPRE = 'https://siempre.invalid/exec'
const PUERTA = 'https://puerta.invalid'
const CORREO = 'tutor@example.invalid'
const TESTIGO = 'testigo-que-no-puede-salir'
const G = '11111111-1111-4111-8111-111111111111'
const VIEJO = '22222222-2222-4222-8222-222222222222'
const NUEVO = '33333333-3333-4333-8333-333333333333'
const N = '55555555-5555-4555-8555-555555555555'
const PERSONA = '66666666-6666-4666-8666-666666666666'
const TRABAJO = '88888888-8888-4888-8888-888888888888'
const PROGRAMA = '77777777-7777-4777-8777-777777777777'
const LAS_DEL_6_AL_11 = ['enr.simularCuotas', 'enr.huellaDeSimulacion', 'enr.getSubscriptionBudget', 'enr.getSavedBillingSplits', 'enr.datosDelEnvio',
  'enr.comprobarSubidaDeDocumento', 'enr.datosDeFirma', 'enr.applyPaymentModality', 'enr.saveBillingInfoQueued',
  'enr.submitGdprConsentsQueued', 'enr.confirmReviewQueued', 'enr.initiateSigningSessionQueued', 'enr.retirarDeLaSolicitud',
  'enr.persistSubmitSideEffects', 'enr.avisarATutorDeLaSolicitud', 'enr.persistSubmitEnrollments', 'enr.abandonApplicationSession',
  'enr.requestCorrection']
/** La portada · entrar y ver la solicitud · guardar los pasos 1 a 5 · los pasos 6 a 11. */
const LAS_DE_LA_PUERTA = ['enr.createApplicationSession', 'enr.expedientesDelCorreo', 'enr.recuperacionDelCorreo',
  'enr.renewApplicationSession', 'enr.reponerEnlaceAnterior', 'sys-public.sendNotification',
  'enr.expedienteDelToken', 'enr.tutorQueRecupera', 'enr.hydrateApplication', 'enr.fetchApplicationLookups', 'enr.textoDePrivacidad',
  'qb-public.resolveSetForConsumer', 'enr.estadoDeLaAdmision', 'enr.copiasDeLasSolicitudesVivas', 'sys-public.sendAuthCode',
  'enr.estadoDeLasPartes', 'enr.respondentesAutorizados', 'enr.estadoDelTrabajo', 'enr.wizardSaveStep', 'enr.savePersons',
  'enr.saveRelations', 'enr.saveHealth', 'enr.saveNeae', 'enr.saveResponses', ...LAS_DEL_6_AL_11].sort()
/** Las que necesitan Drive: siguen por donde siempre. */
const LAS_DE_DRIVE = ['enr.persistUploadedDocument', 'enr.ficheroDelExpediente', 'enr.serveSigningDocument', 'enr.initiateSigningSession']
const OTRA = LAS_DE_DRIVE[0]

const BASE = { KMS_DEPLOYMENT_URL: SIEMPRE, QB_SERVICE_TOKEN: 'ficha', NOTIFY_HMAC_SECRET: 'secreto' }
const ON = { ...BASE, KMS_PUERTA_URL: PUERTA + '/', KMS_PUERTA_SA_KEY: JSON.stringify({ client_email: 'cuenta@example.invalid', private_key: privateKey }) }

/** Cuándo se envió la solicitud, para el otro lado. */
let enviada = null
/** Lo que contesta el otro lado cuando está bien. */
const RESPUESTAS = {
  'enr.recuperacionDelCorreo': () => ({ por_correo_principal: [{ enrollment_group_id: G, resume_token: VIEJO, primary_email: CORREO,
    submitted_at: null, abandoned_at: null, created_at: '2026-09-01T00:00:00.000Z', preferred_language: 'es' }], por_tutor: [], identificador_de_correo: {} }),
  'enr.renewApplicationSession': () => ({ resume_token: NUEVO, renewed: true, token_anterior: VIEJO }),
  'sys-public.sendNotification': () => ({ sent: true, queued: true }),
  'sys-public.sendAuthCode': () => ({ sent: true }),
  'enr.expedienteDelToken': (p) => ({ expediente: { enrollment_group_id: G, primary_email: CORREO, submitted_at: enviada, abandoned_at: null,
    created_at: new Date().toISOString(), program_id: PROGRAMA, preferred_language: 'es', updated_at: '2026-09-01T00:00:00.000Z' },
  ...(p.n || p.correo ? { identidad: { ok: true, correo: CORREO, tutor: PERSONA, email_id: N } } : {}),
  ...(p.buzones_del_enlace ? { buzones_del_enlace: [CORREO] } : {}),
  ...(p.copia_caliente ? { copia_caliente: { ok: true, copias: [{ enrollment_group_id: G, n: N, payload: SOLICITUD() }] } } : {}) }),
  'enr.tutorQueRecupera': () => ({ correo: CORREO, tutor: PERSONA, email_id: N }),
  'enr.hydrateApplication': () => SOLICITUD(),
  'enr.fetchApplicationLookups': () => ({ programs: [{ program_id: PROGRAMA, designation: 'Uno' }], listas_no_leidas: ['idiomas'] }),
  'enr.textoDePrivacidad': () => ({ leible: true, publicada: true, html: '<p>Inventada</p>', version: '1.0', language: 'es' }),
  'qb-public.resolveSetForConsumer': () => ({ sets: [{ set_id: 's1', set_code: 'S', questions: [{ question_id: 'q1', response_type_code: 'TEXT', translations: [{ locale: 'es', text: 'Una' }] }] }] }),
  'enr.estadoDeLaAdmision': () => ({ expedientes: enviada ? [{ enrollment_id: HIJO, applicant_person_id: HIJO, current_state_id: SES }] : [], personas: [], situaciones: enviada ? [{ state_id: SES, state_code: 'RQ', designation: 'Recibida', display_order: 2 }] : [], guardados_sin_aterrizar: [], guardados_no_consultables: false }),
  'enr.estadoDeLasPartes': () => ({ partes: [], mi_parte_enviada: false }),
  'enr.respondentesAutorizados': () => ({ ids: [PERSONA] }),
  'enr.estadoDelTrabajo': () => ({ trabajos: [{ job_id: TRABAJO, estado: 'hecho', motivo: null, descartes: [] }] }),
  'enr.copiasDeLasSolicitudesVivas': (p) => (p.desde ? { copias: [], siguiente_desde: null } : { copias: [{ enrollment_group_id: G, n: N, payload: SOLICITUD() }], siguiente_desde: 8 }),
}
for (const a of ['enr.saveBillingInfoQueued', 'enr.submitGdprConsentsQueued', 'enr.confirmReviewQueued', 'enr.initiateSigningSessionQueued', 'enr.persistSubmitSideEffects', 'enr.abandonApplicationSession',
  'enr.wizardSaveStep', 'enr.savePersons', 'enr.saveRelations', 'enr.saveHealth', 'enr.saveNeae', 'enr.saveResponses']) {
  RESPUESTAS[a] = () => ({ ok: true, queued: true, job_id: TRABAJO })
}
const HIJO = '99999999-9999-4999-8999-999999999999'
const SES = 'aaaaaaaa-1111-4111-8111-111111111111'
const FIRMA = 'aaaaaaaa-2222-4222-8222-222222222222'
Object.assign(RESPUESTAS, {
  'enr.simularCuotas': () => ({ planes: [{ net_cents: 497251 }], huella: 'h1' }),
  'enr.huellaDeSimulacion': () => ({ huella: 'h1' }),
  'enr.getSubscriptionBudget': () => ({ subscriptions: [{ net_cents: 409501 }], modalities_available: true }),
  'enr.getSavedBillingSplits': () => ({ payers: [{ payer_person_id: PERSONA, split_percentage: 100 }], per_participant: [] }),
  'enr.datosDelEnvio': () => ({ personas: [{ person_id: PERSONA, person_type_id: 'guardian' }, { person_id: HIJO, person_type_id: 'applicant' }], telefonos: [{ person_id: PERSONA, value: '34600000000' }], idioma: 'es' }),
  'enr.datosDeFirma': () => ({ sessions: [{ session_id: SES, entity_id: HIJO, current_state_code: 'DRAFT' }],
    signers_by_session: { [SES]: [{ signer_id: N, session_id: SES, signer_person_id: PERSONA, signing_token: FIRMA, signing_order: 1 }] }, admision_resuelta: true }),
  'enr.persistSubmitEnrollments': () => { enviada = '2026-10-01T00:00:00.000Z'; return { submitted: true, partial: false, enrollment_ids: [HIJO], tutores_total: 1, tutores_que_enviaron: 1, falta_por_enviar: 0 } },
  'enr.applyPaymentModality': () => ({ applied: true, items_updated: 1, budget: { subscriptions: [{ net_cents: 400000 }] } }),
  'enr.retirarDeLaSolicitud': () => ({ ok: true, retirados: 1, resultados: [] }),
  'enr.avisarATutorDeLaSolicitud': () => ({ ok: true, enviado: true }),
  'enr.requestCorrection': () => ({ ok: true, requested: true, marked: 1 }),
})
const SOLICITUD = () => ({ group: { enrollment_group_id: G, resume_token: NUEVO, primary_email: CORREO, submitted_at: enviada, abandoned_at: null,
  created_at: new Date().toISOString(), program_id: PROGRAMA, preferred_language: 'es' },
persons: [{ person_id: PERSONA, first_name: 'Inventada', emails: [{ email_id: N, value: CORREO, email: CORREO }] }], guardians: [{ person_id: PERSONA, email_id: N, email: CORREO }], degraded_sections: [] })
const bien = (o) => ({ codigo: 200, texto: JSON.stringify(o) })
const atiende = (url, op) => { const a = JSON.parse(op.payload).action; return bien({ success: true, data: (RESPUESTAS[a] || (() => ({ ok: a })))(JSON.parse(op.payload).payload) }) }
const testigo = () => bien({ id_token: TESTIGO })
const SANA = { ok: true, solo_asistente: true, base: true, memoria: true, falta: [] }

function cargar (fuente, { props = BASE, puerta = atiende, siempre = atiende, google = testigo, salud = () => bien(SANA), hasta = {} } = {}) {
  const { cache = new Map(), salidas = [], dichos = [], cuenta = { uuid: 0 } } = hasta     // lo que sobrevive de una ejecución a la siguiente
  const responder = (url, op) => {
    salidas.push({ url, op: { ...op, headers: { ...(op.headers || {}) } } })
    const r = url.startsWith('https://oauth2.googleapis.com/') ? google(url, op)
      : url === PUERTA + '/salud' ? salud(url, op)
        : url.startsWith(PUERTA) ? puerta(url, op) : siempre(url, op)
    if (r instanceof Error) throw r
    return { getResponseCode: () => r.codigo, getContentText: () => r.texto }
  }
  const bytes = (x) => (typeof x === 'string' ? Buffer.from(x) : Buffer.from(x.map((b) => b & 255)))
  const firmados = (b) => Array.from(b).map((n) => (n > 127 ? n - 256 : n))
  const apunta = (...a) => dichos.push(a.join(' '))
  const texto = () => { let t = ''; const o = { setMimeType: () => o, getContent: () => t, setContent: (x) => { t = x; return o } }; return o }
  const ctx = {
    console: { log: apunta, error: apunta, warn: apunta }, Logger: { log: apunta },
    CacheService: { getScriptCache: () => ({ get: (k) => (cache.has(k) ? cache.get(k) : null), put: (k, v) => { cache.set(k, String(v)) },
      putAll: (o) => { for (const k of Object.keys(o)) cache.set(k, String(o[k])) },
      getAll: (ks) => Object.fromEntries(ks.filter((k) => cache.has(k)).map((k) => [k, cache.get(k)])), remove: (k) => { cache.delete(k) } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty () {} }) },
    UrlFetchApp: { fetch: (u, o) => responder(u, o || {}), fetchAll: (l) => l.map((x) => { const { url, ...op } = x; return responder(url, op) }) },
    ScriptApp: { getOAuthToken: () => 'pase-de-siempre', getService: () => ({ getUrl: () => 'https://x.invalid/exec' }), getProjectTriggers: () => [] },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => texto().setContent(t) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock () {}, releaseLock () {} }) },
    Utilities: {
      getUuid: () => '44444444-4444-4444-8444-' + String(++cuenta.uuid).padStart(12, '0'), sleep () {}, formatDate: () => '2026-01-01',
      base64EncodeWebSafe: (s) => bytes(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      base64Encode: (s) => bytes(s).toString('base64'), base64DecodeWebSafe: (s) => firmados(Buffer.from(String(s), 'base64url')),
      computeDigest: (_a, s) => firmados(crypto.createHash('sha256').update(bytes(s)).digest()),
      computeHmacSha256Signature: (s, k) => firmados(crypto.createHmac('sha256', bytes(k)).update(bytes(s)).digest()),
      computeRsaSha256Signature: (s, k) => firmados(crypto.sign('sha256', Buffer.from(s), k)),
      DigestAlgorithm: { SHA_256: 1 }, MacAlgorithm: { HMAC_SHA_256: 1 }, Charset: { UTF_8: 1 },
      newBlob: (s) => ({ getBytes: () => firmados(Buffer.from(String(s))) }),
    },
    Session: { getActiveUser: () => ({ getEmail: () => '' }), getScriptTimeZone: () => 'UTC' },
  }
  vm.createContext(ctx); vm.runInContext(fuente, ctx, { filename: 'backend/Code.js' })
  ctx._verjaPublicaVeredicto_ = () => ({ ok: true })       // la verja no es lo que se mide
  return { ctx, salidas, dichos, cache }
}
const accionDe = (s) => { try { return JSON.parse(s.op.payload).action } catch { return null } }
const sinId = (s) => { const c = JSON.parse(s.op.payload); c.requestId = c.requestId ? 'x' : null; return JSON.stringify({ url: s.url, op: { ...s.op, payload: c } }) }
const comoSiempre = (accion, payload) => JSON.stringify({ url: SIEMPRE, op: { method: 'post', contentType: 'text/plain',
  headers: { Authorization: 'Bearer pase-de-siempre' }, payload: { action: accion, payload: { service_token: 'ficha', ...payload }, requestId: 'x' },
  followRedirects: true, muteHttpExceptions: true } })
const falla = (f) => { try { f(); return null } catch (e) { return e } }

/** Lo que hace un tutor: pide el enlace, entra, teclea su código, mira y guarda. Cada petición es OTRA ejecución. */
function recorrido (fuente, o) {
  const hasta = { cache: new Map(), salidas: [], dichos: [], cuenta: { uuid: 0 } }; const pasos = []
  const pide = (que, action, payload) => {
    const antes = hasta.salidas.length; const x = cargar(fuente, { ...o, hasta })
    const r = x.ctx.doPost({ postData: { contents: JSON.stringify({ action, ...payload }) } }).getContent()
    pasos.push({ que, r, fueron: hasta.salidas.slice(antes).map(accionDe).filter(Boolean) })
    return JSON.parse(r)
  }
  const yo = { resume_token: NUEVO, n: N, lang: 'es', pv: 'pagina-1' }
  enviada = null
  const enlace = pide('pedir el enlace', 'sendMagicLink', { primary_email: CORREO, recaptcha_token: 'x', lang: 'es' })
  pide('calentar', 'warmBundle', { ticket: enlace.warm_ticket })
  pide('abrir el enlace', 'hydrateSession', yo)
  hasta.cache.clear()
  pide('pedir el código', 'sendVerificationCode', { ...yo, stepup: true })
  const c = hasta.salidas.filter((s) => accionDe(s) === 'sys-public.sendAuthCode').map((s) => JSON.stringify(JSON.parse(s.op.payload).payload).match(/"(\d{6})"/)).filter(Boolean).pop()
  pide('teclear el código', 'verifyEmail', { ...yo, stepup: true, code: c ? c[1] : 'ninguno' })
  for (const a of ['hydrateSession', 'fetchLookups', 'textoDePrivacidad', 'getAdmissionState', 'getLiveStateVersion', 'refrescarVentana', 'warmSession', 'estadoDeLasPartes']) pide(a, a, { ...yo, language: 'es' })
  pide('fetchQuestions', 'fetchQuestions', { context_code: 'ENROLLMENT', lang: 'es', program_id: PROGRAMA })
  pide('paso 1', 'saveStep', { ...yo, step: 'application', payload: { program_id: PROGRAMA, desired_start_date: '2027-09-01' } })
  pide('paso 2', 'saveStep', { ...yo, step: 'persons', payload: { persons: [{ person_id: PERSONA, first_name: 'Inventada' }] } })
  pide('paso 3', 'saveStep', { ...yo, step: 'relations', payload: { relations: [] } })
  pide('paso 4', 'saveStep', { ...yo, step: 'health', payload: { health: [] } })
  pide('paso 4 bis', 'saveNeae', { ...yo, neae: [{ person_id: PERSONA, condition: 'x' }] })
  pide('paso 5', 'saveResponses', { ...yo, responses: [{ question_id: N, respondent_id: PERSONA, response_text: 'algo' }] })
  pide('cómo acabó', 'estadoDelGuardado', { ...yo, job_ids: [TRABAJO] })
  hasta.cache.clear()
  const x = cargar(fuente, { ...o, hasta }); const rep = x.ctx.espejoRefrescarCopias()
  pasos.push({ que: 'el repaso', r: JSON.stringify({ archivadas: rep.archivadas, vueltas: rep.vueltas, error: rep.error }), fueron: [] })
  return { ...hasta, pasos, codigo: c ? c[1] : null }
}

/** Los pasos 6 a 11 y cerrar la solicitud, con el código ya tecleado. Cada petición es OTRA ejecución. */
function hastaEnviar (fuente, o) {
  const hasta = { cache: new Map(), salidas: [], dichos: [], cuenta: { uuid: 0 } }; const pasos = []
  const pide = (que, action, payload) => {
    const x = cargar(fuente, { ...o, hasta })
    const r = x.ctx.doPost({ postData: { contents: JSON.stringify({ action, ...yo, ...payload }) } }).getContent()
    pasos.push({ que, r })
  }
  const yo = { resume_token: NUEVO, n: N, lang: 'es', pv: 'pagina-1' }
  enviada = null
  pide('pedir el código', 'sendVerificationCode', { stepup: true })
  const c = hasta.salidas.filter((s) => accionDe(s) === 'sys-public.sendAuthCode').map((s) => JSON.stringify(JSON.parse(s.op.payload).payload).match(/"(\d{6})"/)).filter(Boolean).pop()
  pide('teclear el código', 'verifyEmail', { stepup: true, code: c ? c[1] : 'ninguno' })
  pide('ver las cuotas', 'simularCuotas', {})
  pide('quitar un teléfono', 'retirarDelExpediente', { items: [{ clase: 'TELEFONO', id: N }] })
  pide('ver las cuotas otra vez', 'simularCuotas', {})
  pide('avisar a otro tutor', 'avisarATutor', { person_id: HIJO })
  pide('enviar', 'submitEnrollmentSession', { desired_start_date: '2027-09-01', consents: [{ type: 'gdpr', accepted: true }, { type: 'legal', accepted: true }] })
  pide('ver en qué punto está', 'getAdmissionState', {})
  pide('pedir ayuda', 'requestCorrection', { note: 'x' })
  pide('ver el presupuesto', 'getSubscriptionBudget', {}); pide('ver el reparto', 'getSavedBillingSplits', {})
  pide('elegir la forma de pago', 'applyPaymentModality', { subscription_id: N, modality_id: SES })
  pide('repartir el pago', 'saveBillingInfo', { payers: [{ payer_person_id: PERSONA, split_percentage: 100 }] })
  pide('dar los permisos', 'submitGdprConsents', { consents: [{ code: 'X', accepted: true }] })
  pide('confirmar la lectura', 'confirmReview', {})
  pide('empezar la firma', 'initiateSigningSession', {})
  enviada = null; hasta.cache.clear()
  pide('empezar de nuevo', 'abandonSession', {})
  enviada = null
  return { ...hasta, pasos }
}

function afirmaciones (fuente) {
  const fallos = []; let total = 0
  const ok = (c, que) => { total++; if (!c) fallos.push(que) }
  let m = cargar(fuente)
  const faltan = ['kmsProxy_', '_wzKmsFetchAll_', '_puertaDeLaAccion_', '_testigoDeLaPuerta_', '_senalDeLaPuerta_', 'sendMagicLink_', 'doGet'].filter((n) => typeof m.ctx[n] !== 'function')
  if (faltan.length) return { ciego: faltan.join(', '), fallos, total }

  ok(JSON.stringify(Object.keys(m.ctx.ACCIONES_POR_LA_PUERTA_).sort()) === JSON.stringify(LAS_DE_LA_PUERTA), 'la lista son las que atiende la puerta, y ninguna de las que necesitan Drive')

  // ── APAGADA ──
  for (const a of [...LAS_DE_LA_PUERTA, OTRA]) {
    m = cargar(fuente); m.ctx.kmsProxy_(a, { x: 1 })
    ok(m.salidas.length === 1 && sinId(m.salidas[0]) === comoSiempre(a, { x: 1 }), 'apagada, ' + a + ' sale como siempre')
    m = cargar(fuente); m.ctx._wzKmsFetchAll_([{ action: a, payload: { x: 1 } }])
    ok(m.salidas.length === 1 && sinId(m.salidas[0]) === comoSiempre(a, { x: 1 }), 'apagada, en lote, ' + a + ' sale como siempre')
  }
  m = cargar(fuente, { siempre: () => ({ codigo: 401, texto: 'x' }) })
  let e = falla(() => m.ctx.kmsProxy_('enr.expedientesDelCorreo', { email: CORREO }))
  ok(e && e.code === 'KMS_HTTP_ERROR' && m.salidas.length === 3 && new Set(m.salidas.map((s) => JSON.parse(s.op.payload).requestId)).size === 1, 'apagada, los tres intentos de siempre con el mismo identificador')

  // ── ENCENDIDA ──
  m = cargar(fuente, { props: ON })
  for (const a of LAS_DE_LA_PUERTA) m.ctx.kmsProxy_(a, { x: 1 })
  m.ctx._wzKmsFetchAll_([{ action: 'enr.expedientesDelCorreo', payload: { x: 1 } }, { action: OTRA, payload: { x: 1 } }])
  m.ctx.kmsProxy_(OTRA, { x: 1 })
  const aGoogle = m.salidas.filter((s) => s.url === 'https://oauth2.googleapis.com/token')
  const aPuerta = m.salidas.filter((s) => s.url.startsWith(PUERTA)); const aSiempre = m.salidas.filter((s) => s.url === SIEMPRE)
  ok(aPuerta.length === LAS_DE_LA_PUERTA.length + 1 && aPuerta.every((s) => s.url === PUERTA + '/asistente' && s.op.headers.Authorization === 'Bearer ' + TESTIGO), 'encendida, las de la lista van a la puerta con su testigo, por los dos transportes')
  ok(aPuerta.every((s) => JSON.stringify(JSON.parse(s.op.payload).payload) === JSON.stringify({ service_token: 'ficha', x: 1 })), 'el cuerpo es el mismo')
  ok(aSiempre.length === 2 && aSiempre.every((s) => sinId(s) === comoSiempre(OTRA, { x: 1 })), 'las demás siguen por donde siempre')
  ok(aGoogle.length === 1, 'el testigo se pide UNA vez')
  if (aGoogle.length) {
    const [c, p, f] = aGoogle[0].op.payload.assertion.split('.')
    const cuerpo = JSON.parse(Buffer.from(p, 'base64url'))
    ok(crypto.verify('sha256', Buffer.from(c + '.' + p), publicKey, Buffer.from(f, 'base64url')) && cuerpo.target_audience === PUERTA && cuerpo.iss === 'cuenta@example.invalid' && cuerpo.exp - cuerpo.iat === 3600, 'bien firmado y para esta puerta')
  } else ok(false, 'bien firmado y para esta puerta')

  // ── FALLA LA PUERTA ──
  for (const [que, puerta] of [['503', () => ({ codigo: 503, texto: '{}' })], ['red', () => new Error('caída')], ['no es JSON', () => ({ codigo: 200, texto: '<html>' })]]) {
    m = cargar(fuente, { props: ON, puerta }); e = falla(() => m.ctx.kmsProxy_('enr.createApplicationSession', { primary_email: CORREO }))
    const v = m.salidas.filter((s) => s.url.startsWith(PUERTA))
    ok(e && v.length === 3 && new Set(v.map((s) => JSON.parse(s.op.payload).requestId)).size === 1 && !m.salidas.some((s) => s.url === SIEMPRE), 'la puerta falla (' + que + '): se dice y no se prueba por la otra')
  }
  let n = 0
  m = cargar(fuente, { props: ON, puerta: (u, o) => (++n === 1 ? { codigo: 401, texto: '' } : atiende(u, o)) }); m.ctx.kmsProxy_('enr.expedientesDelCorreo', {})
  ok(m.salidas.filter((s) => s.url.startsWith('https://oauth2')).length === 2, 'un testigo rechazado no se vuelve a presentar')
  m = cargar(fuente, { props: ON, google: () => ({ codigo: 400, texto: '{"error":"invalid_grant"}' }) }); e = falla(() => m.ctx.kmsProxy_('enr.expedientesDelCorreo', {}))
  ok(e && e.code === 'PUERTA_SIN_TESTIGO' && !m.salidas.some((s) => s.url === SIEMPRE || s.url.startsWith(PUERTA)), 'sin testigo no sale nada y se dice')
  for (const k of ['KMS_PUERTA_URL', 'KMS_PUERTA_SA_KEY']) {
    m = cargar(fuente, { props: { ...BASE, [k]: ON[k] } }); e = falla(() => m.ctx.kmsProxy_('enr.expedientesDelCorreo', {}))
    ok(e && e.code === 'PUERTA_A_MEDIAS' && !m.salidas.length, 'solo con ' + k + ': no sale nada y se dice')
  }

  // ── LA PORTADA ──
  const cerrada = () => ({ codigo: 401, texto: 'x' })
  const forma = (r) => JSON.stringify(Object.keys(r).sort().map((k) => [k, k === 'warm_ticket' ? /^[0-9a-f-]{36}$/.test(r[k]) : r[k]]))
  const portada = (o) => { const x = cargar(fuente, o); x.r = x.ctx.sendMagicLink_({ primary_email: CORREO, recaptcha_token: 'x' }); return x }
  const on = portada({ props: ON, siempre: cerrada }); const avisos = on.salidas.filter((s) => accionDe(s) === 'sys-public.sendNotification')
  ok(avisos.length === 1 && avisos[0].url === PUERTA + '/asistente' && JSON.stringify(JSON.parse(avisos[0].op.payload).payload).includes(NUEVO), 'el correo se pide UNA vez, por la puerta y con el enlace nuevo, aunque la dirección de siempre rechace todo')
  ok(on.salidas.filter((s) => LAS_DE_LA_PUERTA.includes(accionDe(s))).every((s) => s.url.startsWith(PUERTA)), 'nada de la portada sale por la otra dirección')
  const formas = [on, portada({}), portada({ siempre: cerrada }), portada({ props: ON, puerta: () => ({ codigo: 503, texto: '' }) }), portada({ props: { ...BASE, KMS_PUERTA_URL: PUERTA } })].map((x) => forma(x.r))
  ok(new Set(formas).size === 1 && formas[0].includes('["sent",true]'), 'la portada contesta lo mismo en los cinco casos: ' + [...new Set(formas)].join(' / '))
  m = cargar(fuente, { props: ON, siempre: cerrada, puerta: (u, o) => (accionDe({ op: o }) === 'sys-public.sendNotification' ? bien({ success: false, error: { code: 'X', message: 'x' } }) : atiende(u, o)) })
  m.ctx.sendMagicLink_({ primary_email: CORREO, recaptcha_token: 'x' })
  const rep = m.salidas.filter((s) => accionDe(s) === 'enr.reponerEnlaceAnterior')
  ok(rep.length === 1 && rep[0].url.startsWith(PUERTA) && JSON.parse(rep[0].op.payload).payload.token_anterior === VIEJO, 'si el correo no se acepta, el enlace anterior se repone por la puerta')

  // ── ENTRAR Y GUARDAR ──
  const paso = recorrido(fuente, {}); const dentro = recorrido(fuente, { props: ON, siempre: cerrada })
  const quieto = (t) => t.replace(/"ms":\d+/g, '"ms":0').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'T').replace(/"(calculada_en|ts)":\d+/g, '"$1":0')
  const alKms = (x) => x.salidas.filter((s) => s.url === SIEMPRE || s.url.startsWith(PUERTA))
  const visto = new Set(alKms(paso).map(accionDe)); const sinVer = LAS_DE_LA_PUERTA.filter((a) => !LAS_DEL_6_AL_11.includes(a) && !visto.has(a) && !['enr.createApplicationSession', 'enr.expedientesDelCorreo', 'enr.reponerEnlaceAnterior'].includes(a))
  const malos = paso.pasos.filter((p) => (p.que === 'el repaso' ? p.r !== '{"archivadas":1,"vueltas":2,"error":null}' : JSON.parse(p.r).ok !== true))
  ok(!sinVer.length && paso.codigo && !malos.length, 'el recorrido ejercita de verdad la entrada y los guardados: falta ' + sinVer.join(', ') + malos.map((p) => ' · ' + p.que + ': ' + p.r.slice(0, 160)).join(''))
  paso.pasos.forEach((p, i) => ok(quieto(dentro.pasos[i].r) === quieto(p.r), 'encendida y con la otra dirección cerrada, «' + p.que + '» contesta lo mismo: ' + dentro.pasos[i].r.slice(0, 160)))
  ok(paso.pasos.concat(dentro.pasos).filter((p) => p.que === 'abrir el enlace').every((p) => !p.fueron.length), 'el envío deja el clic listo: abrir el enlace recién pedido no pregunta nada, por ninguno de los dos lados')
  const fuera = [...new Set(dentro.salidas.filter((s) => s.url === SIEMPRE).map(accionDe))]
  ok(!fuera.some((a) => LAS_DE_LA_PUERTA.includes(a)), 'nada de entrar ni de guardar sale por la otra dirección: ' + fuera.join(', '))
  const cuerpos = (x) => alKms(x).filter((s) => LAS_DE_LA_PUERTA.includes(accionDe(s))).map((s) => { const b = JSON.parse(s.op.payload); const { signature, timestamp, nonce, ...c } = b.payload; if (c.context) delete c.context._traza; return quieto(JSON.stringify([b.action, c])) })
  const [c1, c2] = [cuerpos(paso), cuerpos(dentro)]
  ok(c1.length > 20 && c1.join() === c2.join(), 'a la puerta se le pide exactamente lo mismo, en el mismo orden: ' + (c1.find((c, i) => c !== c2[i]) || '').slice(0, 200))
  ok(dentro.pasos.find((p) => p.que === 'fetchLookups').r.includes('"listas_no_leidas":["idiomas"]'), 'lo que no se pudo leer llega dicho')
  const esGuardar = (op) => /save|wizardSaveStep/.test(accionDe({ op }))
  const no = (url, op) => (esGuardar(op) ? bien({ success: false, error: { code: 'NOT_EDITABLE', message: 'x' } }) : atiende(url, op))
  const a1 = recorrido(fuente, { siempre: no }); const a2 = recorrido(fuente, { props: ON, siempre: cerrada, puerta: no })
  ok(a1.pasos.some((p) => p.r.includes('NOT_EDITABLE')) && a1.pasos.every((p, i) => quieto(p.r) === quieto(a2.pasos[i].r)), 'un guardado rechazado se dice igual por los dos lados')
  const a3 = recorrido(fuente, { props: ON, puerta: (url, op) => (esGuardar(op) ? { codigo: 503, texto: '{}' } : atiende(url, op)) }); const guardados = a3.pasos.filter((p) => p.que.startsWith('paso '))
  ok(guardados.length === 6 && guardados.every((p) => JSON.parse(p.r).ok === false) && !a3.salidas.some((s) => s.url === SIEMPRE && LAS_DE_LA_PUERTA.includes(accionDe(s))), 'si la puerta no puede guardar, no se dice «guardado» y no se intenta por la otra')
  const dichoDentro = dentro.dichos.join('\n') + a3.dichos.join('\n'); const salio = [['el correo', CORREO], ['el enlace', NUEVO], ['el enlace', VIEJO], ['el código', dentro.codigo], ['el testigo', TESTIGO], ['un nombre', 'Inventada']].filter(([, t]) => dichoDentro.includes(t)).map(([q]) => q)
  ok(dichoDentro.length > 200 && !salio.length, 'nada de eso sale en el registro: ' + salio.join(', '))

  // ── DEL PASO 6 AL FINAL ──
  const fin = hastaEnviar(fuente, {}); const finDentro = hastaEnviar(fuente, { props: ON, siempre: cerrada })
  const pedidas = new Set(alKms(fin).map(accionDe))
  const deEsto = LAS_DEL_6_AL_11.filter((a) => a !== 'enr.comprobarSubidaDeDocumento' && !pedidas.has(a))
  const noFueron = fin.pasos.filter((p) => JSON.parse(p.r).ok !== true)
  ok(!deEsto.length && !noFueron.length, 'el recorrido ejercita de verdad los pasos 6 a 11: falta ' + deEsto.join(', ') + noFueron.map((p) => ' · ' + p.que + ': ' + p.r.slice(0, 200)).join(''))
  fin.pasos.forEach((p, i) => ok(quieto(finDentro.pasos[i].r) === quieto(p.r), 'encendida y con la otra dirección cerrada, «' + p.que + '» contesta lo mismo: ' + finDentro.pasos[i].r.slice(0, 200)))
  const porLaOtra = [...new Set(finDentro.salidas.filter((s) => s.url === SIEMPRE).map(accionDe))]
  ok(porLaOtra.every((a) => LAS_DE_DRIVE.includes(a)), 'y por la otra dirección solo sale lo que necesita Drive: ' + porLaOtra.join(', '))
  ok(cuerpos(fin).join() === cuerpos(finDentro).join(), 'a la puerta se le pide exactamente lo mismo en los pasos 6 a 11')
  const cae = hastaEnviar(fuente, { props: ON, puerta: (u, op) => (/persistSubmitEnrollments|applyPaymentModality/.test(accionDe({ op })) ? { codigo: 503, texto: '{}' } : atiende(u, op)) })
  ok(cae.pasos.filter((p) => ['enviar', 'elegir la forma de pago'].includes(p.que)).every((p) => JSON.parse(p.r).ok === false) && !cae.salidas.some((s) => s.url === SIEMPRE && !LAS_DE_DRIVE.includes(accionDe(s))), 'si la puerta no puede enviar, no se dice «enviada» y no se intenta por la otra')

  // ── LA SEÑAL ──
  const senal = (x, p = { senal: 'puerta' }) => JSON.parse(x.ctx.doGet({ parameter: p }).getContent())
  const parte = (o) => { const { status, ts, ...r } = senal(cargar(fuente, o)); return JSON.stringify([status, r.puerta, r.llega, r.motivo]) }
  const salud = (o) => ({ props: ON, salud: () => o })
  for (const [que, o, quiero] of [
    ['apagada', {}, ['ok', 'APAGADA', false, null]], ['llega', { props: ON }, ['ok', 'ENCENDIDA', true, null]],
    ['a medias', { props: { ...BASE, KMS_PUERTA_URL: PUERTA } }, ['ok', 'ENCENDIDA', false, 'A_MEDIAS']],
    ['sin testigo', { props: ON, google: () => ({ codigo: 400, texto: '{}' }) }, ['ok', 'ENCENDIDA', false, 'SIN_TESTIGO']],
    ['no acepta', salud({ codigo: 403, texto: '' }), ['ok', 'ENCENDIDA', false, 'NO_ACEPTA']],
    ['no contesta', salud(new Error('caída')), ['ok', 'ENCENDIDA', false, 'NO_CONTESTA']],
    ['contesta otro', salud({ codigo: 200, texto: '<html>' }), ['ok', 'ENCENDIDA', false, 'NO_CONTESTA']],
    ['sin base', salud({ codigo: 503, texto: JSON.stringify({ ...SANA, base: false }) }), ['ok', 'ENCENDIDA', false, 'SIN_BASE']],
    ['sin memoria', salud(bien({ ...SANA, memoria: false })), ['ok', 'ENCENDIDA', false, 'SIN_MEMORIA']],
    ['le faltan datos', salud(bien({ ...SANA, falta: ['UNA'] })), ['ok', 'ENCENDIDA', false, 'FALTAN_DATOS']],
  ]) ok(parte(o) === JSON.stringify(quiero), 'la señal, ' + que + ': ' + parte(o))
  m = cargar(fuente, { props: ON }); for (let i = 0; i < 5; i++) senal(m)
  ok(m.salidas.filter((s) => s.url === PUERTA + '/salud').length === 1, 'la señal pregunta una vez por minuto')
  ok(!m.salidas.some((s) => s.op.payload && accionDe(s)), 'la señal no pide ninguna acción')
  m = cargar(fuente, { props: ON })
  ok(JSON.stringify(Object.keys(senal(m, {})).sort()) === '["status","ts"]' && JSON.stringify(Object.keys(JSON.parse(m.ctx.doGet(undefined).getContent()))) === '["status","ts"]' && !m.salidas.length, 'sin pedirla, el GET es el de siempre')

  // ── LO QUE NO SALE ──
  const sucio = (t) => t.includes(TESTIGO) || t.includes('PRIVATE KEY') || t.includes('cuenta@example.invalid')
  let dicho = ''
  for (const o of [{ props: ON }, { props: ON, puerta: () => ({ codigo: 503, texto: '' }) }, { props: ON, google: () => ({ codigo: 400, texto: '{"error":"x"}' }) }, { props: { ...ON, KMS_PUERTA_SA_KEY: '{"private_key":"PRIVATE KEY"' } }]) {
    const x = cargar(fuente, o); e = falla(() => x.ctx.kmsProxy_('enr.expedientesDelCorreo', {})); x.ctx.sendMagicLink_({ primary_email: CORREO, recaptcha_token: 'x' })
    dicho += x.dichos.join('\n') + (e ? e.message : '') + JSON.stringify(senal(x))
  }
  ok(dicho.length > 200 && !sucio(dicho), 'ni la llave ni el testigo salen en ningún sitio')
  return { fallos, total }
}

const cambia = (a, b) => { if (!FUENTE.includes(a)) throw new Error('MEDICIÓN CIEGA: la rotura no encuentra «' + a.slice(0, 60) + '»'); return FUENTE.replace(a, () => b) }
let motivo = null, hechas = 0
try {
  const permisos = JSON.stringify([...PERMISOS].sort()) === JSON.stringify(['https://www.googleapis.com/auth/script.external_request', 'https://www.googleapis.com/auth/script.scriptapp'])
  const r = afirmaciones(FUENTE)
  hechas = r.total + 1
  if (!permisos) r.fallos.push('el manifiesto ha cambiado de permisos')
  if (r.ciego) motivo = 'MEDICIÓN CIEGA — no existen: ' + r.ciego
  else if (r.fallos.length) { r.fallos.forEach((f) => console.log('  ✗ ' + f)); motivo = r.fallos.length + ' de ' + (r.total + 1) + ' afirmaciones' }
  else {
    const ROTURAS = [
      ['un transporte no pregunta por la puerta', cambia('url:                puerta ? puerta.url : kmsUrl,', 'url:                kmsUrl,')],
      ['el otro tampoco', cambia('UrlFetchApp.fetch(puerta ? puerta.url : kmsUrl, {', 'UrlFetchApp.fetch(kmsUrl, {')],
      ['todo va a la puerta', cambia('if (!Object.prototype.hasOwnProperty.call(ACCIONES_POR_LA_PUERTA_, action)) return null;', '')],
      ['una acción se cae de la lista', cambia("  'enr.renewApplicationSession':  true,\n", '')],
      ['guardar sale por la otra', cambia("  'enr.savePersons':              true,\n", '')],
      ['enviar sale por la otra', cambia("  'enr.persistSubmitEnrollments': true,\n", '')],
      ['lo que necesita Drive va a la puerta', cambia("  'enr.requestCorrection':        true,\n", "  'enr.requestCorrection':        true, 'enr.initiateSigningSession': true,\n")],
      ['ver la solicitud sale por la otra', cambia("  'enr.hydrateApplication':       true,\n", '')],
      ['un guardado que la puerta no pudo hacer se da por bueno', cambia("extra = kmsProxy_('enr.savePersons', {", "extra = ((a, b) => { try { return kmsProxy_(a, b) } catch (e) { return {} } })('enr.savePersons', {")],
      ['a medias se sale por la de siempre', cambia('if (!base && !clave) return null;', 'if (!base || !clave) return null;')],
      ['si falla, se prueba por la otra', cambia('UrlFetchApp.fetch(puerta ? puerta.url : kmsUrl, {', 'UrlFetchApp.fetch(puerta && intento === 1 ? puerta.url : kmsUrl, {')],
      ['el testigo no se guarda', cambia('  _PUERTA_TESTIGO_ = cuerpo.id_token;\n', '').replace("cache.put(PUERTA_CLAVE_TESTIGO_, cuerpo.id_token, 3300);", '')],
      ['el testigo es para otra dirección', cambia('target_audience: puerta.base,', "target_audience: 'https://otra.invalid',")],
      ['un testigo rechazado se vuelve a presentar', cambia('if (puerta && (status === 401 || status === 403)) _olvidarTestigoDeLaPuerta_();', '')],
      ['la señal dice que llega sin memoria', cambia("else if (parte.memoria !== true)                   senal.motivo = 'SIN_MEMORIA';", '')],
      ['la señal se puede repetir sin límite', cambia("cache.put('kms_puerta_senal_v1', JSON.stringify(senal), 60);", '')],
      ['el testigo se registra', cambia("  cache.put(PUERTA_CLAVE_TESTIGO_, cuerpo.id_token, 3300);", "  Logger.log(cuerpo.id_token); cache.put(PUERTA_CLAVE_TESTIGO_, cuerpo.id_token, 3300);")],
    ]
    const mudas = ROTURAS.filter(([, f]) => { const x = afirmaciones(f); return !x.ciego && !x.fallos.length }).map(([q]) => q)
    const ciega = afirmaciones(FUENTE.replaceAll('_puertaDeLaAccion_', '_otroNombre_')).ciego
    if (mudas.length) motivo = 'roturas que no se ven: ' + mudas.join(' · ')
    else if (!ciega) motivo = 'un renombrado no sale MEDICIÓN CIEGA'
    else console.log(`  ✓ ${r.total + 1} afirmaciones · ${ROTURAS.length} roturas vistas · 1 medición ciega vista`)
  }
} catch (err) { motivo = 'error fatal — ' + (err && err.message) } finally {
  console.log(motivo ? 'VEREDICTO: ROJO — ' + motivo : `VEREDICTO: VERDE — ${hechas} afirmaciones`); process.exitCode = motivo ? 1 : 0
}
