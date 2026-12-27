#!/usr/bin/env node
/**
 * ⛔ EL CÓDIGO DE UN SOLO USO SOLO VA A UN BUZÓN DE LA PROPIA SOLICITUD, Y NADIE ENTRA COMO OTRO
 * TUTOR (auditoría de seguridad 2026-12-27, A2).
 *
 * El correo que declara el cuerpo de la petición (`recovered_email`) es una declaración, no una
 * prueba: solo cuenta si es el buzón de un tutor de esa solicitud.
 *
 * Qué afirma, EJECUTANDO `backend/Code.js` REAL con dobles (sin red ni datos reales, `.invalid`):
 *   (A) un correo que no es de un tutor de la solicitud NO recibe el código: va al de quien la creó;
 *   (B) el segundo tutor, sin el `?n=` de su enlace, SIGUE recibiendo el suyo, y su «sí» se recuerda
 *       (ni un viaje más al KMS en la petición siguiente);
 *   (C) un `n` bien formado que no resuelve no deja elegir identidad con el correo;
 *   (D) la clave de la copia caliente solo admite un identificador, no texto libre;
 *   (E) los diez minutos sin código son del buzón al que se MANDÓ el enlace: otro no los usa ni los
 *       gasta, y a su dueño le siguen valiendo; una gracia de antes de este cambio también vale;
 *   (F) si no se puede preguntar al KMS, ni se manda el código a otro ni se recuerda «nadie»;
 *   (G) sin el código, la respuesta no dice el correo de quien creó la solicitud;
 *   (H) con el enlace de un tutor no se puede declarar el `n` del otro: ni recién preguntado al KMS ni
 *       desde la copia, y sin mandar ningún código; sin `n`, o con el correo del otro, se es SU dueño;
 *   (I) un tutor con dos buzones entra por los dos;
 *   (J) si el KMS no sabe de quién es el enlace (o es anterior a esto), todo como antes; un «no se pudo
 *       mirar» no se recuerda;
 *   (K) si no se puede comprobar quién es, la marca de otro NO vale: `KMS_UNREACHABLE`, no un código;
 *   (L) la hidratación devuelve el enlace que se presentó, no el de la ficha, ni la lista de buzones;
 *   (M) «Guardar y seguir luego» manda el enlace al tutor que opera —también el suyo propio si la
 *       solicitud ya está enviada— y, si el correo no sale, lo repone.
 * ⚠️ LO QUE NO AFIRMA: que el KMS diga bien de quién es un correo o un enlace (eso es suyo:
 * `kis-app/scripts/servidor/cada-tutor-lleva-su-enlace-y-se-sabe-de-quien-es.mjs`), ni el comodín de
 * la página (`pv` ausente deja pasar), que es deliberado.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import vm from 'node:vm'

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const GID = '11111111-1111-4111-8111-111111111111'
const TOK = '22222222-2222-4222-8222-222222222222'
const N_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const N_A2 = 'abababab-abab-4bab-8bab-abababababab'
const TOK_FICHA = '33333333-3333-4333-8333-333333333333'
const TOK_NUEVO = '55555555-5555-4555-8555-555555555555'
const N_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const N_MUERTO = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const MAIL_A = 'tutora@example.invalid'
const MAIL_B = 'tutorb@example.invalid'
const INTRUSO = 'intruso@example.invalid'
const MAIL_A2 = 'tutora2@example.invalid'
const TUTORES = [{ correo: MAIL_A, tutor: 'p-a', email_id: N_A }, { correo: MAIL_A2, tutor: 'p-a', email_id: N_A2 }, { correo: MAIL_B, tutor: 'p-b', email_id: N_B }]

/** Una EJECUCIÓN nueva de Apps Script: memoria limpia, y la caché que se le pase. */
function ejecucion (fuente, cache = new Map(), kmsCaido = false, op = {}) {
  const viajes = []
  const enviados = []
  const ctx = {
    console: { log () {}, error () {} }, Logger: { log () {} },
    CacheService: { getScriptCache: () => ({
      get: (k) => (cache.has(k) ? cache.get(k) : null),
      put: (k, v) => { cache.set(k, String(v)) },
      putAll: (o) => { Object.keys(o).forEach((k) => cache.set(k, String(o[k]))) },
      getAll: (ks) => { const r = {}; ks.forEach((k) => { if (cache.has(k)) r[k] = cache.get(k) }); return r },
      remove: (k) => { cache.delete(k) }, removeAll: (ks) => { ks.forEach((k) => cache.delete(k)) } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null, setProperty () {} }) },
    UrlFetchApp: { fetch () { throw new Error('el arnés no sale a la red') } },
    ScriptApp: { getOAuthToken: () => 'x', getService: () => ({ getUrl: () => 'https://x/exec' }), getProjectTriggers: () => [] },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock () {}, releaseLock () {} }) },
    Utilities: { getUuid: () => '44444444-4444-4444-8444-444444444444', sleep () {}, formatDate: () => '2026-01-01',
      base64EncodeWebSafe: (s) => Buffer.from(s).toString('base64url'),
      computeDigest: (_a, s) => Array.from(createHash('sha256').update(String(s)).digest()).map((b) => (b > 127 ? b - 256 : b)),
      DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 },
      newBlob: (s) => ({ getBytes: () => Array.from(Buffer.from(String(s))) }) },
    Session: { getActiveUser: () => ({ getEmail: () => '' }), getScriptTimeZone: () => 'UTC' },
  }
  vm.createContext(ctx)
  vm.runInContext(fuente, ctx, { filename: 'backend/Code.js' })
  const quien = (c) => TUTORES.find((t) => (c.n ? t.email_id === c.n : t.correo === c.correo)) || { correo: null, tutor: null, email_id: null }
  ctx.kmsProxy_ = (accion, cuerpo) => {
    viajes.push(accion)
    if (accion === 'enr.renewApplicationSession') { op.renovado = cuerpo; return { resume_token: TOK_NUEVO, renewed: true } }
    if (accion === 'enr.reponerEnlaceAnterior') { op.repuesto = cuerpo; return { repuesto: true } }
    if (accion === 'enr.hydrateApplication') return { group: { enrollment_group_id: GID, resume_token: TOK_FICHA }, lookups: {}, persons: [] }
    if (accion === 'enr.expedienteDelToken') {
      return { ...(cuerpo.buzones_del_enlace && 'duenos' in op ? { buzones_del_enlace: op.duenos } : {}), expediente: { enrollment_group_id: GID, resume_token: TOK, primary_email: MAIL_A, requester_person_id: 'p-a',
        created_at: new Date().toISOString(), submitted_at: op.enviada ? '2026-01-01T00:00:00Z' : null, abandoned_at: null, school_id: 'KIS' } }
    }
    if (accion === 'enr.tutorQueRecupera') {
      if (kmsCaido) throw new Error('KMS caído')
      return quien(cuerpo)
    }
    return {}
  }
  ctx._kmsPideQueEnvie_ = (_a, _t, destino, c) => { if (op.correoCae) throw new Error('no sale'); enviados.push(destino); op.contexto = c; return { sent: true } }
  return { ctx, viajes, enviados, cache }
}

const CONDUCE = ['sendVerificationCode_', '_identidadDelEnlace_', 'effectiveRecoveredEmail_', '_wzN_',
  '_mintMagicLinkNonce_', '_consumeMagicLinkNonce_', 'hydrateSession_', '_kmsPideQueEnvie_', '_correoEsDeUnTutorDelExpediente_',
  '_exigirQueElEnlaceSeaSuyo_', '_buzonesDelEnlace_', 'requireResumeToken_', 'sendMagicLink_', '_markStepUpFresh_', 'assertStepUpFresh_']

function medir (fuente) {
  const fallos = []; let n = 0
  const afirmar = (ok, que) => { n++; if (!ok) fallos.push(que) }
  const s0 = ejecucion(fuente)
  const faltan = CONDUCE.filter((f) => typeof s0.ctx[f] !== 'function')
  if (faltan.length) return { ciego: faltan.join(', '), fallos: [], n: 0 }
  const pide = (e, extra) => { try { e.ctx.sendVerificationCode_({ stepup: true, resume_token: TOK, ...extra }) } catch (x) { return x.code || x.message } return null }

  // (A)
  { const e = ejecucion(fuente); const err = pide(e, { recovered_email: INTRUSO })
    afirmar(!e.enviados.includes(INTRUSO), '(A) el código sale hacia un buzón que no es de la solicitud')
    afirmar(e.enviados.length === 1 && e.enviados[0] === MAIL_A, '(A) el código no va a quien creó la solicitud (' + (err || e.enviados) + ')')
    afirmar(e.ctx._identidadDelEnlace_({ resume_token: TOK, recovered_email: INTRUSO }, GID, { sinRespaldo: true }) === null,
      '(A) para ATRIBUIR un acto, un correo ajeno debe ser «no consta»') }

  // (B)
  { const e = ejecucion(fuente); const err = pide(e, { recovered_email: MAIL_B })
    afirmar(e.enviados[0] === MAIL_B, '(B) el segundo tutor sin `n` ya no recibe su código (' + (err || e.enviados) + ')')
    const e2 = ejecucion(fuente, e.cache)
    afirmar(e2.ctx.effectiveRecoveredEmail_(TOK, MAIL_B, null) === MAIL_B, '(B) en la petición siguiente deja de ser él')
    afirmar(!e2.viajes.includes('enr.tutorQueRecupera'), '(B) su «sí» no se recuerda: un viaje más por petición')
    const e3 = ejecucion(fuente)
    pide(e3, { recovered_email: MAIL_A })
    afirmar(e3.enviados[0] === MAIL_A && !e3.viajes.includes('enr.tutorQueRecupera'), '(B) quien creó la solicitud paga un viaje de más') }
  { const e = ejecucion(fuente); pide(e, { n: N_B, recovered_email: MAIL_A })
    afirmar(e.enviados[0] === MAIL_B, '(B) el `n` del enlace deja de mandar sobre el correo') }

  // (C)
  { const e = ejecucion(fuente)
    afirmar(e.ctx._identidadDelEnlace_({ resume_token: TOK, n: N_MUERTO, recovered_email: MAIL_B }, GID) === MAIL_A,
      '(C) con un mismo `n` que no resuelve se puede ser dos personas (la copia va guardada por ese `n`)') }

  // (D)
  { const w = ejecucion(fuente).ctx._wzN_
    afirmar(w('e:deotro', MAIL_A) === w('', MAIL_A), '(D) un `n` de texto libre entra tal cual en la clave de la copia')
    afirmar(w(N_B, MAIL_A) === N_B && w('', '') === '-', '(D) la clave de un enlace bueno ha cambiado') }

  // (E)
  { const e = ejecucion(fuente)
    e.ctx._mintMagicLinkNonce_(TOK, GID, MAIL_B)
    const h = e.ctx.hydrateSession_({ resume_token: TOK, recovered_email: MAIL_A })
    afirmar(h.step_up_fresh === false, '(E) con el enlace de un tutor se entra como el otro, sin código')
    // (G)
    afirmar(h.pii_gated === true && !JSON.stringify(h).includes(MAIL_A), '(G) sin el código se dice el correo de quien creó la solicitud')
    afirmar(h.group && h.group.enrollment_group_id === GID && h.group.resume_token === TOK, '(G) la pantalla del código se queda sin lo que necesita')
    const p = ejecucion(fuente, e.cache)
    let pulso = null
    try { pulso = p.ctx._consumeMagicLinkNonce_(TOK, GID, () => MAIL_B) } catch (x) { pulso = x.message }
    afirmar(pulso === true, '(E) otro tutor le gasta la entrada sin código al dueño del enlace')
    const v = ejecucion(fuente)
    v.cache.set('mlgrace_' + TOK, GID)
    afirmar(v.ctx._consumeMagicLinkNonce_(TOK, GID, () => MAIL_A) === true, '(E) un enlace mandado justo antes de publicar pide el código') }

  // (F)
  { const e = ejecucion(fuente, new Map(), true); const err = pide(e, { recovered_email: MAIL_B })
    afirmar(e.enviados.length === 0 && err === 'KMS_UNREACHABLE', '(F) sin poder comprobar quién es, el código sale hacia otro buzón')
    const e2 = ejecucion(fuente, e.cache)
    pide(e2, { recovered_email: MAIL_B })
    afirmar(e2.enviados[0] === MAIL_B, '(F) un fallo puntual se recuerda como «nadie» y deja fuera a ese tutor') }

  // (H)
  const puerta = (e, c) => { const p = { resume_token: TOK, ...c }; try { e.ctx.requireResumeToken_(p); return p } catch (x) { return x.code || x.message } }
  { const op = { duenos: [N_A] }
    const e = ejecucion(fuente, new Map(), false, op); const err = pide(e, { n: N_B })
    afirmar(err === 'ENLACE_NO_VALIDO' && !e.enviados.length, '(H) con el enlace de un tutor se pide el código del otro (' + (err || e.enviados) + ')')
    puerta(ejecucion(fuente, e.cache, false, op), { n: N_A })   // su dueño entra y deja la copia
    const e2 = ejecucion(fuente, e.cache, false, op)
    afirmar(puerta(e2, { n: N_B }) === 'ENLACE_NO_VALIDO' && !e2.viajes.length, '(H) desde la copia se admite el `n` del otro, o se vuelve a preguntar')
    const p = puerta(ejecucion(fuente, new Map(), false, op), { recovered_email: MAIL_B })
    afirmar(p.n === N_A && !p.recovered_email, '(H) con el enlace de un tutor y el correo del otro no se es su dueño')
    const e3 = ejecucion(fuente, new Map(), false, op); pide(e3, { recovered_email: MAIL_B })
    afirmar(e3.enviados[0] === MAIL_A, '(H) el código sale hacia el otro tutor declarando su correo')
    afirmar(puerta(ejecucion(fuente, new Map(), false, op), { n: N_A }).n === N_A, '(H) el dueño no puede entrar con su propio enlace') }
  // (I)
  { const p = puerta(ejecucion(fuente, new Map(), false, { duenos: [N_A, N_A2] }), { n: N_A2 })
    afirmar(p.n === N_A2, '(I) un tutor con dos buzones no entra por el segundo') }
  // (J)
  for (const op of [{ duenos: [] }, {}, { duenos: null }]) {
    const e = ejecucion(fuente, new Map(), false, op); const err = pide(e, { n: N_B })
    afirmar(e.enviados[0] === MAIL_B, '(J) sin saber de quién es el enlace, un tutor se queda sin su código (' + err + ')')
    const e2 = ejecucion(fuente, e.cache, false, { duenos: [N_A] })
    const otra = puerta(e2, { n: N_B })
    if (op.duenos === null) afirmar(otra === 'ENLACE_NO_VALIDO', '(J) un «no se pudo mirar» se recuerda como si no tuviera dueño')
    else afirmar(otra.n === N_B && !e2.viajes.length, '(J) «no se sabe» no se recuerda: un viaje más por petición')
  }
  // (K)
  { const e = ejecucion(fuente)
    e.ctx._markStepUpFresh_(GID, 'x', MAIL_A, 'pagina-1')
    const con = (quien, pv) => { try { e.ctx.assertStepUpFresh_(GID, quien, pv); return 'pasa' } catch (x) { return x.code || x.message } }
    afirmar(con(() => null, 'pagina-1') === 'KMS_UNREACHABLE', '(K) sin poder comprobar quién es, vale la marca de otro (' + con(() => null, 'pagina-1') + ')')
    afirmar(con(() => MAIL_A, 'pagina-1') === 'pasa', '(K) su dueño deja de pasar')
    afirmar(con(() => MAIL_B, 'pagina-1') === 'STEPUP_REQUIRED', '(K) a otro tutor no se le pide su código')
    e.ctx._markStepUpFresh_(GID, 'x', '', 'pagina-1')
    afirmar(con(() => null, 'pagina-1') === 'pasa', '(K) una marca sin buzón deja de valer') }
  // (L)
  { const e = ejecucion(fuente, new Map(), false, { duenos: [N_B] })
    e.ctx._mintMagicLinkNonce_(TOK, GID, MAIL_B)
    const h = e.ctx.hydrateSession_({ resume_token: TOK, n: N_B })
    afirmar(h.pii_gated !== true && h.group && h.group.resume_token === TOK, '(L) la hidratación le da a un tutor el enlace de la ficha, que puede ser el del otro')
    afirmar(!JSON.stringify(h).includes('buzones') && !JSON.stringify(h).includes(N_B), '(L) la lista de buzones viaja al navegador') }
  // (M)
  for (const enviada of [false, true]) {
    const op = { duenos: [N_B], enviada }
    const e = ejecucion(fuente, new Map(), false, op); let err = ''
    try { e.ctx.sendMagicLink_({ resume_token: TOK, n: N_B }) } catch (x) { err = x.message }
    const c = op.contexto || {}
    afirmar(e.enviados[0] === MAIL_B, '(M) «guardar y seguir» manda el enlace al otro tutor (' + (err || e.enviados) + ')')
    afirmar(op.renovado && op.renovado.n === N_B && String(c.resume_url).includes(TOK_NUEVO + '?n=' + N_B),
      '(M) no se le manda su enlace propio' + (enviada ? ' con la solicitud enviada' : ''))
    afirmar(String(c.report_url).includes(TOK_NUEVO + '?n=' + N_B), '(M) «esto no es mío» no dice de quién es el enlace y no se reconocería')
    const op2 = { duenos: [N_B], enviada, correoCae: true }
    try { ejecucion(fuente, new Map(), false, op2).ctx.sendMagicLink_({ resume_token: TOK, n: N_B }) } catch (x) { /* se propaga */ }
    afirmar(op2.repuesto && op2.repuesto.token_anterior === TOK && op2.repuesto.n === N_B, '(M) si el correo no sale, su enlace no se repone') }
  return { fallos, n }
}

const cambia = (a, b) => (f) => f.replace(a, b)
const ROTURAS = [
  ['se vuelve a creer el correo declarado', cambia('  if (!_tutorQueRecupera_(token, { correo: correo }).tutor) {', '  if (false) {'), '(A)'],
  ['no se admite ningún correo declarado', cambia('  if (clientRecoveredEmail && !_esUuid_(nParam) &&', '  if (false &&'), '(B)'],
  ['el «sí» no se recuerda', cambia("put(clave, '1', IDENTIDAD_MEMO_TTL_S_)", "get(clave)"), '(B)'],
  ['se pregunta también por quien creó la solicitud', cambia(".toLowerCase().trim() === correo) return true;", ".toLowerCase().trim() === '¬') return true;"), '(B)'],
  ['un `n` muerto deja elegir con el correo', cambia('clientRecoveredEmail && !_esUuid_(nParam) &&', 'clientRecoveredEmail &&'), '(C)'],
  ['la clave admite texto libre', cambia('if (nTrim && _esUuid_(nTrim)) return nTrim;', 'if (nTrim) return nTrim;'), '(D)'],
  ['la gracia no mira de quién es', cambia('if (marca[1] && _stepUpPersonaKey_', 'if (false && _stepUpPersonaKey_'), '(E)'],
  ['la gracia ajena se gasta', cambia("    Logger.log('[DBG stepup] grace_hit=true consumed=false (", "    cache.remove(key); Logger.log('[DBG stepup] grace_hit=true consumed=false ("), '(E)'],
  ['una gracia sin buzón deja de valer', cambia('if (marca[1] && _stepUpPersonaKey_', 'if (_stepUpPersonaKey_'), '(E)'],
  ['sin comprobar, se manda igual', cambia('if (!personaEmail && p && p.resume_token && (p.n || p.recovered_email)) {', 'if (false) {'), '(F)'],
  ['el fallo se recuerda como «nadie»', cambia("no se pudo identificar el buzón: ' + e.message));\n    return null;", "no se pudo identificar el buzón: ' + e.message));\n    email = null;"), '(F)'],
  ['la respuesta con candado vuelve a decir el correo', cambia('delete group.primary_email;', ''), '(G)'],
  ['la puerta no mira de quién es el enlace', cambia('  _exigirQueElEnlaceSeaSuyo_(payload, token);\n', ''), '(H)'],
  ['la copia vale sin saber el dueño', cambia('_buzonesDelEnlace_(token) ? _cabeceraDeLaCopia_(token) : null', '_cabeceraDeLaCopia_(token)'), '(J)'],
  ['solo cuenta el primer buzón', cambia('suyos.indexOf(String(payload.n).trim()) !== -1', 'suyos[0] === String(payload.n).trim()'), '(I)'],
  ['«no se sabe» deja fuera a todos', cambia('!suyos || !suyos.length) return;', '!suyos) return;'), '(J)'],
  ['el «no se pudo mirar» se recuerda', cambia('  if (respuesta === null) return;\n', ''), '(J)'],
  ['vuelve el comodín de la persona', cambia('if (marcada && !persona && enVentana) {', 'if (false) {'), '(K)'],
  ['vuelve el enlace de la ficha', cambia(/    if \(data\.group\) data\.group\.resume_token = String\(p\.resume_token\)\.trim\(\);\n/, ''), '(L)'],
  ['«guardar y seguir» no mira el enlace', cambia('const tutorDelEnlace = _esUuid_(p.n) ?', 'const tutorDelEnlace = false ?'), '(M)'],
  ['una enviada vuelve a mandar el compartido', cambia('if (!grp.submitted_at || nEmailId) {', 'if (!grp.submitted_at) {'), '(M)'],
  ['«esto no es mío» sin su tutor', cambia("REPORT_BASE_URL + tokenToSend + (nEmailId ? '?n=' + nEmailId : '')", 'REPORT_BASE_URL + tokenToSend'), '(M)'],
]

let v
try {
  const fuente = readFileSync(join(RAIZ, 'backend/Code.js'), 'utf8')
  const base = medir(fuente)
  if (base.ciego) v = 'ROJO — MEDICIÓN CIEGA: no existen ' + base.ciego
  else {
    const malas = [...base.fallos]
    for (const [que, romper, letra] of ROTURAS) {
      const roto = romper(fuente)
      if (roto === fuente) { malas.push('la rotura «' + que + '» no cambia el fuente'); continue }
      let r; try { r = medir(roto) } catch (e) { r = { fallos: ['excepción ' + e.message] } }
      if (!r.fallos.some((x) => x.startsWith(letra))) malas.push('rotura NO vista: ' + que + ' ' + (r.fallos[0] || ''))
      else console.log('  ✓ rotura vista: ' + que)
    }
    if (!medir(fuente.split('_consumeMagicLinkNonce_').join('_otroNombre_')).ciego) malas.push('un renombrado no sale MEDICIÓN CIEGA')
    // Las CUATRO emisiones de un enlace dicen a qué buzón va: una sin él vuelve a ser de cualquiera.
    const sinBuzon = [...fuente.matchAll(/^\s+_mintMagicLinkNonce_\(([^\n]*)\);/gm)].filter((m) => m[1].split(',').length < 3)
    const emisiones = [...fuente.matchAll(/^\s+_mintMagicLinkNonce_\(/gm)].length
    if (emisiones !== 4 || sinBuzon.length) malas.push('hay ' + emisiones + ' emisiones de la entrada sin código (se esperan 4) y ' + sinBuzon.length + ' no dicen a qué buzón')
    malas.forEach((m) => console.log('  ✗ ' + m))
    v = malas.length ? 'ROJO — ' + malas.length + ' fallo(s): ' + malas[0]
      : 'VERDE — ' + (base.n + 1) + ' afirmaciones, ' + ROTURAS.length + ' roturas vistas y 1 medición ciega vista'
  }
} catch (e) { v = 'ROJO — error fatal: ' + e.message }
console.log('VEREDICTO: ' + v)
process.exitCode = v.startsWith('VERDE') ? 0 : 1
