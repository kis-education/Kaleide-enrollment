/**
 * DEV LOGGER — lightweight pub/sub log store.
 * Import log functions anywhere in the app.
 * Mirrors to browser console AND the floating DevLogger panel.
 *
 * KAL-11 (security audit 2026-05-29): PII redaction.
 * Logs are visible to anyone with the dev tools open and persist in the
 * DevLogger panel (visible during screen shares). Emails / UUIDs / resume
 * tokens MUST be redacted before being pushed to the store.
 *
 * Mirrors the backend `redact_` helper in backend/Code.js. Keep regexes in
 * sync — they target the same shapes (RFC-light email, canonical UUIDv4).
 *
 * Lo que ninguna forma reconoce —nombres, fechas de nacimiento, salud, respuestas— se decide por la
 * CLAVE que lo lleva: sale solo lo DECLARADO técnico (`CLAVES_TECNICAS`), y lo demás sale como forma.
 */

// KAL-11: was 500 — reduced to 50. The wizard generates ~5-10 log entries per
// step transition; 50 covers the user's recent activity without keeping a
// long-lived backlog that could accumulate PII if redaction misses anything.
// ⚠️ DBG-SESSION (2026-06-08): subido temporalmente a 600 para una pasada E2E
// completa (11 pasos × instrumentación pesada [DBG …]). REVERTIR a 50 al cerrar
// la depuración (los logs [DBG] usan solo prefijos de 8 chars / counts, sin PII).
const MAX_ENTRIES = 600;
const listeners   = new Set();
export const entries = [];

// DBG-SESSION helper: prefijo corto y estable de un id (UUID/clave). 8 chars NO
// casan con UUID_RE (8-4-4-4-12) → sobreviven al redactor y siguen siendo
// comparables para diagnosticar el matching de claves `${qid}__${respondent}`.
// NO es un secreto ni PII (ids internos truncados). Quitar con el resto de [DBG].
export const sid = (x) => (x === null || x === undefined ? String(x) : String(x).slice(0, 8));

// KAL-11: regexes match the backend's redact_ helper (Code.js).
const EMAIL_RE = /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g;
const UUID_RE  = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// Un token de firma también puede venir como 32 hexadecimales SIN guiones (P211).
const HEX32_RE = /\b[0-9a-f]{32}\b/gi;

/**
 * Redacts emails and UUIDs from a string. Idempotent.
 * @param {*} s
 * @returns {string}
 */
function redact(s) {
  if (s === null || s === undefined) return s;
  return String(s).replace(EMAIL_RE, '[EMAIL]').replace(UUID_RE, '[UUID]').replace(HEX32_RE, '[UUID]');
}

// ⛔⛔ LO QUE SALE DEL REGISTRO SE DECLARA; LO DEMÁS SALE COMO FORMA (KAL-11, 2026-12-26).
//
// Hasta hoy era al revés: una lista de nombres de campo a TAPAR (`first_name`, `address`…) y todo lo
// que no estuviera en ella se escribía TAL CUAL. Aquí llegan las respuestas enteras del servidor y
// cada paso entero (`gasCall`, `updateStep`, `markStepSaved`), así que medido ejecutando este fichero
// salían en claro `middle_name`, `phone_number`-hermanos, el sexo, las notas de salud, las respuestas
// del cuestionario (su clave es `<pregunta>__<persona>`) y hasta el propio `first_name`, porque el
// aviso de «paso sucio» lo mete como `{ key: 'first_name', cur: 'Ana' }`. Y este panel se ve por
// defecto en producción. Una lista de lo que hay que tapar se queda corta con cada campo nuevo.
//
// ⇒ Un TEXTO, NÚMERO o SÍ/NO solo sale con su valor si la CLAVE que lo lleva está declarada aquí como
//   técnica. Lo demás sale `[TXT 5]` · `[NUM]` · `[BOOL]`: se ve qué campos había, cuáles venían
//   vacíos y cuánto medían, que es lo que hace falta para depurar. Una clave nueva nace TAPADA.
// ⛔ Aquí NO entra un campo que escriba un tutor (ni un código de su salud, su sexo o su país).
const CLAVES_TECNICAS = new Set(`
  _dbg _uid accepted_n action aterrizo_en attempt banner base_isarray base_length base_type bytes_antes
  bytes_despues canadvance catalogo_v clase code codigo component consents_n count cur_isarray cur_length
  cur_type degraded_sections dirty documents_count editable endpoint enrollment_group_id
  enrollmentgroupid enrollment_id entity_type_code err error estado events file8 file_id files8
  firma_abierta firma_desbloqueada from group_payers guardians_total_count has_ctx has_designation
  has_form has_q has_saved has_sha256 has_signerctx has_signing_ctx has_url haspendingsave
  _info_has_ctx _info_has_guardian health_count hidden idioma idx img_true in_ms independiente
  is_abandoned is_reopened items items_updated key keys lang language locale locked message mod8 mode
  motivo motivoambitos motivoapoyos motivocategorias motivodiagnostico ms n n_cond n_existing
  n_imagesubjects n_items n_responses n_sets n_urls next_attempt ok page pages pending per_participant_n
  person_id person_type_id persons_count pid8 pii_gated program_id program_type_code pv que
  questions_count queued reason received_at recaptcha reintentable reintento relations_count
  response_keys responses_n restante_s restored_gen_true restored_img_true salud selectedprogramid
  server_ms session_id set_id shown siguio_salto signer8 signing signing_ready signing_status stack
  state state_code states status statustext step step_up_cierre step_up_fresh step_up_restante_s stepkey
  sub8 submitted submitted_at target template_code tenant_id total type v version warmed
`.trim().split(/\s+/));

// El código de un solo uso viaja en `code`, igual que los códigos de error: solo cifras ⇒ no es un error.
const SOLO_CIFRAS_RE = /^\d+$/;

/** El nombre de un campo puede llevar dentro un identificador o un correo (`<pregunta>__<persona>`). */
function claveSegura(k) {
  return String(k).replace(EMAIL_RE, '[EMAIL]').replace(UUID_RE, (u) => u.slice(0, 8));
}

/**
 * Walks a value (string/array/object) and returns a redacted clone.
 * - Clave declarada en CLAVES_TECNICAS → su valor sale, con el redactor por forma (correo/UUID).
 * - Claves con pinta de token → solo los 8 primeros caracteres.
 * - Cualquier otra → la FORMA del valor, nunca el valor. `null`, `undefined` y `''` se conservan.
 * Una lista hereda la clave que la lleva.
 * @param {*} value
 * @param {string|null} [clave] la clave bajo la que venía; `null` = dato suelto del llamante
 */
function redactDeep(value, clave = null) {
  if (value === null || value === undefined || value === '') return value;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, clave));
  if (typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[claveSegura(k)] = redactDeep(value[k], k);
    return out;
  }
  if (typeof value === 'string' && clave && /token$/i.test(clave)) {
    return value.length > 8 ? value.slice(0, 8) + '...' : `[TXT ${value.length}]`;
  }
  const tecnica = clave !== null && CLAVES_TECNICAS.has(clave.toLowerCase());
  if (tecnica && !(typeof value === 'string' && /^code$/i.test(clave) && SOLO_CIFRAS_RE.test(value))) {
    return typeof value === 'string' ? redact(value) : value;
  }
  if (typeof value === 'string')  return `[TXT ${value.length}]`;
  if (typeof value === 'number')  return '[NUM]';
  if (typeof value === 'boolean') return '[BOOL]';
  return undefined;
}

// KAL-NEW-11: internal export for verification (see docs/prompts test cases).
// Underscore prefix marks it as not part of the public logging API.
export const _redactDeepForTest = redactDeep;

function push(level, message, data) {
  // KAL-11: redact PII from both the message string and the data payload.
  const safeMessage = redact(message);
  const safeData    = data !== undefined ? redactDeep(data) : undefined;
  const entry = {
    id:  Date.now() + Math.random(),
    ts:  new Date().toISOString().slice(11, 23), // HH:MM:SS.mmm
    level,
    message: safeMessage,
    data: safeData !== undefined
      ? (() => { try { return JSON.stringify(safeData, null, 2); } catch { return String(safeData); } })()
      : undefined,
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.shift();
  listeners.forEach(fn => fn([...entries]));
  // Mirror to browser console — also redacted so screen-shared devtools are safe.
  const con = level === 'error' ? console.error
    : level === 'warn'  ? console.warn
    : level === 'debug' ? console.debug
    : console.log;
  con(`[ENR ${level.toUpperCase()}] ${safeMessage}`, safeData !== undefined ? safeData : '');
}

export const debug   = (msg, data) => push('debug',   msg, data);
export const info    = (msg, data) => push('info',    msg, data);
export const success = (msg, data) => push('success', msg, data);
export const warn    = (msg, data) => push('warn',    msg, data);
export const error   = (msg, data) => push('error',   msg, data);

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function clear() {
  entries.length = 0;
  listeners.forEach(fn => fn([]));
}
