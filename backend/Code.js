/**
 * KIS ADMISSIONS BACKEND
 * Google Apps Script Web App — standalone project
 *
 * doGet  → health check
 * doPost → action dispatcher (routes on payload.action)
 *
 * Script Properties required:
 *   APPSHEET_APP_ID      — AppSheet app UUID
 *   APPSHEET_ACCESS_KEY  — AppSheet API access key
 *   RECAPTCHA_SECRET     — reCAPTCHA v3 secret key
 *
 * CORS restricted to: https://admissions.kaleide.org
 */

// ─── Constants ────────────────────────────────────────────────────────────────

const CORS_ORIGIN        = 'https://admissions.kaleide.org';
const SCHOOL_ID          = 'KIS';
const ADMISSIONS_EMAIL   = 'admissions@kaleide.org';
const FROM_NAME          = 'Kaleide International School';
const RESUME_BASE_URL    = 'https://admissions.kaleide.org/#/resume/';
const REPORT_BASE_URL    = 'https://admissions.kaleide.org/#/report/';
const LOGO_URL           = 'https://raw.githubusercontent.com/kaleideschool/public/main/favicon.png';
const APPSHEET_BASE_URL  = 'https://api.appsheet.com/api/v2/apps/';

// Consent statement texts — canonical wording used for GDPR audit trail.
// The React frontend (frontend/src/consentTexts.js) defines the same strings — keep in sync.
const CONSENT_TEXTS = {
  gdpr: {
    en: "I consent to the collection and processing of my personal data in accordance with Kaleide International School's Privacy Policy and applicable data protection legislation (GDPR).",
    es: "Consiento la recogida y el tratamiento de mis datos personales de acuerdo con la Política de Privacidad de Kaleide International School y la legislación de protección de datos aplicable (RGPD).",
  },
  legal: {
    en: "I confirm that the information provided in this application is accurate and complete to the best of my knowledge.",
    es: "Confirmo que la información proporcionada en esta solicitud es exacta y completa según mi leal saber y entender.",
  },
};

// ─── Tipos de consentimiento: el catálogo manda, y no se inventa ninguno ─────
//
// Aquí vivía, DENTRO de `submitEnrollmentSession_`, esto:
//
//     function canonicalConsentType_(raw) {
//       return CONSENT_TYPE_MAP[raw] || raw.toUpperCase();
//     }
//
// Ese `|| raw.toUpperCase()` **fabricaba un código de catálogo**: cualquier cadena que
// llegara sin correspondencia se convertía en un «código» y se ESCRIBÍA en
// `sysConsentsLog` — el libro que existe para probar qué consintió una familia. Y este
// backend es `ANYONE_ANONYMOUS`: cualquiera podía elegir el código.
//
// MEDIDO en la base antes de tocar nada (2026-08-04, consulta a `sysConsentsLog`): de
// 1.175 filas vivas, **12 con `consent_type='LEGAL'`** — un código que NO está en el
// catálogo Capa 2 (`kis-app/config/sys-consent-types.json`) y que **nadie lee** (grep en
// los dos repositorios: cero lectores). Salía del `type:'legal'` del paso 7, que no es un
// consentimiento sino la **atestación de exactitud** de la solicitud.
//
// Ahora: correspondencia EXPLÍCITA o error accionable. Nunca un código inventado, y nunca
// «otro valor por defecto» —que sería el mismo defecto con otra cara—. La atestación se
// EXIGE (el servidor pide lo mismo que la pantalla) pero no se registra como consentimiento:
// darle un código de catálogo propio sería inventarse una entrada del catálogo.
//
// El catálogo Capa 2 vive en el KMS; esta lista es su espejo y la comprobación
// `scripts/comprobar-codigos-de-consentimiento.mjs` exige que todo lo que este mapa emite
// esté dentro de ella.
var CATALOGO_CONSENT_TYPES = ['GDPR_SCHOOL', 'IMAGE_RIGHTS', 'COMMERCIAL_COMMS', 'PLATFORM_GROUPS',
                              'SOLE_GUARDIAN_ATTESTATION', 'PARENTAL_AUTHORITY'];

// Tipos que manda el cliente → código del catálogo. `gdpr_data_processing` es alias viejo.
//
// DL-E49 §3 (2026-08-09) — las DECLARACIONES del paso 2 (tutor único · patria potestad) se
// registran en el libro de consentimientos como lo que son: el texto exacto aceptado, quién
// y cuándo. No son consentimientos de tratamiento —nada se bloquea por su valor— pero SÍ son
// registro legal, y por eso tienen código de catálogo propio en vez de quedarse en una
// casilla suelta que no lee nadie (que es lo que había: `sole_guardian_*`, cero lectores).
var CONSENT_TYPE_MAP = {
  gdpr:                       'GDPR_SCHOOL',
  gdpr_data_processing:       'GDPR_SCHOOL',
  image_rights:               'IMAGE_RIGHTS',
  commercial_comms:           'COMMERCIAL_COMMS',
  platform_groups:            'PLATFORM_GROUPS',
  sole_guardian_attestation:  'SOLE_GUARDIAN_ATTESTATION',
  parental_authority:         'PARENTAL_AUTHORITY',
};

// Declaraciones que NO son consentimientos: se exigen, pero no van al libro de
// consentimientos porque no tienen (ni deben inventarse) un código de catálogo.
var DECLARACIONES_NO_CONSENTIMIENTO = { legal: 'atestación de exactitud de la solicitud' };

/**
 * Resuelve el código de catálogo de un tipo de consentimiento del cliente.
 *
 * @param {string} raw
 * @returns {string|null} el código del catálogo, o `null` si es una declaración que NO es
 *                        un consentimiento (y por tanto NO se registra).
 * @throws  {Error} `UNKNOWN_CONSENT_TYPE` si no tiene correspondencia — jamás se inventa.
 */
function wizardCodigoDeConsentimiento_(raw) {
  var clave = String(raw == null ? '' : raw).trim();
  if (Object.prototype.hasOwnProperty.call(CONSENT_TYPE_MAP, clave)) return CONSENT_TYPE_MAP[clave];
  if (Object.prototype.hasOwnProperty.call(DECLARACIONES_NO_CONSENTIMIENTO, clave)) return null;
  var e = new Error('Tipo de consentimiento sin correspondencia en el catálogo: "' + clave + '". ' +
    'La solicitud no se envía: un consentimiento solo se registra con un código del catálogo, ' +
    'nunca con uno inventado. Códigos válidos: ' + CATALOGO_CONSENT_TYPES.join(', ') + '.');
  e.code = 'UNKNOWN_CONSENT_TYPE';
  throw e;
}

// ②17 (2026-08-15) — aquí vivían los cuatro identificadores fijos de las preguntas de
// profesión, empleador y adaptación. Se retiran con la isla que los usaba: su único
// lector era la lectura del envío que nadie consumía, y el único constructor que los
// pintaba (`buildApplicationSubmittedBody_`) se quedó sin llamantes al retirarse el PDF
// del envío (P262) y los dos correos (2026-08-07). Las preguntas siguen existiendo en el
// banco y el asistente las sigue pintando: lo que se retira es la copia de sus
// identificadores en el código, que ya no la mira nadie.

// ─── DL-E39 PII-primero — step-up re-auth (Fase A) ──────────────────────────
// Step-up = prueba-de-acceso-al-inbox (código fresco 6-díg al buzón) que
// compensa el resume_token largo (7 días, reutilizable). Una ventana DURA:
// tras un verifyEmail_ con stepup=true (o el consumo single-use de la gracia de
// magic-link) marcamos el grupo como "fresco" durante STEPUP_INACTIVITY_MS; los
// handlers que revelan/mutan PII sensible exigen esa marca fresca
// (assertStepUpFresh_). Reutiliza sendVerificationCode_/verifyEmail_ (endurecidos
// KAL-NEW-2) — NO hay token ni endpoint nuevo.
//
// ★ LA VENTANA SE MIDE DESDE LA ÚLTIMA ACCIÓN REAL DE UNA PERSONA (Diego, 2026-08-20).
// Son 10 minutos de INACTIVIDAD, no 10 minutos de reloj: mientras alguien esté
// clicando, tecleando o cambiando de paso, el contador se reinicia y no se le vuelve a
// pedir el código. Quien deja de tocar la pantalla 10 minutos, sí. Cita literal:
// «Es muy incómodo para las familias tener que estar pidiendo el código cada 10 minutos
// […] Cada acción del usuario debe reiniciar el contador de 10 minutos».
//
// ⚠️ ESTO NO REABRE SEC-STEPUP (finding #55, 2026-06-11), y la diferencia es EL SUJETO.
// Lo que #55 cerró fue que el PULSO AUTOMÁTICO (`getAdmissionState`, que late solo cada
// pocos segundos) y cada save re-extendieran la marca: una pestaña abierta y SOLA se
// quedaba viva indefinidamente, y una RECARGA dentro de esa ventana entraba SIN código.
// Aquí la ventana la estira ÚNICAMENTE `refrescarVentanaDeInactividad_`, que la persona
// dispara con su actividad — el pulso y los saves siguen SIN tocarla, y se afirma en
// `getAdmissionState_`. Y la recarga queda MÁS cerrada que antes de este cambio: la
// marca va atada a una HUELLA DE PÁGINA VIVA que el navegador acuña en memoria de
// JavaScript y solo ahí (ni `sessionStorage` ni `localStorage`), así que una recarga la
// pierde, no la puede presentar y vuelve a pedir el código. Antes de hoy, una recarga
// dentro de los 10 minutos entraba sin pedir nada.
//
// Las TRES reglas que sostienen esto, y ninguna es opcional:
//   (1) la marca NACE solo en re-verificación real — OTP acertado o gracia del enlace;
//   (2) `refrescarVentanaDeInactividad_` EXTIENDE, JAMÁS CREA: sobre una marca caducada
//       lanza STEPUP_REQUIRED (no se resucita nada sin acreditar el buzón), y conserva
//       intactos el buzón (②24) y la huella de página con los que nació;
//   (3) el pulso es LECTURA: reporta la frescura vigente y su tiempo restante.
// (El resume_token TTL de 7 días sigue siendo el TTL de sesión; este es el TTL corto de
// re-verificación.)
const STEPUP_INACTIVITY_MS = 10 * 60 * 1000; // 10 min DESDE LA ÚLTIMA ACCIÓN REAL
// ⛔ TECHO ABSOLUTO desde que la familia tecleó el código (Diego, 2026-08-20). La ventana de
// arriba se REINICIA con la actividad; ésta NO se reinicia con nada. Sin ella, quien tuviera el
// enlace de una familia mientras hubiera una marca viva podía mantenerla indefinidamente
// —hasta los 7 días del propio enlace— sin más que pedir el refresco cada pocos minutos, porque
// la comprobación de la página viva es COMODÍN cuando el llamante no manda el dato (deliberado:
// sin ese comodín un paquete viejo en caché dejaría fuera a familias reales). Antes de que la
// ventana deslizara, la exposición estaba acotada a 10 min por verificación; el techo la
// devuelve a estar acotada. 2 h porque nadie rellena la solicitud dos horas seguidas.
const STEPUP_TECHO_MS = 2 * 60 * 60 * 1000; // 2 h DESDE LA VERIFICACIÓN, pase lo que pase

// Magic-link grace (UX, no urgente): un magic link recién enviado NO exige OTP si
// se usa dentro de esta ventana. La gracia se vincula a un NONCE single-use de ESE
// envío (cache `mlnonce_<nonce>` = enrollment_group_id), NO al grupo — así un link
// filtrado/reusado/expirado SÍ cae al flujo OTP normal (KAL-7 intacto). El nonce se
// consume (borra) en el primer recovery. Ventana = 10 min exactos (TTL del nonce).
const MAGIC_LINK_GRACE_MS = 10 * 60 * 1000; // 10 min

// AppSheet table names matching the enr* / qb* schema (post DL-E15)
//
// DL-E15 reorganisation:
//   - `enrApplications`         → `enrEnrollments` (1 row per applicant, not per session)
//   - new `enrEnrollmentGroups` (1 row per wizard session — session-level fields live here)
//   - new `enrPrograms` / `enrProgramTypes` (admission programme catalog)
//   - `enrApplicationSources`   → `enrEnrollmentSources`
//   - `sysStates_T`             (universal state catalog; entity_type_code='ENR_ADMISSION_SCHOOL')
//
// Stage-1 notes:
//   - sysStates_T: entity_type_code='ENR_ADMISSION_SCHOOL'. PK=state_id, code field=state_code.
//   - sysStateTransitionLog: polymorphic on entity_type_code+entity_id. DL-S37.
//   - sysConsentsLog: polymorphic on entity_type_code+entity_id. Signer via signer_table+signer_id. DL-S44.
//   - sysPersonRelations: polymorphic via context_entity_type_code+context_entity_id. DL-S45.
//   · staging tables (persons/addresses/emails/phones/relations) FK → enrollment_group_id
//   · per-enrollment tables (documents/interviews/consents/state_log) FK → enrollment_id
const T = {
  ENROLLMENTS:          'enrEnrollments',        // rename of enrApplications
  ENROLLMENT_GROUPS:    'enrEnrollmentGroups',   // new — session header
  PROGRAMS:             'enrPrograms',           // new — admission programme catalog
  PROGRAM_TYPES:        'enrProgramTypes',       // new
  ENROLLMENT_SOURCES:   'enrEnrollmentSources',  // rename of enrApplicationSources
  STATES_T:             'sysStates_T',           // universal state catalog (entity_type_code='ENR_ADMISSION_SCHOOL')
  STATE_TRANSITION_LOG: 'sysStateTransitionLog', // polymorphic state log (DL-S37)
  CONSENTS_LOG:         'sysConsentsLog',         // polymorphic consents log (DL-S44)
  PERSONS:              'enrPersons',
  PERSON_NATIONALITIES: 'enrPersonNationalities',
  PERSON_IDS:           'enrPersonIDs',
  PERSON_LANGUAGES:     'enrPersonLanguages',
  ADDRESSES:            'enrAddresses',
  PERSON_ADDRESSES:     'enrPersonAddresses',
  EMAILS:               'enrEmails',
  // enrPersonEmails deleted 2026-05-17 (no canonical sys* equivalent; join omitted)
  PHONES:               'enrPhones',
  // enrPersonPhones deleted 2026-05-17 (no canonical sys* equivalent; join omitted)
  PERSON_RELATIONS:     'sysPersonRelations',    // polymorphic person relations (DL-S45)
  PREV_SCHOOLS:         'enrPreviousSchools',
  PERSON_MEDICAL:       'enrPersonMedicalConditions',
  PERSON_ALLERGIES:     'enrPersonFoodAllergies',
  PERSON_DIETARY:       'enrPersonDietaryRequirements',
  // NEAE staging (Necesidades Específicas de Apoyo Educativo, RGPD Art. 9).
  // Captured in the Paso 4 "Salud y apoyo" sub-section (family declaration,
  // no signature). Append-only (DL-E16). Promoted to core neaeConditionsLog /
  // neaeSupportLog by the KMS (separate wave). Design: kis-app
  // docs/kms/design/neae-module-2026-07-12.md §5.
  PERSON_NEAE:          'enrPersonNeae',
  PERSON_NEAE_SUPPORT:  'enrPersonNeaeSupport',
  REC_FILES:            'recFiles',                // canonical document storage (DL-R09)
  REC_SCOPES:           'recScopes',               // file ↔ entity polymorphic M:N (DL-R13)
  INTERVIEWS:           'enrInterviews',
  QB_CONTEXTS:          'qbContexts',
  QB_SETS:              'qbQuestionSets',
  QB_SET_ITEMS:         'qbQuestionSetItems',
  QB_QUESTIONS:         'qbQuestions',
  QB_TRANSLATIONS:      'qbQuestionTranslations',
  QB_OPTIONS:           'qbAnswerOptions',
  QB_OPT_TRANS:         'qbAnswerOptionTranslations',
  QB_CONDITIONS:        'qbQuestionConditions',
  QB_RESPONSES:         'qbResponses',
  // Main SMS tables (used during application promotion)
  SMS_ADDRESSES:          'addresses_S',
  SMS_ADDRESS_LOG:        'addressLog',
  SMS_RELATIONAL_RECORDS: 'relationalRecords',
  SMS_PERSON_CATEGORIES:  'personCategoriesLog',
  // Signing session tables (DL-S46, DL-S47 — Ola 4 P37)
  // SIGNING_SESSION_DOCUMENTS borrado CLI 60 (sólo usado por getSigningTokenFromResumeToken_).
  // ADMISSION_DECISION, TENANT_CONFIG, FIN_PAYMENTS, BANK_ACCOUNTS, SUBSCRIPTION_TYPES
  // borrados CLI 60 (sólo usados por los endpoints huérfanos post CLI 59).
  // ②17 (decimocuarto tramo, 2026-08-16): MILESTONES / MILESTONE_TYPES RETIRADOS del
  // catálogo. Los añadió P237 para que `resolveSigningToken_` derivase aquí los cuatro
  // indicadores de paso (facturación / consentimientos / revisión / firmado); hoy los
  // resuelve el KMS y **ningún sitio de este fichero los nombra ya** (medido: 0 usos).
  // Las dos de firma SÍ se quedan: las usa el diagnóstico de editor del gate de firma.
  SIGNING_SESSION_SIGNERS:   'sysSigningSessionSigners',
  SIGNING_SESSIONS:          'sysSigningSessions',
  // Lookup / reference tables
  LOOKUP_RELATION_TYPES:  'relationTypes',
};

// ─── Quién sigue en la solicitud y quién la familia ya quitó ────────────────────
//
// UN SOLO SITIO lo decide. Antes no lo decidía NADIE en el asistente: cada lectura
// de `enrPersons` se traía TODA persona que alguna vez estuvo en el expediente,
// incluidas las que la familia había quitado con `enr.retirarDeLaSolicitud`. Consecuencias
// medidas el 2026-08-09 sobre datos reales (166 personas): 134 retiradas, 83 tutores
// retirados sin teléfono vivo, y **57 de 67 expedientes bloqueados** — la puerta del
// teléfono del envío le exigía un número a gente que ya no está, y tumbaba el envío
// entero aunque los tutores que quedan lo tuvieran todo correcto.
//
// El criterio se COPIA del KMS, que ya lo aplica en todas partes y es el lector
// probado: `!fila.deleted_at && fila.is_active !== false`
// (kis-app kms-server/enr/retirada.gs:365-367, enr/wizard-gateway.gs:1523,:1819).
// La única diferencia es la lectura del booleano: el KMS lo recibe ya normalizado y
// el asistente lo recibe crudo de AppSheet, que devuelve 'FALSE' como TEXTO.
//
// Nota medida: `enrPersons` NO tiene columna `is_active` (38 columnas, sin ella) —
// para personas manda `deleted_at`. La rama de `is_active` está porque otras tablas
// del asistente SÍ se retiran así, mientras no tengan el bloque de borrado lógico
// (retirada.gs:136-140), y el mismo ayudante las sirve a todas.

/**
 * ¿Esta fila sigue viva en el expediente?
 * @param {Object} fila fila cruda de AppSheet.
 * @return {boolean} false si la familia la quitó (o el KMS la desactivó).
 */
function wizardFilaViva_(fila) {
  if (!fila) return false;
  if (String(fila.deleted_at || '').trim()) return false;
  var act = fila.is_active;
  if (act === false) return false;
  var s = String(act === undefined || act === null ? '' : act).trim().toUpperCase();
  if (s === 'FALSE' || s === 'N' || s === 'NO' || s === '0') return false;
  return true;
}

/**
 * Quita de una lista de filas las que la familia ya quitó.
 * TODA lectura de personas / teléfonos / correos / vínculos del asistente pasa por aquí.
 * @param {Array<Object>} filas
 * @return {Array<Object>} solo las vivas (nunca null).
 */
function wizardSoloVivas_(filas) {
  return (filas || []).filter(wizardFilaViva_);
}

/**
 * Returns the authenticated staff email for the current GAS execution context.
 * Used to populate changed_by, reviewed_by, and interviewer_id fields.
 * Returns null when the script runs in an unauthenticated context (e.g. public web app).
 * @returns {string|null}
 */
function getStaffEmail_() {
  try {
    const email = Session.getActiveUser().getEmail();
    return email || null;
  } catch (_) {
    return null;
  }
}

// ─── Log redaction (KAL-11) ───────────────────────────────────────────────────
// Closes the PII-in-logs vector identified in the 2026-05-29 audit. Apps Script
// Logger.log lines are persisted in Stackdriver (Google Cloud Logging) for the
// project owner — anyone with project access to the Cloud project can see them.
// Logging full emails / resume_tokens / UUIDs in clear is a GDPR pitfall and a
// leak of bearer secrets to anyone who later browses the logs.
//
// Use redact_() on any user-controlled or PII-bearing string BEFORE concatenating
// into Logger.log. Emails become `[EMAIL]`, UUIDs become `[UUID]`. For tokens
// where a stable prefix is useful for cross-referencing (e.g. resolveSigningToken_
// debug trace), prefer `token.substring(0,8) + '...'` directly — already in use.

/**
 * Redacts emails and UUIDs from a string so it is safe to write to Logger.log.
 * - Emails  → `[EMAIL]`
 * - UUIDs   → `[UUID]`  (matches 36-char canonical layout, hex + hyphens)
 * Returns the input unchanged for null/undefined.
 *
 * Idempotent: redacting an already-redacted string is a no-op.
 *
 * @param {*} s
 * @returns {string}
 */
function redact_(s) {
  if (s === null || s === undefined) return s;
  var v = String(s);
  v = v.replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[EMAIL]');
  v = v.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '[UUID]');
  return v;
}

/**
 * KAL-NEW-10: sanitiza un mensaje de error antes de enviarlo al cliente anónimo
 * del wizard. Aplica redact_() (emails/UUIDs) y además colapsa nombres de columna
 * + valores rechazados de AppSheet y Drive file IDs que pueden filtrarse en errores
 * de Add/Edit, y recorta a 200 chars.
 *
 * Para diagnóstico interno usa Logger.log con el err.message COMPLETO (Stackdriver
 * es interno) — solo el OUTPUT al cliente se sanitiza. El `code` estructurado
 * (NOT_EDITABLE, RATE_LIMITED, UNAUTHORIZED, BAD_REQUEST...) se conserva aparte.
 */
function sanitizeErrorForClient_(err) {
  if (!err) return 'Internal error';
  var msg = String((err && err.message) || err);
  msg = redact_(msg);  // emails → [EMAIL], UUIDs → [UUID]
  // Colapsa leaks de nombre de columna AppSheet: "Column 'foo_bar' rejected value 'xyz'"
  msg = msg.replace(/Column\s+'[^']*'\s+rejected value\s+'[^']*'/gi, 'Validation error');
  // Colapsa Drive file IDs y tokens largos alfanuméricos (≥40 chars; UUIDs ya van a [UUID]=36)
  msg = msg.replace(/[A-Za-z0-9_-]{40,80}/g, '[ID]');
  if (msg.length > 200) msg = msg.slice(0, 200) + '…';
  return msg;
}

// ─── AppSheet Filter injection — defense in depth (KAL-5) ─────────────────────
// Closes the AppSheet Selector filter-injection vector identified in the
// 2026-05-29 audit. Without escape + validation, a user-controlled string like
//   primary_email = 'victim" || "1"="1'
// breaks out of the quoted literal in
//   '"primary_email" = "' + email + '" && NOT(ISBLANK([submitted_at]))'
// and returns every row in the table.
//
// Defense in depth: every call-site that concatenates user input into a
// Filter string MUST (1) assert the input shape with assertValidUuid_ /
// assertValidEmail_ / a whitelist BEFORE building the filter, AND
// (2) wrap the value with appsheetEscape_() in the concatenation. Either
// layer alone is insufficient — the validation may grow gaps as new shapes
// land, and the escape may be omitted on a new call-site by mistake.

/**
 * Escapes a string value for safe inclusion inside an AppSheet Filter
 * expression. AppSheet expects double-quoted strings; escape internal
 * `"` as `""` (the AppSheet convention). Returns empty string for
 * null/undefined. Always coerces to string before escaping.
 *
 * @param {*} v
 * @returns {string}
 */
function appsheetEscape_(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/"/g, '""');
}

/**
 * Validates a UUID v4 format (36 chars, hex + hyphens in canonical layout).
 * Throws an Error if invalid. Use BEFORE concatenating UUIDs into a Filter.
 *
 * @param {*}      v
 * @param {string} [fieldName] for the error message
 */
function assertValidUuid_(v, fieldName) {
  if (typeof v !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) {
    throw new Error('Invalid UUID for ' + (fieldName || 'field') + ': ' + JSON.stringify(v));
  }
}

/**
 * Validates a file_id for READ-ONLY lookups, tolerating LEGACY semantic ids
 * (KAL/F-17·#10, 2026-06-11). Documentos sembrados con design anterior llevan ids
 * NO-UUID tipo `file-kis-admission-letter-2026-001`; `assertValidUuid_` los rechaza
 * con BAD_REQUEST → el botón "Ver archivo" del wizard quedaba inerte (Hallazgo #10).
 *
 * Whitelist estricta `^[A-Za-z0-9._-]{1,128}$`: sin comillas → no rompe el AppSheet
 * Filter (KAL-5 capa 1); `appsheetEscape_()` en la concatenación es la capa 2. SOLO
 * para getDocument_ (lectura gateada por token + guard de propiedad IDOR). Las
 * escrituras y la emisión de ids nuevos siguen exigiendo UUID v4 (assertValidUuid_).
 *
 * @param {*}      v
 * @param {string} [fieldName]
 */
function assertValidFileIdForRead_(v, fieldName) {
  if (typeof v !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(v)) {
    const err = new Error('Invalid file_id for ' + (fieldName || 'field') + ': ' + JSON.stringify(v));
    err.code = 'BAD_REQUEST';
    throw err;
  }
}

/**
 * Validates an email shape (RFC-light + RFC-5321 max length of 254).
 * Throws an Error if invalid. Use BEFORE concatenating emails into a Filter.
 *
 * @param {*}      v
 * @param {string} [fieldName] for the error message
 */
function assertValidEmail_(v, fieldName) {
  if (typeof v !== 'string' || v.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
    throw new Error('Invalid email for ' + (fieldName || 'field') + ': ' + JSON.stringify(v));
  }
}

/**
 * CLI 8 (DL-E42 + DL-E39 ENMIENDA 3) — defensa en profundidad: el email de cada
 * tutor es su CREDENCIAL DE IDENTIDAD per-guardian (recuperación + firma + decisiones
 * legales a su propio nombre), así que dos tutores del MISMO grupo NO pueden compartir
 * email. Rechaza si dos guardians distintos del payload comparten un email
 * (normalizado lowercase/trim). Un mismo guardian repitiendo su email (personal+trabajo)
 * NO es conflicto. Lanza `err.code='DUPLICATE_GUARDIAN_EMAIL'` → doPost lo mapea a
 * HTTP 200 {ok:false,error:{code,message}} (P72 estructurado, NUNCA 403). KAL-11: el
 * message NO incluye el email (PII); el frontend i18n por code.
 *
 * @param {Array} persons - payload de personas (guardians + applicants)
 * @throws {Error & {code:'DUPLICATE_GUARDIAN_EMAIL'}}
 */
function assertUniqueGuardianEmails_(persons) {
  if (!Array.isArray(persons)) return;
  var seenByEmail = {};  // normalizedEmail → guardian index
  persons.forEach(function(p, gi) {
    if (!p || p.person_type_id !== 'guardian') return;
    (p.emails || []).forEach(function(em) {
      var raw = ((em && (em.value || em.email_address)) || '').toString().trim().toLowerCase();
      if (!raw) return;
      try { assertValidEmail_(raw, 'guardian_email'); } catch (e) { return; } // shape-invalid → lo gatea otra validación
      if (seenByEmail[raw] !== undefined && seenByEmail[raw] !== gi) {
        var err = new Error('Two guardians share the same email; each guardian needs a distinct email (identity credential).');
        err.code = 'DUPLICATE_GUARDIAN_EMAIL';
        throw err;
      }
      seenByEmail[raw] = gi;
    });
  });
}

// ─── LÁPIDA (2026-08-23) — `persistSoleGuardianAttestation_` RETIRADA ───────────────
// Era un viaje al KMS (`enr.persistSoleGuardianAttestation`) en CADA guardado del paso 2
// que NO ESCRIBÍA NADA: el manejador ya solo devolvía `{ok:true, persisted:false}`.
// La declaración de tutor único NO se pierde — viaja al LIBRO DE CONSENTIMIENTOS en el
// ENVÍO (`Step7Review.jsx` la arma con su texto exacto; `CONSENT_TYPE_MAP` la mapea a
// `SOLE_GUARDIAN_ATTESTATION`), que es donde DL-E49 §3 decidió que viviera. Y
// `p.sole_guardian_attestation` SIGUE viajando en el payload del guardado del paso 2 —
// no se toca. Ver CLAUDE.md §"el viaje del paso 2 que no escribía nada".

/**
 * CLI PHONE-E164 — valida formato E.164 canónico (`+<dialcode><national>`).
 * Defensa en profundidad: la fuente de verdad es el input validado/normalizado
 * del wizard (Step 2 + utils/phone.js); esto es la red de seguridad server-side.
 * Lanza Error con `code='INVALID_PHONE'` → doPost lo mapea a HTTP 200
 * {ok:false,error:{code,message}}. KAL-11: el message NO incluye el número (PII);
 * el frontend usa el `code` para el i18n.
 *
 * @param {*}      v
 * @param {string} [fieldName] para el message (sin el valor)
 */
function assertValidPhoneE164_(v, fieldName) {
  if (typeof v !== 'string' || !/^\+[1-9]\d{6,14}$/.test(v)) {
    var e = new Error('Invalid phone (E.164 required) for ' + (fieldName || 'field'));
    e.code = 'INVALID_PHONE';
    throw e;
  }
}

/**
 * Validates a SIGNING_TOKEN format. Unlike assertValidUuid_, accepts BOTH:
 *   - canonical UUID v4 with hyphens (36 chars)
 *   - dashless 32-hex (PackedUUID-style) — the format the KMS actually emits per
 *     signer (`_signing_generateSignerToken_`, e.g. 019c2aa3dc5243ef8633e00dd47644b3).
 *
 * P211 fix: the KMS emits signing_tokens dashless, but requireSigningToken_ /
 * resolveSigningToken_ validated with the STRICT assertValidUuid_ (KAL-5) → every
 * real token was rejected ("token no válido o caducado"). Mirrors the KMS-side
 * fix `sys_resolveRecipientEmailLoose_` (relax FORMAT only). Still hex-only, so the
 * appsheetEscape_ layer-2 on the Filter concatenation (KAL-5) remains the security
 * boundary — UNTOUCHED. Throws on anything that is not one of the two hex shapes.
 *
 * @param {*}      v
 * @param {string} [fieldName] for the error message
 */
function assertValidSigningToken_(v, fieldName) {
  if (typeof v === 'string') {
    var s = v.trim();
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s) ||
        /^[0-9a-f]{32}$/i.test(s)) {
      return;
    }
  }
  throw new Error('Invalid signing_token for ' + (fieldName || 'field') + ': ' + JSON.stringify(v));
}

// ─── IDOR defense (KAL-4) ─────────────────────────────────────────────────────
// Closes the Insecure Direct Object Reference vector identified in the
// 2026-05-29 audit. Mutation handlers (saveStep_, submitEnrollmentSession_,
// saveResponses_, uploadDocument_) used to trust `enrollment_group_id` from
// the payload directly, so anyone who knew or guessed a group_id could mutate
// another family's wizard.
//
// Defense: every mutation handler MUST derive the authorised group_id from
// the caller's resume_token (which is the family's bearer secret, set on the
// enrEnrollmentGroups row at init time). The payload may still echo back
// `enrollment_group_id` for legacy compat, but it must match the one resolved
// from the token — otherwise the request is rejected.

/**
 * Resolves resume_token from payload → enrollment_group_id from BD.
 * Throws if token missing, malformed, or no matching group found.
 * Returns the canonical group_id (NEVER trust the one from payload).
 *
 * Defense pattern KAL-4 (IDOR): caller must derive group_id from token,
 * not from the payload field directly. If payload also includes a
 * enrollment_group_id, MUST match the one resolved from token.
 *
 * @param {Object} payload - request payload (must contain `resume_token`)
 * @returns {string} canonical enrollment_group_id authorised by the token
 */
/**
 * Memo de LECTURA del gate KAL-4 (SPEC-WIZ-WARMUP-V2, 2026-06-12). **Desde
 * `0º.tricies.vicies.quinquies` (2026-08-26) es un DELEGANTE FINO de `requireResumeToken_`,
 * que es donde vive ahora la copia de la puerta.**
 *
 * ⚠️ **Este bloque describía hasta hoy un mecanismo que ya no está aquí** (una segunda
 * lectura de `rtmemo_`, su propio guardia de KAL-4 copiado y un TTL de 300 s) y decía con
 * todas las letras *«NUNCA usar en handlers de mutación… esos validan SIEMPRE en vivo»*.
 * **Las dos cosas dejaron de ser verdad el 2026-08-26**, por decisión de Diego: *«No pasa
 * nada por que un enlace tarde 30 minutos en dejar de valer, es razonable.»* Se reescribe
 * en vez de conservarse al lado — un comentario caducado manda a construir contra el
 * criterio equivocado.
 *
 * **Lo que sigue siendo verdad y por eso el nombre se conserva**: sus llamantes son
 * LECTURAS y no se han tocado. Lo que cambia es que las MUTACIONES aceptan desde hoy el
 * mismo desfase, así que ya no hay dos puertas — hay una, y está en `requireResumeToken_`.
 *
 * @param {Object} payload - request payload (must contain `resume_token`)
 * @returns {string} canonical enrollment_group_id authorised by the token
 * @private
 */
function requireResumeTokenMemo_(payload) {
  _dbgEv_('gate', 'requireResumeToken (memo)');
  // ★ `0º.tricies.vicies.quinquies` (2026-08-26) — DELEGA. La copia de la puerta se
  // consulta AHORA DENTRO de `requireResumeToken_`, así que aquí ya no queda nada que
  // hacer: mantener una segunda lectura de la MISMA entrada, con su propio guardia de
  // KAL-4 copiado y SIN los tres rechazos, era exactamente el patrón de dos lectores del
  // mismo dato que divergen — y ya divergían: este camino devolvía el identificador de una
  // sesión ABANDONADA sin protestar, porque los rechazos vivían solo en el camino vivo.
  //
  // Se conserva el NOMBRE (sus llamantes de lectura no se tocan) y con él la distinción que
  // sigue siendo verdad: quien llama aquí acepta el desfase de la copia; quien llama a
  // `requireResumeToken_` directo lo acepta también desde hoy, por decisión de Diego
  // (§`COPIA_PUERTA_TTL_S_`).
  return requireResumeToken_(payload);
}

/**
 * `0º.tricies.vicies.semel` (2026-08-25) — UN SOLO SITIO acuña los rechazos de «este enlace
 * no vale», con su código de máquina.
 *
 * ⛔ El código NO afloja nada y NO cambia quién pasa: los tres rechazos son exactamente los
 * mismos, con el mismo mensaje y en el mismo orden. Lo único que cambia es que `doPost`
 * puede devolverlos por su rama estructurada (`HTTP 200 + {ok:false, error:{code,message}}`,
 * la forma canónica de esta casa) en vez de caer al `HTTP 500` con el motivo en una cadena
 * suelta — que `gasCall` ni llega a leer, porque corta en `if (!res.ok)`.
 *
 * ⛔ Y NO se le pone código a `KMS_UNREACHABLE` ni se toca: ése YA lo tiene, y es
 * deliberadamente OTRA cosa — «no se pudo preguntar» nunca puede leerse como «tu enlace no
 * vale» (la familia legítima se quedaría fuera por una caída ajena).
 *
 * @param {string} mensaje - el mensaje EXACTO de siempre (lo sanea `sanitizeErrorForClient_`)
 * @param {'ENLACE_NO_VALIDO'|'ENLACE_ABANDONADO'|'ENLACE_CADUCADO'} codigo
 * @returns {Error & {code: string}}
 * @private
 */
function _errorDeEnlace_(mensaje, codigo) {
  const err = new Error(mensaje);
  err.code = codigo;
  return err;
}

/**
 * Cuánto vive un enlace de recuperación: SIETE días desde `created_at`, salvo que la
 * solicitud ya esté enviada (ésas se recuperan siempre, DL-E38).
 *
 * ⛔ **UN SOLO SITIO.** Vivía escrito dentro de `_rechazosDelEnlace_` y ahora lo miran DOS:
 * el juez que RECHAZA un enlace caducado y el que decide si HACE FALTA renovarlo
 * (`_rechazosDelEnlace_`). Vivía escrito dentro de ese juez y se sacó aquí para que el
 * número no acabara copiado en dos sitios que pueden divergir.
 * @private
 */
var RESUME_TOKEN_TTL_MS_ = 7 * 24 * 60 * 60 * 1000;

// ⛔ AQUÍ VIVÍAN `MARGEN_MINIMO_DEL_ENLACE_MS_` Y `_alEnlaceLeQuedaMargen_` (`③18.bis.15`,
// 2026-09-11), Y NO VUELVEN — **«El enlace entra sin esperar»**, 2026-09-14, especificación
// LITERAL de Diego: *«Como ya se está accediendo al backend para lanzar el envío del email,
// aprovechas y refrescas el enlace para que sea nuevo»* · *«El cliente hace click en el enlace
// y, siempre que lo haga entre el envío y los siguientes 10 minutos, entra directamente sin
// necesidad de OTP»*.
//
// QUÉ HACÍAN: si al enlace le quedaban más de 2 de sus 7 días, NO se renovaba — para ahorrar el
// viaje de renovación (18,7 s medidos). Y como la gracia que salta el código de un solo uso
// **solo se acuña sobre un enlace recién rotado** (`_mintMagicLinkNonce_`, ver su cabecera), no
// acuñarla era la otra mitad del ahorro.
//
// POR QUÉ SE RETIRAN: ese ahorro rompía el punto 5 de la especificación **cinco de cada siete
// días**. El enlace vive 7 días y solo entraba en el margen los 2 últimos ⇒ pedir el enlace
// acababa pidiendo código casi siempre. Diego lo sufrió el 2026-09-14: *«Acabo de hacer click en
// el enlace recién refrescado y me ha vuelto a cerrar la verja.»*
//
// ⛔ NO AFLOJA LA SEGURIDAD, LA RESTAURA: la propiedad que `_mintMagicLinkNonce_` declara —el
// permiso va atado a un enlace **recién rotado**— vuelve a cumplirse en todo expediente que se
// pueda rotar. ⚠️ Y el límite honesto, que se dice en vez de esconderse: un expediente **YA
// ENVIADO** no se rota nunca (DL-E38, y el KMS lo rechaza por diseño en
// `enr_wizardTouchSession`), así que ahí la gracia se acuña sobre el token vivo — exactamente
// como se venía haciendo desde siempre hasta el 2026-09-11. Es el comportamiento de antes de
// `③18.bis.15`, no una puerta nueva.
//
// ⛔ El plazo de 7 días (`RESUME_TOKEN_TTL_MS_`, arriba) NO se toca: lo mira el juez que RECHAZA
// un enlace caducado (`_rechazosDelEnlace_`), que es otra cosa y sigue viva.

/**
 * `0º.tricies.vicies.quinquies` (2026-08-26) — **UN SOLO SITIO decide si un enlace vale.**
 *
 * Los TRES rechazos —no reconocido · abandonado · caducado a los 7 días salvo enviada—
 * vivían escritos DENTRO de `requireResumeToken_`, en el camino vivo y solo ahí. Desde
 * que la copia de la puerta puede resolver el enlace sin preguntarle al KMS, hay DOS
 * caminos que tienen que rechazar exactamente lo mismo ⇒ el criterio se saca aquí y lo
 * comparten los dos. **PROHIBIDO escribir un segundo juego de rechazos**: dos copias del
 * mismo criterio divergen (§"Regla — refactors preservan el código probado").
 *
 * ⛔ NO AFLOJA NADA Y NO CAMBIA QUIÉN PASA: mismos mensajes, mismos códigos, mismo orden,
 * mismo TTL de 7 días y misma exención de las enviadas. Es un movimiento de código, no
 * una decisión nueva. Lo único que cambia es que ahora se puede aplicar sobre una ficha
 * que vino de la copia.
 *
 * @param {Object} group fila del expediente (la proyección de `enr.expedienteDelToken`)
 * @returns {Error|null} el rechazo que corresponde, o `null` si el enlace vale
 * @private
 */
function _rechazosDelEnlace_(group) {
  if (!group) {
    return _errorDeEnlace_('Unauthorized: resume_token not recognized', 'ENLACE_NO_VALIDO');
  }
  if (group.abandoned_at) {
    Logger.log(redact_('[requireResumeToken_] reject: abandoned group=' + group.enrollment_group_id));
    return _errorDeEnlace_('Unauthorized: resume_token abandoned', 'ENLACE_ABANDONADO');
  }
  if (!group.submitted_at) {
    const RESUME_TOKEN_TTL_MS = RESUME_TOKEN_TTL_MS_;
    const createdAt = group.created_at ? new Date(group.created_at).getTime() : 0;
    if (createdAt && (Date.now() - createdAt) > RESUME_TOKEN_TTL_MS) {
      Logger.log(redact_('[requireResumeToken_] reject: expired group=' + group.enrollment_group_id));
      return _errorDeEnlace_('Unauthorized: resume_token expired (7 days); the family requests a new link from the start page by entering their email (that also resets the 7-day clock)', 'ENLACE_CADUCADO');
    }
  }
  return null;
}

/**
 * `0º.tricies.vicies.quinquies` (2026-08-26) — el plazo de LA COPIA DE LA PUERTA.
 *
 * ★ **DECISIÓN DE DIEGO, 2026-08-26, literal:** *«No pasa nada por que un enlace tarde 30
 * minutos en dejar de valer, es razonable.»* Antes eran 300 s y la copia solo servía a las
 * LECTURAS; con esa decisión sirve también a las ESCRITURAS y dura 30 min.
 *
 * ⚠️ **LO QUE ESO ACEPTA, ESCRITO PARA QUE NADIE SE SORPRENDA: un enlace ROTADO o REVOCADO
 * por el lado del COLEGIO puede seguir valiendo hasta 30 minutos.** No es un descuido: es
 * lo que Diego autorizó a cambio de que la familia no espere un viaje al KMS (12-31 s
 * medidos) en cada acción que escribe. Lo que el asistente SÍ hace en el acto es olvidar la
 * copia de los cambios que provoca ÉL MISMO — rotar el enlace, abandonar la sesión, enviar
 * la solicitud (`_olvidarCabeceraMemo_`).
 * @private
 */
var COPIA_PUERTA_TTL_S_ = 1800;

/**
 * `2026-09-15-sigo-aqui-llega-tarde` — el plazo de LA MEMORIA DE LA IDENTIDAD DEL ENLACE
 * (`idlinkd_` / `idlinkr_`, ver `_idLinkMemo_`).
 *
 * ★ **ERAN 300 s, Y ESOS 300 s ERAN EL DEFECTO — aritmética, no opinión.** La ventana de
 * inactividad dura **600 s**, el aviso de «¿sigues ahí?» sale a los **480 s**, y esta
 * memoria moría a los **300 s** ⇒ cuando alguien que llevaba un rato parado pulsaba «sigo
 * aquí», el fallo de memoria estaba **GARANTIZADO** y `refrescarVentanaDeInactividad_`
 * pagaba un viaje al KMS de 20-30 s **antes de extender nada**. Eso es el «Comprobando…»
 * que Diego vio no irse (2026-09-15), y si el viaje tardaba más que lo que quedaba en el
 * contador, `assertStepUpFresh_` ya no encontraba la marca viva ⇒ **fuera**.
 *
 * MEDIDO con arnés efímero sobre las funciones REALES (antes de tocar nada): parado
 * 2 y 4 min ⇒ **0 viajes**; parado **5, 6, 8 y 10 min ⇒ 1 viaje**, el umbral en los 300 s
 * clavados. En una sesión larga (el techo de 2 h, pulsando cada 5 min): **25 viajes**.
 *
 * ⛔ **ESTO NO AFLOJA NINGUNA PUERTA, y se puede decir campo por campo.** Lo que guarda es
 * **de qué buzón es este enlace** — un dato DERIVADO, no un permiso:
 *   · el expediente lo sigue derivando el `resume_token` en cada llamada (KAL-4);
 *   · la marca de step-up (②24), su buzón, su huella de página y el techo de 2 h no se tocan;
 *   · `_extenderVentanaStepUp_` sigue EXTENDIENDO y jamás CREANDO;
 *   · la traducción buzón→persona **NO se memoriza aquí** (vive en `_TUTOR_MEMO_`, que muere
 *     con la ejecución) ⇒ quien ATRIBUYE algo a una persona (`wizardTutorAtribuible_`, el
 *     libro de consentimientos, el dueño de un documento) pregunta SIEMPRE en fresco y
 *     sigue llevándose `null` cuando el tutor ya no consta;
 *   · `submitted_by_person_id` lo **re-valida el KMS** contra los tutores declarados;
 *   · la clave lleva el `resume_token` dentro ⇒ rotar el enlace (que hoy pasa en CADA envío)
 *     deja la entrada vieja inalcanzable.
 *
 * ⚠️ **LÍMITE HONESTO, dicho en vez de escondido:** si un tutor **CAMBIA su correo**
 * (`enr_addEmail_` del KMS ACTUALIZA la fila en su sitio, conservando el `email_id`), el
 * código de un solo uso puede irse a la dirección anterior durante hasta **30 min** — antes
 * eran 5. No abre nada (ese buzón ya tenía el enlace, y la puerta misma lo acepta 30 min por
 * la decisión de arriba), se corrige solo, y es el precio de no echar de su solicitud a
 * quien está delante. **Y en el otro sentido es MÁS indulgente que antes**: la marca guarda
 * la huella del buzón con el que NACIÓ, así que un correo editado a mitad de sesión ya no
 * hace fallar la comparación a los 5 minutos.
 *
 * ⛔ **NO SE SUBE MÁS DE AQUÍ.** Se ata por NOMBRE a `COPIA_PUERTA_TTL_S_`: esta memoria no
 * puede vivir más que la validez del propio enlace al que sirve. Si aquél cambia, éste le
 * sigue — un número suelto se quedaría atrás.
 * @private
 */
var IDENTIDAD_MEMO_TTL_S_ = COPIA_PUERTA_TTL_S_;

/**
 * `2026-09-15-sigo-aqui-llega-tarde` (segunda mitad) — el plazo de la memoria
 * `sigid_` de `requireSignerIdentity_`, la MISMA clase de espera que `IDENTIDAD_MEMO_TTL_S_`
 * ya cerró para `idlinkd_`/`idlinkr_`, en otro camino: los CINCO manejadores de firma
 * (`saveBillingInfo_`, `applyPaymentModality_`, `submitGdprConsents_`, `confirmReview_`,
 * `initiateSigningSession_`).
 *
 * ★ **ERAN 300 s, medidos antes: 10-22 s por llamada (2-3 lecturas) en cada fallo de
 * memoria** — un tutor que revisa su matrícula con calma paga ese viaje cada vez que
 * pasan 5 minutos entre dos actos.
 *
 * ⛔ **COMPROBACIÓN PREVIA, hecha ANTES de subir esto (no supuesta):** `sigid_` memoriza
 * `{g: enrollment_group_id, e: buzón}` — el RESULTADO de `requireResumeToken_` (la
 * puerta, KAL-4 + TTL 7 días + abandonada), no un permiso. Los CINCO manejadores que la
 * usan mandan `sctx.identity` —que LLEVA el `resume_token`, no solo el `enrollment_group_id`
 * derivado— en la MISMA llamada a `kmsProxy_` (`saveBillingInfo_`:10019,
 * `applyPaymentModality_`:10126, y los otros tres del bloque de firma) ⇒ **el KMS
 * revalida TODO —token/TTL/abandonada/guardián— en CADA proxy, siempre**: subir el
 * plazo de este memo NO alarga la ventana en que un enlace abandonado o caducado sigue
 * entrando por estos manejadores. Lo único que un acierto de caché salta es la
 * RE-DERIVACIÓN local (la llamada a `requireResumeToken_` + `effectiveRecoveredEmail_`
 * DENTRO de este fichero), nunca la autorización — igual que ya declara el comentario
 * de `requireSignerIdentity_`.
 *
 * ⛔ **NO SE SUBE MÁS DE AQUÍ.** Atado por NOMBRE a `COPIA_PUERTA_TTL_S_`, igual que
 * `IDENTIDAD_MEMO_TTL_S_`: esta memoria no puede vivir más que la validez del propio
 * enlace al que sirve.
 * @private
 */
var SIGID_MEMO_TTL_S_ = COPIA_PUERTA_TTL_S_;

/**
 * ①97 (2026-09-12, Diego) — el plazo del ESPEJO PERMANENTE del hydrate ('wz_hyd_').
 *
 * ★ Antes eran 1800 s (30 min), el mismo TTL que el resto de las cachés 'wz_*' de este
 * fichero. Con el espejo permanente la copia YA NO depende de un plazo para seguir siendo
 * cierta: la mantienen frescas los DOS lados que la invalidan por versión —
 * `_wzCacheInvalidate_` en cada escritura del propio asistente y el aviso del KMS
 * (`enr_avisarleAlAsistente_`, D118 ampliado el 2026-09-12) en cada escritura `enr*` del
 * lado del KMS—, así que un plazo corto solo forzaba recalcular ANTES de que hiciera falta.
 * Se sube a 6 h para que coincida con el repaso de D118 (`enr_warmActiveEnrollmentsSweep`,
 * cada 3 h) y con el techo real de `CacheService` (~6 h por entrada): mientras el repaso
 * siga corriendo, la entrada se refresca sola bastante antes de caducar.
 *
 * ⛔ NO ES "para siempre": sigue siendo un TTL de ScriptCache (best-effort, no durable por
 * diseño de Google) — una entrada puede desalojarse antes por presión de memoria del
 * proyecto. Cuando eso pasa, el camino de hoy (viaje en vivo al KMS) se recorre entero,
 * exactamente como con cualquier fallo de caché.
 * @private
 */
var ESPEJO_HYD_TTL_S_ = 21600;

/**
 * La clave de la copia de la puerta. Vivía escrita a mano en DOS sitios
 * (`requireResumeTokenMemo_` y `requireResumeToken_`) con el mismo cálculo copiado; ahora
 * es una sola. El token es un secreto de portador ⇒ se guarda RESUMIDO, nunca en claro
 * (KAL-11).
 * @private
 */
function _claveCopiaPuerta_(token) {
  return 'rtmemo_' + sha256Hex_(Utilities.newBlob(String(token).trim()).getBytes()).slice(0, 40);
}

/**
 * Lee la copia de la puerta. Devuelve la FICHA guardada, o `null` si no hay copia utilizable.
 *
 * ⛔ **La copia solo puede CONSERVAR un «sí» reciente; jamás CREARLO.** Solo se escribe tras
 * una validación VIVA que resolvió (ver el final de `requireResumeToken_`), así que un token
 * que nunca resolvió no tiene entrada y se sigue rechazando en vivo.
 * ⛔ Una entrada con la forma VIEJA (solo el identificador, sin ficha) se trata como si no
 * hubiera copia — degrada al camino vivo, nunca revienta.
 * @private
 */
function _cabeceraDeLaCopia_(token) {
  try {
    const hit = CacheService.getScriptCache().get(_claveCopiaPuerta_(token));
    if (!hit) return null;
    let parsed = null;
    try { parsed = JSON.parse(hit); } catch (eP) { return null; }
    const fila = parsed && parsed.fila;
    if (!fila || !fila.enrollment_group_id) return null;
    return fila;
  } catch (e) { return null; }
}

/**
 * F-02 (auditoría 2026-12-27) — DE QUIÉN ES CADA ENLACE: los buzones (`email_id`) del tutor que lo
 * tiene. Lo contesta el KMS (`buzones_del_enlace`), que es quien guarda el enlace de cada uno.
 *
 * `[…]` = se sabe · `[]` = el KMS no lo sabe (enlace compartido de antes, o un KMS anterior) ⇒ todo
 * como siempre · `null` = sin preguntar. ⛔ Vive FUERA de la copia de la puerta a propósito: esa
 * copia se traslada al enlace nuevo al rotar, y el enlace viejo puede haber sido del OTRO tutor.
 * ⛔ La lista no sale nunca hacia el navegador.
 */
var _BUZONES_MEMO_ = {};
var BUZONES_DEL_ENLACE_TTL_S_ = 21600;   // un enlace no cambia de dueño; «no se sabe» dura la mitad de una hora
function _claveBuzones_(token) {
  return 'bzenl_' + sha256Hex_(Utilities.newBlob(String(token).trim()).getBytes()).slice(0, 40);
}
function _buzonesDelEnlace_(token) {
  const t = String(token || '').trim();
  if (_BUZONES_MEMO_[t]) return _BUZONES_MEMO_[t];
  try {
    const hit = CacheService.getScriptCache().get(_claveBuzones_(t));
    if (hit) return hit === '-' ? [] : hit.split(',');
  } catch (e) { /* sin memoria se pregunta en vivo */ }
  return null;
}
/** Guarda lo que contestó el KMS. Un `null` suyo (no lo pudo mirar) vale solo para esta petición. */
function _guardarBuzonesDelEnlace_(token, respuesta) {
  const t = String(token || '').trim();
  const lista = Array.isArray(respuesta) ? respuesta.filter(_esUuid_).map(String) : [];
  _BUZONES_MEMO_[t] = lista;
  if (respuesta === null) return;
  try {
    CacheService.getScriptCache().put(_claveBuzones_(t), lista.length ? lista.join(',') : '-',
      lista.length ? BUZONES_DEL_ENLACE_TTL_S_ : COPIA_PUERTA_TTL_S_);
  } catch (e) { /* best-effort */ }
}
/**
 * EL ENLACE DE UN TUTOR SOLO DICE SER ESE TUTOR. Con el dueño sabido, un `n` ajeno se rechaza y una
 * petición sin `n` se completa con el suyo, así que nada de lo que venga detrás —a qué buzón va el
 * código, qué solicitud se enseña, a nombre de quién se escribe— puede hablar del otro.
 * @private
 */
function _exigirQueElEnlaceSeaSuyo_(payload, token) {
  const suyos = _buzonesDelEnlace_(token);
  if (!payload || !suyos || !suyos.length) return;
  if (_esUuid_(payload.n)) {
    if (suyos.indexOf(String(payload.n).trim()) !== -1) return;
    Logger.log('[F-02] el `n` declarado no es del tutor de este enlace (se rechaza)');
    throw _rechazosDelEnlace_(null);
  }
  payload.n = suyos[0];
  delete payload.recovered_email;
}

/**
 * Lo que la puerta hace con la ficha, venga de la copia o del KMS: aplicar los tres
 * rechazos, dejarla en la memoria de EJECUCIÓN (para `assertGroupEditable_` y para
 * `_expedienteDelToken_`) y comprobar el guardia de KAL-4.
 *
 * ⛔ **KAL-4 INTACTA**: el expediente sale de la FICHA que el token resolvió, jamás del
 * cuerpo de la petición; el `enrollment_group_id` del cuerpo solo puede provocar un
 * rechazo, nunca elegir el expediente.
 * @private
 */
function _puertaConLaCabecera_(payload, token, group) {
  const rechazo = _rechazosDelEnlace_(group);
  if (rechazo) throw rechazo;
  const tokenGroupId = group.enrollment_group_id;
  _memoCabeceraEjecucion_[tokenGroupId] = group;
  _memoCabeceraEjecucion_[_memoCabeceraClave_(token, false)] = group;
  const payloadGroupId = payload && (payload.enrollment_group_id || payload.application_id);
  if (payloadGroupId && payloadGroupId !== tokenGroupId) {
    throw new Error('Unauthorized: payload enrollment_group_id does not match resume_token grant');
  }
  _exigirQueElEnlaceSeaSuyo_(payload, token);
  return tokenGroupId;
}

function requireResumeToken_(payload, opciones) {
  _dbgEv_('gate', 'requireResumeToken (live)');
  const token = payload && payload.resume_token;
  assertValidUuid_(token, 'resume_token');

  // ★ `0º.tricies.vicies.quinquies` PIEZA 2 (2026-08-26) — LA COPIA VA PRIMERO, TAMBIÉN AL
  // GUARDAR. Hasta hoy toda acción que ESCRIBE pagaba aquí un viaje al KMS en vivo
  // (`enr.expedienteDelToken`: **12-31 s medidos** en el registro real del asistente
  // desplegado, con el KMS haciendo su trabajo en 2,6 s ⇒ el resto es el SALTO). Con la
  // decisión de Diego —«no pasa nada por que un enlace tarde 30 minutos en dejar de valer»—
  // ese viaje se resuelve de la copia.
  //
  // ⛔ LO QUE NO SE AFLOJA, y hay que poder decirlo campo por campo:
  //   · **KAL-4**: el expediente sale de la ficha que resolvió EL TOKEN, jamás del cuerpo.
  //   · **Los TRES rechazos siguen aplicándose**, sobre la ficha guardada —que lleva
  //     `abandoned_at`, `created_at` y `submitted_at`— y por el MISMO juez que el camino
  //     vivo (`_rechazosDelEnlace_`, un solo sitio).
  //   · **Un token que NUNCA resolvió se sigue rechazando en vivo**: la copia solo se
  //     escribe tras una validación viva que resolvió ⇒ conserva un «sí», nunca lo crea.
  //   · **El código de un solo uso (②27) no se toca**, ni su orden: token → código → trabajo
  //     caro. Esto ocurre ANTES del código, exactamente donde ocurría la lectura viva.
  //
  // ⛔ CON `comprobarSubida` NO SE TOMA EL ATAJO, y no es cautela genérica: esa respuesta
  // (¿el expediente de alumno es de esta familia? ¿este envío ya se guardó?) la contesta el
  // KMS y la copia NO la tiene. Tomarla de aquí dejaría a `uploadDocument_` sin la
  // comprobación de ACCESO, o desharía `0º.quindecies` hallazgo (2) partiéndola en dos
  // viajes otra vez. Subir un documento sigue exactamente igual que ayer.
  // ⛔ CON `copiaCaliente` TAMPOCO se toma el atajo, y por el mismo motivo que con
  // `comprobarSubida`: lo que se pide es una respuesta que la copia de la puerta NO tiene
  // (la hidratación entera de la solicitud). Tomar el atajo dejaría la copia sin rehacer,
  // que es exactamente el hueco que esto viene a cerrar.
  if (!(opciones && (opciones.comprobarSubida || opciones.copiaCaliente))) {
    // F-02: sin saber de quién es el enlace la copia no vale; se pregunta una vez y se recuerda.
    const deLaCopia = _buzonesDelEnlace_(token) ? _cabeceraDeLaCopia_(token) : null;
    if (deLaCopia) {
      _dbgEv_('gate', 'requireResumeToken (copia)');
      return _puertaConLaCabecera_(payload, token, deLaCopia);
    }
  }

  // ②17 (DUODÉCIMO tramo) — la cabecera la sirve el KMS, por el lector ÚNICO
  // `_expedienteDelToken_`. Esta era la lectura directa a `enrEnrollmentGroups` MÁS LLAMADA
  // del asistente: la hacía este proceso, que es PÚBLICO y ANÓNIMO, con la credencial de
  // AppSheet de la aplicación entera (la que alcanza cualquier tabla, porque la URL lleva la
  // tabla como parámetro). Ahora cruzan SIETE campos, no la fila con `magic_link_token`.
  //
  // MODO TOLERANTE, y es lo que permite que LA DECISIÓN NO SE MUEVA: el KMS devuelve la fila
  // aunque el token esté caducado o la sesión abandonada, y los rechazos de abajo —con sus
  // mensajes EXACTOS, el de caducidad incluido (①22)— se siguen aplicando AQUÍ, verbatim.
  // Si la puerta del KMS rechazara antes, no se podría distinguir «caducado» de «no existe»
  // y la familia con la solicitud caducada leería el mensaje equivocado.
  //
  // ★ 0º.bis (2026-08-20) — si el payload YA trae el discriminador de identidad (`n` del
  // enlace, o `recovered_email` del cliente), se pregunta en la MISMA llamada: la puerta es
  // el PRIMER sitio de la petición que ve este payload, y la mayoría de sus llamantes piden
  // la identidad justo después (`_identidadDelEnlace_`, el patrón `assertStepUpFresh_` de
  // ②27). Precedencia n > recovered_email — la misma de `effectiveRecoveredEmail_`; sin
  // discriminador, cero cambio (ni un campo de más en el cuerpo que sale hacia el KMS).
  const nDiscPuerta = payload && payload.n ? String(payload.n).trim() : '';
  const correoDiscPuerta = (!nDiscPuerta && payload && payload.recovered_email)
    ? String(payload.recovered_email).toLowerCase().trim() : '';
  // ★ `0º.quindecies` hallazgo (2) (2026-08-23) — mismo motivo y mismo molde que la línea de
  // arriba, para las DOS comprobaciones previas a subir un documento. **Se declara en el
  // SEGUNDO ARGUMENTO, no se lee del payload**: así solo la pide `uploadDocument_`, que es
  // quien la necesita, y ninguna otra acción puede provocarla metiendo una marca en su
  // cuerpo. Sin `opciones`, cero cambio — ni un campo de más hacia el KMS.
  const subidaPuerta = (opciones && opciones.comprobarSubida) || null;
  const consulta = _expedienteDelToken_(token, {
    tolerarSesionCerrada: true,
    n: nDiscPuerta || null,
    correo: correoDiscPuerta || null,
    comprobarSubida: subidaPuerta,
    // ★ 2026-09-16 — se pide en el SEGUNDO ARGUMENTO, igual que la comprobación de subida:
    // así solo la provoca `_dejarElClicSinLlamadas_` y ninguna otra acción puede dispararla
    // metiendo una marca en su cuerpo. Sin ella, cero cambio hacia el KMS.
    copiaCaliente: (opciones && opciones.copiaCaliente) || null,
    buzones: !_buzonesDelEnlace_(token),
  });
  if (!consulta.ok && !consulta.rechazo) {
    // NO se pudo PREGUNTAR (transporte). Se LANZA —como lanzaba `appsheetRequest_`, que aquí
    // no estaba envuelto en `try`— pero NUNCA como «no autorizado»: decirle a una familia
    // legítima que su enlace no vale porque el KMS está caído es peor que el fallo.
    const errT = new Error('No se pudo comprobar el enlace ahora mismo; inténtalo de nuevo en un momento');
    errT.code = 'KMS_UNREACHABLE';
    throw errT;
  }
  const group = consulta.fila;
  if (!group) {
    // `consulta.rechazo` (el KMS dijo que ese token no vale) o fila ausente ⇒ mismo mensaje
    // que daba el `!rows.length` de la lectura directa.
    //
    // ★ `0º.tricies.vicies.semel` (2026-08-25) — LOS TRES RECHAZOS LLEVAN CÓDIGO, y no es
    // cosmética: sin él, `doPost` cae a su rama sin `err.code` y contesta **HTTP 500** con el
    // motivo en una cadena suelta; y `gasCall` corta en `if (!res.ok)` ANTES de leer el
    // cuerpo, así que al navegador le llega literalmente `Network error: 500`. MEDIDO: los
    // tres «el enlace no vale» eran, en el cliente, INDISTINGUIBLES de un corte de red — que
    // es justo por lo que `ResumePage` mandaba a la portada a decir «puede haber caducado»
    // ante CUALQUIER fallo. El mensaje NO cambia (lo mira `sanitizeErrorForClient_`); lo que
    // se añade es la etiqueta de máquina que el cliente necesita para no mentir.
    throw _rechazosDelEnlace_(null);
  }

  // === CLI 81 (S8 / KAL-NEW-7): TTL + abandoned_at gate ──────────────────────
  // Before this fix, an expired or phished-then-abandoned resume_token was
  // rejected by resumeSession_ (the read gate) but still ACCEPTED by every
  // mutation handler that derives its group via requireResumeToken_
  // (saveStep_, saveResponses_, uploadDocument_, submitEnrollmentSession_).
  // We mirror the exact canonical logic from resumeSession_ (~line 1118) so the
  // write gate and the read gate agree on what "valid token" means. No
  // expires_at column exists — the TTL is derived from created_at (7-day
  // window), and submitted groups are exempt (they must stay accessible so the
  // family can always view / be reopened for what they sent).
  // ★ `0º.tricies.vicies.quinquies` — los tres rechazos los aplica AHORA el juez ÚNICO
  // (`_rechazosDelEnlace_`), el mismo que la copia. Mismos mensajes, mismos códigos, mismo
  // orden, mismo TTL de 7 días y misma exención de las enviadas: es un movimiento de
  // código, no una decisión nueva.
  const rechazoVivo = _rechazosDelEnlace_(group);
  if (rechazoVivo) throw rechazoVivo;

  // ②17 (DUODÉCIMO + 2026-08-19) — la ficha que la puerta acaba de validar queda en la
  // memoria de EJECUCIÓN, indexada por expediente (para `assertGroupEditable_`) y por TOKEN
  // (para `_expedienteDelToken_`), y se comprueba el guardia de KAL-4. Todo eso lo hace
  // ahora `_puertaConLaCabecera_`, que es EL MISMO trozo que recorre la copia — para que no
  // pueda haber dos criterios sobre la misma ficha.
  //
  // ⛔ SE ARCHIVA COMO ESTRICTA, Y ESO HAY QUE PODER DEMOSTRARLO. La fila se pidió en modo
  // tolerante (arriba), pero justo aquí ACABAN de aplicarse los TRES rechazos —token que no
  // resuelve · sesión abandonada · caducada a los 7 días salvo enviada— que son, VERBATIM,
  // los tres que la puerta estricta del KMS aplica sobre esta misma fila
  // (`enr_resolveWizardSession_`, del que este gate es espejo declarado). Habiendo pasado
  // los tres, una consulta estricta habría devuelto exactamente esto. Por eso, y SOLO por
  // eso, puede archivarse bajo la clave estricta.
  //
  // ⛔ Si algún día se AFLOJA cualquiera de los tres rechazos, esta línea deja de ser cierta
  // y hay que quitarla: pasaría a servirle a un llamante estricto una fila que el KMS
  // habría rechazado. La modalidad tolerante ya la archivó `_expedienteDelToken_`.
  const tokenGroupId = _puertaConLaCabecera_(payload, token, group);
  // LA COPIA DE LA PUERTA se escribe SOLO AQUÍ, en el camino VIVO — nunca desde el atajo.
  // Es lo que la hace incapaz de crear un «sí»: sin una validación viva que resolviera, no
  // hay entrada. El plazo lo fija `COPIA_PUERTA_TTL_S_` (30 min, decisión de Diego).
  //
  // ★ `0º.tricies.vicies.quinquies` PARTE (B) — la entrada guarda además `exp`, el instante
  // ABSOLUTO en que este «sí» deja de valer. No es cosmética: `_moverLaCopiaDeLaPuerta_`
  // (abajo) traslada la copia al token NUEVO cuando el enlace ROTA, y sin un vencimiento
  // absoluto cada rotación le regalaría otros 30 min ⇒ encadenando rotaciones se pasaría del
  // techo que Diego autorizó («no pasa nada por que un enlace tarde 30 minutos en dejar de
  // valer»). Con `exp`, el traslado hereda lo que le QUEDABA, nunca un plazo nuevo.
  try {
    CacheService.getScriptCache().put(
      _claveCopiaPuerta_(token),
      JSON.stringify({ gid: tokenGroupId, fila: group, exp: Date.now() + (COPIA_PUERTA_TTL_S_ * 1000) }),
      COPIA_PUERTA_TTL_S_);
  } catch (eM) { /* best-effort */ }
  return tokenGroupId;
}

/**
 * «Dos llamadas menos al entrar» (2026-09-14) — DEJA EL CLIC SIN LLAMADAS AL KMS.
 *
 * MEDIDO en el clic REAL de Diego (2026-09-14 14:31 UTC, `manual_trazaDelArranque`): la
 * entrada por enlace costaba DOS viajes al KMS, ~10 s de **puro salto** cada uno, mientras
 * el KMS trabajaba 1,5 s y 0,45 s:
 *   `enr.expedienteDelToken          pared=11.734ms kms=1.540ms salto=10.194ms`  ← la puerta
 *   `qb-public.resolveSetForConsumer pared=11.109ms kms=  453ms salto=10.656ms`  ← el cuestionario
 * La hidratación ya acertaba de la copia caliente (`hyd=HIT`) ⇒ estas dos eran lo único que
 * quedaba haciéndole esperar.
 *
 * ⛔ **VA DESPUÉS DE MANDAR EL CORREO, y el sitio es la mitad del diseño.** Los dos viajes
 * que esto hace se los come el ENVÍO, no la familia: la portada **no espera la respuesta**
 * de `sendMagicLink` (§"Las CINCO puertas del asistente" — dispara y pinta su pantalla
 * genérica al instante), y el correo ya ha salido cuando esto empieza. ⇒ **ni el correo
 * tarda más ni la portada se queda esperando**; lo que se ahorra es el clic.
 *
 * ⛔ **LA PUERTA NO SE TOCA: se LLAMA.** Aquí no se fabrica ninguna ficha ni se escribe la
 * copia a mano — se invoca `requireResumeToken_`, que es EL MISMO gate vivo de siempre y
 * hace lo que siempre ha hecho: aplicar los TRES rechazos por el juez único
 * (`_rechazosDelEnlace_`), comprobar KAL-4, y escribir la copia con la ficha COMPLETA que
 * el KMS acaba de devolver, con su techo de 30 min (`COPIA_PUERTA_TTL_S_`).
 *   · **CONSERVA un «sí», jamás lo CREA**: si el token no resuelve, o la sesión está
 *     abandonada, o el enlace ha caducado, el gate LANZA y **no se escribe nada** — el clic
 *     volverá a preguntar en vivo, exactamente como hoy.
 *   · **Si la copia ya se MOVIÓ** (`_moverLaCopiaDeLaPuerta_`, el caso de la familia que ya
 *     estaba trabajando), el gate la sirve de ahí y esto **no cuesta ni un viaje**.
 *   · **El techo de 30 min no se alarga**: quien lo estampa es el propio gate, con su
 *     instante absoluto, sobre un token que el KMS acaba de emitir.
 *
 * ⛔ **BEST-EFFORT ABSOLUTO.** Nada de aquí puede tocar lo que ya ocurrió: el correo está
 * mandado y la respuesta pública es la que es. Un fallo se traga, se registra redactado
 * (KAL-11) y el clic se comporta como el de ayer.
 *
 * ⚠️ **DÓNDE VIVE ESTO CUANDO EL ENLACE LO EMITA EL KMS.** Diego decidió el 2026-09-14 que
 * emitir un enlace sea UNA sola operación del KMS y que el asistente pase a ser su cliente
 * fino. Cuando eso se construya, esta llamada se mueve con el resto del envío: es **un solo
 * sitio** y no decide nada — solo dice «deja lista la copia de ESTE token». No hay que
 * rediseñarla, hay que moverla.
 *
 * @param {string} token   el resume_token que acaba de viajar en el correo.
 * @param {?string} lang   el idioma del enlace (el catálogo se guarda por idioma).
 * @private
 */
function _dejarElClicSinLlamadas_(token, lang, datosDelTutor) {
  const nPrevio = _N_DE_LA_PETICION_;
  try {
    if (!token) return;
    // Con el `n` del destinatario el KMS reconoce también el enlace que es solo suyo.
    _N_DE_LA_PETICION_ = (datosDelTutor && datosDelTutor.n) ? String(datosDelTutor.n) : nPrevio;
    // (1) LA PUERTA — el gate vivo deja su copia completa para el clic.
    //
    // ★ 2026-09-16 — Y EN LA MISMA PREGUNTA, LA COPIA CALIENTE ENTERA (Diego: «la copia en
    // caliente de TODOS los datos de la solicitud … se deben cargar en cuanto se pide el
    // primer magic link»). Hasta hoy eso colgaba de un VALE que el navegador tenía que
    // devolver (`warmBundle`, fire-and-forget): si el tutor se iba a su correo y cerraba la
    // pestaña —lo que hace siempre—, la copia entera **no se rehacía nunca**.
    //
    // ⛔ CERO VIAJES DE MÁS: esta llamada a la puerta YA se hacía aquí, y el correo YA salió
    // (los tres llamantes invocan esto DESPUÉS de `sendViaKmsNotify_`) ⇒ el envío no paga ni
    // un milisegundo por esto.
    //
    // ⛔ Sin saber de QUÉ tutor es el enlace no se pide: la copia se guarda por (solicitud ×
    // tutor) y una copia sin destinatario no la lee nadie.
    var correoDelTutor = (datosDelTutor && datosDelTutor.correo)
      ? String(datosDelTutor.correo).toLowerCase().trim() : '';
    var opcionesDeLaPuerta = correoDelTutor
      ? { copiaCaliente: { correo: correoDelTutor } }
      : undefined;
    var groupId = null;
    try {
      groupId = requireResumeToken_({ resume_token: String(token).trim() }, opcionesDeLaPuerta);
    } catch (ePuerta) {
      // Un rechazo aquí es legítimo (enlace que no resuelve / abandonado / caducado) y NO
      // escribe nada: es justo la propiedad que impide que una copia CREE un «sí».
      Logger.log(redact_('[_dejarElClicSinLlamadas_] puerta no preparada — ' +
        ((ePuerta && ePuerta.message) || ePuerta)));
    }
    // (2) EL CUESTIONARIO — mismo camino que el clic (`fetchQuestions_`), así que si ya hay
    // copia no cuesta un viaje, y si no la hay la deja escrita.
    //
    // ★ D181 (2026-09-16) — el catálogo YA NO es tenant-estático: depende del PROGRAMA (ver
    // `CATALOGO_PREGUNTAS_TTL_S_`). El programa se lee de la ficha que la puerta ACABA de dejar
    // en la memoria de EJECUCIÓN — **cero viajes de más**, y jamás del cuerpo de la petición.
    //
    // ⛔ **PARA UNA SOLICITUD NUEVA NO HAY PROGRAMA TODAVÍA** (el expediente nace sin él: la
    // familia lo elige en el paso 1), así que aquí **no se prepara nada** y esa familia paga ese
    // viaje UNA vez, al llegar al paso 5. Para una RENOVACIÓN —y para cualquier solicitud que ya
    // tenga programa— sí se prepara, que es el caso que D181 vino a cubrir.
    //
    // ⛔ Y preparar el catálogo SIN programa sería PEOR que no preparar: dejaría escrita la copia
    // de la clave «sin programa», que **no es la que el clic va a leer** — trabajo pagado que
    // nadie aprovecha.
    var programaDelEnlace = '';
    try {
      var fichaDelGrupo = groupId ? _memoCabeceraEjecucion_[groupId] : null;
      programaDelEnlace = (fichaDelGrupo && fichaDelGrupo.program_id) || '';
    } catch (eProg) { programaDelEnlace = ''; }

    if (!programaDelEnlace) {
      Logger.log('[_dejarElClicSinLlamadas_] sin programa declarado todavía — el cuestionario ' +
        'NO se prepara (se resolverá en el paso 5).');
    } else {
      try {
        fetchQuestions_({
          context_code: 'ENROLLMENT',
          language: lang || 'es',
          program_id: programaDelEnlace,
        });
      } catch (eCat) {
        Logger.log(redact_('[_dejarElClicSinLlamadas_] cuestionario no preparado — ' +
          ((eCat && eCat.message) || eCat)));
      }
    }
  } catch (e) {
    Logger.log(redact_('[_dejarElClicSinLlamadas_] non-fatal — ' + ((e && e.message) || e)));
  } finally {
    _N_DE_LA_PETICION_ = nPrevio;
  }
}

/**
 * Canonical bearer-token gate for the SIGNING flow (`/sign` SigningWizardPage).
 * Parallel a `requireResumeToken_` (gate del wizard `/apply`).
 *
 * El wizard tiene DOS bearer secrets canónicos, ambos UUID v4 emitidos
 * server-side (no enumerables):
 *   - `resume_token`  → mutaciones de `/apply` (saveStep_, saveResponses_,
 *                       uploadDocument_, submitEnrollmentSession_). Resuelve el
 *                       enrollment_group_id desde enrEnrollmentGroups.
 *   - `signing_token` → mutaciones de `/sign` (saveBillingInfo_, submitGdprConsents_,
 *                       confirmReview_, initiateSigningSession_). Resuelve
 *                       signer + session + grupo vía `resolveSigningToken_`.
 *
 * KAL-4 IDOR: el signing_token se valida server-side (`resolveSigningToken_`
 * comprueba existencia en sysSigningSessionSigners + estado no terminal +
 * UUID estricto + appsheetEscape_). Defensa equivalente al resume_token —
 * ambos son UUID no enumerables. El `enrollment_group_id` autorizado se deriva
 * del token, NUNCA del payload.
 *
 * @param {Object} payload  debe contener `{ signing_token }`.
 * @returns {{ signing_token, signer_id, session_id, enrollment_group_id, guardian_person_id }}
 * @throws {Error} `BAD_REQUEST` si el signing_token no es UUID válido;
 *                 `UNAUTHORIZED` si no existe / expirado / revocado.
 */
function requireSigningToken_(payload) {
  const token = payload && payload.signing_token;
  assertValidSigningToken_(token, 'signing_token'); // P211: acepta UUID v4 o dashless 32-hex (formato KMS); throw BAD_REQUEST si malformado

  const resolved = resolveSigningToken_({ signing_token: token });
  if (!resolved || !resolved.valid) {
    const reason = (resolved && resolved.reason) || 'INVALID';
    const err = new Error('Unauthorized: signing_token ' + reason);
    err.code = 'UNAUTHORIZED';
    throw err;
  }
  return {
    signing_token:       String(token).trim(),
    signer_id:           resolved.signer_id           || null,
    session_id:          resolved.session_id          || null,
    enrollment_group_id: resolved.enrollment_group_id || null,
    guardian_person_id:  resolved.guardian_person_id  || null,
  };
}

/**
 * DL-A.3 — Gate UNIFICADO de identidad de firma (★ CANÓNICA DEFINITIVA, colapso del
 * `signing_token`). El wizard es UN flujo de 11 pasos con UN solo token email-bound:
 * el firmante se resuelve server-side de (resume_token → grupo, KAL-4) + (email tecleado
 * → guardian, a1). El `signing_token` deja de ser un bearer del cliente.
 *
 * Acepta DOS formas (orden de preferencia canónica):
 *   (a) { resume_token, recovered_email } → grupo (KAL-4) + guardian (a1). NO se resuelve
 *       el signing_token localmente: se REENVÍA la identidad al KMS, que lo colapsa
 *       server-side (enr_resolveSignerContext_). DL-E41: el wizard no computa firma.
 *   (b) { signing_token } → back-compat (bearer legacy, aún soportado en la transición).
 *
 * Devuelve `{ enrollment_group_id, guardian_person_id?, signing_token?, identity }`.
 * `identity` es el sub-objeto a reenviar al KMS (resume_token+recovered_email | signing_token).
 *
 * @param {Object} payload
 * @returns {{enrollment_group_id:string, guardian_person_id:(string|null),
 *            signing_token:(string|null), identity:Object}}
 * @throws code='UNAUTHORIZED' | 'BAD_REQUEST'
 */
function requireSignerContext_(payload) {
  payload = payload || {};

  // (a) Path canónico — colapso del bearer (resume_token + email).
  // IDENTITY-FROM-LINK (2026-06-11): basta el resume_token + el `n` (email_id) del enlace.
  // El recovered_email se deriva SERVER-SIDE del propio enlace (`n` = email_id → email del
  // guardian, validado contra el grupo del token) cuando el cliente no lo aporta
  // (F5/incógnito/pestaña nueva) → la firma resuelve identidad sin depender del cliente.
  if (payload.resume_token && !payload.signing_token) {
    const groupId = requireResumeToken_(payload);   // KAL-4 + TTL 7d + abandoned gate
    // IDENTITY-FROM-LINK: prioridad `n` (email_id del enlace) > recovered_email (compat).
    // ②17 (noveno tramo): la resolución la hace el KMS; aquí solo se decide la precedencia.
    const effEmail = effectiveRecoveredEmail_(payload.resume_token, payload.recovered_email, payload.n);
    if (!effEmail) {
      // Sin `n` del enlace NI recovered_email del cliente → no se puede identificar al
      // guardian. Caer a (b) si hay signing_token; si no, error explícito.
      const err = new Error('Unauthorized: no se pudo identificar al firmante (falta `n` del enlace o recovered_email)');
      err.code = 'UNAUTHORIZED';
      throw err;
    }
    const guardianId = resolveGuardianForRecovery_(payload.resume_token, effEmail);
    if (!guardianId) {
      const err = new Error('Unauthorized: recovered_email no resuelve a un guardian del grupo');
      err.code = 'UNAUTHORIZED';
      throw err;
    }
    return {
      enrollment_group_id: groupId,
      guardian_person_id:  guardianId,
      signing_token:       null,
      identity: {
        resume_token:    String(payload.resume_token).trim(),
        recovered_email: effEmail,
      },
    };
  }

  // (b) Back-compat — bearer signing_token.
  const sctx = requireSigningToken_(payload);
  return {
    enrollment_group_id: sctx.enrollment_group_id,
    guardian_person_id:  sctx.guardian_person_id,
    signing_token:       sctx.signing_token,
    identity: { signing_token: sctx.signing_token },
  };
}

/**
 * PERF-WIZ (2026-06-11) — identidad de firmante LIGERA para los proxies de actos
 * ENCOLADOS y lecturas de firma. Misma autenticación de sesión que
 * requireSignerContext_ (requireResumeToken_ KAL-4 + TTL + abandoned, y el email
 * efectivo del enlace via effectiveRecoveredEmail_), pero SIN la validación local
 * del guardian (resolveGuardianForRecovery_, varias lecturas AppSheet): esa
 * validación la hace SIEMPRE el resolver ÚNICO del KMS (enr_resolveSignerContext_)
 * en el MISMO request síncrono del enqueue — si la identidad no resuelve, el KMS
 * lanza UNAUTHORIZED y este proxy lo propaga igual que antes. Dos resolvers
 * duplicados divergentes era el anti-patrón P245; el wizard pre-validando al
 * guardian costaba 20-40s por acto SIN añadir seguridad (KAL-4 vive server-side
 * en quien ESCRIBE). El acto real de firma del Step 11 NO usa este helper.
 *
 * @param {Object} payload — { resume_token, n?, recovered_email? } o { signing_token }
 * @returns {{enrollment_group_id:string, identity:Object}}
 */
function requireSignerIdentity_(payload) {
  payload = payload || {};
  if (payload.resume_token && !payload.signing_token) {
    // PERF-KMS2 (2026-06-11): memo ScriptCache de la derivación {groupId, effEmail}
    // (medida: 10-22s por llamada — 2-3 lecturas AppSheet a 4-7s/lectura). Reglas:
    //   - SOLO para los consumidores de este gate: lecturas (getSavedBillingSplits,
    //     initiateSigningSession create_only) y acks encolados (billing/gdpr/review).
    //     El ACTO real de firma (Step 11) va por requireSignerContext_ — NO toca esto;
    //     todo check de single-use vive server-side en el KMS (P222 intacta).
    //   - Clave = sha256(resume_token|n|recovered_email) → la rotación del token
    //     (sendMagicLink_) cambia la clave; la entrada vieja queda inalcanzable y expira.
    //   - `2026-09-15-sigo-aqui-llega-tarde`: TTL `SIGID_MEMO_TTL_S_` (=`COPIA_PUERTA_TTL_S_`,
    //     ver su JSDoc), no 300s — el KMS re-valida TODO (token/TTL/abandoned/guardian) en
    //     cada proxy, porque lo que viaja es `sctx.identity` con el `resume_token` dentro,
    //     no solo el `enrollment_group_id` derivado: el memo solo ahorra la re-derivación
    //     wizard-side, no autoriza nada por sí solo.
    var memoKey = null;
    try {
      var memoRaw = [String(payload.resume_token).trim(), payload.n || '', payload.recovered_email || ''].join('|');
      var memoDig = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, memoRaw, Utilities.Charset.UTF_8);
      memoKey = 'sigid_' + memoDig.map(function(b) {
        var v = (b + 256) % 256; return (v < 16 ? '0' : '') + v.toString(16);
      }).join('');
      var memoHit = CacheService.getScriptCache().get(memoKey);
      if (memoHit) {
        var memoVal = JSON.parse(memoHit);
        if (memoVal && memoVal.g && memoVal.e) {
          return {
            enrollment_group_id: memoVal.g,
            identity: {
              resume_token:    String(payload.resume_token).trim(),
              recovered_email: memoVal.e,
            },
          };
        }
      }
    } catch (eMemo) { /* el memo nunca rompe el camino live */ }

    const groupId = requireResumeToken_(payload);   // KAL-4 + TTL 7d + abandoned gate
    const effEmail = effectiveRecoveredEmail_(payload.resume_token, payload.recovered_email, payload.n);
    if (!effEmail) {
      const err = new Error('Unauthorized: no se pudo identificar al firmante (falta `n` del enlace o recovered_email)');
      err.code = 'UNAUTHORIZED';
      throw err;
    }
    try {
      if (memoKey) {
        CacheService.getScriptCache().put(memoKey, JSON.stringify({ g: groupId, e: effEmail }), SIGID_MEMO_TTL_S_);
      }
    } catch (ePut) { /* best-effort */ }
    return {
      enrollment_group_id: groupId,
      identity: {
        resume_token:    String(payload.resume_token).trim(),
        recovered_email: effEmail,
      },
    };
  }
  const sctx = requireSigningToken_(payload);
  return {
    enrollment_group_id: sctx.enrollment_group_id,
    identity: { signing_token: sctx.signing_token },
  };
}

// ─── CLI 26 (2026-06-01) — State-gate for mutation endpoints ─────────────────
//
// Defense-in-depth against frontend bugs that let a family edit a submitted
// application. The wizard already hides Edit/Save UI when isSubmitted=true
// (see frontend WizardPage), but a malicious client could still POST to
// saveStep / saveResponses / uploadDocument with a valid resume_token after
// the group's submitted_at is set. This helper closes that hole.
//
// Editability model — conceptually a tiny state-machine gate, not a milestone:
//
//   submitted_at IS NULL                  → DRAFT             → editable
//   submitted_at IS NOT NULL, enrollments → RQ/IN/etc          → NOT editable
//                                           (KMS owns transitions
//                                            from here onwards)
//
// The "reopen" branch is server-side already: `hydrateSession_` (el camino VIVO)
// anula `submitted_at` en la respuesta cuando la fase del expediente es editable
// — busca REOPEN-FIX en este mismo fichero. So checking submitted_at alone is
// sufficient: when the KMS reopens an application, the next hydrate sees
// submitted_at as null and the wizard becomes editable again.
// (②17, 2026-08-15: esto lo hacía ADEMÁS `resumeSession_`, retirado — era un
//  segundo lector de la hidratación y el frontal no lo llamaba.)
//
// Editable state codes (canonical, hardcoded today; TODO mover a catálogo
// dinámico vía sysStateTransitions_T flags `is_editable_by_family`):
//   ['DRAFT', 'NEEDS_MORE_INFO']
//
// Rejection style — P72 silent reject pattern: throws an Error with
// `.code='NOT_EDITABLE'`, which doPost catches and turns into
// `{ ok: false, error: { code, message } }` over HTTP 200. Never HTTP 403.
//
// @param {string} enrollmentGroupId - already authorised via requireResumeToken_
// @throws {Error & {code: 'NOT_EDITABLE'}} when the group is locked
function assertGroupEditable_(enrollmentGroupId) {
  assertValidUuid_(enrollmentGroupId, 'enrollment_group_id');
  // ②17 (DUODÉCIMO tramo) — CERO lecturas: esta era la SEGUNDA lectura de la MISMA fila en
  // la MISMA petición. Sus CINCO llamantes van inmediatamente precedidos de
  // `requireResumeToken_` (medido contra `origin/main`), que ya la trae de la puerta y la
  // deja en la memoria de EJECUCIÓN.
  //
  // ⛔ Si no está, se FALLA CERRADO con el MISMO error de siempre. NUNCA se vuelve a leer
  // por el identificador: derivar el expediente de un id es lo que KAL-4 prohíbe, y aquí el
  // id llega como argumento — un lector por id sería una puerta trasera a esa regla.
  const group = _memoCabeceraEjecucion_[enrollmentGroupId];
  if (!group) {
    // Should be impossible — requireResumeToken_ already resolved a group.
    const err = new Error('Enrollment group not found');
    err.code = 'NOT_FOUND';
    throw err;
  }
  if (group.abandoned_at) {
    const err = new Error('Application has been abandoned and cannot be edited');
    err.code = 'NOT_EDITABLE';
    Logger.log(redact_('[assertGroupEditable_] reject group=' + enrollmentGroupId + ' reason=abandoned'));
    throw err;
  }
  if (group.submitted_at) {
    const err = new Error('Application has already been submitted and is locked for review; contact admissions to request changes');
    err.code = 'NOT_EDITABLE';
    Logger.log(redact_('[assertGroupEditable_] reject group=' + enrollmentGroupId + ' reason=submitted_at=' + group.submitted_at));
    throw err;
  }
  // Editable.
}

// ─── DL-E39 PII-primero — step-up re-auth helpers (Fase A) ──────────────────
//
// El step-up re-verifica acceso-al-inbox antes de revelar/mutar PII sensible.
// El resume_token (7 días, reutilizable) autoriza la SESIÓN; el step-up añade
// una prueba fresca de que quien opera AHORA controla el buzón. Reutilizamos
// el dispatcher sendVerificationCode_/verifyEmail_ (endurecido KAL-NEW-2:
// CSPRNG, rate-limit 5/h, TTL 10 min, lockout 5 intentos) — NO hay token nuevo.
//
// KAL-4 IDOR: el enrollment_group_id (y el signer en /sign) SIEMPRE se derivan
// del bearer token server-side, NUNCA del payload.

/**
 * Deriva el contexto autorizado (grupo + firmante si aplica) del bearer token
 * presente en el payload. Si hay signing_token (flujo /sign) → contexto de
 * firma (incluye guardian_person_id); si no → resume_token (flujo /apply).
 * KAL-4: el group SIEMPRE sale del token.
 *
 * @param {Object} p - payload con signing_token o resume_token
 * @returns {{ enrollment_group_id, ... }} contexto autorizado.
 *   - /sign: el objeto completo de requireSigningToken_
 *   - /apply: { enrollment_group_id } normalizado desde requireResumeToken_
 *     (que devuelve el group_id como string)
 * @private
 */
function _resolveStepUpGroup_(p) {
  // ★ ORDEN CORREGIDO 2026-08-06 — antes el `signing_token` GANABA al `resume_token`.
  //
  // El step-up prueba UNA cosa: que tienes acceso al buzón del expediente. Para eso le
  // basta el GRUPO, y el `resume_token` lo da. Preguntar primero por el token de firma le
  // metía una dependencia dura de una sesión de firma VIVA y no terminal a algo que no
  // firma nada: si esa sesión no existía, el KMS respondía
  //   SIGNING_TOKEN_INVALID · "signing identity rejected: SESSION_NOT_FOUND"
  // y la familia que volvía tras el bloqueo de pantalla se quedaba fuera al pedir el OTP.
  //
  // La pista que lo delató (Diego, probándolo): al RECARGAR la página del OTP sí entraba.
  // La recarga rehace el estado sin arrastrar el token de firma, así que la misma llamada
  // caía a la rama del `resume_token` y resolvía sin problema. Esa asimetría era el bug.
  //
  // KAL-4 INTACTA: los dos tokens se verifican server-side y los dos derivan el grupo
  // server-side, NUNCA del payload. Solo cambia CUÁL se pregunta primero. El token de
  // firma sigue siendo la vía cuando de verdad se está en el tramo de firma y no hay
  // `resume_token` a mano.
  if (p && p.resume_token) {
    return { enrollment_group_id: requireResumeToken_(p) };
  }
  if (p && p.signing_token) {
    return requireSigningToken_(p); // { enrollment_group_id, guardian_person_id, ... }
  }
  // Sin ninguno de los dos: requireResumeToken_ lanza el UNAUTHORIZED que corresponde.
  return { enrollment_group_id: requireResumeToken_(p) };
}

/**
 * Marca el grupo como "step-up fresco" durante STEPUP_INACTIVITY_MS — VENTANA DURA.
 *
 * ★ ESTA MARCA NACE SOLO EN RE-VERIFICACIÓN REAL DEL BUZÓN. Dos eventos, y ninguno más:
 *   (1) verifyEmail_ con stepup:true (OTP fresco verificado), y
 *   (2) consumo single-use de la gracia de magic-link (mlgrace_<resume_token>,
 *       que prueba un envío reciente al inbox del expediente).
 *
 * ⛔ NUNCA se llama desde una LECTURA (hydrate, pulso getAdmissionState) ni desde un
 * save. Eso es exactamente el bug que SEC-STEPUP (#55) cerró: el pulso late SOLO, así
 * que dejarle re-escribir la marca hacía que una pestaña abierta y sin nadie delante se
 * quedara viva indefinidamente. Para ESTIRAR la ventana por actividad REAL de una
 * persona está `_extenderVentanaStepUp_`, que EXTIENDE y jamás CREA — ver allí.
 *
 * Guarda el timestamp de EXPIRACIÓN (Date.now()+ventana) en el ScriptCache; el
 * gate compara contra Date.now(). El TTL del cache se alinea a la misma ventana.
 *
 * ②24 (2026-08-10) — LA MARCA ES DEL TUTOR QUE SE VERIFICÓ, NO DEL EXPEDIENTE. Hasta
 * hoy la clave era `stepup_ok_<expediente>` a secas: un código pedido y acertado por UN
 * tutor abría la puerta para CUALQUIER identidad del mismo expediente — y los actos de
 * firma (consentimientos, confirmación de lectura, inicio de firma) SÍ llevan identidad,
 * así que la marca de uno servía para actuar como el otro. Ahora el valor guardado lleva,
 * además del instante de caducidad, A QUIÉN se le mandó el código; ver `_isStepUpFresh_`
 * para la regla exacta de comparación.
 *
 * 2026-08-20 — LA MARCA VA ATADA TAMBIÉN A LA PÁGINA VIVA QUE SE VERIFICÓ. Un tercer
 * dato al lado de los dos anteriores (caducidad y buzón): la huella que el navegador
 * acuña en memoria de JavaScript al cargar y que NO sobrevive a una recarga. Es lo que
 * hace que un F5 vuelva a pedir el código aunque la marca siga viva; ver
 * `_isStepUpFresh_` para la regla de comparación y su límite declarado.
 *
 * @param {string} enrollmentGroupId - ya derivado del token (KAL-4)
 * @param {string} [reason]          - etiqueta del evento (OTP|GRACE) para el log
 * @param {string|null} [personaEmail] - buzón del tutor que operó (`_identidadDelEnlace_`),
 *                                     o null si no se pudo identificar.
 * @param {string} [huellaPagina]    - huella de la página viva (`_huellaDePagina_`), o ''.
 * @private
 */
/**
 * ★ D213 (2026-09-23) — **LA MARCA DEL CÓDIGO ES DE UN TUTOR, NO DEL EXPEDIENTE.**
 *
 * Hasta hoy la clave era `stepup_ok_<expediente>`: **UNA ranura para los dos tutores**. El
 * VALOR ya llevaba el buzón desde ②24 —así que la marca de uno no SERVÍA para el otro—,
 * pero la ranura era la misma, así que **en cuanto el tutor B tecleaba su código, la marca
 * de A se pisaba y a A lo echaban de su propia solicitud**. Es el mismo daño que D213 cierra
 * en el enlace, en la ventana de los 10 minutos.
 *
 * El discriminador es el `?n=` del enlace —el `email_id` del buzón de ese tutor—, que viaja
 * en el cuerpo de la petición y **no cuesta ni una lectura ni un viaje al KMS**: resolver
 * aquí el buzón habría devuelto el defecto de `2026-09-15-sigo-aqui-llega-tarde`, que es
 * pagar 20-30 s justo cuando alguien dice «sigo aquí» con el contador en dos minutos.
 *
 * ⛔ **NO CONCEDE NADA NUEVO, y se puede decir campo por campo:** la comparación del VALOR
 * —buzón (②24), huella de página, caducidad y techo— no se toca ni un byte. Esto solo decide
 * **en qué ranura se mira**. Un `n` distinto lleva a una ranura distinta, donde no hay marca
 * ⇒ se pide el código: falla CERRADO.
 * ⛔ **Y sin `?n=` es la clave de siempre**, así que ningún camino que hoy funcione deja de
 * funcionar — incluidos los enlaces en circulación que no lo llevan.
 *
 * @param {Object} p cuerpo de la petición
 * @returns {string} el discriminador ya normalizado, o '' si no consta.
 * @private
 */
function _discriminadorDeMarca_(p) {
  var n = (p && p.n) ? String(p.n).trim().toLowerCase() : '';
  return /^[a-f0-9-]{8,64}$/.test(n) ? n : '';
}

/**
 * La clave de la marca de step-up. UN SOLO SITIO la construye —emisión, lectura y
 * extensión—: si divergieran, la marca que se acuña no se podría leer nunca.
 * @private
 */
function _claveMarcaStepUp_(enrollmentGroupId, disc) {
  return 'stepup_ok_' + enrollmentGroupId + (disc ? '|' + disc : '');
}

/**
 * Devuelve la clave DONDE ESTÁ la marca de este tutor: la suya si la tiene, y si no la de
 * siempre (la del expediente).
 *
 * ⛔ El orden es lo que hace que esto no rompa nada: quien ya tenía marca bajo la clave
 * vieja la sigue encontrando, y quien tiene la suya no la puede perder porque el otro
 * teclee su código.
 * @private
 */
function _claveConLaMarca_(cache, enrollmentGroupId, disc) {
  var propia = _claveMarcaStepUp_(enrollmentGroupId, disc);
  if (!disc) return { clave: propia, val: cache.get(propia) };
  var val = cache.get(propia);
  if (val) return { clave: propia, val: val };
  var vieja = _claveMarcaStepUp_(enrollmentGroupId, '');
  return { clave: vieja, val: cache.get(vieja) };
}

function _markStepUpFresh_(enrollmentGroupId, reason, personaEmail, huellaPagina, disc) {
  var persona = _stepUpPersonaKey_(personaEmail);
  var huella  = _huellaPaginaLimpia_(huellaPagina);
  // ★ 2026-08-20 — la marca nace con su TECHO ABSOLUTO al lado (cuarto campo). El techo se
  // fija AQUÍ, en la verificación, y `_extenderVentanaStepUp_` lo conserva verbatim y jamás lo
  // mueve: es lo único que la actividad NO puede reiniciar.
  var ahora = Date.now();
  var techo = ahora + STEPUP_TECHO_MS;
  var exp = Math.min(ahora + STEPUP_INACTIVITY_MS, techo);
  var ttl = Math.ceil((exp - ahora) / 1000);
  var valor = String(exp) + '|' + persona + '|' + huella + '|' + String(techo);
  var cacheMarca = CacheService.getScriptCache();
  // ★ D213 — la marca nace en LA RANURA DE ESTE TUTOR (ver `_claveMarcaStepUp_`), que es lo
  // que impide que el otro se la pise al teclear el suyo.
  cacheMarca.put(_claveMarcaStepUp_(enrollmentGroupId, disc), valor, ttl);
  // ⛔ Y TAMBIÉN EN LA DE SIEMPRE, y no es duplicar por duplicar: hay caminos del cliente que
  // no mandan `?n=`, y sin esto quien acredita su buzón con `n` y luego guarda sin él se
  // quedaría sin marca ⇒ código otra vez. Esa ranura es la de ayer y se comporta como ayer:
  // la escribe el último que teclea, y el VALOR sigue diciendo de quién es, así que no
  // concede nada a nadie. La ranura propia es la que ya no se puede perder.
  if (disc) cacheMarca.put(_claveMarcaStepUp_(enrollmentGroupId, ''), valor, ttl);
  Logger.log(redact_('[DBG stepup] mint reason=' + (reason || '?') + ' group=' + enrollmentGroupId +
                     ' persona=' + (persona || '(sin identificar)') +
                     ' pagina=' + (huella || '(sin huella)') +
                     ' techo_s=' + Math.ceil(STEPUP_TECHO_MS / 1000) +
                     ' ttl_s=' + ttl));
}

/**
 * 2026-08-20 · HUELLA DE LA PÁGINA VIVA — la que el navegador acuña en memoria de
 * JavaScript y SOLO ahí (nunca `sessionStorage` ni `localStorage`, que sobreviven a la
 * recarga y anularían todo esto). Llega en `pv` de cualquier petición del asistente.
 *
 * NO es un secreto ni autoriza nada por sí sola: el expediente sigue saliendo del
 * `resume_token` (KAL-4). Es un DISCRIMINADOR de «la misma carga de página», igual que
 * el buzón de ②24 es el discriminador de «el mismo tutor».
 *
 * Se acepta solo la FORMA (hexadecimal/guiones, 8-64) porque el valor lo elige el
 * navegador; lo que no case se trata como «no consta» (cadena vacía), nunca como error:
 * un formato raro no puede dejar a una familia fuera de su propia solicitud.
 *
 * @param {string|null} v
 * @returns {string} huella normalizada, o '' si no consta / no tiene forma.
 * @private
 */
function _huellaPaginaLimpia_(v) {
  if (!v) return '';
  var t = String(v).trim().toLowerCase();
  return /^[a-f0-9-]{8,64}$/.test(t) ? t : '';
}

/**
 * La huella de página que trae ESTA petición. Un solo sitio la lee del cuerpo, para que
 * emisión y comprobación no puedan divergir (mismo motivo que `_stepUpCodeKey_`).
 * @param {Object} p cuerpo de la petición
 * @returns {string}
 * @private
 */
function _huellaDePagina_(p) {
  return _huellaPaginaLimpia_(p && p.pv);
}

/**
 * 2026-08-20 · EXTIENDE la ventana de inactividad — y JAMÁS la CREA.
 *
 * Lee la marca vigente y le sube SOLO la caducidad, conservando **intactos** el buzón
 * (②24) y la huella de página con los que nació. Es deliberado y es la mitad del
 * asunto: si re-acuñara con los datos del llamante, quien llegara sin huella (o con
 * otra) borraría el atado y una recarga podría estirarse a sí misma para siempre.
 *
 * Si NO hay marca —o ya caducó— devuelve false y no escribe nada: la ventana caducada
 * no se resucita sin volver a acreditar el buzón. Quien llama ya ha pasado
 * `assertStepUpFresh_`, así que este false solo puede darse por una carrera con la
 * caducidad; devolverlo (en vez de crear) es fallar cerrado.
 *
 * @param {string} enrollmentGroupId - ya derivado del token (KAL-4)
 * @returns {number} segundos que quedan tras extender, o 0 si no se extendió nada.
 * @private
 */
function _extenderVentanaStepUp_(enrollmentGroupId, disc) {
  var cache = CacheService.getScriptCache();
  // ★ D213 — se extiende LA MISMA ranura que se leyó: la de este tutor si la tiene, y si no
  // la de siempre. Escribir en otra dejaría la marca viva sin estirar y al tutor fuera.
  var donde = _claveConLaMarca_(cache, enrollmentGroupId, disc);
  var val = donde.val;
  if (!val) return 0;
  var partes = String(val).split('|');
  var ahora = Date.now();
  var exp = Number(partes[0]);
  if (!exp || exp < ahora) return 0;        // caducada ⇒ NO se resucita
  var persona = partes.length > 1 ? String(partes[1]) : '';
  var huella  = partes.length > 2 ? String(partes[2]) : '';
  // ⛔ EL TECHO NO SE MUEVE. Se lee de la marca y se vuelve a escribir VERBATIM: si se
  // recalculara aquí, cada refresco lo empujaría hacia adelante y el techo no existiría.
  // Una marca de antes de este cambio no lo lleva (tres campos) ⇒ se trata como «sin techo»,
  // igual que ayer; se agota sola en 10 min de inactividad y a partir de ahí toda marca nueva
  // nace con el suyo. Ése es todo el periodo de convivencia.
  var techo = partes.length > 3 ? Number(partes[3]) : 0;
  var nuevaExp = techo ? Math.min(ahora + STEPUP_INACTIVITY_MS, techo)
                       : ahora + STEPUP_INACTIVITY_MS;
  // ⛔ UN SOLO CORTE, y es éste. Con el techo alcanzado, `nuevaExp` ES el techo y por tanto ya
  // no está en el futuro ⇒ devuelve 0 y el manejador lanza STEPUP_REQUIRED. Aquí hubo un
  // `if (techo && techo <= ahora) return 0;` por delante: se retiró porque era REDUNDANTE —
  // romperlo a propósito no ponía roja la medición, que es como se descubrió que no cortaba
  // nada. Dos guardianes para lo mismo se acaban contradiciendo; éste basta.
  if (nuevaExp <= ahora) return 0;
  var ttl = Math.ceil((nuevaExp - ahora) / 1000);
  cache.put(
    donde.clave,
    String(nuevaExp) + '|' + persona + '|' + huella + '|' + (techo ? String(techo) : ''),
    ttl
  );
  Logger.log(redact_('[DBG stepup] extend group=' + enrollmentGroupId +
                     ' persona=' + (persona || '(sin identificar)') +
                     ' pagina=' + (huella || '(sin huella)') +
                     ' techo_restante_s=' + (techo ? Math.ceil((techo - ahora) / 1000) : '(sin techo)') +
                     ' ttl_s=' + ttl));
  return ttl;
}

/**
 * ②24 — HUELLA OPACA del buzón que operó. Es lo que se guarda junto a la marca de
 * step-up y lo que namespacea el código de un solo uso, su contador de intentos y su
 * cupo. Se guarda una huella y no el correo porque estas claves viven en un almacén
 * compartido de todo el proyecto y no tienen por qué llevar un dato personal (KAL-11).
 *
 * Devuelve cadena vacía cuando no hay identidad: eso es «no consta», y `_isStepUpFresh_`
 * lo trata como comodín (ver allí el porqué y su límite declarado).
 *
 * @param {string|null} email buzón efectivo del tutor (`_identidadDelEnlace_`).
 * @returns {string} 12 caracteres hexadecimales, o '' si no hay identidad.
 * @private
 */
function _stepUpPersonaKey_(email) {
  if (!email) return '';
  var limpio = String(email).toLowerCase().trim();
  if (!limpio) return '';
  var dig = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, limpio, Utilities.Charset.UTF_8);
  return dig.slice(0, 6).map(function (b) {
    var v = (b + 256) % 256; return (v < 16 ? '0' : '') + v.toString(16);
  }).join('');
}

/**
 * ②24 — claves del código de un solo uso del step-up, namespaceadas por buzón. UN SOLO
 * sitio las construye para que emisión (`sendVerificationCode_`) y canje (`verifyEmail_`)
 * no puedan divergir: si divergieran, el código emitido no se podría canjear nunca.
 * @private
 */
function _stepUpCodeKey_(groupId, personaEmail) {
  return 'stepup_verify_' + groupId + '_' + (_stepUpPersonaKey_(personaEmail) || '-');
}

/** ②24 — contador de intentos fallidos, por expediente Y buzón (ver `_stepUpCodeKey_`). */
function _stepUpAttemptsKey_(groupId, personaEmail) {
  return 'stepup_verify_attempts_' + groupId + '_' + (_stepUpPersonaKey_(personaEmail) || '-');
}

/**
 * ②24 · QUÉ BUZÓN ESTÁ OPERANDO — UN SOLO SITIO lo resuelve, y con memoria.
 *
 * No es un resolvedor nuevo: es `effectiveRecoveredEmail_` (identidad DEL ENLACE, `n` =
 * email_id, con la validación KAL-4 de que la fila es de este expediente) envuelto en una
 * memoria de `IDENTIDAD_MEMO_TTL_S_`, porque ahora lo pregunta CADA acto gateado y sin
 * memoria costaría
 * 2-3 lecturas de AppSheet (10-22 s medidos) en cada guardado — que es exactamente el
 * coste que PERF-WIZ quitó de estos caminos.
 *
 * OJO a lo que devuelve cuando no hay `n` ni `recovered_email`: `effectiveRecoveredEmail_`
 * cae, por diseño (su respaldo, paso 3), al `primary_email` del expediente — el correo
 * personal del tutor 1. Es decir, **no devuelve «no se sabe», devuelve «el tutor 1»**.
 *
 * ②24.bis (2026-08-10) — ESO VALE PARA ELEGIR BUZÓN Y NO VALE PARA ATRIBUIR. Con respaldo,
 * una sesión sin discriminador se comporta exactamente como hasta hoy (el código va al
 * tutor 1 y la marca es del tutor 1) — inofensivo, porque como mucho manda el código a
 * quien ya lo recibía. Pero el mismo valor alimentaba **quién firma el consentimiento**, y
 * ahí un «tutor 1» inventado le atribuye a una persona algo que quizá no dio: el libro de
 * consentimientos es el REGISTRO LEGAL. Por eso quien atribuye pide `{sinRespaldo:true}`
 * (ver `wizardTutorAtribuible_`) y se lleva `null` cuando no consta — **no se retira el
 * respaldo, se separan los dos usos**, y sin un segundo resolvedor que pueda divergir.
 *
 * DOS MEMORIAS, Y NO SE CONTAMINAN. La parte compartida —la identidad DECLARADA (pasos 1 y
 * 2 de `effectiveRecoveredEmail_`: el `n` del enlace y el `recovered_email` del cliente)— es
 * la MISMA en los dos modos y se guarda una sola vez bajo `idlinkd_`. El respaldo vive
 * aparte, bajo `idlinkr_`, y solo lo consulta el modo indulgente. Así el modo estricto no
 * puede leer un valor que salió del respaldo (que es justo el fallo intermitente que habría
 * si compartieran clave), y no cuesta ni una lectura de más: en el camino normal (con `n`)
 * la identidad declarada resuelve y los dos modos la comparten.
 *
 * La clave de la memoria incluye el token de recuperación: cuando se rota (cada envío de
 * enlace) la entrada vieja queda inalcanzable y caduca sola. La memoria NO autoriza nada
 * — el expediente sigue derivándose del token en cada llamada (KAL-4).
 *
 * @param {Object} p payload del manejador (resume_token + `n` y/o recovered_email).
 * @param {string} groupId expediente YA autorizado (derivado del token — KAL-4).
 * @param {Object} [opts] { sinRespaldo:true } ⇒ solo la identidad DECLARADA; `null` si no consta.
 * @returns {string|null} buzón efectivo en minúsculas, o null si no hay forma de saberlo.
 * @private
 */
function _identidadDelEnlace_(p, groupId, opts) {
  if (!p || !groupId) return null;
  var sinRespaldo = !!(opts && opts.sinRespaldo);
  // 1. La identidad DECLARADA (pasos 1 y 2) — idéntica en los dos modos ⇒ UNA sola memoria.
  var declarada = _idLinkMemo_(p, groupId, 'idlinkd_', function () {
    return effectiveRecoveredEmail_((p && p.resume_token) || null, (p && p.recovered_email) || null,
      (p && p.n) || null, null, { sinRespaldo: true });
  });
  if (declarada || sinRespaldo) return declarada;
  // 2. Solo el modo indulgente añade el respaldo (`primary_email` = tutor 1), con SU memoria.
  //    Llegados aquí los pasos 1 y 2 ya dieron null, así que esta llamada solo paga el paso 3.
  return _idLinkMemo_(p, groupId, 'idlinkr_', function () {
    return effectiveRecoveredEmail_((p && p.resume_token) || null, (p && p.recovered_email) || null,
      (p && p.n) || null);
  });
}

/**
 * ②24.bis — memoria de `_identidadDelEnlace_`, con la clave del MODO por delante. Su plazo
 * lo fija `IDENTIDAD_MEMO_TTL_S_` (ver allí por qué NO puede ser más corto que la ventana
 * de inactividad a la que sirve: eran 300 s contra una ventana de 600 s, y ése era el
 * defecto de `2026-09-15-sigo-aqui-llega-tarde`).
 * Si los dos modos compartieran clave se contaminarían entre sí y el fallo sería
 * intermitente e imposible de diagnosticar; por eso el prefijo es parte de la clave.
 * La memoria NUNCA rompe el camino vivo: cualquier fallo suyo se traga y se calcula.
 *
 * @param {Object} p payload · @param {string} groupId · @param {string} prefijo clave del modo
 * @param {Function} calcular thunk que resuelve el buzón cuando no hay memoria.
 * @returns {string|null}
 * @private
 */

/**
 * ⭐ 2026-09-22 — **UN SOLO SITIO CALCULA LA CLAVE DE ESA MEMORIA.** Vivía escrita dentro de
 * `_idLinkMemo_` y ahora la miran DOS: el camino vivo y el repaso del espejo, que deja la
 * identidad preparada para el clic (`_espejoCalentarLaPuerta_`). ⛔ Escribirla dos veces es
 * exactamente cómo divergen — y aquí divergir significa **archivar la identidad bajo una
 * clave que el camino vivo no lee**, o sea pagar el trabajo y no ahorrar ni un viaje.
 *
 * ⛔ El PREFIJO es parte de la clave (②⑤.bis: `idlinkd_` declarada · `idlinkr_` con respaldo):
 * compartirla contamina los dos modos y el fallo sale intermitente.
 * @private
 */
function _claveIdLinkMemo_(prefijo, token, n, correo, groupId) {
  var crudo = [String(token || '').trim(), n || '', correo || '', groupId].join('|');
  var dig = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, crudo, Utilities.Charset.UTF_8);
  return prefijo + dig.map(function (b) {
    var v = (b + 256) % 256; return (v < 16 ? '0' : '') + v.toString(16);
  }).join('');
}

function _idLinkMemo_(p, groupId, prefijo, calcular) {
  var memoKey = null;
  try {
    memoKey = _claveIdLinkMemo_(prefijo, p.resume_token, p.n, p.recovered_email, groupId);
    var hit = CacheService.getScriptCache().get(memoKey);
    if (hit) return hit === '-' ? null : hit;
  } catch (e) { /* la memoria NUNCA rompe el camino vivo */ }
  var email = null;
  try {
    email = calcular();
  } catch (e) {
    // ⛔ «No se pudo preguntar» NO se recuerda: guardarlo como «nadie» duraba media hora.
    Logger.log(redact_('[_identidadDelEnlace_] no se pudo identificar el buzón: ' + e.message));
    return null;
  }
  try { if (memoKey) CacheService.getScriptCache().put(memoKey, email || '-', IDENTIDAD_MEMO_TTL_S_); } catch (e) { /* best-effort */ }
  return email;
}

// ─── DL-A.5 (Opción A §2) — versión liveState por grupo (cheap-poll) ──────────
//
// El KMS hace doPost a `notifyLiveStateChange` cuando cambia estado/milestone de un
// grupo → bumpamos un contador efímero en ScriptCache (NO BD de negocio). El browser
// hace un poll ultra-ligero (`getLiveStateVersion`, solo lee este contador, SIN tocar
// AppSheet ni el KMS) on-focus + intervalo; SOLO cuando la versión sube hace el fetch
// de detalle del liveState (spec §2, push-half + cheap-poll-half). TTL 6h (máx del
// ScriptCache); el valor por defecto 0 es seguro (un reset solo fuerza una re-lectura).

var LIVE_VERSION_TTL_S_ = 21600;  // 6h — máximo del ScriptCache

function _liveVersionKey_(enrollmentGroupId) { return 'livever_' + enrollmentGroupId; }

// ─── `0º.quinquagies` B — el descarte pasa a ser POR DATO, no total ────────────────────
//
// Decisión de Diego (2026-09-05): *«La caché debe descartarse PARCIALMENTE para cada dato que
// se modifique»*. Hasta aquí había **UNA sola versión por solicitud** y **las cinco clases la
// comparaban**, así que una coma en un teléfono tiraba también la simulación de cuotas — que
// cuesta ~89 s de recálculo porque compone el motor de facturación real.
//
// Ahora cada clase lleva su propio contador. El GLOBAL se conserva **intacto y se sigue
// bumpando SIEMPRE**: es lo que lee el pulso del navegador (`getLiveStateVersion`), que debe
// subir ante CUALQUIER cambio — partirlo en cinco dejaría al asistente sin saber que algo se
// movió. O sea: el global dice «algo cambió», los de clase dicen «QUÉ».
//
// ⛔ **LA BARANDILLA QUE NO SE AFLOJA: falla DESCARTANDO DE MÁS.** Un motivo que no esté en el
// mapa —o que no venga— tira LAS CINCO, que es exactamente lo que pasaba ayer. El descarte
// parcial es una OPTIMIZACIÓN sobre el total; su modo de fallo tiene que ser recalcular de
// balde, jamás servir una copia vieja como buena: eso es un dato falso delante de una familia.
//
// ⚠️ Las entradas escritas ANTES de este cambio guardan la versión GLOBAL. Comparadas contra
// la de su clase (que arranca en 0) no casan ⇒ **fallo de caché, nunca dato viejo**: se
// recalcula una vez y ya. No hace falta migrar nada.

var WZ_CLASES_DE_COPIA_ = ['hyd', 'adm', 'mem', 'doc', 'sim'];

/**
 * De qué clases de copia se lleva por delante cada motivo. UN SOLO SITIO: el KMS manda el
 * motivo (`enr_avisarCambioDeDatosDeSolicitud_`, pieza A) y aquí se traduce a qué se tira.
 *
 * El criterio de cada fila, MEDIDO sobre lo que cada copia contiene de verdad
 * (`enr_wizardHydrateCompute_` del KMS y los sitios que archivan aquí):
 *   · `hyd` es casi un superconjunto — lleva personas, vínculos, documentos, respuestas,
 *     salud, entrevistas, admisión y el reparto de pagadores ⇒ aparece en casi todas;
 *   · `adm` es la situación del expediente y el puente a la firma;
 *   · `mem` son los miembros que ve el recorrido de firma;
 *   · `doc` va por `file_id` (los ficheros son inmutables) ⇒ solo lo tira lo que toca papeles;
 *   · `sim` es el presupuesto — y aquí va la parte incómoda, dicha en vez de escondida.
 *
 * ⛔ **`sim` SE TIRA CASI SIEMPRE, Y NO ES PEREZA: el espacio de campos del intérprete es
 * ABIERTO POR DISEÑO.** La tentación era «un teléfono corregido no mueve el presupuesto» — y es
 * falso como criterio: qué mira una condición de aplicabilidad lo DECLARA el centro
 * (`qbConditions_T`, recorrido por `qb_collectFieldPaths_`), así que mañana puede mirar la edad,
 * el vínculo, una respuesta del cuestionario o un dato de salud. **Y lo que hay configurado HOY
 * no es la especificación** (regla de esta casa, `kis-app/CLAUDE.md`): medir la configuración
 * actual para decidir qué se puede NO tirar sería exactamente usarla como requisito. Por eso
 * `sim` solo sobrevive a lo que un filtro **no puede** consultar: los PAPELES.
 *
 * ⇒ El ahorro real de esta pieza, dicho sin adornar: subir un documento (el paso 6, el más
 * repetido) deja de tirar el presupuesto de ~89 s; `doc` sobrevive a todo lo demás; `mem`
 * sobrevive al cuestionario, la salud, los papeles y la facturación; y `adm` a casi todo.
 * @private
 */
var WZ_CLASES_POR_MOTIVO_ = {
  SOLICITUD:   ['hyd', 'adm', 'sim'],          // programa y fecha: mueven lo que se aplica
  PERSONAS:    ['hyd', 'mem', 'sim'],          // una persona puede ser lo que un filtro cuenta
  VINCULOS:    ['hyd', 'mem', 'sim'],          // el descuento de hermanos ES un filtro de vínculos
  DOCUMENTOS:  ['hyd', 'doc'],                 // ⭐ lo único que NO puede mover el presupuesto
  RESPUESTAS:  ['hyd', 'sim'],                 // una condición puede consultar una respuesta
  SALUD:       ['hyd', 'sim'],                 // y un dato de salud, si el centro lo declara
  SITUACION:   ['hyd', 'adm', 'mem', 'sim'],   // la situación del expediente y la decisión
  FIRMA:       ['hyd', 'adm', 'mem'],          // el recorrido de firma no toca la ficha
  FACTURACION: ['hyd', 'sim'],                 // el reparto de pagadores y la forma de pago
};

/**
 * Qué clases tira un motivo. **Lo que no se reconozca las tira TODAS** — el lado seguro.
 * Los motivos del KMS que ya existían (`STATE:<x>`, `BILLING`, `GDPR`, `REVIEW`, `SIGNING`,
 * `SAVE_OK`, `SAVE_FAILED`, `CHANGE`) no están en el mapa **a propósito**: hasta que se midan
 * uno a uno siguen comportándose exactamente como ayer.
 * @private
 */
function _wzClasesDelMotivo_(motivo) {
  var m = motivo ? String(motivo) : '';
  return WZ_CLASES_POR_MOTIVO_[m] || WZ_CLASES_DE_COPIA_;
}

function _claseVersionKey_(enrollmentGroupId, clase) {
  return 'livever_' + enrollmentGroupId + '__' + clase;
}

/**
 * Versión de UNA clase de copia. Es la que guardan y comparan las entradas de caché.
 * @private
 */
function _versionDeClase_(enrollmentGroupId, clase) {
  var v = CacheService.getScriptCache().get(_claseVersionKey_(enrollmentGroupId, clase));
  return v ? Number(v) : 0;
}

/**
 * @param {string} enrollmentGroupId
 * @returns {number} versión actual (0 si no hay marca)
 * @private
 */
function _getLiveStateVersion_(enrollmentGroupId) {
  var v = CacheService.getScriptCache().get(_liveVersionKey_(enrollmentGroupId));
  return v ? Number(v) : 0;
}

/**
 * Incrementa la versión liveState del grupo (lo llama el notify del KMS). Best-effort.
 * @param {string} enrollmentGroupId
 * @returns {number} nueva versión
 * @private
 */
function _bumpLiveStateVersion_(enrollmentGroupId, clases) {
  var cache = CacheService.getScriptCache();
  // El GLOBAL sube SIEMPRE: es lo que lee el pulso del navegador, y tiene que enterarse de
  // cualquier cambio venga de donde venga. Partirlo sería dejarlo ciego.
  var next = _getLiveStateVersion_(enrollmentGroupId) + 1;
  cache.put(_liveVersionKey_(enrollmentGroupId), String(next), LIVE_VERSION_TTL_S_);
  // Y las clases: las que digan, o TODAS si no lo dicen o lo dicen mal. `0º.quinquagies` B.
  var lista = (clases && clases.length) ? clases : WZ_CLASES_DE_COPIA_;
  lista.forEach(function (c) {
    if (WZ_CLASES_DE_COPIA_.indexOf(c) === -1) return;   // una clase inventada no borra nada
    try {
      cache.put(_claseVersionKey_(enrollmentGroupId, c),
        String(_versionDeClase_(enrollmentGroupId, c) + 1), LIVE_VERSION_TTL_S_);
    } catch (eC) { /* best-effort: una copia que no se pudo invalidar caduca sola */ }
  });
  return next;
}

/**
 * IDENTITY-FROM-LINK (2026-06-11) — la gracia del magic-link (OTP-skip de 10 min) ya NO
 * viaja en `?n=` (ese param pasa a llevar el `email_id` del guardian, identidad — ver
 * resolveGuardianFromLinkParam_). La gracia se ANCLA al `resume_token` recién rotado:
 * al emitir un link se acuña un marcador single-use `mlgrace_<resume_token>` = group en
 * ScriptCache (TTL = ventana de gracia). El `resume_token` ya viaja en el path del link
 * y el frontend ya lo reenvía en cada llamada → cero param nuevo, cero schema nuevo.
 *
 * Propiedades de seguridad preservadas vs el modelo de nonce aleatorio:
 *  - Single-use: el primer recovery BORRA el marcador.
 *  - 10 min: TTL idéntico (MAGIC_LINK_GRACE_MS).
 *  - Anclado a un envío reciente de ESTE grupo: la rotación del token en la emisión
 *    crea el marcador con el token NUEVO; un token viejo/filtrado/reusado no tiene
 *    marcador → step_up_fresh=false → flujo OTP normal intacto (KAL-7).
 *
 * @param {string} resumeToken       - el resume_token (recién rotado) del envío
 * @param {string} enrollmentGroupId - ya derivado/validado server-side (KAL-4)
 * @param {string} [correoDestino]   - el buzón al que se MANDÓ el enlace: la gracia es suya
 *        (A2 / F-02). Se guarda
 *        resumido (KAL-11).
 * @private
 */
function _mintMagicLinkNonce_(resumeToken, enrollmentGroupId, correoDestino) {
  if (!resumeToken || !enrollmentGroupId) return;
  try { assertValidUuid_(resumeToken, 'resume_token'); } catch (e) { return; }
  CacheService.getScriptCache().put(
    'mlgrace_' + resumeToken,
    enrollmentGroupId + (correoDestino ? '|' + _stepUpPersonaKey_(correoDestino) : ''),
    Math.ceil(MAGIC_LINK_GRACE_MS / 1000)
  );
}

/**
 * Consume (single-use) la gracia de magic-link anclada al `resume_token`: si existe el
 * marcador `mlgrace_<resume_token>` en cache y mapea al grupo esperado, lo BORRA y
 * devuelve true (gracia válida → sin OTP). Si no existe (expiró, ya usado, token viejo,
 * nunca emitido) o mapea a otro grupo → false (flujo OTP normal). El grupo esperado se
 * deriva SIEMPRE del resume_token server-side (KAL-4); el marcador solo confirma "este
 * click viene de un envío reciente de ESTE grupo".
 *
 * @param {string} resumeToken     - resume_token del payload (validado server-side antes)
 * @param {string} expectedGroupId - group derivado del resume_token
 * @param {Function} identidad     - thunk con el buzón que opera; solo se llama si HAY gracia (la
 *        gracia es del buzón al que se mandó el enlace). Si no es él, no entra y no se gasta.
 * @returns {boolean}
 * @private
 */
function _consumeMagicLinkNonce_(resumeToken, expectedGroupId, identidad) {
  if (!resumeToken) return false;
  try { assertValidUuid_(resumeToken, 'resume_token'); } catch (e) { return false; }
  const cache = CacheService.getScriptCache();
  const key   = 'mlgrace_' + resumeToken;
  const marca = String(cache.get(key) || '').split('|');
  const mappedGroup = marca[0];
  if (!mappedGroup || mappedGroup !== expectedGroupId) {
    // Inexistente/expirado/usado o de otro grupo → sin gracia. KAL-7: preview ≤8.
    Logger.log(redact_('[DBG stepup] grace_hit=false consumed=false token=' + String(resumeToken).slice(0, 8) + '… group=' + expectedGroupId));
    return false;
  }
  if (marca[1] && _stepUpPersonaKey_(typeof identidad === 'function' ? identidad() : identidad) !== marca[1]) {
    Logger.log('[DBG stepup] grace_hit=true consumed=false (el enlace se mandó a otro buzón)');
    return false;
  }
  cache.remove(key); // single-use ESTRICTO: el primer click BORRA la marca (no reusable)
  Logger.log(redact_('[DBG stepup] grace_hit=true consumed=true token=' + String(resumeToken).slice(0, 8) + '… group=' + expectedGroupId));
  return true;
}

/**
 * Gate de step-up (molde de assertGroupEditable_). Exige que el grupo tenga una
 * marca de step-up fresca (`stepup_ok_<group>` presente y no expirada). Si no →
 * throw Error con .code='STEPUP_REQUIRED'. El doPost mapea genéricamente
 * cualquier err.code → HTTP 200 { ok:false, error:{ code, message } } (líneas
 * ~531-535), así que NO se añade case nuevo en el dispatcher.
 *
 * @param {string} enrollmentGroupId - ya derivado del token (KAL-4)
 * @throws {Error & {code: 'STEPUP_REQUIRED'}} cuando falta marca o expiró
 * @private
 */
/**
 * LECTOR ÚNICO de la marca de step-up: ¿sigue fresca, y CUÁNTO le queda?
 *
 * Devuelve las dos cosas porque el cliente necesita las dos: el booleano abre o cierra la
 * puerta, y los segundos son sobre los que pinta el aviso de los dos minutos. Antes solo
 * salía el booleano y el cliente echaba su propia cuenta de 10 min, que divergía de la
 * del servidor (el defecto que #30 documentó). No lanza.
 *
 * `_isStepUpFresh_` es su envoltorio booleano y `assertStepUpFresh_` el que lanza. UN
 * SOLO sitio compara, para que la puerta y lo que se le enseña a la familia no puedan
 * decir cosas distintas.
 *
 * ★ 0º.octies (2026-08-21) — `personaEmail` admite además una FUNCIÓN, y solo se invoca cuando la
 * marca guardada LLEVA buzón. No afloja nada y no es una excepción: es la MISMA comparación. Cuando
 * `marcada` está vacía (no hay marca, o es anterior a ②24), la regla `mismaPersona` de abajo vale
 * `true` **sea cual sea** `persona` ⇒ resolver la identidad no puede cambiar el resultado, y en el
 * pulso ese cálculo cuesta un viaje al KMS de 20-30 s. Lo que se evita es el CÁLCULO de un dato que
 * no se usa; el criterio, byte a byte, es el de siempre. ⛔ Y NO se toca al revés: cuando `marcada`
 * SÍ consta, la identidad se resuelve y se compara — pasarla vacía sería MÁS PERMISIVO (deshace el
 * atado al buzón de ②24) y eso es una regresión de seguridad, no una optimización.
 *
 * @param {string} enrollmentGroupId   - ya derivado del token (KAL-4)
 * @param {string|null|function():(string|null)} [personaEmail] - buzón que opera (②24), o el thunk
 *        que lo resuelve; se invoca SOLO si la marca lleva buzón (ver arriba).
 * @param {string} [huellaPagina]      - huella de la página viva (2026-08-20)
 * @returns {{fresh: boolean, restante_s: number}}
 * @private
 */
function _parseValorMarcaStepUp_(val) {
  // El valor guardado es «<caducidad>|<huella del buzón>|<huella de la página viva>|<techo>».
  // Una marca ANTERIOR a ②24 es solo el número, y una anterior al 2026-08-20 no trae la
  // tercera parte: las dos se leen igual y el campo que falta queda vacío (comodín).
  const partes = String(val).split('|');
  const exp = Number(partes[0]);
  const marcada = partes.length > 1 ? String(partes[1]) : '';
  const paginaMarcada = partes.length > 2 ? String(partes[2]) : '';
  // ★ 2026-08-20 — el TECHO ABSOLUTO. Por construcción `exp` nunca lo pasa (lo capan tanto el
  // que la crea como el que la extiende), así que esto es un cinturón: si alguna vez alguien
  // escribiera una caducidad por encima del techo, aquí se cierra igual. Marca sin techo (la
  // de antes de este cambio) ⇒ manda solo `exp`, como ayer.
  const techo = partes.length > 3 ? Number(partes[3]) : 0;
  return { exp: exp, marcada: marcada, paginaMarcada: paginaMarcada, techo: techo };
}

/**
 * Deriva SOLO el modo de cierre ('TECHO' | 'INACTIVIDAD') de una marca de step-up, sin
 * resolver identidad ni huella de página — es lo que hace que se pueda llamar desde el
 * pulso BARATO (`getLiveStateVersion_`) sin pagar el viaje de 20-30 s al KMS que sí paga
 * `_leerMarcaStepUp_` cuando la marca lleva buzón (0º.octies).
 *
 * Comparte el parseo con `_leerMarcaStepUp_` (`_parseValorMarcaStepUp_`) a propósito: dos
 * lectores del mismo valor que calcularan `cierre` cada uno a su manera divergirían.
 *
 * ⛔ **NO acredita frescura.** Solo dice, SI hay marca, cuál de los dos límites la cerraría.
 * El booleano de si la ventana sigue viva sigue siendo `_isStepUpFresh_`/`getAdmissionState`.
 *
 * @param {string} enrollmentGroupId
 * @param {string} disc - `_discriminadorDeMarca_(p)`, para mirar la ranura del tutor correcto
 *        y no filtrar el modo de cierre de OTRO tutor del mismo expediente (②24).
 * @returns {?string} 'TECHO' | 'INACTIVIDAD' | null si no hay marca que leer.
 * @private
 */
function _cierreDeLaMarcaBarato_(enrollmentGroupId, disc) {
  const val = _claveConLaMarca_(CacheService.getScriptCache(), enrollmentGroupId, disc).val;
  if (!val) return null;
  const partes = _parseValorMarcaStepUp_(val);
  return (partes.techo && partes.exp >= partes.techo) ? 'TECHO' : 'INACTIVIDAD';
}

function _leerMarcaStepUp_(enrollmentGroupId, personaEmail, huellaPagina, disc) {
  // ★ D213 — se mira PRIMERO la ranura de este tutor y, si no tiene, la de siempre.
  const val = _claveConLaMarca_(CacheService.getScriptCache(), enrollmentGroupId, disc).val;
  if (!val) {
    Logger.log(redact_('[DBG stepup] read group=' + enrollmentGroupId + ' fresh=false no_mark'));
    return { fresh: false, restante_s: 0, cierre: 'INACTIVIDAD' };
  }
  const partes = _parseValorMarcaStepUp_(val);
  const exp = partes.exp;
  const marcada = partes.marcada;
  const paginaMarcada = partes.paginaMarcada;
  const techo = partes.techo;
  // ★ 0º.octies — el buzón que opera solo se RESUELVE si la marca lleva uno con el que comparar
  // (ver la cabecera). Sin `marcada`, `mismaPersona` es `true` pase lo que pase aquí.
  const persona = marcada
    ? _stepUpPersonaKey_(typeof personaEmail === 'function' ? personaEmail() : personaEmail)
    : '';
  const pagina = _huellaPaginaLimpia_(huellaPagina);
  const enVentana = !!exp && exp >= Date.now() && (!techo || techo >= Date.now());
  // ⛔ F-02 — «no se ha podido comprobar quién eres» NO es «eres tú». La identidad solo falta cuando
  // el KMS no contesta (quien no la declara cae al tutor 1), así que se dice eso: ni se deja pasar
  // con la marca de otro, ni se le pide un código que no arreglaría nada.
  if (marcada && !persona && enVentana) {
    const errQ = new Error('No se pudo comprobar el enlace ahora mismo; inténtalo de nuevo en un momento');
    errQ.code = 'KMS_UNREACHABLE';
    throw errQ;
  }
  // LA REGLA: la marca NO se transfiere entre dos buzones distintos. Una marca SIN buzón
  // (se acuñó sin poder identificarlo) no tiene con qué compararse y vale para quien opera:
  // para tener marca hay que haber recibido el código, que va a su buzón.
  // Lo que cierra es lo que estaba abierto: los actos que SÍ llevan identidad
  // (consentimientos, confirmación de lectura, inicio de firma) ya no pueden hacerse
  // en nombre de un tutor con la marca que se ganó otro.
  const mismaPersona = !marcada || marcada === persona;
  // 2026-08-20 · MISMA REGLA, MISMO LÍMITE, para la página viva: dos huellas conocidas y
  // distintas NO se transfieren ⇒ una RECARGA (que pierde la variable de memoria y acuña
  // otra) vuelve a pedir el código. Cuando uno de los dos lados no consta se deja pasar,
  // por lo mismo que en el buzón: un cliente que todavía no manda `pv` —un paquete viejo
  // en caché tras publicar— no puede quedarse fuera de su propia solicitud, y no se le
  // concede nada que no tuviera ya ayer. LÍMITE HONESTO, escrito para que nadie lo
  // sobrevenda: esto cierra la RECARGA DEL CLIENTE REAL, que es lo que Diego pidió; NO es
  // una defensa contra un llamante fabricado que sencillamente omita el campo — ése ya
  // tenía exactamente este mismo acceso antes de hoy.
  const mismaPagina = !paginaMarcada || !pagina || paginaMarcada === pagina;
  const fresh = enVentana && mismaPersona && mismaPagina;
  const remainingS = Math.max(0, Math.round((exp - Date.now()) / 1000));
  // ★ 2026-08-20 (Diego: *«es importante avisar que se va a cerrar por seguridad»*) — el
  // cliente necesita saber CUÁL de los dos límites es el que va a cerrar, porque el aviso no
  // puede ser el mismo. Si cierra por INACTIVIDAD, «¿sigues ahí?» con un botón que de verdad
  // reinicia el contador. Si cierra por el TECHO, ese botón NO PUEDE funcionar —el refresco
  // devolverá 0— y ofrecerlo sería prometer algo que no va a pasar: ahí el aviso dice que se
  // cierra por seguridad y que se pedirá el código otra vez.
  // Se manda RESUELTO desde aquí, no se deduce en el cliente restando números: dos fuentes de
  // verdad sobre lo mismo divergen (es la misma razón por la que `restante_s` lo manda el
  // servidor). Sin techo (marca de antes del cambio) ⇒ INACTIVIDAD, como ayer.
  const cierre = (techo && exp >= techo) ? 'TECHO' : 'INACTIVIDAD';
  Logger.log(redact_('[DBG stepup] read group=' + enrollmentGroupId + ' fresh=' + fresh +
                     ' remaining_s=' + remainingS +
                     ' persona=' + (persona || (marcada ? '(sin identificar)' : '(no consultado)')) +
                     ' marcada=' + (marcada || '(sin identificar)') +
                     (enVentana && !mismaPersona ? ' motivo=OTRO_TUTOR' : '') +
                     (enVentana && mismaPersona && !mismaPagina ? ' motivo=OTRA_PAGINA' : '')));
  return { fresh: fresh, restante_s: fresh ? remainingS : 0, cierre: cierre };
}

/**
 * @param {string} enrollmentGroupId
 * @param {string|null|function():(string|null)} [personaEmail] — el buzón que opera, o el
 *        THUNK que lo resuelve: se pasa TAL CUAL a `_leerMarcaStepUp_`, que lo invoca solo
 *        cuando la marca lleva buzón con el que comparar (0º.octies).
 * @param {string} [huellaPagina]
 * @private
 */
function _isStepUpFresh_(enrollmentGroupId, personaEmail, huellaPagina, disc) {
  return _leerMarcaStepUp_(enrollmentGroupId, personaEmail, huellaPagina, disc).fresh;
}

/**
 * @param {string} enrollmentGroupId
 * @param {string|null|function():(string|null)} [personaEmail] — buzón o thunk (ver
 *        `_isStepUpFresh_`).
 * @param {string} [huellaPagina]
 * @throws {Error & {code:'STEPUP_REQUIRED'}}
 * @private
 */
function assertStepUpFresh_(enrollmentGroupId, personaEmail, huellaPagina, disc) {
  if (!_isStepUpFresh_(enrollmentGroupId, personaEmail, huellaPagina, disc)) {
    var err = new Error('Step-up re-verification required');
    err.code = 'STEPUP_REQUIRED';
    Logger.log(redact_('[assertStepUpFresh_] reject group=' + enrollmentGroupId));
    throw err;
  }
  // Fresco.
}

/**
 * 2026-08-20 · «SIGO AQUÍ» — la actividad REAL de una persona reinicia el contador.
 *
 * Es lo que hace que la ventana sea de INACTIVIDAD y no de reloj (Diego, 2026-08-20).
 * La dispara el asistente cuando alguien clica, teclea o cambia de paso, con un freno de
 * un minuto en el cliente para no llamar por pulsación.
 *
 * ⛔ NO CREA NADA. Exige, y falla cerrado si falta cualquiera de las cuatro:
 *   1. el enlace (KAL-4: el expediente sale del `resume_token`, nunca del cuerpo);
 *   2. que la marca siga VIVA — sobre una caducada lanza STEPUP_REQUIRED y hay que
 *      volver a acreditar el buzón con el código;
 *   3. que el buzón case (②24) — la marca de un tutor no la estira otro;
 *   4. que la huella de página case — una recarga no puede estirarse a sí misma.
 * Y al extender conserva buzón y huella originales (`_extenderVentanaStepUp_`), para que
 * pasar por aquí no pueda AFLOJAR el atado con el que la marca nació.
 *
 * No hace ningún trabajo caro: es una sola escritura al ScriptCache, sin BD ni KMS.
 *
 * @param {{resume_token:string, n?:string, recovered_email?:string, pv?:string}} p
 * @returns {{ok:boolean, step_up_fresh:boolean, step_up_restante_s:number}}
 */
function refrescarVentanaDeInactividad_(p) {
  const enrollmentGroupId = requireResumeToken_(p);
  // ★ `2026-09-15-sigo-aqui-llega-tarde` — la identidad se resuelve PEREZOSAMENTE, con el
  // MISMO patrón que el pulso (`getAdmissionState_`, 0º.octies) y por el MISMO motivo: es la
  // MISMA comparación, solo que sin calcular un dato que no puede cambiar el resultado.
  // Cuando la marca guardada NO lleva buzón (se acuñó sin poder identificarlo), la regla
  // `mismaPersona` de `_leerMarcaStepUp_` vale `true` pase lo que pase aquí ⇒ resolverlo solo
  // costaría un viaje al KMS de 20-30 s en el peor momento: justo cuando la persona está
  // diciendo «sigo aquí» con el contador en dos minutos.
  // ⛔ Y NO se toca al revés: cuando la marca SÍ lleva buzón, se resuelve y se compara —
  // pasarlo vacío desharía el atado de ②24, que es una regresión de seguridad, no un ahorro.
  // Se memoiza en la ejecución porque esta función lee la marca DOS veces (el gate y, tras
  // extender, el `cierre`), y no tiene sentido pagarlo dos veces.
  let _identidadHecha = false;
  let _identidadValor = null;
  const persona = function () {
    if (!_identidadHecha) { _identidadValor = _identidadDelEnlace_(p, enrollmentGroupId); _identidadHecha = true; }
    return _identidadValor;
  };
  const pagina  = _huellaDePagina_(p);
  // ★ D213 — la ranura de ESTE tutor (el `?n=` de su enlace). Sin coste: no resuelve nada.
  const discMarca = _discriminadorDeMarca_(p);
  assertStepUpFresh_(enrollmentGroupId, persona, pagina, discMarca);
  const restante = _extenderVentanaStepUp_(enrollmentGroupId, discMarca);
  if (!restante) {
    // Carrera con la caducidad entre el gate y la escritura: se falla cerrado, no se crea.
    var err = new Error('Step-up re-verification required');
    err.code = 'STEPUP_REQUIRED';
    throw err;
  }
  // Tras extender, el límite que manda puede haber cambiado de INACTIVIDAD a TECHO (la
  // ventana ya viene recortada por el techo): se vuelve a LEER en vez de suponerlo.
  const tras = _leerMarcaStepUp_(enrollmentGroupId, persona, pagina, discMarca);
  return { ok: true, step_up_fresh: true, step_up_restante_s: restante,
           step_up_cierre: tras.cierre };
}

/**
 * ★ SEC WIZ-SIGNTOKEN (audit 2026-07-22): el `signing_token` es el bearer del ACTO
 * de firma (consentimientos GDPR legalmente vinculantes). NO debe servirse al
 * cliente antes de que el step-up (DL-E39) pruebe posesión del buzón — de lo
 * contrario un resume_token filtrado obtiene el signing_token del signing_context
 * (getAdmissionState_ / resumeSession_ pii-gated) y forja los 7 consentimientos.
 *
 * Cuando `fresh` es false, devuelve una COPIA superficial del signing_context con
 * `signing_token` vaciado (null), conservando el resto de campos no sensibles
 * (signer_id / session_id / guardian_person_id) y los flags hermanos de nivel
 * superior (signing_available / signing_status / signing_ready) intactos. Fresco,
 * o signing_context nulo → passthrough sin cambios.
 *
 * @param {Object|null} signingContext
 * @param {boolean} fresh — resultado de _isStepUpFresh_ para el grupo del token.
 * @returns {Object|null}
 */
function _redactSigningTokenIfNotFresh_(signingContext, fresh) {
  if (!signingContext || fresh) return signingContext;
  var redacted = {};
  for (var k in signingContext) {
    if (Object.prototype.hasOwnProperty.call(signingContext, k)) redacted[k] = signingContext[k];
  }
  redacted.signing_token = null;
  return redacted;
}

// ─── WIZARD-CACHE (2026-06-12, arquitectura dictada por Diego) ────────────────
//
// "Los datos cacheados los debería tener el Wizard: usuario pide magic link → el
// backend genera el link y solicita recursos al KMS → el KMS se los envía al
// Wizard Backend que los cachea → para cuando el usuario abra el wizard, el
// backend ya tiene todos los datos cacheados y los sirve de inmediato."
//
// Capas: este cache es la L1 (wizard-side, ScriptCache del wizard, TTL 1800s);
// el warm del KMS (SPEC-WIZ-WARMUP, _enqueueWarmHydrate_) se MANTIENE como L2 —
// abarata los pulls de esta capa.
//
// Troceo: port VERBATIM del código-de-oro del KMS (kis-app/kms-server/enr/
// signing-docs.gs — _enr_docCacheKey_/_enr_docCachePutChunked_/_enr_docCacheGetChunked_,
// reensamblado 364KB en 0,6s verificado 2026-06-12). Los valores grandes (hydrate
// 100-400KB, PDFs base64 287-373KB) NO caben en una clave ScriptCache (~100KB).
//
// Seguridad: claves keyed por resume_token (KAL-4: el grupo se deriva del token
// validado server-side en el SERVIDO; la rotación del token en sendMagicLink_
// invalida gratis — clave nueva). El cache NO salta NINGÚN gate: los lectores leen
// cache DESPUÉS de sus gates (requireResumeToken_ + step-up/PII) — solo cambia el
// ORIGEN de los datos. KAL-11: logs solo con token.slice(0,8).

/** Clave base del cache wizard (kind: 'hyd' | 'adm' | 'mem' | 'doc' | 'sim').
 *
 * RE-LLAVEO V2.4 (pregunta de Diego 2026-06-12 17:08: "una vez cargada en el
 * servidor, ¿por qué no se queda ahí hasta que caduque la caché?"): las claves
 * iban atadas al resume_token y el token ROTA con cada magic link → clave nueva
 * → cache "perdido" aunque los bytes siguieran en ScriptCache. Claves ESTABLES:
 *   doc → file_id (bytes inmutables; la entrada guarda g=group_id y el servido
 *         verifica pertenencia post-gate — KAL-4; TTL 6h)
 *   mem → enrollment_group_id (members del paquete, de grupo)
 *   hyd/adm → enrollment_group_id + n (contexto per-guardian)
 *   sim → enrollment_group_id (`0º.vicies.quinquies` — la simulación del paso 7
 *         no se filtra por tutor: todos ven las mismas plantillas de todos los
 *         solicitantes, igual que hoy). Frescura de DOS niveles, no solo `v`: la
 *         entrada guarda además `huella` (`enr_huellaDeLaSimulacion_`, KMS),
 *         derivada de lo que el centro declaró — un `v` distinto NO basta para
 *         tirarla, se comprueba antes por el camino barato (`simularCuotas_`).
 * Frescura de hyd/adm/mem/doc: live_version (v en la entrada) — los writes bumpan
 * la versión del grupo (_wzCacheInvalidate_) y cualquier entrada con v vieja es
 * MISS. La rotación del token deja de borrar nada: re-entrar 10 min después = HIT. */
// DL-E49 §2 — 'hyd'/'adm' llevan `v2` a propósito: el hydrate empezó a recortar
// por identidad y las entradas cacheadas ANTES de este cambio (mismo grupo+n, formato
// de clave idéntico) seguirían siendo HIT con el grupo entero sin recortar hasta
// caducar solas (TTL hasta 1800s). 'mem'/'doc' no llevan PII de persons/relations/
// responses — no necesitan el corte.
var _WZ_CACHE_KIND_V2_ = { hyd: 1, res: 1, adm: 1 };
function _wzCacheKey_(kind, suffix) {
  return 'wz_' + kind + (_WZ_CACHE_KIND_V2_[kind] ? 'v2' : '') + '_' + suffix;
}

/**
 * Discriminador per-guardian para claves hyd/res/adm. DL-E49 §2 (cache hazard hallado
 * al construir el recorte por tutor): con solo `n`, un tutor que recupera SIN enlace
 * (escribiendo su email en la pantalla de recuperación, sin `?n=`) caía siempre en el
 * mismo cubo `'-'` — antes era inocuo (la respuesta era la misma para cualquiera), pero
 * en cuanto el hydrate empezó a filtrar por identidad (§2), dos tutores sin `n` habrían
 * podido COMPARTIR la caché del otro: el segundo en llegar recibía los datos del
 * primero. Con email disponible y sin `n`, se deriva un hash corto del email (nunca el
 * email en claro dentro de una clave de ScriptCache); sin ninguno de los dos, '-'.
 * @private
 */
function _wzN_(n, email) {
  // ⛔ (A2, auditoría 2026-12-27) SOLO un identificador. Un `n` de texto libre no resuelve a nadie
  // y no puede ser la clave de la copia de nadie.
  var nTrim = String(n || '').trim();
  if (nTrim && _esUuid_(nTrim)) return nTrim;
  var e = String(email || '').trim().toLowerCase();
  if (!e) return '-';
  return 'e:' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, e, Utilities.Charset.UTF_8)).slice(0, 16);
}

/**
 * ★ CLI 467 — EL HIJO QUE EL TUTOR TIENE ELEGIDO EN EL TRAMO 8-11, validado. UN SOLO SITIO lo
 * saca del payload, y lo PIDEN los tres consumidores: la clave de la copia del pulso (lectura y
 * escritura), `getAdmissionState_` para elegir la sesión de firma, y `_conElHijoElegido_` (el
 * cuerpo que viaja al KMS en los actos 8/9/10). Tres copias de esta validación divergirían.
 *
 * ⛔ KAL-5 capa 1: se valida la FORMA antes de que el valor toque una clave de caché o un filtro.
 * Una forma mala se trata como AUSENTE — exactamente lo que hacía el `try/catch` que esto
 * sustituye—, nunca como un error que le cierre el paso a la familia.
 * ⛔ KAL-4: NO AUTORIZA NADA. El expediente lo sigue derivando el enlace; esto solo ESCOGE entre
 * las sesiones que ya vienen acotadas a ese expediente, y una selección que no case ninguna
 * degrada a la primaria (`_elegirSesionDeFirma_`, que no se toca).
 * @private
 */
function _hijoElegidoDelPayload_(p) {
  var sel = (p && p.selected_enrollment_id) ? String(p.selected_enrollment_id).trim() : '';
  if (!sel) return null;
  try { assertValidUuid_(sel, 'selected_enrollment_id'); } catch (e) { return null; }
  return sel;
}

/**
 * ★ CLI 467 — EL SUFIJO DE LA CLAVE DE LA COPIA DEL PULSO (`wz_admv2_…`), con el HIJO ELEGIDO
 * dentro. La clave llevaba solicitud y buzón pero NO el hijo, y la entrada guarda
 * `signing_context`, que es DE UN HIJO: elegir un hermano no escribe nada ⇒ la versión de clase
 * no sube ⇒ acierto ⇒ la llamada cuyo único propósito era traer el contexto del hijo elegido
 * devolvía el del PRIMERO, hasta 1800 s. Y entonces el paso 9 enseñaba los permisos de un hijo y
 * los registraba a nombre del otro: un registro legal falso.
 *
 * ⛔ SIN SELECCIÓN, LA CLAVE ES BYTE A BYTE LA DE HOY. Es lo que mantiene vivo el calentamiento
 * del enlace (`warmSession_`, que no manda selección y escribe `gidW + '_' + nW`): si el sufijo
 * cambiara también sin selección, el clic dejaría de encontrar su copia y se perdería la entrada
 * rápida que ya funciona.
 * ⛔ El buzón sigue dentro, y eso NO se afloja (②24): es una frontera de privacidad entre tutores.
 * @private
 */
function _sufijoCopiaDelPulso_(id, p) {
  var base = id + '_' + _wzN_(p && p.n, p && p.recovered_email);
  var sel = _hijoElegidoDelPayload_(p);
  return sel ? (base + '_s:' + sel) : base;
}

/**
 * ★ CLI 468 — LA CLAVE DEL MEMO QUE GUARDA EL `signing_token` CON EL QUE SE SIRVEN LOS BYTES
 * DEL PAQUETE (`docsigntok_…`), CON EL HIJO ELEGIDO DENTRO. Ese memo iba por
 * `grupo|tutor` y la resolución que lo llena caía a la sesión PRIMARIA ⇒ con dos hermanos
 * admitidos, **la Carta y el Contrato que revisaba el segundo eran los del primero**.
 *
 * ⛔ SIN SELECCIÓN, LA CLAVE ES BYTE A BYTE LA DE HOY (`grupo|tutor`). Es lo que mantiene vivo
 * el cebado del calentamiento (`_warmMembersDocsPhase_`, que no manda selección): si el sufijo
 * cambiara también sin selección, servir el primer documento volvería a pagar la cadena de
 * identidad entera (20-40 s medidos en su día).
 * ⛔ El TUTOR sigue dentro (②24): el `signing_token` es de UN firmante, y compartir memo entre
 * tutores le daría a uno el token del otro.
 * ⛔ UN SOLO SITIO la compone — lo piden `getDocument_` (con el hijo elegido) y el
 * calentamiento (sin él). Dos formas de componerla divergirían, y divergir aquí ES el defecto.
 * @private
 */
function _claveMemoTokenDeFirma_(groupId, guardianId, sel) {
  var raw = groupId + '|' + guardianId + (sel ? '|s:' + sel : '');
  return 'docsigntok_' + sha256Hex_(Utilities.newBlob(raw).getBytes()).slice(0, 40);
}

/**
 * ★ CLI 468 — EL SUFIJO DE LA CLAVE DE LA COPIA DEL **PAQUETE** (`wz_mem_…`: la lista de
 * documentos y el estado de la sesión que lee el paso 10), CON EL HIJO ELEGIDO DENTRO.
 *
 * Esa entrada guarda la respuesta `create_only` de UNA sesión de firma —o sea, de UN hijo— y
 * su clave era **solo la solicitud** ⇒ el tutor que elegía al segundo hermano recibía, desde la
 * copia, la lista de documentos del PRIMERO: la carta y el contrato de su hermano. Y el KMS no
 * podía evitarlo, porque el acierto de copia ocurre ANTES de preguntarle.
 *
 * ⛔ SIN SELECCIÓN, EL SUFIJO ES BYTE A BYTE EL DE HOY (la solicitud a secas), que es la clave
 * que escriben los dos calentamientos (`_warmMembersDocsPhase_` y `warmSession_`).
 * ⚠️ Y lo que esta clave NO hace, dicho: **no es por tutor**, igual que hoy — la entrada lleva
 * dentro `signerUrls`, que sí es por firmante. Eso es de la ficha de `signerUrls` por sesión,
 * no de este tramo; esto solo ESTRECHA la clave, nunca la ensancha.
 * @private
 */
function _sufijoCopiaDelPaquete_(groupId, p) {
  var sel = _hijoElegidoDelPayload_(p);
  return sel ? (groupId + '_s:' + sel) : groupId;
}

// URL /exec PROPIA para las auto-invocaciones del warm. El deployment es FIJO
// (CLAUDE.md: nunca se crea deployment nuevo — cambiaría la URL pública); fallback
// dinámico por si algún día rota.
var WIZARD_EXEC_URL_ = 'https://script.google.com/macros/s/AKfycbyzyAR6J3_2UAiE6tCyNHVawoGfMNNbZEaurp99cRI76IYbiqGVEeQQcTxsgAqUFnGk0w/exec';

/**
 * SPEC-WIZ-WARMUP-V2.1 (2026-06-12) — PARALELIZA el warm: dos ejecuciones HIJAS
 * concurrentes contra el propio /exec (UrlFetchApp.fetchAll). El PADRE es la
 * ejecución async que arrancó el kick del frontend (puede bloquear sin coste de
 * UX); los hijos corren en PARALELO (cuota GAS 30 concurrentes/usuario) → el
 * tiempo de pared del warm pasa de sum(fases) a max(fases). Motivo: round 5
 * (13:44Z) probó que el warm SECUENCIAL (hydrate 30-70s + res 25-30s + docs) no
 * ganaba la carrera del minuto muerto. Best-effort: timeout/cierre del padre no
 * mata a los hijos (ejecución sobrevive al corte del caller — verificado E1).
 * @private
 */
function _wzSelfFetchAll_(payloads) {
  try {
    if (!payloads || !payloads.length) return;
    var url = WIZARD_EXEC_URL_;
    try { var u = ScriptApp.getService().getUrl(); if (u) url = u; } catch (eU) { /* fallback const */ }
    var reqs = payloads.map(function(pl) {
      return {
        url: url, method: 'post', contentType: 'text/plain',
        payload: JSON.stringify(Object.assign({ action: 'warmBundle', _hp: '' }, pl)),
        followRedirects: false, muteHttpExceptions: true,
      };
    });
    UrlFetchApp.fetchAll(reqs);
  } catch (e) { Logger.log(redact_('[_wzSelfFetchAll_] non-fatal — ' + (e && e.message))); }
}

/**
 * SPEC-WIZ-WARMUP-V2.2 (2026-06-12, log real de Diego 15:06) — SINGLE-FLIGHT:
 * cuando el usuario clica ANTES de que el warm termine (click a los 26s del kick),
 * el camino vivo NO debe duplicar el trabajo del warm (la estampida multiplicaba
 * la latencia: hydrate 73,7s, initiate(read) 37-49s x3). Si hay un warm COCINANDO
 * este token (marcador wzck_*), el vivo ESPERA su resultado (sondeo del cache cada
 * 2s, con tope) en vez de competir. Marcador caído sin resultado o timeout → vivo.
 * @returns {?string} serialized del cache o null (→ camino vivo)
 * @private
 */
function _wzAwaitWarm_(markerKey, cacheKey, maxMs) {
  try {
    var cache = CacheService.getScriptCache();
    if (!cache.get(markerKey)) return null;
    Logger.log('[WZCACHE] single-flight: esperando warm en curso (' + markerKey.slice(0, 12) + '…)');
    var t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      Utilities.sleep(2000);
      var raw = _wzCacheGetChunked_(cache, cacheKey);
      if (raw) return raw;
      if (!cache.get(markerKey)) return null;
    }
  } catch (e) { /* best-effort → vivo */ }
  return null;
}

/**
 * Pase interno single-use (TTL 300s) para una fase hija del warm. Server-minted
 * (jamás derivable por el cliente); consumido en warmBundle_ al primer uso.
 * @private
 */
function _mintWarmPass_(item) {
  try {
    var pass = generateUuid_();
    CacheService.getScriptCache().put('wzwp_' + pass, JSON.stringify(item), 300);
    return pass;
  } catch (e) { return null; }
}

/** Guarda `serialized` en N trozos (<90KB) + clave _meta. TTL en segundos. Best-effort.
 *  (port verbatim de _enr_docCachePutChunked_, código-de-oro KMS signing-docs.gs) */
function _wzCachePutChunked_(cache, key, serialized, ttl) {
  try {
    var CH = 90000;
    var n = Math.ceil(serialized.length / CH);
    if (n < 1 || n > 12) return false;   // >~1MB: no cachear (degradación al camino vivo)
    var obj = {}; obj[key + '_meta'] = String(n);
    for (var i = 0; i < n; i++) obj[key + '_' + i] = serialized.substr(i * CH, CH);
    cache.putAll(obj, ttl || 1800);
    return true;
  } catch (e) { return false; }
}

/** Reensambla el serialized desde los trozos. null si miss/expirado (cualquier trozo ausente).
 *  (port verbatim de _enr_docCacheGetChunked_, código-de-oro KMS signing-docs.gs) */
function _wzCacheGetChunked_(cache, key) {
  try {
    var meta = cache.get(key + '_meta');
    if (!meta) return null;
    var n = Number(meta); if (!n || n < 1) return null;
    var keys = []; for (var i = 0; i < n; i++) keys.push(key + '_' + i);
    var parts = cache.getAll(keys);
    var s = '';
    for (var j = 0; j < n; j++) { var p = parts[key + '_' + j]; if (p == null) return null; s += p; }
    return s;
  } catch (e) { return null; }
}

// ═══════════════════════════════════════════════════════════════════════════════
// ①97 RUMBO CORREGIDO (Diego, 2026-09-12) — LA COPIA VIVE EN LA ScriptCache, Y PUNTO
// ═══════════════════════════════════════════════════════════════════════════════
//
// ⛔ **AQUÍ VIVIÓ UN ALMACÉN DURABLE EN DRIVE, Y NO VUELVE.** Se construyó la noche del
// 2026-09-11/12 como segunda capa debajo de `ScriptCache` (`_wzHydLeerConDurable_`,
// `_almacenDurableGuardar_`/`_almacenDurableLeer_`/`_almacenDurableBorrarClave_` +
// `manual_diagAlmacenDurable`), y Diego corrigió el rumbo a la mañana siguiente: *«Se debe
// guardar en el caché de GAS. No son tantos datos, son unas cuantas filas de varias
// tablas.»*
//
// **Y no era solo que sobrara: METÍA UNA LECTURA DE DRIVE EN EL CAMINO MÁS CALIENTE.**
// `_wzHydLeerConDurable_` se llamaba en CADA hidratación y en CADA resolución de identidad
// desde el espejo; con la `ScriptCache` fría eso son, por llamada, abrir la carpeta de
// Drive (o CREARLA si la propiedad no estaba) más un `getFilesByName` — dentro de la
// petición que una familia está esperando. Y una copia guardada en Drive **sobrevive al
// desalojo del caché pero también a `_wzCacheInvalidate_`**, que solo sube la versión: el
// fichero se queda ahí, y el único motivo por el que no se sirve viejo es que la
// comprobación de versión lo descarta. Un almacén que solo es correcto porque otro control
// lo salva es un almacén que sobra.
//
// **Lo que lo sustituye**: la copia la mantiene caliente el DISPARADOR DE ESTE PROYECTO
// (`espejoRefrescarCopias`, §"EL ESPEJO PERMANENTE" más abajo), que le PIDE al KMS los
// datos de las solicitudes vivas y los escribe en esta misma `ScriptCache`, bajo la MISMA
// clave que lee la recuperación. El KMS ya no empuja nada ni tiene disparador ninguno.
//
// ⚠️ **La carpeta de Drive que llegó a crearse NO se borra desde aquí**: puede contener
// copias de familias reales y borrar datos del colegio lo decide Diego (`CLAUDE.md` §"Las
// filas existentes NUNCA frenan un cambio de modelo"). Se queda huérfana, sin ningún
// lector, y se retira a mano cuando él lo diga.

/**
 * WIZARD-CACHE — invalida hyd/adm del token tras CUALQUIER escritura del grupo
 * (NUNCA servir stale tras un write). Borrar la clave _meta basta: el get troceado
 * devuelve null sin meta. Los docs (PDFs del paquete, inmutables) no se invalidan
 * aquí — si el KMS regenera el paquete cambian los file_id (clave distinta).
 * @private
 */
function _wzCacheInvalidate_(resumeToken, motivo) {
  // V2.4: las claves ya no llevan token — la invalidación canónica es BUMPAR la
  // live_version del grupo (todas las entradas guardan v y una v vieja es MISS).
  // El gate del writer ya pobló el memo del token → resolver el grupo es ~0ms.
  //
  // `0º.quinquagies` B — el `motivo` es OPCIONAL y dice QUÉ escribió este handler, para tirar
  // solo las copias que ese dato toca. **Sin motivo se tiran las CINCO, igual que ayer**: quien
  // no lo declare no se rompe, solo no se ahorra. El mapa motivo→clases vive en UN solo sitio
  // (`WZ_CLASES_POR_MOTIVO_`), el mismo que traduce el aviso del KMS — dos mapas divergirían.
  try {
    if (!resumeToken) return;
    var gid = requireResumeTokenMemo_({ resume_token: String(resumeToken).trim() });
    if (gid) _bumpLiveStateVersion_(gid, motivo ? _wzClasesDelMotivo_(motivo) : null);
  } catch (e) { /* best-effort */ }
}

/**
 * ⛔ REGLA 3 (Diego, 2026-09-23) — CUANDO EL TUTOR ESCRIBE, EL ASISTENTE **ACTUALIZA** SU
 * COPIA; HASTA HOY SOLO LA TIRABA.
 *
 * Cita literal: *«Si alguien desde el UI del wizard modifica algo de esa solicitud se
 * actualiza en el backend del wizard y, cuando sea necesario, se le manda al KMS.»* La
 * segunda mitad estaba hecha (se le manda al KMS); la primera no: los once escritores
 * llamaban a `_wzCacheInvalidate_`, que SUBE LA VERSIÓN y ahí se acaba — la copia vieja
 * queda marcada y el tutor que acaba de escribir paga el viaje entero la próxima vez que
 * el asistente la necesita. **Invalidar NO es actualizar.**
 *
 * ⛔ **EL MOLDE NO SE INVENTA: SE COPIA DE `enr_notifyWizardLiveState_` (KMS), que ya hace
 * esto para el otro lado — BUMPA PRIMERO, ARCHIVA DESPUÉS.** Aquí el bump ya ocurrió: lo
 * hizo `_wzCacheInvalidate_` al PRINCIPIO del manejador, antes de salir hacia el KMS (y ahí
 * se queda: moverlo dejaría servir algo viejo si la escritura revienta a medias). Esto es
 * la segunda mitad, y por eso se llama al FINAL.
 *
 * ⛔⛔ **LA BARANDILLA QUE MANDA SOBRE LA VELOCIDAD — Y ES LA RAZÓN DE QUE ESTO NO SE APLIQUE
 * EN LOS ONCE SITIOS: EL ASISTENTE ENCOLA.** Seis de los once escritores le piden al KMS que
 * APUNTE el trabajo (`{ok:true, queued:true}`) y contestan antes de que nada se haya escrito
 * — la cola tarda entre 62 y 266 s (medido, `kis-app/CLAUDE.md`). Rehacer la copia ahí
 * traería del KMS **la foto de ANTES del cambio** y la archivaría **sellada con la versión de
 * AHORA**: lo viejo servido como nuevo, y el tutor viendo desaparecer lo que acaba de
 * escribir. Por eso:
 *
 *   **SI EL KMS NO HA CONFIRMADO LA ESCRITURA, NO SE REHACE NADA** — se deja exactamente el
 *   comportamiento de hoy (marcada vieja, viaje al entrar), que es lento pero HONESTO.
 *
 * Y la confirmación **NO se decide por una lista de nombres escrita a mano**: se LEE de lo
 * que contestó el KMS. `queued === true` ⇒ no ha escrito. Un manejador nuevo que encole
 * hereda la guarda sin que nadie se acuerde de añadirlo a ninguna lista.
 *
 * ⛔ **LA COPIA SALE SIEMPRE DEL KMS, JAMÁS DE LO QUE EL TUTOR TECLEÓ.** Parchear la copia
 * con lo que se acaba de mandar sería gratis y sería mentira: el KMS DESCARTA filas
 * (`rechazadas_por_quien_puede_contestar`, `rechazadas_por_formato_no_declarado`,
 * `neae_vaciado_no_declarado`…) y esos descartes son DEFINITIVOS — la familia estaría viendo
 * como guardado algo que el colegio rechazó.
 *
 * ⛔ **NI UN ESCRITOR NUEVO, NI UNA CACHÉ NUEVA, NI UN CANAL NUEVO.** Se pide por la MISMA
 * acción que usa el camino vivo cuando falla la copia (`enr.hydrateApplication`), se archiva
 * con el escritor ÚNICO (`_espejoGuardarCopia_`) y bajo la clave EXACTA que calcula
 * `hydrateSession_` — la del tutor QUE OPERA, porque la copia va por (expediente × TUTOR) y
 * nunca lleva los datos del otro (DL-E49 §2). Se archiva el payload **CRUDO** del KMS, igual
 * que el write-through del camino vivo: las adaptaciones (preguntas, fechas, reapertura) las
 * aplica `hydrateSession_` a los dos orígenes por igual.
 *
 * ⛔ **UNA ESCRITURA POR MEDIO CANCELA EL ARCHIVO.** Entre que se pide la copia y se archiva
 * puede haber entrado otro guardado (y su bump). `_espejoGuardarCopia_` sella con la versión
 * QUE HAYA AHORA, así que archivar entonces sellaría como nueva una copia anterior a ese otro
 * cambio. Se mira la versión antes y después: si se movió, **no se archiva** y la copia queda
 * marcada vieja — que es el comportamiento de hoy, nunca un dato incorrecto servido.
 *
 * ⛔ **SOLO GUARDA.** Quién puede LEER la copia no cambia ni un ápice: el código de un solo
 * uso (②27), KAL-4, el candado de datos personales y el recorte por tutor siguen igual. Y es
 * **best-effort absoluto**: la escritura del tutor YA está hecha y nada de aquí puede
 * tumbarla — cualquier fallo se registra y se devuelve la respuesta del KMS tal cual.
 *
 * @param {Object} p                 el cuerpo del manejador (token, `n`, `recovered_email`, idioma).
 * @param {*}      respuestaDelKms   lo que contestó el KMS a la escritura. `queued:true` ⇒ no confirmada.
 * @returns {{rehecha:boolean, motivo:string}} solo para el registro y para la red de comprobación.
 * @private
 */
function _wzCopiaAlDia_(p, respuestaDelKms) {
  var fuera = function (motivo) { return { rehecha: false, motivo: motivo }; };
  try {
    var token = (p && p.resume_token) ? String(p.resume_token).trim() : '';
    if (!token) return fuera('SIN_ENLACE');

    // ⛔ LA BARANDILLA, ANTES DE NADA: sin confirmación del KMS no se rehace nada.
    if (!respuestaDelKms || typeof respuestaDelKms !== 'object') return fuera('SIN_RESPUESTA');
    if (respuestaDelKms.queued === true) return fuera('ENCOLADA');

    var gid = requireResumeTokenMemo_({ resume_token: token });
    if (!gid) return fuera('SIN_EXPEDIENTE');

    // La clave se calcula con el `n`/`recovered_email` CRUDOS del cuerpo, EXACTAMENTE como la
    // calcula `hydrateSession_`. Una clave distinta no la lee nadie.
    var clave = _wzCacheKey_('hyd', gid + '_' + _wzN_(p && p.n, p && p.recovered_email));

    var vAntes = _versionDeClase_(gid, 'hyd');
    var pedidaEn = new Date().toISOString();

    // El MISMO resolvedor de identidad que usa el camino vivo (`effectiveRecoveredEmail_`),
    // con la cabecera que la puerta de este mismo manejador ya dejó en memoria.
    var effRecovered = null;
    try {
      effRecovered = effectiveRecoveredEmail_(
        token, p && p.recovered_email, p && p.n, _expedienteDelToken_(token).fila);
    } catch (eId) { effRecovered = null; }

    var data = kmsProxy_('enr.hydrateApplication', {
      resume_token:    token,
      recovered_email: effRecovered || null,
      language:        (p && p.language) ? String(p.language).trim() : null,
    });
    if (!data || typeof data !== 'object') return fuera('SIN_COPIA');

    if (data.group) data.group.resume_token = token;   // F-02 — el de este tutor, no el de la ficha

    // Otro guardado se coló mientras pedíamos: lo que traemos ya no es lo último.
    if (_versionDeClase_(gid, 'hyd') !== vAntes) return fuera('OTRA_ESCRITURA_POR_MEDIO');

    if (!_espejoGuardarCopia_(CacheService.getScriptCache(), gid, null, data,
          { claveYa: clave, calculadaEn: pedidaEn })) {
      return fuera('NO_ARCHIVADA');
    }
    Logger.log('[_wzCopiaAlDia_] copia rehecha tras escribir — grupo=' +
      String(gid).slice(0, 8) + '…');
    return { rehecha: true, motivo: 'REHECHA' };
  } catch (e) {
    try { Logger.log(redact_('[_wzCopiaAlDia_] non-fatal — ' + ((e && e.message) || e))); } catch (_eL) {}
    return fuera('ERROR');
  }
}

/**
 * WIZARD-CACHE — transporte en LOTE al KMS (UrlFetchApp.fetchAll): GAS no tiene fetch
 * paralelo entre llamadas kmsProxy_ secuenciales; fetchAll sí concurre los pulls de
 * documentos del warm. URL/bearer/envelope/parse VERBATIM de kmsProxy_ (mismo
 * contrato); SOLO lo usa el warm (best-effort: cualquier fallo → null en esa posición).
 * @param {Array<{action:string, payload:Object}>} calls
 * @returns {Array<Object|null>} data del KMS por posición (null si falló)
 * @private
 */
function _wzKmsFetchAll_(calls) {
  try {
    var props        = PropertiesService.getScriptProperties();
    var kmsUrl       = props.getProperty('KMS_DEPLOYMENT_URL');
    var serviceToken = props.getProperty('QB_SERVICE_TOKEN');
    if (!kmsUrl || !serviceToken || !calls || !calls.length) {
      return (calls || []).map(function() { return null; });
    }
    var bearer = ScriptApp.getOAuthToken();
    var reqs = calls.map(function(c) {
      var puerta = _puertaDeLaAccion_(c.action);
      return {
        url:                puerta ? puerta.url : kmsUrl,
        method:             'post',
        contentType:        'text/plain',
        headers:            { Authorization: puerta ? _bearerDe_(puerta) : 'Bearer ' + bearer },
        payload:            JSON.stringify({
          action:    c.action,
          payload:   Object.assign({ service_token: serviceToken }, c.payload || {}),
          requestId: generateUuid_(),
        }),
        followRedirects:    true,
        muteHttpExceptions: true,
      };
    });
    _dbgEv_('kms_call_batch', calls.map(function(c) { return c.action; }).join(','));
    var tFA = Date.now();
    var resps = UrlFetchApp.fetchAll(reqs);
    _dbgEv_('kms_resp_batch', (Date.now() - tFA) + 'ms');
    return resps.map(function(r) {
      try {
        if (r.getResponseCode() !== 200) return null;
        var j = JSON.parse(r.getContentText());
        return (j && j.success === true) ? j.data : null;
      } catch (e) { return null; }
    });
  } catch (e) {
    Logger.log(redact_('[_wzKmsFetchAll_] non-fatal — ' + (e && e.message)));
    return (calls || []).map(function() { return null; });
  }
}

/**
 * V2.3 (log Diego 16:59 — initiateSigningRead 71,5s: el warm cocinaba members
 * DESPUÉS del hydrate y el usuario llegaba al paso 10 antes) — fase HIJA 'mem':
 * members + bytes del paquete SIN depender del hydrate. Identidad resuelta
 * wizard-side por el MISMO camino lazy de getDocument_ (effectiveRecoveredEmail_
 * → resolveGuardianForRecovery_ → resolveGuardianSigningContext_); pre-AD o sin
 * sesión → no-op limpio. Marca wzck_mem para el single-flight del vivo.
 * @private
 */
function _warmMembersDocsPhase_(it) {
  var out = { ok: false, members: 0, docs: 0, ms: 0 };
  var t0 = Date.now();
  var token = String(it.t || '').trim();
  var cache = CacheService.getScriptCache();
  try {
    try { assertValidUuid_(token, 'resume_token'); } catch (eV) { return out; }
    var groupId = requireResumeTokenMemo_({ resume_token: token });
    if (cache.get(_wzCacheKey_('mem', _sufijoCopiaDelPaquete_(groupId, null)) + '_meta')) { out.ok = true; return out; }
    try { cache.put('wzck_mem_' + groupId, '1', 240); } catch (eM) {}
    var effEmail = effectiveRecoveredEmail_(token, it.e || null, it.n || null);
    var guardianId = effEmail ? resolveGuardianForRecovery_(token, effEmail) : null;
    // ②17: las filas de firma las sirve el KMS (acotadas al expediente del token), no
    // AppSheet. Sin ellas el resolvedor devuelve null — mismo comportamiento de antes
    // ante una lectura fallida: pre-AD o sin sesión, nada que calentar.
    // ★ CLI 468 — AQUÍ SE SIGUE COCINANDO LA SESIÓN PRIMARIA A PROPÓSITO, y es lo honesto: el
    // calentamiento corre ANTES de que el tutor abra la pantalla, así que **todavía no hay hijo
    // elegido** que pasarle; inventarse uno sería peor que no adivinar.
    // ⛔ LO QUE CAMBIA NO ES LO QUE COCINA, SINO QUE SU CLAVE LO DIGA: lo que deja cebado va bajo
    // la clave SIN selección (`_claveMemoTokenDeFirma_(…, null)` y `_sufijoCopiaDelPaquete_` sin
    // payload), que es **exactamente** la que leen los caminos sin selección ⇒ el clic de siempre
    // sigue encontrando su copia; y en cuanto el tutor elige un hermano la clave YA NO CASA y
    // `getDocument_` / `initiateSigningSession_` van al camino vivo en vez de servirle el paquete
    // del primero. **Resuelve con uno y memoiza con ESE mismo**, que es lo único que no vale
    // romper aquí.
    // ⚠️ Lo que esto cuesta, dicho: una familia con DOS hermanos admitidos paga la resolución en
    // vivo también para el primero (su clave lleva selección y el cebado no). Es el precio de que
    // nadie reciba el paquete de su hermano, y se paga una vez por hijo (TTL 300 s).
    var firmaKms = _datosDeFirmaDelExpediente_(token);
    var sctx = (guardianId && firmaKms)
      ? resolveGuardianSigningContext_(groupId, guardianId, firmaKms.sessions, firmaKms.signersBySession)
      : null;
    var signingToken = (sctx && sctx.signing_token) || null;
    if (signingToken) {
      // V2.4.1 (gap de 24,5s en getDocument, _dbg Diego 17:33): cebar el memo del
      // token de firma (docsigntok_) — la MISMA clave que el resolver lazy de
      // getDocument_ — para que servir bytes no re-pague la cadena de identidad.
      try {
        cache.put(_claveMemoTokenDeFirma_(groupId, guardianId, null), signingToken, 300);
      } catch (eTk) { /* best-effort */ }
      var prep = kmsProxy_('enr.initiateSigningSession', { signing_token: signingToken, create_only: true }) || {};
      var members = prep.members || [];
      out.members = members.length;
      if (members.length) {
        _wzCachePutChunked_(cache, _wzCacheKey_('mem', _sufijoCopiaDelPaquete_(groupId, null)),
          JSON.stringify({ v: _versionDeClase_(groupId, 'mem'), data: prep }), 1800);
        var pendientes = members.map(function(m) { return m && m.file_id; }).filter(Boolean)
          .filter(function(fid) { return !cache.get(_wzCacheKey_('doc', fid) + '_meta'); });
        if (pendientes.length) {
          var results = _wzKmsFetchAll_(pendientes.map(function(fid) {
            return { action: 'enr.serveSigningDocument', payload: { signing_token: signingToken, file_id: fid } };
          }));
          pendientes.forEach(function(fid, i) {
            var d = results[i];
            if (d && d.base64 && _wzCachePutChunked_(cache, _wzCacheKey_('doc', fid),
              JSON.stringify(Object.assign({ g: groupId }, d)), 21600)) out.docs++;
          });
        }
      }
    }
    out.ok = true;
  } catch (e) {
    Logger.log(redact_('[_warmMembersDocsPhase_] non-fatal — ' + (e && e.message)));
  }
  try { cache.remove('wzck_mem_' + (typeof groupId !== 'undefined' && groupId ? groupId : token)); } catch (eR) {}
  out.ms = Date.now() - t0;
  Logger.log('[WZCACHE] warm mem done ' + JSON.stringify(out));
  return out;
}

/**
 * `0º.vicies.quinquies` (2026-08-22) — CALCULA la simulación del paso 7 (el motor
 * caro del KMS, `enr.simularCuotas`, ~89 s con el memo de `0º.vicies.ter`) y la deja
 * en caché — SIEMPRE. Es el ÚNICO sitio que escribe `wz_sim_<groupId>`; tanto el
 * calentado de fondo (`_warmSimularCuotasPhase_`) como el camino en vivo
 * (`simularCuotas_`, cuando su caché no vale) llaman AQUÍ — nunca cada uno a su
 * manera, para que no puedan divergir.
 *
 * El KMS devuelve la HUELLA junto con la simulación (`enr_huellaDeLaSimulacion_`,
 * DERIVADA de las circunstancias que el centro declaró — nunca una lista escrita a
 * mano); aquí solo se guarda tal cual.
 *
 * @param {string} groupId
 * @param {string} resumeToken
 * @returns {Object} la respuesta de `enr.simularCuotas` (byte-idéntica a la de hoy)
 * @private
 */
function _wzComputeYCachearSimulacion_(groupId, resumeToken) {
  var data = kmsProxy_('enr.simularCuotas', { resume_token: resumeToken });
  try {
    _wzCachePutChunked_(CacheService.getScriptCache(), _wzCacheKey_('sim', groupId),
      JSON.stringify({ v: _versionDeClase_(groupId, 'sim'), huella: (data && data.huella) || null, data: data }),
      1800);
  } catch (eC) { /* best-effort: el cálculo ya se hizo, solo falla guardarlo */ }
  return data;
}

/**
 * FASE HIJA 'sim' del precalentado (`0º.vicies.quinquies`) — calienta de fondo la
 * simulación de cuotas del paso 7, CONCURRENTE e independiente del hydrate, mismo
 * criterio que la fase 'mem' (`_warmMembersDocsPhase_`, arriba): lo caro de esta
 * fase (~89 s) no puede retrasar lo que ya calienta la fase 'kms'.
 *
 * Marca `wzck_sim_<groupId>` mientras trabaja (para que dos disparos del mismo
 * enlace no calculen la misma simulación dos veces a la vez). Antes de recalcular,
 * si ya hay algo cacheado se le pregunta la HUELLA al camino barato (mismo criterio
 * que `simularCuotas_`: `v` casa ⇒ sigue valiendo sin preguntar nada; `v` no casa ⇒
 * se pregunta la huella) — si sigue valiendo, sale sin recalcular, para que una
 * familia que pide un segundo enlace ("guardar y seguir luego") no vuelva a pagar
 * un ensayo que su última edición no cambió.
 *
 * Best-effort SIEMPRE: un fallo aquí no le impide a la familia ver su simulación —
 * simplemente la pagará ella al llegar al paso 7, como hoy.
 *
 * @param {{t:string}} it
 * @returns {{ok:boolean, ms:number}}
 * @private
 */
function _warmSimularCuotasPhase_(it) {
  var out = { ok: false, ms: 0 };
  var t0 = Date.now();
  var token = String((it && it.t) || '').trim();
  var cache = CacheService.getScriptCache();
  var groupId;
  try {
    try { assertValidUuid_(token, 'resume_token'); } catch (eV) { return out; }
    groupId = requireResumeTokenMemo_({ resume_token: token });

    var yaCaliente = false;
    try {
      var raw = _wzCacheGetChunked_(cache, _wzCacheKey_('sim', groupId));
      if (raw) {
        var env = JSON.parse(raw);
        if (env && env.data && env.huella) {
          if (env.v === _versionDeClase_(groupId, 'sim')) {
            yaCaliente = true;
          } else {
            var chequeo = kmsProxy_('enr.huellaDeSimulacion', { resume_token: token });
            yaCaliente = !!(chequeo && chequeo.huella && chequeo.huella === env.huella);
          }
        }
      }
    } catch (eChk) { yaCaliente = false; }  // sin certeza de que siga valiendo → recalcula
    if (yaCaliente) { out.ok = true; return out; }

    if (cache.get('wzck_sim_' + groupId)) { out.ok = true; return out; } // ya en marcha
    try { cache.put('wzck_sim_' + groupId, '1', 300); } catch (eM) { /* best-effort */ }
    _wzComputeYCachearSimulacion_(groupId, token);
    out.ok = true;
  } catch (e) {
    Logger.log(redact_('[_warmSimularCuotasPhase_] non-fatal — ' + (e && e.message)));
  }
  try { cache.remove('wzck_sim_' + (groupId || token)); } catch (eR) { /* best-effort */ }
  out.ms = Date.now() - t0;
  Logger.log('[WZCACHE] warm sim done ' + JSON.stringify(out));
  return out;
}

function warmEntryBundle_(resumeToken, recoveredEmail, lang, nParam, groupIdParam, opciones) {
  // ★ «El enlace entra sin esperar» (2026-09-14) — `opciones.refrescar` = **rehacer la copia
  // con lo que hay en la base AHORA**, sin reusar la que hubiera. Lo pide SOLO el precalentado
  // que nace de un envío de enlace (especificación de Diego: *«aprovechas para mover el caché y
  // refrescarlo con los últimos datos de la BD de esa solicitud»*). Sin la opción, el
  // comportamiento es byte-idéntico al de siempre: si hay copia válida, se reusa.
  var _refrescar = !!(opciones && opciones.refrescar);
  var out = { ok: false, hydrate: false, admission: false, resume: false, members: 0, docs: 0, ms: 0 };
  var t0 = Date.now();
  try {
    if (!resumeToken) return out;
    var token = String(resumeToken).trim();
    try { assertValidUuid_(token, 'resume_token'); } catch (eV) { return out; }
    var tPrev = token.slice(0, 8) + '…';
    var cache = CacheService.getScriptCache();
    // V2.4: claves estables — gid del caller (warmSession_ ya gateó) o memo.
    var gidW = groupIdParam || requireResumeTokenMemo_({ resume_token: token });
    var nW = _wzN_(nParam, recoveredEmail);
    // V2.2 single-flight: marca "cocinando" para que el camino vivo espere en vez
    // de competir. hyd cubre hydrate+admission; mem cubre members. Se retiran al
    // completar cada tramo (y caducan solos si esta ejecución muere).
    try { cache.put('wzck_hyd_' + gidW + '_' + nW, '1', 240); } catch (eM1) {}

    // (a) Hydrate completo → wz_hyd_<token>. El KMS tiene SU warm (L2) → pull barato
    //     si el job KMS corrió; si no, se paga UNA vez aquí (no en el click del usuario).
    var data = null;
    var cachedRaw = _refrescar ? null : _wzCacheGetChunked_(cache, _wzCacheKey_('hyd', gidW + '_' + nW));
    if (cachedRaw) {
      try {
        var envH = JSON.parse(cachedRaw);
        if (envH && envH.v === _versionDeClase_(gidW, 'hyd')) { data = envH.data; out.hydrate = true; }
      } catch (e) { data = null; }
    }
    if (!data) {
      var tH = Date.now();
      data = kmsProxy_('enr.hydrateApplication', {
        resume_token:    token,
        recovered_email: recoveredEmail || null,
        language:        lang || null,
      }) || {};
      // ★ 2026-09-14 — SE ARCHIVA POR EL ESCRITOR ÚNICO (`_espejoGuardarCopia_`), no con un
      // `put` propio. Aquí vivía un TERCER escritor de la MISMA copia, y ya había divergido en
      // el plazo: guardaba 30 min donde el espejo y el write-through del camino vivo guardan
      // `ESPEJO_HYD_TTL_S_` (6 h). Una copia que caduca a los 30 min deja de estar para el clic
      // que llega después — que es justo lo que este precalentado existe para evitar.
      out.hydrate = _espejoGuardarCopia_(cache, gidW, null, data,
        { claveYa: _wzCacheKey_('hyd', gidW + '_' + nW) });
      Logger.log('[WZCACHE] warm hyd token=' + tPrev + ' cached=' + out.hydrate + ' refrescado=' + _refrescar + ' ms=' + (Date.now() - tH));
    }

    var groupId     = (data && data.group && data.group.enrollment_group_id) || null;
    var guardianPid = (data && data.recovered_guardian_person_id) || null;

    // (b) signing_token del guardian — del signing_context del hydrate (fila
    //     _signer_row, KMS wizard-datalayer.gs); segunda vía: el resolvedor de este
    //     backend, que desde ②17 lee las MISMAS filas del KMS (mismo camino que el lazy
    //     resolver de getDocument_). Pre-AD/sin sesión → null → sin docs (OK).
    var sctxH = (data && data.signing_context) || null;
    var signingToken = (sctxH && sctxH._signer_row && sctxH._signer_row.signing_token) || null;
    var sessionId    = (sctxH && sctxH.session_id) || null;
    var signerId     = (sctxH && sctxH.signer_id) || null;
    // `0º.tricies.novemtricies` (b), 2026-09-08: mismo `entity_id` que
    // `resolveGuardianSigningContext_`/`resolveSigningContextFromSession_` — el hydrate
    // del KMS (`sctxH`) es otra forma y hoy no lo trae; el resolvedor local (`sctxW`) sí,
    // desde este mismo cambio. Sin él, degrada a `null` — el cliente ya sabe tratarlo.
    var entityId = (sctxH && sctxH.entity_id) || null;
    if (!signingToken && groupId && guardianPid) {
      try {
        var firmaW = _datosDeFirmaDelExpediente_(token);
        var sctxW = firmaW
          ? resolveGuardianSigningContext_(groupId, guardianPid, firmaW.sessions, firmaW.signersBySession)
          : null;
        if (sctxW && sctxW.signing_token) {
          signingToken = sctxW.signing_token;
          sessionId    = sctxW.session_id;
          signerId     = sctxW.signer_id;
          entityId     = sctxW.entity_id || entityId;
        }
      } catch (eS) { /* pre-AD o sin sesión: nada que calentar */ }
    }

    // (c) admission → wz_adm_<token>, con la versión liveState WIZARD-side: el pulse
    //     getLiveStateVersion sigue gobernando el refresh (si la versión sube, el
    //     servido invalida y va al vivo). signing_context en la SHAPE del wizard
    //     (resolveGuardianSigningContext_: {signer_id, session_id, guardian_person_id,
    //     signing_token}) — paridad de contrato con getAdmissionState_ live.
    if (data && data.admission && groupId) {
      var admSrc = data.admission;
      var admEntry = {
        v: _versionDeClase_(groupId, 'adm'),
        n: String(nParam || ''),
        admission: (function () {
          // DL-E41 ★ ACOTACIÓN — del KMS se toman los HECHOS (fase, etiqueta de la fase,
          // estado de la firma); las TRES banderas de pantalla las deriva ESTE cliente con
          // su lector único. Antes se copiaban del KMS (`!!admSrc.signing_available`, etc.)
          // mientras el pulse las calculaba aquí: dos cálculos del mismo dato que YA
          // divergían en `signing_available`, y ese campo abre el avance 7→8.
          var ctx = (signingToken && guardianPid) ? {
            signer_id:          signerId || null,
            session_id:         sessionId || null,
            guardian_person_id: guardianPid,
            signing_token:      signingToken,
            entity_id:          entityId || null,
          } : null;
          var d = derivarPantallaAdmision_(admSrc.state_code || null,
                                           admSrc.signing_status || null, ctx);
          return {
            state_code:        admSrc.state_code || null,
            state_label:       admSrc.state_label || null,
            // ⭐ 2026-08-27 — LOS HECHOS POR HIJO llegan al navegador. Se calculaban desde el
            // 24-08 y los tiraba esta lista blanca de campos, aquí y en las otras cuatro.
            // ⛔ Se DESCARTA a propósito el `signing_status` por hijo que manda el KMS: el pulso
            // no sabe producirlo hoy (`resolveSigningStatus_` es de grupo y no acepta acotar a un
            // expediente), y un campo que existe por un camino y no por el otro es una trampa
            // para quien lo lea después. Que lo produzcan los dos, o no lo produzca ninguno.
            // ★ CLI 403: la lista blanca CONSERVA los `pasos` por hijo que el KMS hydrate ya computó
            // (`data.admission.por_alumno[].pasos`), sin los cuales el selector del tramo 8-11 no
            // sabría qué pantalla le falta a cada hijo. Si no vienen (tutor sin resolver, KMS viejo),
            // el campo queda ausente — byte-idéntico a antes.
            por_alumno:        Array.isArray(admSrc.por_alumno) ? admSrc.por_alumno.map(function(a) {
                                 var o = { enrollment_id: a.enrollment_id || null,
                                           applicant_person_id: a.applicant_person_id || null,
                                           state_code: a.state_code || null,
                                           state_label: a.state_label || null };
                                 if (a.pasos) o.pasos = a.pasos;
                                 // ★ v1019: la lista blanca conserva `firma_abierta` (booleano del KMS).
                                 if (typeof a.firma_abierta === 'boolean') o.firma_abierta = a.firma_abierta;
                                 return o;
                               }) : [],
            firma_desbloqueada: admSrc.firma_desbloqueada === true,
            signing_status:    admSrc.signing_status || null,
            signing_context:   ctx,
            signing_ready:     d.signing_ready,
            signing_available: d.signing_available,
            editable:          d.editable,
          };
        })(),
      };
      // ★ CLI 467 — EL CALENTAMIENTO SIGUE COCINANDO LA SESIÓN PRIMARIA, Y ES LO HONESTO: aquí
      // todavía NO se sabe qué hijo va a elegir el tutor (ni siquiera ha abierto la pantalla), así
      // que inventarse uno sería peor. Esta clave (`gidW + '_' + nW`, SIN selección) es byte a byte
      // la que compone `_sufijoCopiaDelPulso_` cuando no hay selección ⇒ el clic sin seleccionar
      // sigue encontrando su copia, y en cuanto el tutor elige un hermano la clave YA NO CASA y el
      // pulso va al camino vivo en vez de servirle el contexto del primero.
      out.admission = _wzCachePutChunked_(cache, _wzCacheKey_('adm', gidW + '_' + nW), JSON.stringify(admEntry), 1800);
    }
    try { cache.remove('wzck_hyd_' + gidW + '_' + nW); } catch (eM2) {}
    try { cache.put('wzck_mem_' + gidW, '1', 240); } catch (eM3) {}

    // (d)+(e) members+docs: movidos a _warmMembersDocsPhase_ (fase hija propia,
    // V2.3 — el paso 10 no debe esperar al hydrate). Aquí solo si este caller
    // llegó con signingToken ya resuelto y la fase mem no corrió aún.
    if (signingToken && !cache.get(_wzCacheKey_('mem', _sufijoCopiaDelPaquete_(gidW, null)) + '_meta')) {
      var members = [];
      try {
        var prep = kmsProxy_('enr.initiateSigningSession', { signing_token: signingToken, create_only: true }) || {};
        members = prep.members || [];
        // SPEC-WIZ-WARMUP-V2 (2026-06-12): cachear la RESPUESTA create_only entera
        // (members/state) → el initiateSigningRead del Step 10 (45-48s e2e, #65)
        // sirve de aqui post-gates. SOLO la lectura create_only; el ACTO (initiate)
        // jamas toca cache (P222).
        if (prep && members.length && groupId) {
          _wzCachePutChunked_(cache, _wzCacheKey_('mem', _sufijoCopiaDelPaquete_(gidW, null)),
            JSON.stringify({ v: _versionDeClase_(gidW, 'mem'), data: prep }), 1800);
        }
      } catch (eM) {
        Logger.log(redact_('[WZCACHE] warm members FALLÓ token=' + tPrev + ' — ' + (eM && eM.message)));
      }
      out.members = members.length;
      try { cache.remove('wzck_mem_' + token); } catch (eM4) {}

      var pendientes = [];
      members.forEach(function(m) {
        var fid = m && m.file_id;
        if (!fid) return;
        if (cache.get(_wzCacheKey_('doc', fid) + '_meta')) return; // ya caliente
        pendientes.push(fid);
      });
      if (pendientes.length) {
        var tD = Date.now();
        var results = _wzKmsFetchAll_(pendientes.map(function(fid) {
          return { action: 'enr.serveSigningDocument', payload: { signing_token: signingToken, file_id: fid } };
        }));
        pendientes.forEach(function(fid, i) {
          var d = results[i];
          if (d && d.base64) {
            if (_wzCachePutChunked_(cache, _wzCacheKey_('doc', fid),
              JSON.stringify(Object.assign({ g: gidW }, d)), 21600)) out.docs++;
          }
        });
        Logger.log('[WZCACHE] warm docs token=' + tPrev + ' pedidos=' + pendientes.length +
                   ' cacheados=' + out.docs + ' ms=' + (Date.now() - tD));
      }
    }
    out.ok = true;
  } catch (e) {
    // Best-effort TOTAL (KAL-11: redactado). Nunca peor que hoy.
    Logger.log(redact_('[warmEntryBundle_] non-fatal — ' + (e && e.message)));
  }
  try {
    var cM = CacheService.getScriptCache();
    if (typeof gidW !== 'undefined' && gidW) {
      cM.remove('wzck_hyd_' + gidW + '_' + (typeof nW !== 'undefined' ? nW : '-'));
      cM.remove('wzck_mem_' + gidW);
    }
  } catch (eM5) { /* best-effort */ }
  out.ms = Date.now() - t0;
  Logger.log('[WZCACHE] warm bundle done ' + JSON.stringify(out));
  return out;
}

/**
 * SPEC-WIZ-WARMUP-V2 (2026-06-12) — ticket de warm opaco para la auto-invocación
 * concurrente del wizard a su propio /exec. El frontend NUNCA conoce el resume_token
 * nuevo (viaja solo por email), así que sendMagicLink_/initEnrollmentSession_ mintean
 * este ticket single-use (TTL 300s) que mapea SERVER-SIDE a los items de warm
 * [{t: resume_token, n: email_id, e: email destino, l: lang}]. El ticket NO es un
 * bearer de datos: solo dispara el warm (warmBundle_ devuelve conteos, jamás PII ni
 * tokens). KAL-7: viaja en el body JSON de la respuesta, nunca en URL; KAL-11: no se
 * loguea entero. Best-effort: si el mint falla, null → sin kick (camino vivo intacto).
 * @param {Array<{t:string,n:?string,e:?string,l:?string}>} items
 * @returns {string|null} ticket UUID o null
 * @private
 */
function _mintWarmTicket_(items) {
  try {
    if (!items || !items.length) return null;
    var ticket = generateUuid_();
    CacheService.getScriptCache().put('wzwt_' + ticket, JSON.stringify(items), 300);
    return ticket;
  } catch (e) { return null; }
}

/**
 * WIZ-ENUM (audit 2026-07-27) — respuesta CONSTANTE del servicio de recuperación
 * por email (`sendMagicLink_`, rama `primary_email`). Devuelve SIEMPRE la MISMA
 * forma exista o no una solicitud para ese email: `{sent:true, warm_ticket:<uuid>}`.
 *
 * Por qué el ticket también en el camino "sin grupo": si `warm_ticket` solo
 * apareciera cuando hay algo que precalentar, su PRESENCIA volvería a ser el
 * oráculo de existencia que este fix cierra. Cuando no hay nada que calentar se
 * mintea un ticket SEÑUELO — un ticket real (misma forma UUID, mismo TTL 300 s,
 * single-use en `warmBundle_`) cuya lista de items está VACÍA: no dispara ningún
 * warm, no toca ninguna sesión y no revela nada. `warmBundle_` responde `{ok:true}`
 * para señuelo y real por igual (ver su rama de ticket).
 *
 * @param {?string} [ticket] - ticket real ya minteado, si lo hubo.
 * @returns {{sent: boolean, warm_ticket: ?string}}
 * @private
 */
function _magicLinkConstantAck_(ticket) {
  var t = ticket || null;
  if (!t) {
    try {
      t = generateUuid_();
      CacheService.getScriptCache().put('wzwt_' + t, '[]', 300); // señuelo: 0 items
    } catch (e) { t = null; }
  }
  return { sent: true, warm_ticket: t };
}

/**
 * STUB de compatibilidad del mecanismo V1 (trigger one-shot, RETIRADO por
 * SPEC-WIZ-WARMUP-V2 2026-06-12 — el trigger de GAS no garantizaba arranque a
 * tiempo; log real de Diego: getDocument 38-46s en frío pese al "warm"). El warm
 * vivo es la auto-invocación concurrente al action `warmBundle` (fire-and-forget
 * del frontend con ticket; la ejecución invocada sigue viva server-side aunque el
 * caller corte — verificado 2026-06-12). Este stub solo absorbe triggers residuales
 * pre-deploy (se autoborra y NO hace trabajo). Eliminar en un deploy futuro.
 */
function wizardWarmTrigger() {
  try {
    ScriptApp.getProjectTriggers().forEach(function(tr) {
      if (tr.getHandlerFunction && tr.getHandlerFunction() === 'wizardWarmTrigger') {
        try { ScriptApp.deleteTrigger(tr); } catch (eD) {}
      }
    });
  } catch (eT) { /* best-effort */ }
  try { CacheService.getScriptCache().remove('wz_warmq'); } catch (eC) { /* limpia la cola V1 */ }
}

// ─── Entry points ─────────────────────────────────────────────────────────────

/**
 * Health check endpoint.
 * @param {Object} e - GAS event object
 * @returns {TextOutput}
 */
function doGet(e) {
  const estado = { status: 'ok', ts: new Date().toISOString() };
  // `?senal=puerta` ⇒ si este despliegue llega a la puerta propia. Sin él, lo de siempre.
  if (e && e.parameter && e.parameter.senal === 'puerta') Object.assign(estado, _senalDeLaPuerta_());
  const out = ContentService.createTextOutput(
    JSON.stringify(estado)
  ).setMimeType(ContentService.MimeType.JSON);
  return setCorsHeaders_(out);
}

/**
 * Main dispatcher. Routes on payload.action.
 * Rejects requests with a filled honeypot field.
 * @param {Object} e - GAS event object
 * @returns {TextOutput}
 */
function doPost(e) {
  // ④31 — cuánto tarda POR DENTRO, del primer instante al último, para poder restarlo
  // del tiempo de reloj que ve quien llama y separar el peaje del salto (§"El salto del
  // asistente al KMS…" en loop-backlog.md). Molde: `apiDispatch_` del KMS (`__perf.ms`).
  const _perfT0_ = Date.now();
  // TIMELINE DEL CORREO (2026-09-11) — el MISMO instante, visible desde `sendMagicLink_`
  // para poder decir cuánto pasa entre que la petición llega y el correo se pide. Una
  // asignación; ningún comportamiento cambia.
  _TRAZA_DOPOST_MS_ = _perfT0_;
  // MEDIDA 2 — ¿la ejecución llega a terminar? La marca de ENTRADA se escribe YA (no se
  // acumula en memoria) y la de SALIDA en el `finally` de abajo: una ejecución que muere
  // deja su entrada SIN cierre, y eso es exactamente lo que `manual_peticionesQueNoVolvieron`
  // devuelve. Fuera de la traza (apagada por defecto) esto no cuesta nada.
  var _petId = null;
  var _petOk = true;
  try {
    const payload = JSON.parse(e.postData.contents);
    _dbgStart_(payload); // DBG-TRACE: cronología server-side si _dbg:true
    // ★ D213 (2026-09-23) — EL `?n=` DE ESTA PETICIÓN, EN UN SOLO SITIO.
    // Con un enlace POR TUTOR, el KMS necesita saber DE QUIÉN es el enlace para poder
    // encontrar la solicitud cuando la casilla de la ficha ya lleva el del otro tutor. El
    // `n` viaja en el cuerpo de casi todas las peticiones del asistente, pero NO en todos
    // los cuerpos que este proceso compone hacia el KMS ⇒ se recuerda aquí, una vez, y lo
    // añade `kmsProxy_` a lo que manda. ⛔ Es un DISCRIMINADOR, nunca un permiso: el
    // expediente lo siguen derivando el token y la puerta (KAL-4), y un `n` que no case
    // con su ranura deniega igual.
    _N_DE_LA_PETICION_ = (payload && payload.n) ? String(payload.n).trim() : '';

    // Honeypot guard — bots fill hidden fields, humans don't
    if (payload._hp && payload._hp !== '') {
      return jsonResponse_({ ok: false, error: 'Forbidden' }, 403);
    }

    const action = payload.action;
    let result;

    // MEDIDA 2 — marca de ENTRADA. Va DESPUÉS de conocer la acción (para poder nombrarla) y
    // ANTES de cualquier trabajo, para que una ejecución que muere a mitad ya la tenga escrita.
    // Solo con la traza encendida: apagada, ni una escritura de más.
    if (_trazarActivo_()) _petId = _petMarcarEntrada_(action);

    // ①97 — el disparador del espejo se asegura AQUÍ, una vez cada varias horas y detrás
    // de una marca de caché (un `cache.get` de ~1 ms en la inmensa mayoría de peticiones).
    // Ver `_asegurarDisparadorDelEspejo_`: nunca propaga, nunca duplica.
    _asegurarDisparadorDelEspejo_();

    switch (action) {
      // ── DL-E15 actions (new canonical names) ────────────────────────────────
      // Legacy names are kept as aliases for transitional frontend compatibility.
      // ⛔ Abrir una solicitud NO tiene acción propia: entra por `sendMagicLink`, que contesta
      // SIEMPRE lo mismo. `initEnrollmentSession_` dice si ese correo ya tenía solicitud, así
      // que es de uso interno y no vuelve a este despachador (C2c, auditoría 2026-12-27).

      case 'resumeApplication':       // legacy alias

      // PERF: estado de admisión LIGERO para el pulse de firma (no relee el expediente).
      case 'getAdmissionState':       result = getAdmissionState_(payload);       break;

      case 'submitApplication':       // legacy alias
      case 'submitEnrollmentSession': result = submitEnrollmentSession_(payload); break;

      // ── Actions that keep their name (payload shape may have changed) ───────
      case 'sendMagicLink':        result = sendMagicLink_(payload);        break;
      case 'saveStep':             result = saveStep_(payload);             break;
      // NEAE staging (Paso 4 "Salud y apoyo"). Direct wizard-side write to the
      // enr* staging tables (mirror del capture de salud). KAL-4 + edit-lock +
      // append-only DL-E16, dentro del propio handler.
      case 'saveNeae':             result = saveNeae_(payload);             break;
      case 'sendVerificationCode': result = sendVerificationCode_(payload); break;
      case 'verifyEmail':          result = verifyEmail_(payload);          break;
      // 2026-08-20 — la actividad REAL de la familia reinicia el contador de los 10 min
      // (ventana de INACTIVIDAD, no de reloj). EXTIENDE, jamás CREA: ver el handler.
      case 'refrescarVentana':     result = refrescarVentanaDeInactividad_(payload); break;
      case 'fetchQuestions':       result = fetchQuestions_(payload);       break;
      case 'saveResponses':        result = saveResponses_(payload);        break;
      case 'estadoDeLasPartes':    result = estadoDeLasPartes_(payload);    break;
      // 18.bis.84 — LECTURA: ¿cómo acabaron los guardados que el KMS dejó apuntados?
      // Exenta del código de un solo uso, con el motivo escrito en su JSDoc (no muta
      // nada y no devuelve ni un dato personal).
      case 'estadoDelGuardado':    result = estadoDelGuardado_(payload);    break;
      case 'uploadDocument':       result = uploadDocument_(payload);       break;
      // CLI 82 (KAL-NEW-5 / Anexo A Opción A): proxy de bytes. Sirve documentos
      // PRIVADOS de Drive bajo gate de token (resume_token O signing_token) +
      // guard IDOR de propiedad. Sustituye los enlaces públicos de Drive.
      case 'getDocument':          result = getDocument_(payload);          break;
      case 'verifyRecaptcha':      result = verifyRecaptcha_(payload);      break;
      case 'fetchLookups':         result = fetchLookups_(payload);         break;
      case 'reportUnsolicited':    result = reportUnsolicited_(payload);    break;
      case 'abandonSession':       result = abandonSession_(payload);       break;
      case 'resolveSigningToken':  result = resolveSigningToken_(payload);  break;
      // P215 opción (b) ELIMINADA (CLI AD-SPLIT): el selector in-app de firmante
      // ('selectSigner' + signing_candidates) queda descartado por razón legal —
      // la identidad se deriva server-side por recovery link per-guardian (Vía 1).
      // ── CLI 40 (2026-06-02) — WS4 4 endpoints firma proxy a KMS (P118, HC-1) ──
      // PROXIES finos al KMS con service token (patrón fetchQuestions_).
      // GATE-D resuelto (proxy vs directa) → proxy. GATE-B modo conservador en
      // submitGdprConsents (un set por sesión, sin fan-out per-guardian).
      // Implementación en sección "WS4 — Wizard pre-firma proxies a KMS".
      case 'saveBillingInfo':         result = saveBillingInfo_(payload);         break;
      case 'getSavedBillingSplits':   result = getSavedBillingSplits_(payload);   break;
      // DL-080-A — Step 8: presupuesto del borrador + elección de modalidad.
      case 'getSubscriptionBudget':   result = getSubscriptionBudget_(payload);   break;
      case 'applyPaymentModality':    result = applyPaymentModality_(payload);    break;
      // Paso 7 · el simulador de cuotas (lectura) y la forma de pago elegida a título
      // ORIENTATIVO (mutación con la puerta completa de ②27). La firme es la del paso 8.
      case 'simularCuotas':           result = simularCuotas_(payload);           break;
      case 'requestCorrection':       result = requestCorrection_(payload);       break;
      case 'retirarDelExpediente':    result = retirarDelExpediente_(payload);    break;
      case 'avisarATutor':            result = avisarATutor_(payload);            break;
      case 'submitGdprConsents':      result = submitGdprConsents_(payload);      break;
      case 'confirmReview':           result = confirmReview_(payload);           break;
      case 'initiateSigningSession':  result = initiateSigningSession_(payload);  break;
      // ── DL-A — capa de datos del wizard (wizard-datalayer-spec §1/§2) ────────
      // hydrateSession: hidratación consolidada (1 llamada = todo). DL-B la consume.
      // notifyLiveStateChange: lo llama SOLO el KMS (gate WIZARD_NOTIFY_SECRET) → bumpa
      //   la versión liveState del grupo. getLiveStateVersion: cheap-poll (solo versión).
      case 'hydrateSession':          result = hydrateSession_(payload);          break;
      case 'warmSession':             result = warmSession_(payload);             break;
      // SPEC-WIZ-WARMUP-V2 — auto-invocación concurrente del precalentado (fire-and-
      // forget del frontend tras pedir magic link; ticket single-use o KAL-4 directo).
      case 'warmBundle':              result = warmBundle_(payload);              break;
      case 'notifyLiveStateChange':   result = notifyLiveStateChange_(payload);   break;
      // D118 punto 4 — el KMS empuja la copia YA COMPUTADA (no solo avisa). Mismo gate
      // firmado que notifyLiveStateChange; lo llama SOLO el KMS.
      // 2026-09-11 — el KMS siembra la respuesta de recuperación de un correo al invitar.
      // Mismo gate firmado que los dos de arriba; lo llama SOLO el KMS.
      case 'sembrarRecuperacion':     result = sembrarRecuperacion_(payload);     break;
      // 2026-09-14 — el KMS pide SÍNCRONAMENTE que se acuñe la gracia de un enlace recién
      // rotado (o vivo de una sesión enviada). Mismo gate firmado; lo llama SOLO el KMS.
      case 'acunarGraciaDeEnlace':    result = acunarGraciaDeEnlace_(payload);    break;
      case 'getLiveStateVersion':     result = getLiveStateVersion_(payload);     break;
      // ── CLI 60 (2026-05-30): cases borrados ─────────────────────────────────
      // getTrackingData, getInterviewForEnrollment, getAdmissionDecisionForEnrollment,
      // getReservationPaymentInfo, getSigningTokenFromResumeToken eliminados —
      // sus consumidores frontend (TrackApplicationPage, Step8Status, Step9Interview,
      // Step10Decision, Step12Deposit) fueron borrados por CLI 59 al corregir el
      // wizard a 11 steps canónicos.
      default:
        return jsonResponse_({ ok: false, error: 'Unknown action: ' + action }, 400);
    }

    const dbgB = _dbgBlock_();
    const __perf = { ms: Date.now() - _perfT0_ };
    return jsonResponse_(dbgB
      ? { ok: true, ...result, _dbg: dbgB, __perf: __perf }
      : { ok: true, ...result, __perf: __perf });

  } catch (err) {
    _petOk = false;  // MEDIDA 2 — la petición CONTESTÓ, pero con error. No es una muerte.
    // KAL-11: log full message internally with email/UUID redaction (Stackdriver interno).
    Logger.log('doPost error: ' + redact_(err.message) + '\nstack: ' + (err.stack || 'n/a'));
    // CLI 26 (2026-06-01) — structured error code for state-gate rejections
    // (NOT_EDITABLE, set by assertGroupEditable_). Per the silent-reject style:
    // HTTP 200 + { ok: false, error: { code, message } } — never 403 — so the
    // client always parses the response uniformly and reads `error.code`.
    // KAL-NEW-10: el `message` libre se SANITIZA (nunca exponer nombres de columna
    // AppSheet, file IDs, ni PII cruda); el `code` se conserva para el i18n del frontend.
    if (err && err.code) {
      return jsonResponse_({
        ok: false,
        error: { code: err.code, message: sanitizeErrorForClient_(err) }
      });
    }
    return jsonResponse_({ ok: false, error: sanitizeErrorForClient_(err) }, 500);
  } finally {
    // MEDIDA 2 — marca de SALIDA. Va ANTES del volcado de la traza porque este `finally`
    // es lo ÚNICO que se ejecuta cuando la petición termina: si la ejecución muere (tope
    // de 6 min de Apps Script), nada de esto corre y la entrada se queda sin su cierre.
    if (_petId) _petMarcarSalida_(_petId, _perfT0_, _petOk);
    // D171 — vuelca la traza de ESTA petición (una sola vez, con las cifras ya calculadas).
    // Con la traza apagada el buffer está vacío y esto retorna en su primera línea.
    _trazaVolcar_();
  }
}

// ─── Security helpers ─────────────────────────────────────────────────────────

/**
 * Rate-limit + abuse-report gate for any code path that sends a magic link
 * email. Two layers:
 *
 *   - HARD BLOCK: if an email has been reported as "unsolicited" via the
 *     reportUnsolicited action, all magic links to it are blocked for
 *     ~6 hours (ScriptCache TTL). The cache key 'magic_blocked_<email>' is
 *     set by reportUnsolicited_.
 *   - RATE LIMIT: max 3 sends / email / hour. Sliding window via
 *     ScriptCache counter ('magic_count_<email>'). The 4th send within the
 *     window throws and is not sent.
 *
 * Both checks use ScriptCache (not UserCache) because the caller may be
 * anonymous and we want the limit to apply across all sessions.
 *
 * Throws on block; caller may catch and decide whether to surface the
 * error or swallow it (responding 200 anyway to avoid leaking which emails
 * are blocked — anti-enumeration).
 *
 * @param {string} email - already lowercased + trimmed
 */
function _checkMagicLinkRateLimit_(email) {
  if (!email) return;
  const cache = CacheService.getScriptCache();
  const blockKey = 'magic_blocked_' + Utilities.base64EncodeWebSafe(email);
  if (cache.get(blockKey)) {
    const err = new Error('Magic link sending is temporarily blocked for this address');
    err.code = 'BLOCKED_BY_REPORT';
    throw err;
  }
  const countKey = 'magic_count_' + Utilities.base64EncodeWebSafe(email);
  const count = parseInt(cache.get(countKey) || '0', 10);
  // KAL-NEW-12: cap bajado de 10 → 5 (el JSDoc/doc decían 3-5; 10 era demasiado
  // permisivo). 5 deja margen para typos sin reabrir UX a abuso.
  if (count >= 5) {
    const err = new Error('Too many magic-link requests for this email; try again in 1 hour');
    err.code = 'RATE_LIMITED';
    throw err;
  }
  cache.put(countKey, String(count + 1), 3600); // 1h TTL — sliding within window
}

/**
 * KAL-NEW-13 (2026-06-06): rate-limit DEDICADO para los códigos OTP del step-up
 * (DL-E39), separado del bucket de magic-link.
 *
 * Antes, `sendVerificationCode_` (rama stepup) compartía el bucket
 * `magic_count_<email>` (cap 5/h) con el envío de magic-links. En una sesión real
 * la familia recupera por magic-link (consume 1-2) y luego pulsa "enviar código"
 * varias veces para revelar PII / firmar — agotando el cupo compartido en
 * segundos. El resultado: el OTP deja de enviarse (RATE_LIMITED) y el usuario
 * percibe "el código no llega". El step-up es una acción intra-sesión legítima y
 * frecuente; merece su propio cupo, más holgado, sin contaminar el bucket
 * anti-abuso de magic-link (que protege contra spam de enlaces a terceros).
 *
 * Bucket cap 8/h, acotado al expediente (ya derivado del token, KAL-4) Y AL BUZÓN al que
 * va el código (②24, 2026-08-10). Antes era solo por expediente porque «el destino
 * siempre es el primary_email del grupo» — con el envío por tutor de DL-E49 eso dejó de
 * ser cierto: el destino es el buzón del tutor que opera, y un cupo compartido dejaba sin
 * códigos al segundo tutor en cuanto el primero gastaba los 8. El buzón NO es enumerable
 * (se deriva del enlace, nunca del cuerpo de la petición), así que no abre nada.
 *
 * @param {string} groupId - enrollment_group_id ya derivado del token.
 * @param {string|null} [personaEmail] - buzón destino (`_identidadDelEnlace_`).
 */
function _checkStepUpCodeRateLimit_(groupId, personaEmail) {
  if (!groupId) return;
  const cache = CacheService.getScriptCache();
  const countKey = 'stepup_count_' + groupId + '_' + (_stepUpPersonaKey_(personaEmail) || '-');
  const count = parseInt(cache.get(countKey) || '0', 10);
  if (count >= 8) {
    const err = new Error('Too many verification-code requests; try again in 1 hour');
    err.code = 'RATE_LIMITED';
    throw err;
  }
  cache.put(countKey, String(count + 1), 3600); // 1h TTL — sliding within window
}

/**
 * KAL-6 / KAL-NEW-12: rate-limit por-IP/global (complementa el límite por-email).
 * Bucket `magic_count_ip_<ip>` cap 20/hora.
 *
 * IMPORTANTE: GAS NO expone la IP del caller desde `doPost(e)`. Mientras no haya
 * una fuente de IP real (proxy frontal o header `X-Forwarded-For` propagado), este
 * helper recibe `null` y vuelve SIN tocar el cache (noop, sin throw) — queda visible
 * y listo para wire-up futuro. NO inventes una fuente de IP que no exista.
 *
 * @param {string|null} ip - IP del caller, o null si no disponible (noop).
 */
function _checkMagicLinkRateLimitIp_(ip) {
  if (!ip) return; // IP no disponible en GAS doPost — noop hasta que haya proxy/XFF.
  const cache = CacheService.getScriptCache();
  const countKey = 'magic_count_ip_' + Utilities.base64EncodeWebSafe(String(ip));
  const count = parseInt(cache.get(countKey) || '0', 10);
  if (count >= 20) {
    const err = new Error('Too many requests from this network; try again in 1 hour');
    err.code = 'RATE_LIMITED';
    throw err;
  }
  cache.put(countKey, String(count + 1), 3600); // 1h TTL
}

/**
 * ②54 (2026-09-06) — cupo para `resolveSigningToken_`, acción pública SIN verja ni cupo hasta
 * hoy (medido contra `origin/main`: gastaba un viaje al KMS por llamada, sin ningún freno).
 *
 * La llave es el TOKEN mismo, resumido (mismo molde que `_warmRateLimitTokenKey_`) — KAL-11:
 * un secreto de portador no se guarda en claro en ninguna caché. Un token ajeno no agota el
 * cupo del legítimo, y viceversa.
 *
 * Cap 30/hora: de sobra para el recorrido normal de firma (varias pantallas, alguna recarga)
 * y bajo para un sondeo automatizado de tokens.
 *
 * @param {string} token - signing_token, ya validado en FORMA (assertValidSigningToken_).
 */
function _checkSigningTokenRateLimit_(token) {
  if (!token) return;
  const cache = CacheService.getScriptCache();
  const key = 'signrl_' + sha256Hex_(Utilities.newBlob(String(token).trim()).getBytes()).slice(0, 40);
  const count = parseInt(cache.get(key) || '0', 10);
  if (count >= 30) {
    const err = new Error('Too many signing-token resolutions; try again in 1 hour');
    err.code = 'RATE_LIMITED';
    throw err;
  }
  cache.put(key, String(count + 1), 3600);
}

/**
 * ②54 (2026-09-06) — cupo para los catálogos públicos del asistente (`fetchQuestions_` /
 * `fetchLookups_`), acciones públicas SIN verja ni cupo hasta hoy.
 *
 * La llave es colegio+idioma — el único discriminador que la propia petición trae ANTES de
 * que exista ningún expediente (el paso 1 todavía no tiene `resume_token`). `SCHOOL_ID` es
 * una constante de un solo tenant, así que en la práctica la llave es solo el idioma.
 *
 * ⚠️ LÍMITE HONESTO: compartir la llave entre TODAS las familias que pidan el mismo catálogo
 * en el mismo idioma es una limitación conocida — no hay otro dato en el que apoyarse en este
 * punto del recorrido. Por eso el cap es generoso (corta una inundación automatizada, no el
 * tráfico real de un solo colegio).
 *
 * @param {string} accion - 'preguntas' | 'lookups', para namespacear el contador.
 * @param {string} idioma - idioma solicitado, o '' si no viaja.
 */
function _checkPublicCatalogRateLimit_(accion, idioma) {
  const cache = CacheService.getScriptCache();
  const key = 'catrl_' + accion + '_' + SCHOOL_ID + '_' +
    (String(idioma || '').trim().toLowerCase() || '-');
  const count = parseInt(cache.get(key) || '0', 10);
  if (count >= 300) {
    const err = new Error('Too many catalog requests; try again in 1 hour');
    err.code = 'RATE_LIMITED';
    throw err;
  }
  cache.put(key, String(count + 1), 3600);
}

// ─── Action handlers ──────────────────────────────────────────────────────────

/**
 * Comparación de tiempo (aprox.) constante para secretos compartidos. GAS no
 * expone crypto.timingSafeEqual; aplicar HMAC-SHA256 a ambos lados con una
 * clave aleatoria per-llamada produce digests de longitud fija cuya comparación
 * byte-a-byte (sin early-exit) no filtra ni la longitud ni un prefijo común de
 * los inputs. (P226 / KAL-NEW-4 menor — side-channel irrelevante en red, cerrado
 * por completitud.)
 * @private
 */
function constantTimeEquals_(a, b) {
  if (a == null || b == null) return false;
  const key = Utilities.getUuid();
  const ha = Utilities.computeHmacSha256Signature(String(a), key);
  const hb = Utilities.computeHmacSha256Signature(String(b), key);
  let diff = ha.length ^ hb.length;
  for (let i = 0; i < ha.length && i < hb.length; i++) {
    diff |= ha[i] ^ hb[i];
  }
  return diff === 0;
}

/**
 * Creates a new enrollment session (header row in enrEnrollmentGroups) — DL-E15.
 *
 * Unlike the legacy initApplication_, this no longer inserts into enrEnrollments
 * (per-applicant rows). Those are created later by submitEnrollmentSession_, one
 * per applicant person captured in the wizard. The session header carries the
 * email, language, resume token, source and program reference.
 *
 * GDPR consent is captured visually on the consent page but the formal consent
 * record is deferred to submit time (when enrollments exist to attach it to).
 * This avoids the awkward "consent attached to a non-existent enrollment" case
 * during the staging period.
 *
 * source_code: defaults to 'WEB_PUBLIC' (anonymous web wizard). Staff
 * initiating a session from the KMS pass 'KMS_INTERNAL' (D-E16): the
 * session is still resumed by the family via magic link from their own
 * device, but the origin is recorded for downstream reporting and for
 * promoteEnrollment_'s isFamiliesApp branch behaviour. For 'KMS_INTERNAL'
 * the reCAPTCHA token is optional (staff is already authenticated upstream).
 *
 * @param {Object} p - { primary_email, preferred_language?, program_id?,
 *                       source_code?, recaptcha_token? }
 * @returns {{ enrollment_group_id: string, resume_token: string,
 *             application_id: string }} (application_id is a legacy alias = enrollment_group_id)
 */
function initEnrollmentSession_(p, opts) {
  // WIZ-ENUM (audit 2026-07-27) — `internal`: la llamada viene de `sendMagicLink_`,
  // que YA consumió el cupo de magic-link (y ya aplicó el bloqueo por reporte) para
  // ESTA MISMA acción del usuario. Sin esta marca, un alta nueva gastaría DOS de los
  // 5 envíos/hora (uno por cada capa) → a partir del 3.er intento la familia se
  // quedaría sin correo, y como la respuesta es constante por diseño anti-enumeración,
  // el fallo sería INDISTINGUIBLE de un envío correcto. Mismo patrón `opts.internal`
  // que el resto de la rama pública. SOLO exime del cupo: la verja reCAPTCHA
  // fail-closed de WEB_PUBLIC sigue aplicándose igual.
  const internal = !!(opts && opts.internal);
  const sourceCode = (p.source_code || 'WEB_PUBLIC').toUpperCase();
  // P226 / KAL-NEW-4 (audit 2026-06-05, decisión Diego 2026-06-09): 'FAMILIES_APP'
  // QUITADO de VALID_SOURCES. El if/else if de abajo solo gatea KMS_INTERNAL (secret)
  // y WEB_PUBLIC (reCAPTCHA fail-closed); 'FAMILIES_APP' caía al default → creaba
  // sesión + magic-link SIN reCAPTCHA ni secret (bypass del gate anti-bot). No hay
  // app de familias usándolo hoy; cuando exista se reañade CON su propia auth.
  // Cualquier petición con source_code:'FAMILIES_APP' ya NO es un source válido →
  // rechazada aquí con el error estructurado BAD_REQUEST (no 403).
  const VALID_SOURCES = ['WEB_PUBLIC', 'KMS_INTERNAL'];
  if (VALID_SOURCES.indexOf(sourceCode) === -1) {
    // err.code → doPost devuelve HTTP 200 { ok:false, error:{code,message} }
    // (silent-reject estructurado P72, NUNCA 403/500 crudo). Antes sin code
    // caía al 500 genérico; un source inválido es un BAD_REQUEST del cliente.
    const err = new Error('Invalid source_code: ' + sourceCode);
    err.code = 'BAD_REQUEST';
    throw err;
  }

  // KAL-NEW-4 (audit 2026-05-30): reCAPTCHA fail-CLOSED + gate de KMS_INTERNAL.
  // El wizard es anónimo (access: ANYONE_ANONYMOUS) → cualquier caller de internet
  // podía pasar source_code:'KMS_INTERNAL' para saltar reCAPTCHA. Ahora:
  //  - KMS_INTERNAL exige un shared secret (Script Property KMS_INTERNAL_SHARED_SECRET);
  //    si no coincide → rechazo (NO degradar silenciosamente a bypass).
  //  - WEB_PUBLIC es fail-closed: exige RECAPTCHA_SECRET configurado (antes, si la
  //    Script Property faltaba, la validación se saltaba — fail-open).
  if (sourceCode === 'KMS_INTERNAL') {
    const expectedInternal = PropertiesService.getScriptProperties().getProperty('KMS_INTERNAL_SHARED_SECRET');
    if (!expectedInternal || !constantTimeEquals_(p.kms_internal_secret, expectedInternal)) {
      throw new Error('Unauthorized source_code: KMS_INTERNAL');
    }
  } else if (sourceCode === 'WEB_PUBLIC') {
    // La comprobación vive en UN solo sitio (`_verjaPublicaVeredicto_`); aquí se
    // usa la forma que LANZA, que es el contrato de este manejador desde siempre.
    _asegurarVerjaPublica_(p.recaptcha_token);
  }

  // ── Single-session policy (Diego decision 2026-05-18) ─────────────────────
  // ── Selection heuristic refined twice (2026-05-19):
  //      v1 — "oldest wins" (wrong: oldest is usually the stale empty one)
  //      v2 — "most-recently-updated wins" (wrong: recency != progress —
  //           a fresh empty session beats an older half-filled one)
  //      v3 — "most progressed wins" (current):
  //
  // Score each candidate session by enrPersons count (cheap proxy for
  // "passed Step 1 and captured applicants/guardians"). Tiebreak by
  // updated_at DESC. Why person count: the wizard's first non-trivial
  // step is Step 2 (persons); a session with 0 persons is essentially
  // "user clicked init and bounced". A session with N persons has clearly
  // crossed the threshold of real engagement, and more persons reflect
  // more sibling capture / more progress overall.
  //
  // Cost: one extra Find on enrPersons per init when N candidates > 1.
  // Cheap enough — typical N is 1 or 2.
  //
  // Effect on Diego's day-3-third-attempt scenario: a half-filled session
  // (more persons) beats a freshly-bounced session (zero persons)
  // regardless of which has the more recent updated_at.
  const normalizedEmail = (p.primary_email || '').toLowerCase().trim();
  // KAL-5: validate before concatenating into AppSheet Filter (defense in depth)
  assertValidEmail_(normalizedEmail, 'primary_email');

  // ②17 (séptimo tramo): las TRES lecturas de este manejador —los expedientes ya enviados
  // de este correo, los abiertos, y las personas de los candidatos para CONTARLAS— las
  // sirve el KMS en UNA pregunta (`enr.expedientesDelCorreo`), proyectadas a los
  // campos que se usan aquí abajo. La DECISIÓN (puntuar, desempatar, abandonar perdedores)
  // NO se movió: sigue entera en este fichero, verbatim.
  const _expedientes = _expedientesDelCorreo_(normalizedEmail);

  // ── Guard: already-submitted sessions block re-submission ─────────────────
  // If the email already has a submitted (non-abandoned) session, return early
  // without creating a new session or sending another magic link.
  // The frontend renders a "ya enviada / already submitted" screen.
  const existingSubmitted = _expedientes.enviados;
  if (existingSubmitted.length) {
    const grp = existingSubmitted[0];
    // Send a magic link so the family can view their submitted application in
    // read-only mode. Rate-limit is checked but errors are swallowed — the
    // already_submitted response is always returned regardless.
    let warmTicketSubmitted = null;
    try {
      if (!internal) _checkMagicLinkRateLimit_(normalizedEmail);   // WIZ-ENUM: cupo ya consumido fuera
      const lang = grp.preferred_language || (p.preferred_language || 'es');
      // DL-E38 a1: send to the email the family typed (per-guardian). In the
      // init path the group was located by primary_email==normalizedEmail, so
      // these coincide; non-primary-guardian recovery is served by the magic-link
      // recovery service (sendMagicLink_ → findOpenGroupsByGuardianEmail_).
      // WIZARD-TERMINAL P3: contenido gobernado por el KMS.
      sendViaKmsNotify_('WIZARD_MAGIC_LINK', normalizedEmail, {
        family_name:      '',
        resume_url:       RESUME_BASE_URL + grp.resume_token,
        report_url:       REPORT_BASE_URL + grp.resume_token,
        gdpr_block:       _kmsRenderGdprBlock_(false),
        admissions_email: ADMISSIONS_EMAIL,
        lang:             lang,
      });
      // SPEC-WIZ-WARMUP-V2: el usuario clicará el link en ~1 min — precalienta.
      warmTicketSubmitted = _mintWarmTicket_([{ t: grp.resume_token, n: null, e: normalizedEmail, l: lang }]);
    } catch (e) {
      Logger.log('initEnrollmentSession_: could not send magic link for submitted session: ' + e.message);
    }
    return {
      already_submitted:   true,
      enrollment_group_id: grp.enrollment_group_id,
      application_id:      grp.enrollment_group_id,
      warm_ticket:         warmTicketSubmitted,
    };
  }

  const existingOpen = _expedientes.abiertos;
  if (existingOpen.length) {
    if (!internal) {   // WIZ-ENUM: cupo ya consumido por `sendMagicLink_` para esta misma acción
      _checkMagicLinkRateLimit_(normalizedEmail);
      _checkMagicLinkRateLimitIp_(null /* KAL-6: IP source pending — GAS no expone IP; noop */);
    }

    // ②17: el recuento por expediente lo hace el KMS con el MISMO filtro y el MISMO colador
    // de personas retiradas — de las personas ya NO cruza ninguna ficha, solo un número.
    // Su respaldo también se conserva: si el recuento no se pudo hacer, se ordena solo por
    // fecha, exactamente como hacía el `catch` de aquí.
    const personCountByGroup = _expedientes.personasPorExpediente;
    if (_expedientes.recuentoFallido) {
      Logger.log('initEnrollmentSession_: person count query failed (falling back to updated_at)');
    }

    const sorted = existingOpen.slice().sort((a, b) => {
      const ac = personCountByGroup[a.enrollment_group_id] || 0;
      const bc = personCountByGroup[b.enrollment_group_id] || 0;
      if (bc !== ac) return bc - ac;
      const au = new Date(a.updated_at || a.created_at || 0).getTime();
      const bu = new Date(b.updated_at || b.created_at || 0).getTime();
      return bu - au;
    });
    const winner = sorted[0];
    const losers = sorted.slice(1);

    // Auto-abandon the losers (best-effort; failure to mark does not block the
    // re-send to the winner). They'll otherwise resurface on the next init and
    // need to be re-evaluated.
    // P1-B (WIZARD-DIRECT-WRITE-MIGRATION): la escritura se porta al KMS
    // (enr.abandonApplicationSession). KAL-4: el grupo lo deriva el KMS del resume_token
    // del PROPIO loser (fila ya leída de BD por este init), nunca de un id suelto.
    losers.forEach(loser => {
      try {
        kmsProxy_('enr.abandonApplicationSession', { resume_token: loser.resume_token });
        // ★ `0º.tricies.vicies.quinquies` — la copia de la puerta de ESE token dice «sin
        // abandonar» y acaba de dejar de ser verdad (§`COPIA_PUERTA_TTL_S_`).
        _olvidarCabeceraMemo_(loser.resume_token, loser.enrollment_group_id);
        // KAL-11: redact UUID + email.
        Logger.log(redact_('initEnrollmentSession_: auto-abandoned ' + loser.enrollment_group_id +
                   ' (lower-progress parallel session for ' + normalizedEmail +
                   '; person_count=' + (personCountByGroup[loser.enrollment_group_id] || 0) + ')'));
      } catch (e) {
        Logger.log(redact_('initEnrollmentSession_: failed to auto-abandon ' + loser.enrollment_group_id + ': ' + e.message));
      }
    });
    const lang = winner.preferred_language || (p.preferred_language || 'es');
    // DL-E38 a1: send to the email the family typed (per-guardian); coincides with
    // winner.primary_email in the init path (group located by primary_email).
    // WIZARD-TERMINAL P3: contenido gobernado por el KMS.
    sendViaKmsNotify_('WIZARD_MAGIC_LINK', normalizedEmail, {
      family_name:      '',
      resume_url:       RESUME_BASE_URL + winner.resume_token,
      report_url:       REPORT_BASE_URL + winner.resume_token,
      gdpr_block:       _kmsRenderGdprBlock_(false),
      admissions_email: ADMISSIONS_EMAIL,
      lang:             lang,
    });
    return {
      resumed:             true,
      count:               1,                // post-abandon: only the winner remains addressable
      abandoned_count:     losers.length,    // for frontend telemetry / debug
      enrollment_group_id: winner.enrollment_group_id,
      application_id:      winner.enrollment_group_id, // legacy alias
      // SPEC-WIZ-WARMUP-V2: precalienta el grupo superviviente para el click del link.
      warm_ticket:         _mintWarmTicket_([{ t: winner.resume_token, n: null, e: normalizedEmail, l: lang }]),
    };
  }

  const now  = new Date().toISOString();
  const lang = p.preferred_language || 'es';

  // ── P1-B (WIZARD-DIRECT-WRITE-MIGRATION): creación de sesión → KMS ─────────
  // La creación del grupo + emisión y persistencia del resume_token (CSPRNG) se
  // porta al KMS (enr.createApplicationSession, DL-E41 §328 — el wizard deja de mintar/
  // persistir el token localmente). El KMS resuelve server-side:
  //   - source_id desde el catálogo Capa 2 (mismo resolver probado de
  //     enr_createEnrollment / enr.inviteFamily; sourceCode ya whitelist-validado aquí);
  //   - program_id fallback al programa ADMISSION_SCHOOL activo (no-fatal, null si el
  //     catálogo no está sembrado — mismo comportamiento del lookup histórico local);
  //   - columnas del Add verbatim del escritor dorado (histórico Code.js:2006-2022).
  const created = kmsProxy_('enr.createApplicationSession', {
    primary_email:      p.primary_email,
    program_id:         p.program_id || null,
    source_code:        sourceCode,
    preferred_language: lang,
  });
  const enrollmentGroupId = created.enrollment_group_id;
  const resumeToken       = created.resume_token;

  // ★ 2026-09-11 — ese correo acaba de ganar un expediente que la copia guardada NO conoce
  // (§`_recuperacionDeLaCache_`). Se olvida en el acto: una respuesta incompleta le mandaría
  // a la familia el enlace de unas solicitudes sí y de otras no.
  _olvidarRecuperacionEnCache_((p.primary_email || '').toLowerCase().trim());

  // NOTE: GDPR consent record is intentionally deferred to submit time.
  // At init we have no enrEnrollments to attach the consent to, and the
  // post-DL-S44 polymorphic sysConsentsLog is not yet wired here. The frontend
  // still shows and requires the consent checkbox; the audit-trail row is
  // created when submitEnrollmentSession_ runs, one consent per enrollment.

  // Rate-limit + abuse-report gate. Run BEFORE actually sending.
  // Throws on block — propagates to the doPost handler which returns 4xx.
  // Note: the session header row above was already inserted (we have an
  // enrollment_group_id). Throwing here leaves an orphan row, but the
  // resume_token is never delivered to the attacker so it is effectively
  // unreachable. Acceptable trade-off.
  if (!internal) _checkMagicLinkRateLimit_((p.primary_email || '').toLowerCase().trim());
  // WIZARD-TERMINAL P3: contenido gobernado por el KMS. Init de la 1ª solicitud →
  // isFirstApp true (muestra el bloque GDPR).
  sendViaKmsNotify_('WIZARD_MAGIC_LINK', p.primary_email, {
    family_name:      '',
    resume_url:       RESUME_BASE_URL + resumeToken,
    report_url:       REPORT_BASE_URL + resumeToken,
    gdpr_block:       _kmsRenderGdprBlock_(true),
    admissions_email: ADMISSIONS_EMAIL,
    lang:             lang,
  });
  // EMAIL-MIGRATION-2 (2026-06-25): el aviso interno "nueva sesión iniciada" migra al
  // motor único del KMS (plantilla kis-tpl-wizard-session-started). golden =
  // buildApplicationInitiatedBody_. El wizard pre-renderiza el timestamp con
  // formatTimestamp_ (igual que el golden) → {{STARTED_AT}}. P72: si el KMS falla el
  // throw propaga; NO cae a Gmail local (single-source). El header de sesión ya está
  // insertado arriba, así que el throw solo evita el aviso, no corrompe la sesión.
  try {
    sendViaKmsNotify_('WIZARD_SESSION_STARTED', ADMISSIONS_EMAIL, {
      // EL AVISO DICE DE QUE SOLICITUD HABLA (2026-09-05). Sin estos dos, el KMS renderiza
      // con `entity_id: null` y un marcador declarado contra una tabla no tiene a que
      // anclarse => saldria en blanco. El camino ya existe y es generico: el KMS arma su
      // contexto de render como `Object.assign({subject, entity_type, entity_id}, payload)`,
      // asi que lo que declara el que manda el aviso MANDA sobre lo que el KMS adivine.
      entity_type:   'ENROLLMENT_GROUP',
      entity_id:     enrollmentGroupId,
      enrollment_id: enrollmentGroupId,
      primary_email: p.primary_email,
      started_at:    formatTimestamp_(now),
    });
  } catch (notifyErr) {
    // El aviso interno es no-crítico para la familia (ya tiene su magic-link).
    Logger.log(redact_('initEnrollmentSession_: WIZARD_SESSION_STARTED notify failed (non-fatal): ' + (notifyErr && notifyErr.message)));
  }

  // ⛔ Aquí NO se dice quién hay en el colegio con ese correo: haberlo TECLEADO no prueba que sea
  // suyo (C2c). El nombre y el identificador de una persona no salen por esta puerta.
  return {
    enrollment_group_id: enrollmentGroupId,
    resume_token:        resumeToken,
    source_code:         sourceCode,
    // legacy alias for frontends that still read `application_id`
    application_id:      enrollmentGroupId,
  };
}

/**
 * ①97 (2026-09-12, Diego) — resuelve DE QUIÉN es un correo (o el `n` de un enlace)
 * mirando SOLO el ESPEJO que este proceso ya guarda de la hidratación de ESE expediente
 * (`wz_hyd_`), SIN llamar al KMS.
 *
 * ⛔ **NO ES UN SEGUNDO RESOLVEDOR**: `_tutorQueRecupera_` sigue siendo el ÚNICO sitio que
 * decide DE QUIÉN es un correo — éste es solo su PRIMER intento, y cae al KMS (su camino
 * de siempre) en cuanto no puede contestar con certeza. La regla, el criterio y el orden
 * de precedencia (`n` > `recovered_email` > respaldo «tutor 1») siguen viviendo SOLO en
 * `effectiveRecoveredEmail_`/`_identidadDelEnlace_`, que llaman a `_tutorQueRecupera_` sin
 * saber si por dentro miró el espejo o preguntó al KMS — el contrato de salida es idéntico.
 *
 * CÓMO CONTESTA: lee la MISMA entrada `wz_hyd_` que `hydrateSession_` escribe/lee (mismo
 * `_wzCacheKey_('hyd', groupId+'_'+_wzN_(n,correo))`), comprueba que su versión SIGUE SIENDO
 * la vigente (`_versionDeClase_(groupId,'hyd')` — una entrada con versión vieja es un fallo
 * de caché, NUNCA un acierto) y, si acierta, busca dentro de `data.persons[]` la fila que
 * casa con el discriminador recibido (por `email_id` si llegó `n`, por el valor del correo
 * si llegó `correo`, dentro de `person.emails[]`).
 *
 * ⛔ **DEGRADA A `null` ANTE CUALQUIER DUDA** — sin entrada, con la versión caducada, sin
 * `data.persons`, o sin una fila que case exactamente: el llamante cae al camino de
 * siempre (`kmsProxy_('enr.tutorQueRecupera', …)`), que es EXACTAMENTE lo que hacía antes
 * de que este ayudante existiera. Nunca se inventa una identidad para ahorrar un viaje.
 *
 * @param {string} groupId  el expediente, YA derivado del token por la puerta (KAL-4) —
 *                          nunca se deriva aquí de nada que llegue en el cuerpo.
 * @param {string} n        el `email_id` del enlace, o `''`.
 * @param {string} correo   el correo del cliente, o `''` — UNO de los dos, nunca los dos
 *                          (mismo contrato que `_tutorQueRecupera_`, que ya lo valida).
 * @returns {?{correo:string, tutor:string, email_id:(string|null)}} `null` si no se puede
 *          contestar con certeza desde el espejo.
 * @private
 */
function _identidadDesdeElEspejo_(groupId, n, correo) {
  if (!groupId) return null;
  try {
    var cache = CacheService.getScriptCache();
    var raw = _wzCacheGetChunked_(cache, _wzCacheKey_('hyd', groupId + '_' + _wzN_(n, correo)));
    if (!raw) return null;
    var env = JSON.parse(raw);
    if (!env || env.v !== _versionDeClase_(groupId, 'hyd')) return null; // versión vieja ⇒ NO acierto
    // El CRITERIO —qué fila de `persons[]` casa con el discriminador— vive en
    // `_tutorDeLaCopia_`, y lo comparten los DOS que lo necesitan. Dos copias del mismo
    // criterio divergen (§"Regla — refactors preservan el código probado").
    return _tutorDeLaCopia_(env.data, n, correo);
  } catch (e) {
    return null; // cualquier duda ⇒ el llamante cae al KMS, el camino de siempre
  }
}

/**
 * DE QUIÉN es una copia caliente: busca dentro de `data.persons[]` la fila que casa con el
 * discriminador recibido (por `email_id` si llegó `n`, por el valor del correo si llegó
 * `correo`, dentro de `person.emails[]`).
 *
 * ⛔ **ES UN MOVIMIENTO DE CÓDIGO, NO UN CRITERIO NUEVO** (2026-09-27): este bucle vivía
 * DENTRO de `_identidadDesdeElEspejo_` y ahora lo comparten sus DOS llamantes — ése, que
 * sigue exigiendo antes que la copia esté VIGENTE (es su contrato), y el rehacer del aviso
 * pelado (`_rehacerLaCopiaDeUnTutor_`), que lee una copia que el receptor ACABA de marcar
 * vieja a propósito y por tanto no puede exigir versión. Mismo bucle, mismas comparaciones,
 * mismo valor de salida.
 *
 * ⛔ **DEGRADA A `null` ANTE CUALQUIER DUDA** — sin `persons`, o sin una fila que case
 * exactamente. Nunca se inventa una identidad.
 *
 * @param {Object} data     el payload de una hidratación (crudo del KMS).
 * @param {string} n        el `email_id` del enlace, o `''`.
 * @param {string} correo   el correo, o `''` — UNO de los dos, nunca los dos.
 * @returns {?{correo:string, tutor:string, email_id:(string|null)}}
 * @private
 */
function _tutorDeLaCopia_(data, n, correo) {
  try {
    var personas = (data && data.persons) || [];
    if (!personas.length) return null;

    var porEmailId = n ? String(n).trim() : '';
    var porCorreo = correo ? String(correo).toLowerCase().trim() : '';

    for (var i = 0; i < personas.length; i++) {
      var p = personas[i];
      if (!p) continue;
      var emails = p.emails || [];
      for (var j = 0; j < emails.length; j++) {
        var em = emails[j];
        if (!em) continue;
        var emId = em.email_id ? String(em.email_id).trim() : '';
        var emVal = em.value ? String(em.value).toLowerCase().trim() : '';
        var casa = porEmailId ? (emId && emId === porEmailId) : (porCorreo && emVal === porCorreo);
        if (casa && emVal && p.person_id) {
          return { correo: emVal, tutor: String(p.person_id), email_id: emId || null };
        }
      }
    }
    return null; // no se encontró una fila que case
  } catch (e) {
    return null;
  }
}

/**
 * ②17 (noveno tramo, 2026-08-15) — EL ÚNICO SITIO por el que este proceso pregunta DE QUIÉN
 * es un correo (o el identificador opaco de un enlace) dentro de un expediente.
 *
 * Hasta hoy la cadena de identidad hacía hasta CINCO consultas a AppSheet **desde este
 * proceso, que es público y anónimo, con la credencial de la aplicación entera**: las
 * personas del expediente (la ficha COMPLETA de cada una —MENORES INCLUIDOS: nombre, fecha
 * de nacimiento, documento— solo para saber quién es tutor), sus correos, la fila del `n`
 * del enlace **leída por su clave y sin acotar al expediente**, y hasta dos veces la
 * cabecera. Ahora lo contesta el KMS en UNA pregunta: `enr.tutorQueRecupera`.
 *
 * ⛔ **NO SE ESCRIBE UN SEGUNDO LECTOR.** Éste es el ayudante único; `resolveGuardianForRecovery_`
 * y `resolveEmailFromLinkParam_` son clientes suyos. El resolvedor de verdad vive en el KMS
 * (`enr_resolveGuardianFromEmail_`) y es ÚNICO desde este tramo (consolidación P245): antes
 * había un gemelo aquí que DEBÍA permanecer idéntico, y ya había divergido —el de aquí
 * descartaba a quien la familia había quitado con `is_active` en falso y el del KMS no—.
 *
 * ⚠️ **LANZA si no se puede preguntar, y es el criterio del oro, no una elección nueva:**
 * las lecturas que sustituye NO estaban envueltas en `try` (`appsheetRequest_` lanzaba).
 * Decir «no es tutor» cuando en realidad no se pudo consultar dejaría a una familia sin
 * firmar, sin ver su documento o sin recibir su enlace, y sin saber por qué. Los llamantes
 * que ya degradaban lo siguen haciendo en SU `try/catch` de siempre.
 *
 * MEMORIA DE EJECUCIÓN (no ScriptCache): la cadena resuelve dos veces lo mismo dentro de la
 * MISMA petición (`effectiveRecoveredEmail_` pregunta por el `n`, y después
 * `resolveGuardianForRecovery_` por el correo que salió de ahí). Se recuerda solo mientras
 * dura la ejecución ⇒ cero riesgo de servir una identidad vieja, a diferencia de un TTL.
 * La respuesta del `n` siembra además la entrada del correo que resolvió: es el MISMO dato,
 * contestado por el MISMO sitio, para el MISMO expediente.
 *
 * @param {string} resumeToken  el token de la sesión (KAL-4: el expediente sale de ÉL).
 * @param {Object} opciones     { correo } o { n } — UNO de los dos, nunca los dos.
 * @returns {{correo:(string|null), tutor:(string|null), email_id:(string|null)}}
 */
var _TUTOR_MEMO_ = {};   // vive lo que dura la ejecución de GAS, ni un ms más
function _tutorQueRecupera_(resumeToken, opciones) {
  var vacio = { correo: null, tutor: null, email_id: null };
  var token = resumeToken ? String(resumeToken).trim() : '';
  if (!token) return vacio;
  try { assertValidUuid_(token, 'resume_token'); } catch (e) { return vacio; }

  var o = opciones || {};
  var n      = o.n      ? String(o.n).trim() : '';
  var correo = o.correo ? String(o.correo).toLowerCase().trim() : '';
  if ((n && correo) || (!n && !correo)) return vacio;

  // Validación local ANTES del viaje: un discriminador basura se ignoraba limpio en el oro
  // (`resolveGuardianForRecovery_` / `resolveEmailFromLinkParam_` devolvían null sin leer).
  if (n) { try { assertValidUuid_(n, 'n_email_id'); } catch (e1) { return vacio; } }
  else   { try { assertValidEmail_(correo, 'recovered_email'); } catch (e2) { return vacio; } }

  var clave = token + '|' + (n ? 'n:' + n : 'c:' + correo);
  if (Object.prototype.hasOwnProperty.call(_TUTOR_MEMO_, clave)) return _TUTOR_MEMO_[clave];

  // ①97 (2026-09-12) — PRIMER intento: el espejo permanente de la hidratación de ESTE
  // expediente, sin llamar al KMS. El `groupId` sale de la memoria de EJECUCIÓN que la
  // puerta (`_puertaConLaCabecera_`) ya rellenó para este MISMO token — nunca de nada que
  // llegue en el cuerpo (KAL-4 intacta: si esa memoria no tiene nada, no se deriva de otro
  // sitio, se cae directamente al KMS, el camino de siempre).
  var _cabeceraEjec = _memoCabeceraEjecucion_[_memoCabeceraClave_(token, false)];
  var _groupIdEjec = _cabeceraEjec && _cabeceraEjec.enrollment_group_id;
  var desdeEspejo = _identidadDesdeElEspejo_(_groupIdEjec, n, correo);
  if (desdeEspejo) {
    _TUTOR_MEMO_[clave] = desdeEspejo;
    if (n && desdeEspejo.correo) _TUTOR_MEMO_[token + '|c:' + desdeEspejo.correo] = desdeEspejo;
    return desdeEspejo;
  }

  var r = kmsProxy_('enr.tutorQueRecupera',
    n ? { resume_token: token, n: n } : { resume_token: token, correo: correo }) || {};
  var out = {
    correo:   r.correo   || null,
    tutor:    r.tutor    || null,
    email_id: r.email_id || null,
  };
  _TUTOR_MEMO_[clave] = out;
  // El camino del `n` ya contestó por SU correo: se siembra para que la segunda pregunta
  // de la misma petición no pague otro viaje. Mismo dato, mismo sitio, mismo expediente.
  if (n && out.correo) _TUTOR_MEMO_[token + '|c:' + out.correo] = out;
  return out;
}

/**
 * IDENTITY-FROM-LINK (2026-06-11) — resuelve el email del guardian que recupera A PARTIR
 * DEL PROPIO ENLACE, usando SOLO datos existentes: el parámetro `n` del magic link, que
 * lleva el `email_id` (PK de la fila `enrEmails` del guardian al que se emitió el link).
 * El `email_id` es OPACO, sin PII, y YA EXISTE en la BD — cero columna nueva.
 *
 * Modelo canónico de Diego (LA regla, cita literal — corrección de rumbo 2026-06-11):
 *   "Tienes herramientas y datos suficientes para resolver la identidad sabiendo el
 *    email con el que se solicita el link. No pienso crear un campo que solo sirve a
 *    uno de los tipos de programa."
 *
 * ②17 (noveno tramo, 2026-08-15): la lectura ya NO la hace este proceso. Se la pide al KMS
 * por el ayudante único `_tutorQueRecupera_`. Las DOS guardas viajaron CON su lectura,
 * porque son inseparables de ella y ése es el criterio de los tramos anteriores:
 *   · la fila del `n` **pertenece al expediente del token** (KAL-4) — allí ni se busca fuera
 *     del expediente, así que una fila ajena no llega a existir para este proceso;
 *   · ese correo **resuelve a un tutor**; si no, no se concede identidad (null limpio →
 *     degrada al modelo group-scoped intacto, exactamente como antes).
 *
 * @param {string} resumeToken  token de la sesión (KAL-4 — el expediente sale de ÉL)
 * @param {string} nParam       p.n del payload (email_id candidato, de la URL del link)
 * @returns {string|null} email (lowercased) del guardian, o null (degrada group-scoped)
 */
function resolveEmailFromLinkParam_(resumeToken, nParam) {
  if (!nParam) return null;
  var r = _tutorQueRecupera_(resumeToken, { n: nParam });
  if (!r.correo || !r.tutor) {
    Logger.log(redact_('[resolveEmailFromLinkParam_] `n` no resuelve a tutor de este expediente (rechazado)'));
    return null;
  }
  return r.correo;
}

/**
 * IDENTITY-FROM-LINK (2026-06-11) — email de recuperación EFECTIVO para una resolución
 * de identidad. Precedencia (prioridad `n` > recovered_email):
 *   1. `nParam` (email_id del enlace) → email del guardian resuelto SERVER-SIDE contra BD
 *      (resolveEmailFromLinkParam_). Es la vía canónica: la identidad viaja en el enlace.
 *   2. `clientRecoveredEmail` del payload (compat secundario — F5/sessionStorage), SOLO si es el
 *      buzón de un tutor de este expediente (`_correoEsDeUnTutorDelExpediente_`) y no llegó un
 *      `n` bien formado que no resolvió.
 * Devuelve null si ninguno aplica (→ degrada al modelo group-scoped intacto).
 *
 * ②24.bis (2026-08-10) — EL RESPALDO (paso 3) SE PUEDE DESACTIVAR, Y HAY QUE HACERLO PARA
 * ATRIBUIR. El paso 3 no dice «no se sabe»: dice «el tutor 1». Eso es lo correcto para
 * DECIDIR A QUÉ BUZÓN se manda el código de un solo uso y DE QUIÉN es la marca de step-up
 * (como mucho se comporta como siempre), y es MENTIRA cuando lo que se decide es QUIÉN
 * FIRMÓ un consentimiento (`sysConsentsLog` es el registro legal). Por eso el modo estricto
 * se DECLARA en la llamada — `opts.sinRespaldo:true` — en vez de existir un segundo
 * resolvedor que pudiera divergir de éste. Los pasos 1 y 2 son idénticos en los dos modos.
 *
 * ②17 (noveno tramo, 2026-08-15) — ESTA FUNCIÓN YA NO LEE APPSHEET, y su firma lo dice:
 * toma el `resume_token` en vez del identificador del expediente. Los pasos 1 y 3 eran las
 * dos lecturas que quedaban; hoy el paso 1 lo sirve `_tutorQueRecupera_` y el paso 3 la
 * cabecera del sexto tramo (`_expedienteDelToken_`, lector ÚNICO). Los `emailsHint` /
 * `personsHint` de la firma vieja **desaparecen**: no queda nada aquí a lo que alimentar.
 * ⛔ **LA PRECEDENCIA NO SE MOVIÓ**: sigue decidiéndose aquí, en el asistente. Lo único que
 * cambió es de dónde salen los datos con los que se decide.
 *
 * @param {string} resumeToken                token de la sesión (KAL-4)
 * @param {string|null} clientRecoveredEmail  p.recovered_email (puede faltar)
 * @param {string|null} nParam                p.n del payload (email_id del enlace)
 * @param {Object} [groupHint]                cabecera ya leída (evita re-preguntarla)
 * @param {Object} [opts]                     { sinRespaldo:true } ⇒ NO caer al `primary_email`
 *                                            (paso 3). Sin él, comportamiento de siempre.
 * @returns {string|null}
 */
function effectiveRecoveredEmail_(resumeToken, clientRecoveredEmail, nParam, groupHint, opts) {
  // 1. Prioridad: identidad DEL ENLACE (`n` = email_id) resuelta server-side.
  var fromLink = resolveEmailFromLinkParam_(resumeToken, nParam);
  if (fromLink) return fromLink;
  // 2. Compat secundario: recovered_email del cliente (sessionStorage), si viene.
  //    ⛔ (auditoría 2026-12-27, A2) ES UNA DECLARACIÓN, NO UNA PRUEBA: solo vale si es el buzón
  //    de un tutor de ESTE expediente. Lo que no lo es se ignora (cae al paso 3).
  //    ⛔ Y con un `n` bien formado que no resolvió NO se mira: la copia caliente va guardada
  //    por ese `n` (`_wzN_`), y un mismo `n` no puede valer para dos identidades.
  if (clientRecoveredEmail && !_esUuid_(nParam) &&
      _correoEsDeUnTutorDelExpediente_(resumeToken, clientRecoveredEmail, groupHint)) {
    return String(clientRecoveredEmail).toLowerCase().trim();
  }
  // 3. FALLBACK CANÓNICO "identidad = solicitud + email" (Diego: la identidad NO PUEDE
  //    FALTAR POR CONSTRUCCIÓN). Si la sesión entra solo con el resume_token —recarga de
  //    una pestaña con token viejo, sin `n` ni recovered_email del cliente— la SOLICITUD
  //    conoce el email de su solicitante: `primary_email` es el ARTEFACTO Stage-1 = email
  //    personal del tutor 1 (el que creó la solicitud). Es el guardian por defecto canónico
  //    de una recuperación group-scoped sin discriminador.
  //    KAL-4: el expediente sale SIEMPRE del token (server-side); `primary_email` se lee de
  //    la cabecera de ESE expediente, jamás del payload.
  //
  //    ②24.bis — QUIEN QUIERE ATRIBUIR NO PASA DE AQUÍ. El respaldo devuelve «el tutor 1»,
  //    nunca «no se sabe»: sirve para elegir buzón (el código de un solo uso, la marca de
  //    step-up) y NO para decir quién firmó. El llamante que necesita la verdad lo declara
  //    con `opts.sinRespaldo` y se lleva `null`, que es la respuesta honesta.
  if (opts && opts.sinRespaldo) return null;
  try {
    // ②17 (sexto tramo): la cabecera la sirve el KMS, por su lector ÚNICO. Degrada a null
    // exactamente como el `try/catch` que envolvía aquí la lectura de AppSheet.
    var grow = groupHint || _expedienteDelToken_(resumeToken).fila;
    var pe = grow && grow.primary_email ? String(grow.primary_email).toLowerCase().trim() : '';
    if (pe) {
      try { assertValidEmail_(pe, 'primary_email'); return pe; }
      catch (e2) { /* primary_email malformado → null */ }
    }
  } catch (e3) { /* lectura falló → null (group-scoped, comportamiento previo) */ }
  return null;
}

/** ¿Tiene forma de UUID? Mismo criterio que `assertValidUuid_`, sin lanzar. @private */
function _esUuid_(valor) {
  var v = String(valor || '').trim();
  if (!v) return false;
  try { assertValidUuid_(v, 'n_email_id'); return true; } catch (e) { return false; }
}

/**
 * A2 (auditoría 2026-12-27) — ¿el correo que DECLARA el cuerpo de la petición es el buzón de un
 * tutor de este expediente? Lo contesta el resolvedor único (`_tutorQueRecupera_` → KMS); aquí no
 * hay un segundo criterio.
 *
 * Cuándo no cuesta un viaje: el correo de quien creó la solicitud está en la cabecera que la puerta
 * ya leyó; el resto lo suele traer la puerta en su misma pregunta, y un «sí» se recuerda lo que dura
 * la identidad (`IDENTIDAD_MEMO_TTL_S_`). ⛔ El «no» no se recuerda: un tutor recién declarado no
 * puede quedarse media hora fuera.
 *
 * ⛔ Si no se puede preguntar, LANZA (como `_tutorQueRecupera_`): no es lo mismo que un «no».
 * @private
 */
function _correoEsDeUnTutorDelExpediente_(resumeToken, correoDeclarado, groupHint) {
  var token = String(resumeToken || '').trim();
  var correo = String(correoDeclarado || '').toLowerCase().trim();
  if (!token || !correo) return false;
  try { assertValidEmail_(correo, 'recovered_email'); } catch (e) { return false; }

  var cabecera = groupHint || _memoCabeceraEjecucion_[_memoCabeceraClave_(token, false)];
  if (cabecera && String(cabecera.primary_email || '').toLowerCase().trim() === correo) return true;

  var clave = null;
  try {
    clave = _claveIdLinkMemo_('idcorreo_', token, '', correo, '');
    if (CacheService.getScriptCache().get(clave) === '1') return true;
  } catch (e1) { /* la memoria nunca rompe el camino vivo */ }
  if (!_tutorQueRecupera_(token, { correo: correo }).tutor) {
    Logger.log('[A2] el correo declarado no es de un tutor de este expediente (se ignora)');
    return false;
  }
  try { if (clave) CacheService.getScriptCache().put(clave, '1', IDENTIDAD_MEMO_TTL_S_); } catch (e2) { /* best-effort */ }
  return true;
}

/**
 * Resuelve el guardian de un email dentro del expediente del token (DL-E38 REFINADO a1).
 *
 * ②17 (noveno tramo, 2026-08-15) — YA NO RESUELVE NADA AQUÍ: se lo pregunta al KMS por el
 * ayudante único `_tutorQueRecupera_`. El resolvedor canónico —el matching per-guardian con
 * sus dos sub-casos legados (fila de correo huérfana sin persona vinculada · el correo que
 * casa con el `primary_email` de la cabecera, ambos resueltos al solicitante)— vive en
 * `enr_resolveGuardianFromEmail_` (`kis-app kms-server/enr/wizard-datalayer.gs`) y es el
 * ÚNICO del sistema desde este tramo (consolidación P245).
 *
 * Por qué se consolidó, medido: el gemelo que vivía aquí y el del KMS **DEBÍAN permanecer
 * idénticos** (los dos lo decían en su JSDoc) y **ya no lo eran** — éste descartaba a quien
 * la familia había quitado con la bandera `is_active` en falso (arreglo del 2026-08-09) y el
 * del KMS solo miraba `deleted_at`, que siete de las tablas de admisión todavía no tienen.
 *
 * Lo que este proceso —público y anónimo— deja de bajar: la ficha COMPLETA de cada persona
 * del expediente, MENORES INCLUIDOS, solo para saber quién es tutor.
 *
 * KAL-4: el expediente lo deriva el KMS del `resume_token`, NUNCA del cuerpo de la petición.
 *
 * @param {string} resumeToken     token de la sesión (KAL-4)
 * @param {string} recoveredEmail  email que tecleó la familia (discriminador)
 * @returns {string|null} guardian person_id, o null si ningún tutor de ese expediente lo tiene
 */
function resolveGuardianForRecovery_(resumeToken, recoveredEmail) {
  if (!recoveredEmail) return null;
  return _tutorQueRecupera_(resumeToken, { correo: recoveredEmail }).tutor;
}

// ②17 (noveno tramo, 2026-08-15) — aquí vivía `findEmailIdForGuardian_`, el espejo inverso
// de la resolución del enlace: localizaba el `email_id` de un correo DENTRO del expediente
// para meterlo en el `n` del magic link. Leía `enrEmails` otra vez desde este proceso. Su
// respuesta la da ahora la MISMA pregunta al KMS (`email_id` de `_tutorQueRecupera_`), que
// la calcula sobre las filas que ya tiene en la mano — cero consultas de más, y sin un
// segundo lector del mismo dato. Criterio copiado VERBATIM: casa por el VALOR del correo y
// nada más (cualquier fila viva del expediente, con o sin persona vinculada), así que sigue
// habiendo `n` para correos que no resuelven a tutor, igual que antes.

// ─── TIMELINE DEL CORREO DEL ENLACE (2026-09-11) ─────────────────────────────
//
// PARA QUÉ: Diego pidió su enlace y el correo tardó casi cinco minutos. Se sabía que la base
// de datos NO es el cuello (consultas en milisegundos) y que el proceso tiene DOS mitades —
// una SÍNCRONA aquí (verja + preguntas al KMS) y una ASÍNCRONA en el KMS (el correo queda
// apuntado y un trabajador lo manda después)—, pero NO quedaba REGISTRADO el tiempo de cada
// paso de una corrida real. Esto lo registra.
//
// DÓNDE ATERRIZA: los tiempos viajan DENTRO del contexto de `sys-public.sendNotification`,
// que el KMS persiste ENTERO en la columna `payload` de la fila del trabajo (`sys_JobQueue`).
// Esa MISMA fila lleva además `created_at` (cuándo se apuntó) y `processed_at` (cuándo se
// mandó de verdad) ⇒ UNA sola fila tiene el recorrido completo. Se lee con la sonda de solo
// lectura `manual_diagTimelineDelCorreo` del KMS.
//
// ⛔ NI UN DATO DE FAMILIA. Solo relojes, duraciones, un identificador de traza acuñado aquí
// y un código de plantilla del catálogo. Ni correos, ni nombres, ni enlaces, ni tokens.
//
// ⛔ DEGRADA SIN ROMPER, y es la condición de todo esto: si cualquier parte de la traza
// falla, el correo sale EXACTAMENTE igual. Ninguna de estas funciones lanza nunca.
//
// ⚠️ Y NO cambia el comportamiento: añadir claves al contexto NO invalida la firma (el
// canónico se computa sobre el objeto que se firma, y estas claves están dentro cuando se
// firma) y NO toca el `dedupe_key` del KMS, que se calcula de (plantilla, destinatarios,
// ficha, día) y no del contenido.

/** Instante en que se evaluó el ámbito global de este fichero — el arranque del script. */
var _TRAZA_CARGA_MS_ = Date.now();

/** Instante de entrada a `doPost` (lo estampa `doPost`). Null si se llega por otra vía. */
var _TRAZA_DOPOST_MS_ = null;

/**
 * ★ D213 (2026-09-23) — EL `?n=` DE LA PETICIÓN QUE SE ESTÁ ATENDIENDO.
 *
 * Con el enlace POR TUTOR, el KMS necesita el `?n=` para encontrar la solicitud cuando
 * la casilla de la ficha ya lleva el enlace del OTRO tutor. Lo escribe `doPost` (un solo
 * sitio) y lo lee `kmsProxy_` para acompañar a todo cuerpo que lleve enlace.
 *
 * ⛔ NO ES UN PERMISO y no autoriza nada: el expediente lo siguen derivando el token y la
 * puerta (KAL-4). Vive en el ámbito del guion, así que una ejecución de Apps Script
 * empieza siempre con el valor vacío — no se arrastra entre peticiones.
 * @private
 */
var _N_DE_LA_PETICION_ = '';

/**
 * @private Abre una traza de tiempos. NUNCA lanza.
 * @param {string} camino  'publica' | 'interna' — qué rama de `sendMagicLink_` se recorre.
 */
function _trazaAbrir_(camino) {
  try {
    var ahora = Date.now();
    var ref = _TRAZA_DOPOST_MS_ || ahora;
    var tz = {
      id:        Utilities.getUuid(),
      camino:    camino,
      t_llegada: new Date(ref).toISOString(),
      pasos:     [],
      _ref:      ref,
      _ultimo:   ref,
    };
    // El arranque del script hasta la entrada de `doPost`: es el peaje de Apps Script, y
    // sin él parecería que el asistente tarda menos de lo que la familia espera.
    if (_TRAZA_DOPOST_MS_ && _TRAZA_CARGA_MS_) {
      tz.pasos.push({ p: 'arranque_del_script', ms: Math.max(0, _TRAZA_DOPOST_MS_ - _TRAZA_CARGA_MS_) });
    }
    return tz;
  } catch (e) { return null; }
}

/**
 * @private Cierra un tramo y lo apunta. NUNCA lanza.
 * @param {?Object} tz      traza abierta (o null — entonces no hace nada).
 * @param {string}  nombre  nombre del paso, en llano.
 * @param {?Object} extra   datos EXTRA sin PII (p.ej. `{ n: 2 }` expedientes).
 */
function _trazaPaso_(tz, nombre, extra) {
  try {
    if (!tz) return;
    var ahora = Date.now();
    var paso = { p: nombre, ms: ahora - tz._ultimo };
    if (extra) { Object.keys(extra).forEach(function (k) { paso[k] = extra[k]; }); }
    tz.pasos.push(paso);
    tz._ultimo = ahora;
  } catch (e) { /* la traza nunca puede impedir un correo */ }
}

/**
 * @private Cierra la traza y devuelve el objeto LIMPIO que viaja al KMS. NUNCA lanza.
 * Devuelve `undefined` si algo falló: el contexto sale entonces sin traza y el correo igual.
 */
function _trazaParaElKms_(tz, plantilla) {
  try {
    if (!tz) return undefined;
    var ahora = Date.now();
    return {
      id:           tz.id,
      tpl:          plantilla || null,
      camino:       tz.camino,
      t_llegada:    tz.t_llegada,
      t_pide_envio: new Date(ahora).toISOString(),
      asistente_ms: ahora - tz._ref,
      pasos:        tz.pasos,
    };
  } catch (e) { return undefined; }
}

/**
 * Resends magic link for an existing enrollment session.
 *
 * DL-E15: queries enrEnrollmentGroups (the session header) — primary_email,
 * preferred_language and resume_token now live there, not on enrEnrollments.
 *
 * DOS CAMINOS con contratos de respuesta DISTINTOS:
 *   - `resume_token` (uso interno del wizard, "Guardar y seguir luego"): el
 *     grupo se DERIVA del token (KAL-4, `requireResumeToken_`) — NUNCA se lee
 *     del cuerpo de la petición. Los errores SÍ se propagan (el wizard los
 *     muestra como toast).
 *   - `primary_email` (servicio público de recuperación, la landing): respuesta
 *     CONSTANTE `{sent:true, warm_ticket:<uuid>}` exista o no una solicitud para
 *     ese email — WIZ-ENUM (audit 2026-07-27), mismo patrón anti-enumeración que
 *     KAL-10. Nunca lanza por "no encontrado"/bloqueo/fallo
 *     de envío; el motivo real solo va a log redactado (KAL-11). Si el email no
 *     tiene grupo, la creación de la solicitud nueva se delega server-side a
 *     `initEnrollmentSession_` (verja reCAPTCHA fail-closed).
 *
 * @param {Object} p - { resume_token } or
 *                     { primary_email, preferred_language?, recaptcha_token? }
 */
function sendMagicLink_(p) {
  if (p && p.resume_token) {
    // ── LA QUINTA PUERTA, AHORA CON LLAVE (②26, 2026-08-10) ──────────────────
    // Rama INTERNA: "Guardar y seguir luego", que el asistente llama DESDE DENTRO
    // de la sesión de la familia — donde el resume_token ya existe.
    //
    // Hasta hoy esta rama entraba por el identificador del expediente que venía en
    // el CUERPO de la petición y NO pedía nada más: ni verja ni credencial, solo
    // que el identificador tuviera forma de UUID. Y el identificador lo reparte el
    // propio sistema (entonces, al abrir una solicitud, a cambio de un reCAPTCHA).
    // Con él, cualquiera desde internet podía, hasta 5 veces por hora: bombardear el
    // buzón de esa familia, ROTAR su enlace vivo bajo los pies de quien estuviera
    // rellenando la solicitud, y agotarle el cupo (⇒ su recuperación legítima de esa
    // hora se rechaza). El token NO se filtraba en la respuesta ⇒ no había toma de
    // control; lo que había era hostigamiento.
    //
    // KAL-4: el grupo se DERIVA del token y NUNCA se lee del cuerpo. `requireResumeToken_`
    // es el gate canónico de las mutaciones de /apply — se reutiliza tal cual (trae el
    // rechazo de abandonado y el TTL de 7 días que esta rama comprobaba a mano), en su
    // forma VIVA: nunca el memo de lectura, porque esta rama ROTA el token.
    //
    // VA LO PRIMERO, antes del cupo y del resto de lecturas: mismo motivo que la verja
    // de la rama pública (②2) — quien no trae llave no debe poder gastar trabajo ni
    // consumirle el cupo a una familia real.
    const groupId = requireResumeToken_(p);

    // TIMELINE DEL CORREO (2026-09-11) — se abre DESPUÉS de la puerta a propósito: la puerta
    // va lo primero de esta rama por seguridad (②26) y nada puede colarse por delante, ni
    // siquiera una línea de medición. El reloj no se pierde: la referencia es la entrada a
    // `doPost`, así que este primer tramo YA incluye lo que costó la puerta.
    const trazaInterna = _trazaAbrir_('interna');
    _trazaPaso_(trazaInterna, 'puerta_del_enlace');

    // ②17 (2026-08-23) — ESTA ERA UNA DE LAS DOS ÚLTIMAS LECTURAS DIRECTAS A AppSheet DEL
    // CAMINO VIVO. Ahora la fila la da el lector ÚNICO `_expedienteDelToken_` (sexto tramo),
    // y **CUESTA CERO VIAJES**: `requireResumeToken_`, dos líneas más arriba, acaba de
    // archivar esta misma fila en la memoria de EJECUCIÓN bajo la clave ESTRICTA.
    //
    // ⚠️ EL COMENTARIO QUE VIVÍA AQUÍ ESTABA CADUCADO, y era lo único que sostenía la
    // lectura: decía que se pagaba «una lectura de más» porque «el gate ya bajó esta misma
    // fila para validar el token, PERO NO LA DEVUELVE». Eso dejó de ser cierto el
    // 2026-08-16 (duodécimo tramo) y del todo el 2026-08-19, cuando esa memoria pasó a
    // indexarse también por TOKEN — que es justo como la pide este lector.
    //
    // Los CINCO campos que esta función usa de la fila (`primary_email`, `resume_token`,
    // `submitted_at`, `enrollment_group_id`, `preferred_language`) están TODOS en la
    // proyección de `enr.expedienteDelToken` (KMS) — no hubo que ampliarla.
    //
    // ⛔ MODO ESTRICTO a propósito (sin `tolerarSesionCerrada`): el gate ya aplicó sus tres
    // rechazos, y pedir tolerancia aquí serviría —o archivaría— una fila bajo la otra clave.
    // ⚠️ Va ANTES de renovar el token, como todo lo de esta rama: la renovación lo ROTA.
    const consultaGrp = _expedienteDelToken_(p.resume_token);
    if (!consultaGrp.ok) {
      // Se distinguen los dos fallos, mismo criterio que la puerta: «el KMS CONTESTÓ que el
      // token no vale» (raro aquí — el gate acaba de validarlo) vs. «no se pudo preguntar».
      // Confundirlos convertiría un KMS caído en «tu enlace no vale». Esta rama SÍ propaga
      // sus errores al cliente (WIZ-ENUM regla 4), así que lanzar es lo correcto.
      if (consultaGrp.rechazo) throw new Error(consultaGrp.rechazo);
      const errKms = new Error('KMS_UNREACHABLE: ' + (consultaGrp.motivo || 'sin motivo'));
      errKms.code = 'KMS_UNREACHABLE';
      throw errKms;
    }
    const grp = consultaGrp.fila;
    if (!grp) throw new Error('Enrollment group not found');
    // DL-E38 a1: per-guardian destination — if the family is recovering with a
    // specific guardian email (matched server-side against enrEmails of the
    // group), send the link to THAT guardian; else fallback to the group
    // primary_email (GAP-2 / pre-Step-2). KAL-4: groupId derived from token-path
    // caller, recovered_email only ever a discriminator validated against real rows.
    let destEmail = grp.primary_email;
    // ②17 (noveno tramo, 2026-08-15): el lote paralelo de `enrEmails` + `enrPersons` que
    // alimentaba a los dos resolvedores y a `findEmailIdForGuardian_` DESAPARECE — bajaba a
    // este proceso público y anónimo la ficha COMPLETA de cada persona del expediente,
    // MENORES INCLUIDOS, solo para saber quién es tutor. Lo contesta el KMS, y la MISMA
    // pregunta devuelve además el `email_id` del enlace (antes, una tercera pasada).
    // ⛔ La DECISIÓN sigue aquí, verbatim: preferir el correo que la familia tecleó y caer al
    //    `primary_email` (tutor 1 / artefacto Stage-1) solo si aquél no resuelve a un tutor.
    // ⚠️ Va ANTES de renovar el token: la renovación lo ROTA, y el token viejo deja de
    //    resolver ⇒ preguntar después devolvería `n` vacío para toda familia con borrador.
    let nEmailId = null;
    // F-02 — primero el `n`: la puerta acaba de comprobar que es del tutor de este enlace.
    const tutorDelEnlace = _esUuid_(p.n) ? _tutorQueRecupera_(p.resume_token, { n: String(p.n).trim() }) : null;
    const tutorTecleado = (!(tutorDelEnlace && tutorDelEnlace.tutor && tutorDelEnlace.correo) && p.recovered_email)
      ? _tutorQueRecupera_(p.resume_token, { correo: p.recovered_email })
      : null;
    if (tutorDelEnlace && tutorDelEnlace.tutor && tutorDelEnlace.correo) {
      destEmail = tutorDelEnlace.correo;
      nEmailId = tutorDelEnlace.email_id;
    } else if (tutorTecleado && tutorTecleado.tutor) {
      destEmail = String(p.recovered_email).toLowerCase().trim();
      nEmailId = tutorTecleado.email_id;
    } else {
      const tutorPrimario = _tutorQueRecupera_(p.resume_token, { correo: grp.primary_email });
      // Sin correo tecleado que resuelva: si el `primary_email` es de un tutor (caso
      // tutor-1 / artefacto Stage-1), ése es el tutor del enlace y de él sale el `n`.
      if (tutorPrimario.tutor) nEmailId = tutorPrimario.email_id;
    }
    _trazaPaso_(trazaInterna, 'kms_cabecera_y_tutor');
    _checkMagicLinkRateLimit_((destEmail || '').toLowerCase().trim());
    _checkMagicLinkRateLimitIp_(null /* KAL-6: IP source pending — GAS no expone IP; noop */);
    _trazaPaso_(trazaInterna, 'cupo_por_buzon');

    // Renew token + created_at for non-submitted sessions so the new link is
    // always valid for a fresh 7-day window regardless of when the session was
    // originally created. Also invalidates any previously sent magic links.
    // P1-B: la renovación la hace el KMS (enr.renewApplicationSession) — minta el token
    // nuevo server-side (CSPRNG) y lo persiste; si no pudo persistir (P72) devuelve
    // renewed:false con el token vivo (mismo fallback que el batch multi histórico).
    // F-02 — si no se puede renovar sale el enlace que ESTE tutor presentó; el de la ficha
    // puede ser el del otro.
    let tokenToSend = String(p.resume_token).trim();
    // ⛔ `2026-09-23-el-enlace-se-sustituye-antes-de-mandarlo` — lo que esta petición ROTA
    // de verdad, para poder deshacerlo si el correo no sale. Ver `_conLosEnlacesRotados_`.
    const rotaciones = [];
    // ★ «El enlace entra sin esperar» (2026-09-14) — **SIEMPRE SE RENUEVA.** El margen de
    // `③18.bis.15` se retiró entero (ver la lápida junto a `RESUME_TOKEN_TTL_MS_`): cada envío
    // rota el enlace y manda el nuevo, que es lo que hace que la gracia de los 10 minutos se
    // pueda acuñar sobre un token RECIÉN ROTADO en todo expediente rotable.
    // ⛔ Una ENVIADA no rota el enlace de la ficha (DL-E38), pero se pregunta igual: el KMS
    // devuelve el PROPIO de este tutor, y no el que comparte con el otro (F-02). Sin tutor
    // resuelto no hay a quién dárselo y sigue saliendo el de siempre.
    if (!grp.submitted_at || nEmailId) {
      // ★ D213 — SE LE DICE AL KMS DE QUÉ TUTOR ES EL ENLACE QUE RENUEVA. Sin esto el KMS
      // solo puede tocar la casilla de la ficha, y el enlace del otro tutor se quedaría
      // apuntando a un valor que ya nadie tiene ⇒ la cancelación de D213, otra vez. El
      // `nEmailId` ya está resuelto aquí arriba, ANTES de rotar, y es el mismo que va en el `?n=`.
      const touch = kmsProxy_('enr.renewApplicationSession', {
        resume_token: grp.resume_token, n: nEmailId || undefined,
      });
      tokenToSend = (touch && touch.resume_token) || tokenToSend;
      // ⛔ ②17 (2026-08-19) — AQUÍ SE ROTA EL ENLACE, así que la cabecera que la puerta dejó
      // en la memoria de EJECUCIÓN queda CADUCA: lleva dentro el `resume_token` VIEJO, que a
      // partir de esta línea ya no resuelve. Se OLVIDA en el acto —la vieja y la nueva— para
      // que nadie, ni hoy ni en un camino futuro, sirva de memoria un enlace muerto. Esta
      // rama NUNCA se sirve de la memoria: su gate es `requireResumeToken_` en forma VIVA, y
      // corre ANTES de esta rotación.
      // ★ PARTE (B) — la copia de la puerta se MUEVE al token nuevo ANTES de olvidar la
      // vieja (leerla después de borrarla no devolvería nada). Solo se mueve lo que YA
      // existía: si no hay copia, aquí no pasa nada. Ver `_moverLaCopiaDeLaPuerta_`.
      const rotado = !!(touch && touch.renewed && touch.resume_token);
      const movida = rotado ? _moverLaCopiaDeLaPuerta_(p.resume_token, tokenToSend, groupId) : false;
      _olvidarCabeceraMemo_(p.resume_token, groupId);
      // El olvido DEFENSIVO del token nuevo se conserva tal cual cuando no se ha movido
      // nada; si se movió, borrarlo tiraría justo la copia que acabamos de trasladar.
      if (!movida) _olvidarCabeceraMemo_(tokenToSend, groupId);
      if (rotado) rotaciones.push({ token_viejo: p.resume_token, token_nuevo: tokenToSend, grupo_id: groupId, n: nEmailId || null });
      if (touch && touch.renewed) {
        // KAL-11: redact group_id UUID before persisting to Stackdriver.
        Logger.log(redact_('sendMagicLink_: renewed token for group ' + grp.enrollment_group_id));
      }
    }
    _trazaPaso_(trazaInterna, 'kms_renovar_enlace', {
      n: grp.submitted_at ? 0 : 1,
    });

    // IDENTITY-FROM-LINK (2026-06-11): `n` := email_id de la fila enrEmails del guardian
    // destino (opaco, sin PII, ya existe). La identidad viaja EN EL ENLACE; cero columna.
    // ②17: ya resuelto arriba, en la MISMA pregunta que dijo de quién es el correo. Sin
    // tutor que case → `nEmailId` queda null y el enlace sale sin `n`, igual que antes.
    // Gracia OTP-skip anclada al resume_token recién rotado (single-use, 10 min).
    // ★ «El enlace entra sin esperar» (2026-09-14) — SE ACUÑA SIEMPRE, que es el punto 5 de la
    // especificación de Diego: *«siempre que lo haga entre el envío y los siguientes 10 minutos,
    // entra directamente sin necesidad de OTP»*. Con el margen retirado, el token que va en el
    // correo es el RECIÉN ROTADO en todo expediente rotable ⇒ la propiedad que declara
    // `_mintMagicLinkNonce_` se cumple. ⚠️ El ÚNICO caso sin rotación es el expediente **ya
    // enviado** (el KMS lo rechaza por diseño): ahí la gracia va sobre el token vivo, igual que
    // desde siempre hasta el 2026-09-11 — comportamiento restaurado, no puerta nueva.
    _mintMagicLinkNonce_(tokenToSend, grp.enrollment_group_id, destEmail);
    const langP1 = grp.preferred_language || 'es';
    // WIZARD-TERMINAL P3: el contenido lo gobierna el KMS. Path 1 (single session, p.ej.
    // desde dentro del wizard) → isFirstApp false (sin bloque GDPR).
    const resumeUrlP1 = RESUME_BASE_URL + tokenToSend + (nEmailId ? '?n=' + nEmailId : '');
    _trazaPaso_(trazaInterna, 'armar_el_enlace', { n_expedientes: 1 });
    // ⛔ ROTAR Y ENVIAR SON UNA SOLA COSA (2026-09-23): si el correo no se acepta, el
    // enlace que la familia tiene en la mano VUELVE a valer. El error se sigue propagando
    // —esta rama SÍ los propaga (WIZ-ENUM regla 4)—, solo que ya no deja a nadie fuera.
    _conLosEnlacesRotados_(rotaciones, function () {
      return sendViaKmsNotify_('WIZARD_MAGIC_LINK', destEmail, {
        family_name:      '',
        resume_url:       resumeUrlP1,
        // El `n` va también aquí: es lo que permite reconocer el enlace propio de un tutor.
        report_url:       REPORT_BASE_URL + tokenToSend + (nEmailId ? '?n=' + nEmailId : ''),
        gdpr_block:       _kmsRenderGdprBlock_(false),
        admissions_email: ADMISSIONS_EMAIL,
        // TIMELINE — viaja al KMS y acaba en la fila del trabajo. Cero datos de familia.
        _traza:           _trazaParaElKms_(trazaInterna, 'WIZARD_MAGIC_LINK'),
        lang:             langP1,
      });
    });
    // SPEC-WIZ-WARMUP-V2: ticket para que el frontend dispare warmBundle fire-and-forget
    // con el token NUEVO (que solo viaja por email). Identidad warm = la del click real.
    // ★ `r: 1` — «El enlace entra sin esperar» (2026-09-14): este ticket nace de un ENVÍO de
    // enlace, así que su fase `kms` REHACE la copia con lo que hay en la base AHORA en vez de
    // reusar la que hubiera, y la deja bajo la clave (expediente × tutor) que el clic va a leer
    // — el mismo `n` opaco que viaja en el `?n=` del enlace.
    // ★ «Dos llamadas menos al entrar» (2026-09-14) — el correo YA salió; ahora, con lo
    // que cuesta el envío y NO lo que cuesta el clic, se deja la copia de la puerta y la
    // del cuestionario listas para cuando esta familia pulse su enlace.
    _dejarElClicSinLlamadas_(tokenToSend, langP1, { correo: destEmail, n: nEmailId });
    return { sent: true, warm_ticket: _mintWarmTicket_([{ t: tokenToSend, n: nEmailId, e: destEmail, l: langP1, r: 1 }]) };
  } else if (p.primary_email) {
    // ── WIZ-ENUM (audit 2026-07-27): ACK CONSTANTE anti-enumeración (KAL-10) ──
    // ANTES: grupo existente → `{sent:true}`; sin grupo → `throw 'Enrollment group
    // not found'`. Dos respuestas DISTINGUIBLES en un action del dispatcher público
    // (manifest ANYONE_ANONYMOUS, sin verja reCAPTCHA) ⇒ oráculo: cualquiera con
    // internet podía preguntar "¿esta familia está matriculando?" email a email.
    // AHORA: TODO el trabajo (buscar grupo, rotar token, mandar el enlace, o crear
    // la sesión nueva) es BEST-EFFORT SILENCIOSO y la respuesta es SIEMPRE la misma
    // forma — `_magicLinkConstantAck_()`. Mismo patrón que `reportUnsolicited_`
    // (ack incondicional). Lo "no encontrado" solo se registra en log REDACTADO
    // (KAL-11), nunca en la respuesta.
    //
    // La decisión recuperar-vs-crear vive AHORA SERVER-SIDE (antes la tomaba el
    // cliente ramificando sobre el propio oráculo: la landing leía "not found" y
    // llamaba a initEnrollmentSession). Ver la rama "sin grupo" abajo.
    // TIMELINE DEL CORREO (2026-09-11) — se abre AQUÍ, lo primero de la rama pública, para
    // que el reloj empiece a contar antes de la verja. Ver el bloque de arriba.
    const trazaCorreo = _trazaAbrir_('publica');
    assertValidEmail_(p.primary_email, 'primary_email');
    const typedEmail = p.primary_email.toLowerCase().trim();

    // ── LA VERJA, LO PRIMERO (②2, 2026-08-09) ────────────────────────────────
    // El ACK ya era indistinguible (WIZ-ENUM), pero EL TIEMPO NO: con expediente
    // esta rama hace dos viajes al KMS (renovar el enlace + mandar el correo) y
    // tarda ~46 s; sin expediente se queda en ~7 s. Cronometrando, cualquiera con
    // internet volvía a preguntar «¿esta familia está matriculando?» email a email,
    // que es EXACTAMENTE lo que el ack constante vino a cerrar.
    //
    // Se cierra quitando el trabajo caro del camino de quien no pasa la verja —
    // NO igualando tiempos con una espera. Igualar habría obligado a retener cada
    // petición ~50 s, y Apps Script limita las ejecuciones simultáneas: unas pocas
    // peticiones dejarían la ÚNICA puerta pública de admisiones sin atender. Se
    // habría cambiado un oráculo por una caída.
    //
    // Coste para las familias: NINGUNO. La portada ya calcula y manda este token
    // en esta misma llamada (`LandingPage.jsx`, `grecaptcha.execute`), y crear una
    // solicitud YA exigía la misma verja — si no estuviera configurada, dar de alta
    // estaría roto hoy. Además la portada NO espera la respuesta (fire-and-forget):
    // pinta su pantalla genérica al instante.
    //
    // NUNCA lanza: un error aquí solo puede distinguirse de un éxito ⇒ mismo ack.
    const verja = _verjaPublicaVeredicto_(p.recaptcha_token);
    _trazaPaso_(trazaCorreo, 'verja_recaptcha');
    if (!verja.ok) {
      Logger.log(redact_('sendMagicLink_: suppressed for ' + typedEmail +
                 ' (' + verja.code + ') — constant ack (②2)'));
      return _magicLinkConstantAck_();
    }

    // Rate-limit ANTES del lookup: el cupo se consume igual exista o no el grupo
    // (comprobarlo DESPUÉS haría que "no consumir cupo" fuese otro oráculo). Un
    // bloqueo NO se surface: `BLOCKED_BY_REPORT` delata que ese email recibió un
    // enlace alguna vez, y `RATE_LIMITED` delataría el tráfico previo del email.
    // Se traga y se devuelve el mismo ack — el cupo SÍ se aplica (no se envía nada).
    try {
      _checkMagicLinkRateLimit_(typedEmail);
      _checkMagicLinkRateLimitIp_(null /* KAL-6: IP source pending — GAS no expone IP; noop */);
    } catch (eRate) {
      Logger.log(redact_('sendMagicLink_: suppressed for ' + typedEmail +
                 ' (' + ((eRate && eRate.code) || 'RATE') + ') — constant ack'));
      return _magicLinkConstantAck_();
    }
    _trazaPaso_(trazaCorreo, 'cupo_por_buzon');

    try {
      // ── ②17 OCTAVO TRAMO (2026-08-15): LAS LECTURAS LAS HACE EL KMS ─────────
      // Este proceso es PÚBLICO Y ANÓNIMO y hasta hoy preguntaba a AppSheet, con la
      // credencial de la aplicación ENTERA, filtrando por un correo que teclea
      // cualquiera: los expedientes de ese correo, TODAS las filas de `enrEmails` de
      // ese buzón, y la ficha COMPLETA de cada persona —MENORES INCLUIDOS— de los
      // expedientes que casaran, solo para comprobar que el correo es de un tutor.
      // Ahora lo sirve `enr.recuperacionDelCorreo` con los MISMOS filtros,
      // proyectado a cinco campos por expediente y un identificador opaco por
      // expediente. Lector ÚNICO: `_recuperacionDelCorreo_`.
      //
      // ⛔ LA DECISIÓN NO SE MUEVE: preferir la lista del correo principal y caer a la
      // del tutor sigue AQUÍ, verbatim — por eso llegan las dos listas por separado.
      //
      // DL-E38: la recuperación DEBE funcionar para expedientes ya enviados / admitidos,
      // para que el enlace los devuelva a la firma. Solo se excluyen los abandonados; a
      // los enviados se les manda su token EXISTENTE (abajo se salta su renovación,
      // igual que en el camino 1).
      // ★ 2026-09-11 — LA CACHÉ VA PRIMERO. Este viaje costó **16,8 s** medidos, y ~15 de
      // ellos son el SALTO, no la consulta (§`_recuperacionDeLaCache_`, arriba, con el porqué
      // y con todo lo que la copia NO cubre). Sirve solo respuestas NO VACÍAS y con el sello
      // de cada expediente al día; cualquier duda es un fallo de caché y se recorre el camino
      // de siempre, byte a byte.
      let recuperacion = _recuperacionDeLaCache_(p.primary_email);
      const deLaCacheRecu = !!recuperacion;
      if (!recuperacion) recuperacion = _recuperacionDelCorreo_(p.primary_email);
      // TIMELINE — primer viaje al KMS de esta rama (`enr.recuperacionDelCorreo`). Con
      // `de_cache:true` el paso sale en ~0 ms porque NO hubo viaje.
      _trazaPaso_(trazaCorreo, 'kms_recuperacion_del_correo', { de_cache: deLaCacheRecu });
      // DL-E38 a1: un tutor NO principal recupera con SU propio correo — el KMS localiza
      // esos expedientes por `enrEmails` (y comprueba ahí dentro que la fila es de un
      // tutor, no de un menor). El enlace se manda al correo tecleado, o sea al buzón de
      // ese tutor.
      let rows = recuperacion.porCorreoPrincipal;
      if (!rows || !rows.length) {
        rows = recuperacion.porTutor;
      }
      if (!rows || !rows.length) {
        // WIZ-ENUM: sin grupo NO se lanza — ack constante. Y como la landing ya no
        // puede ramificar (no hay señal), la creación de la solicitud nueva se hace
        // AQUÍ, best-effort, delegando en el escritor probado `initEnrollmentSession_`
        // (mismos parámetros que la landing le pasaba: primary_email + idioma +
        // recaptcha_token). Su verja reCAPTCHA sigue siendo FAIL-CLOSED y es la que
        // gobierna la creación: sin token válido NO se crea nada y NO se manda nada
        // (un bot sin reCAPTCHA no gana capacidad nueva). El `resume_token` que devuelve NO se
        // propaga al cliente (KAL-7: viaja solo por email).
        Logger.log(redact_('sendMagicLink_: no open group for ' + typedEmail + ' — constant ack (WIZ-ENUM)'));
        let created = null;
        try {
          created = initEnrollmentSession_({
            primary_email:      p.primary_email,
            preferred_language: p.preferred_language || 'es',
            recaptcha_token:    p.recaptcha_token || null,
            source_code:        'WEB_PUBLIC',
          }, { internal: true });   // WIZ-ENUM: el cupo de magic-link YA se consumió arriba
        } catch (eInit) {
          // Sin reCAPTCHA válido / rate-limit / fallo del KMS → no se crea sesión.
          // NUNCA se surface (delataría el camino tomado). KAL-11: redactado.
          Logger.log(redact_('sendMagicLink_: new-session fallback not performed (' +
                     ((eInit && eInit.message) || 'unknown') + ')'));
        }
        return _magicLinkConstantAck_(created && created.warm_ticket);
      }

      // Renew tokens + created_at for NON-submitted sessions before sending so the
      // new link is valid for a fresh 7-day window. Submitted/AD sessions keep
      // their EXISTING resume_token untouched (no created_at reset) — exactly like
      // Path 1 — so recovery into signing reuses the live token.
      // P1-B (WIZARD-DIRECT-WRITE-MIGRATION): las renovaciones (Edits) se portan al KMS
      // — un enr.renewApplicationSession por grupo NO-submitted (el KMS minta y persiste el
      // token server-side). Si una renovación falla, ese grupo conserva su token
      // original (mismo fallback que el batch histórico). La lectura de enrEmails por
      // grupo sigue en UN batch paralelo (read-only, PERF 2026-06-12 intacta).
      const sorted = rows.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
      // ★ D213 — DE QUÉ TUTOR ES CADA ENLACE QUE SE VA A RENOVAR. Es el MISMO mapa que compone
      // el `?n=` del correo, unas líneas más abajo; se lee aquí porque la renovación va ANTES.
      // ⛔ Sin esto el KMS solo tocaría la casilla de la ficha, y **la recuperación desde la
      // portada —que es el camino principal— seguiría cancelando el enlace del otro tutor**.
      const nPorExpediente = recuperacion.identificadorDeCorreo || {};
      const newTokens = {};   // group_id → token nuevo persistido por el KMS
      // ⛔ `2026-09-23-el-enlace-se-sustituye-antes-de-mandarlo` — lo que esta petición ROTA
      // de verdad, para poder deshacerlo si el correo no sale. Ver `_conLosEnlacesRotados_`.
      const rotaciones = [];
      // TIMELINE — cada renovación es UN viaje al KMS más, y son N (uno por expediente sin
      // enviar). Es justo el tramo que crece con el número de solicitudes de esa familia, así
      // que se cuenta aparte y con su número: sin eso, «tardó mucho» no dice si fue un viaje
      // lento o cuatro viajes normales.
      const _renovaciones = [];
      // ★ «El enlace entra sin esperar» (2026-09-14) — **SIEMPRE SE RENUEVA**, salvo las
      // enviadas (que el KMS no rota por diseño). El margen de `③18.bis.15` se retiró entero:
      // ver la lápida junto a `RESUME_TOKEN_TTL_MS_`.
      sorted.forEach(g => {
        // F-02: una enviada no rota la ficha, pero el KMS da el enlace PROPIO de este tutor.
        if (g.submitted_at && !nPorExpediente[g.enrollment_group_id]) return;
        const _tRenov = Date.now();
        try {
          const touch = kmsProxy_('enr.renewApplicationSession', {
            resume_token: g.resume_token, n: nPorExpediente[g.enrollment_group_id] || undefined,
          });
          _renovaciones.push(Date.now() - _tRenov);
          // ⛔ ②17 (2026-08-19) — misma rotación, mismo olvido que en la rama de arriba.
          // ★ PARTE (B) — ídem: mover antes de olvidar. Esta rama NO tiene puerta viva, así
          // que aquí NO se fabrica ninguna ficha: solo se traslada una copia que una puerta
          // viva escribió antes (y que caduca en su instante absoluto original).
          const rotadoG = !!(touch && touch.renewed && touch.resume_token);
          const movidaG = rotadoG
            ? _moverLaCopiaDeLaPuerta_(g.resume_token, touch.resume_token, g.enrollment_group_id)
            : false;
          _olvidarCabeceraMemo_(g.resume_token, g.enrollment_group_id);
          if (touch && touch.resume_token && !movidaG) _olvidarCabeceraMemo_(touch.resume_token, g.enrollment_group_id);
          if (touch && touch.renewed && touch.resume_token) {
            newTokens[g.enrollment_group_id] = touch.resume_token;
            rotaciones.push({ token_viejo: g.resume_token, token_nuevo: touch.resume_token,
                              grupo_id: g.enrollment_group_id,
                              n: nPorExpediente[g.enrollment_group_id] || null });
          } else if (g.submitted_at && touch && touch.resume_token) {
            newTokens[g.enrollment_group_id] = touch.resume_token;   // ya tenía el suyo: nada que deshacer
          } else {
            // KAL-11: redact group_id UUID.
            Logger.log(redact_('sendMagicLink_: token not renewed for group ' + g.enrollment_group_id + ' (KMS fallback — keeps live token)'));
          }
        } catch (e) {
          _renovaciones.push(Date.now() - _tRenov);
          Logger.log(redact_('sendMagicLink_: failed to renew token for group ' + g.enrollment_group_id + ': ' + e.message));
        }
      });
      _trazaPaso_(trazaCorreo, 'kms_renovar_enlace', {
        n:       _renovaciones.length,
        cada_ms: _renovaciones,
      });
      // ②17 (octavo tramo): el `email_id` de ESTE buzón en CADA expediente ya viene
      // resuelto por el KMS —que es quien lee `enrEmails`—, de modo que aquí no se
      // vuelve a AppSheet ni cruzan filas de correos. Sigue siendo "el identificador
      // del MISMO expediente": el mapa está indexado por expediente, así que no puede
      // colarse un `email_id` ajeno en el enlace. Sin él → `n` ausente → enlace
      // group-scoped, exactamente el respaldo de antes.
      const identificadorDeCorreo = recuperacion.identificadorDeCorreo;
      const grps = sorted.map(g => {
        const gid = g.enrollment_group_id;
        return (gid in newTokens) ? { ...g, resume_token: newTokens[gid] } : g;
      });

      // ★ 2026-09-11 — SE GUARDA AQUÍ, y el sitio importa: DESPUÉS del bucle de renovación.
      // Así la entrada lleva los tokens FINALES (`newTokens` ya aplicado) y los sellos de
      // DESPUÉS de los bumps que la propia rotación acaba de provocar ⇒ queda consistente
      // consigo misma. Guardarla antes dejaría una entrada con el token que acaba de morir.
      //
      // ⚠️ `created_at` se REFRESCA en los que rotaron, por el MISMO motivo que
      // `_moverLaCopiaDeLaPuerta_`: el KMS lo reescribe al rotar (reinicia el plazo de 7
      // días), y conservar el viejo haría que el juez del enlace (`_rechazosDelEnlace_`) lo
      // creyera más viejo de lo que es — con el único efecto de rechazar antes de tiempo un
      // enlace que todavía vale.
      try {
        const _conTokenFinal = (lista) => (lista || []).map(g => {
          const nt = newTokens[g.enrollment_group_id];
          return nt ? Object.assign({}, g, { resume_token: nt, created_at: new Date().toISOString() }) : g;
        });
        _guardarRecuperacionEnCache_(p.primary_email, {
          por_correo_principal:    _conTokenFinal(recuperacion.porCorreoPrincipal),
          por_tutor:               _conTokenFinal(recuperacion.porTutor),
          identificador_de_correo: identificadorDeCorreo,
        });
      } catch (eCache) { /* guardar la copia NUNCA puede impedir que salga el enlace */ }

      // IDENTITY-FROM-LINK (2026-06-11): el link va al email tecleado (p.primary_email =
      // buzón del guardian dueño). `n` := email_id de la fila enrEmails de ESE email en
      // CADA grupo recuperado (opaco, sin PII, ya existe). La identidad viaja en el enlace.
      const identityEmail = p.primary_email.toLowerCase().trim();

      const lang = grps[0].preferred_language || 'es';
      if (grps.length === 1) {
        // Use the single-link template (with full security footer + GDPR block)
        // instead of the abridged multi template when there's actually only one
        // open session — which is the common case under the new single-session policy.
        const nEmailId = identificadorDeCorreo[grps[0].enrollment_group_id] || null;
        // ★ «El enlace entra sin esperar» — la gracia se acuña SIEMPRE (punto 5 de la
        // especificación de Diego). Con el margen retirado el token es el recién rotado en
        // todo expediente rotable; el ya ENVIADO va sobre su token vivo, como desde siempre.
        _mintMagicLinkNonce_(grps[0].resume_token, grps[0].enrollment_group_id, p.primary_email);
        // WIZARD-TERMINAL P3: contenido gobernado por el KMS. isFirstApp false (recuperación).
        const resumeUrlR = RESUME_BASE_URL + grps[0].resume_token + (nEmailId ? '?n=' + nEmailId : '');
        _trazaPaso_(trazaCorreo, 'armar_el_enlace', { n_expedientes: 1 });
        // ⛔ ROTAR Y ENVIAR SON UNA SOLA COSA (2026-09-23): si el correo no se acepta, el
        // enlace que la familia tiene en la mano VUELVE a valer. ⚠️ Lo que esta rama
        // DEVUELVE no cambia ni un byte —el `catch (eSend)` de abajo sigue dando el ack
        // constante de WIZ-ENUM—: lo que cambia es lo que DEJA ESCRITO.
        _conLosEnlacesRotados_(rotaciones, function () {
          return sendViaKmsNotify_('WIZARD_MAGIC_LINK', p.primary_email, {
            family_name:      '',
            resume_url:       resumeUrlR,
            report_url:       REPORT_BASE_URL + grps[0].resume_token + (nEmailId ? '?n=' + nEmailId : ''),
            gdpr_block:       _kmsRenderGdprBlock_(false),
            admissions_email: ADMISSIONS_EMAIL,
            lang:             lang,
            // TIMELINE — viaja al KMS y acaba en la fila del trabajo. Cero datos de familia.
            _traza:           _trazaParaElKms_(trazaCorreo, 'WIZARD_MAGIC_LINK'),
          });
        });
        // SPEC-WIZ-WARMUP-V2: ticket de warm con el token (renovado o vivo) del grupo.
        // WIZ-ENUM: misma forma de respuesta que el camino "sin grupo".
        // ★ `r: 1` — ver el porqué en la rama de token: el envío rehace la copia.
        // ★ «Dos llamadas menos al entrar» (2026-09-14) — el correo YA salió; ahora, con lo
        // que cuesta el envío y NO lo que cuesta el clic, se deja la copia de la puerta y la
        // del cuestionario listas para cuando esta familia pulse su enlace.
        _dejarElClicSinLlamadas_(grps[0].resume_token, lang, { correo: identityEmail, n: nEmailId });
        return _magicLinkConstantAck_(_mintWarmTicket_([{ t: grps[0].resume_token, n: nEmailId, e: identityEmail, l: lang, r: 1 }]));
      } else {
        // Un email_id por grupo (paralelo a los tokens): cada link lleva el `n` del email
        // del guardian en SU grupo. La gracia OTP-skip se ancla al resume_token de cada grupo.
        const nEmailIds = grps.map(g => identificadorDeCorreo[g.enrollment_group_id] || null);
        // ★ «El enlace entra sin esperar» — mismo criterio que la rama de un solo
        // expediente: la gracia se acuña SIEMPRE.
        grps.forEach(g => {
          _mintMagicLinkNonce_(g.resume_token, g.enrollment_group_id, p.primary_email);
        });
        // WIZARD-TERMINAL P3: la lista de enlaces la pre-renderiza el wizard en UN placeholder;
        // el resto del contenido (saludo, footer) lo gobierna el KMS. El report link usa el
        // primer token (reportUnsolicited_ bloquea el email, no la sesión — cualquiera vale).
        _trazaPaso_(trazaCorreo, 'armar_los_enlaces', { n_expedientes: grps.length });
        // ⛔ ROTAR Y ENVIAR SON UNA SOLA COSA (2026-09-23) — y aquí son N enlaces en UN
        // correo: si ese correo no se acepta, se reponen LOS N. Uno solo repuesto dejaría a
        // la misma familia dentro de una solicitud y fuera de otra.
        _conLosEnlacesRotados_(rotaciones, function () {
          return sendViaKmsNotify_('WIZARD_MAGIC_LINK_MULTI', p.primary_email, {
            family_name:        '',
            resume_links_block: _kmsRenderResumeLinksBlock_(grps.map(g => g.resume_token), nEmailIds, lang),
            report_url:         REPORT_BASE_URL + grps[0].resume_token + (nEmailIds[0] ? '?n=' + nEmailIds[0] : ''),
            admissions_email:   ADMISSIONS_EMAIL,
            // TIMELINE — viaja al KMS y acaba en la fila del trabajo. Cero datos de familia.
            _traza:             _trazaParaElKms_(trazaCorreo, 'WIZARD_MAGIC_LINK_MULTI'),
            lang:               lang,
          });
        });
        // SPEC-WIZ-WARMUP-V2: UN ticket que cubre los N grupos (warmBundle los recorre).
        // WIZ-ENUM: misma forma de respuesta que el camino "sin grupo".
        // ★ `r: 1` — ver el porqué en la rama de token: el envío rehace la copia de CADA uno.
        // ★ «Dos llamadas menos al entrar» (2026-09-14) — el correo YA salió; ahora, con lo
        // que cuesta el envío y NO lo que cuesta el clic, se deja la copia de la puerta y la
        // del cuestionario listas para cuando esta familia pulse su enlace.
        // Con VARIOS expedientes, cada uno tiene su propia puerta; el cuestionario es UNO
        // (tenant-estático) y el primero lo deja escrito para todos.
        grps.forEach((g, i) => _dejarElClicSinLlamadas_(g.resume_token, lang, { correo: identityEmail, n: nEmailIds[i] }));
        return _magicLinkConstantAck_(_mintWarmTicket_(grps.map((g, i) => ({ t: g.resume_token, n: nEmailIds[i] || null, e: identityEmail, l: lang, r: 1 }))));
      }
    } catch (eSend) {
      // WIZ-ENUM: cualquier fallo del camino de envío (AppSheet, KMS notify, …) se
      // traga y devuelve el MISMO ack. Un error propagado aquí solo puede ocurrir
      // cuando el grupo EXISTE → sería un oráculo residual. KAL-11: log redactado.
      Logger.log(redact_('sendMagicLink_: send path failed for ' + typedEmail + ' — constant ack (' +
                 ((eSend && eSend.message) || 'unknown') + ')'));
      return _magicLinkConstantAck_();
    }
  } else {
    throw new Error('Missing resume_token or primary_email');
  }
}

/**
 * Marks an enrollment session as abandoned by the family.
 *
 * Triggered by the "Start over" affordance in the wizard. Sets
 * abandoned_at = now on the enrEnrollmentGroups row; the resume_token
 * stays in the database (for audit) but resumeSession_ refuses to load
 * it and sendMagicLink_ filters it out. After abandoning, a fresh init
 * with the same email creates a new session (the single-session check
 * in initEnrollmentSession_ ignores abandoned rows).
 *
 * Auth: the resume_token IS the authorisation. Only the family that has
 * the magic link can abandon, which matches the trust model of the rest
 * of the wizard.
 *
 * The row is NOT deleted. Staff may want to inspect abandoned sessions
 * for analytics (drop-off points) and to detect abuse patterns.
 *
 * @param {{ resume_token: string }} p
 * @returns {{ abandoned: boolean }}
 */
function abandonSession_(p) {
  const token = (p && p.resume_token || '').toString().trim();
  if (!token) throw new Error('Missing resume_token');
  assertValidUuid_(token, 'resume_token');

  // ②17 (DUODÉCIMO tramo) — la cabecera la sirve el KMS, por el lector ÚNICO. Modo TOLERANTE
  // porque este manejador EXISTE para operar sobre sesiones que la puerta rechazaría: su
  // idempotencia («ya estaba abandonada») lo exige, y el oro leía la fila sin filtro alguno.
  // LA DECISIÓN NO SE MUEVE: los tres rechazos de abajo siguen aquí, verbatim.
  const consulta = _expedienteDelToken_(token, { tolerarSesionCerrada: true });
  if (!consulta.ok && !consulta.rechazo) {
    // No se pudo PREGUNTAR: se lanza (el oro lanzaba), pero sin decir «no existe» —
    // «empezar de nuevo» que falla por un KMS caído no debe parecer un enlace inválido.
    const errT = new Error('No se pudo comprobar el enlace ahora mismo; inténtalo de nuevo en un momento');
    errT.code = 'KMS_UNREACHABLE';
    throw errT;
  }
  const grp = consulta.fila;
  if (!grp) throw new Error('Enrollment group not found');
  if (grp.submitted_at) throw new Error('Cannot abandon a submitted application');
  if (grp.abandoned_at) return { abandoned: true }; // idempotent

  // P1-B (WIZARD-DIRECT-WRITE-MIGRATION): la escritura se porta al KMS
  // (enr.abandonApplicationSession). KAL-4: el grupo lo deriva el KMS del resume_token.
  // El KMS re-chequea submitted/abandoned server-side (mismas reglas de arriba).
  kmsProxy_('enr.abandonApplicationSession', { resume_token: token });
  // ★ `0º.tricies.vicies.quinquies` — la ficha guardada dice «sin abandonar», y acaba de
  // dejar de ser verdad. Se olvida en el acto: sin esto, `assertGroupEditable_` seguiría
  // dejando escribir sobre la sesión abandonada hasta 30 min (§`COPIA_PUERTA_TTL_S_`).
  _olvidarCabeceraMemo_(token, grp.enrollment_group_id);

  return { abandoned: true };
}

/**
 * Reports a magic-link email as unsolicited (recipient did not initiate
 * the enrollment session). Triggered from the link in the magic-link
 * email body ("Esto no es mío"). The resume_token IS the authorisation —
 * only the recipient of the email knows it.
 *
 * Effects:
 *   1. The session's primary_email is marked BLOCKED for ~6h in
 *      ScriptCache → _checkMagicLinkRateLimit_ refuses further sends.
 *   2. An internal email goes to ADMISSIONS_EMAIL with the report details
 *      so staff can decide whether to extend the block manually, revoke
 *      the session row, or follow up with the apparent victim.
 *   3. The session header is NOT deleted. Staff may want to inspect it.
 *
 * Returns success unconditionally to avoid leaking whether the token
 * was valid (anti-enumeration for the report endpoint itself).
 *
 * @param {{ resume_token: string }} p
 * @returns {{ reported: boolean }}
 */
function reportUnsolicited_(p) {
  const token = (p && p.resume_token || '').toString().trim();
  if (!token) return { reported: true }; // silent ack
  // Malformed tokens silently ack (anti-enumeration — same behaviour as
  // unknown-but-well-shaped tokens below).
  try {
    assertValidUuid_(token, 'resume_token');
  } catch (_) {
    return { reported: true };
  }

  try {
    // ②17 (DUODÉCIMO tramo) — la cabecera la sirve el KMS, por el lector ÚNICO. Modo
    // TOLERANTE: quien dice «esto no es mío» puede tener delante una sesión ya abandonada o
    // caducada, y el oro leía la fila sin filtro. LOS DOS FALLOS ACABAN IGUAL —acuse
    // silencioso— porque cualquier respuesta distinta reabriría el oráculo de existencia que
    // este manejador cierra a propósito; antes ocurría por el `catch` de fuera, ahora se dice.
    const consulta = _expedienteDelToken_(token, { tolerarSesionCerrada: true });
    if (!consulta.ok) {
      Logger.log(redact_('reportUnsolicited_: no se pudo resolver el expediente — ' +
        (consulta.motivo || '') + ' (acuse silencioso)'));
      return { reported: true };
    }
    const group = consulta.fila;
    if (!group) return { reported: true }; // silent ack

    const email = (group.primary_email || '').toLowerCase().trim();
    const nowIso = new Date().toISOString();

    // (1) Hard-block future magic-link sends to this address for ~6h.
    if (email) {
      const cache = CacheService.getScriptCache();
      const blockKey = 'magic_blocked_' + Utilities.base64EncodeWebSafe(email);
      cache.put(blockKey, '1', 21600); // 6h (ScriptCache max)
    }

    // (2) Invalidate the existing session by marking it abandoned. Without
    //     this step the reporter (or whoever holds the magic link) could
    //     still click and resume — defeating the "this isn't mine" claim.
    //     resumeSession_ refuses sessions with abandoned_at set.
    //     Submitted sessions are never invalidated (the family must always
    //     be able to view what they sent).
    if (!group.submitted_at && !group.abandoned_at) {
      try {
        // P1-B: escritura portada al KMS (enr.abandonApplicationSession). KAL-4: el grupo
        // sale del resume_token (que ES la autorización de este endpoint).
        kmsProxy_('enr.abandonApplicationSession', { resume_token: token });
        // ★ `0º.tricies.vicies.quinquies` — ídem (§`COPIA_PUERTA_TTL_S_`).
        _olvidarCabeceraMemo_(token, group.enrollment_group_id);
        // KAL-11: redact UUID.
        Logger.log(redact_('reportUnsolicited_: abandoned ' + group.enrollment_group_id));
      } catch (abandonErr) {
        Logger.log(redact_('reportUnsolicited_: failed to abandon ' + group.enrollment_group_id + ': ' + abandonErr.message));
      }
    }

    // EMAIL-MIGRATION-2 (2026-06-25): el aviso interno "magic-link no solicitado" migra
    // al motor único del KMS (plantilla kis-tpl-wizard-unsolicited-reported). golden = HTML
    // inline de esta función. El wizard pre-renderiza el <li> de estado de sesión
    // (abandonada vs ya enviada) → {{SESSION_STATUS_NOTE}}; el resto del cuerpo (incluido
    // el aviso de bloqueo ~6h) lo provee la plantilla. P72/anti-enumeración: si el KMS
    // falla, se traga el error (el endpoint devuelve {reported:true} igual).
    var sessionStatusNote = group.submitted_at
      ? '<li><strong>Note:</strong> session was already submitted; NOT abandoned (preserves family access to submitted record).</li>'
      : '<li><strong>Session abandoned:</strong> yes</li>';
    sendViaKmsNotify_('WIZARD_UNSOLICITED_REPORTED', ADMISSIONS_EMAIL, {
      // EL AVISO DICE DE QUE SOLICITUD HABLA — ver el gemelo de `initEnrollmentSession_`.
      entity_type:         'ENROLLMENT_GROUP',
      entity_id:           group.enrollment_group_id || '',
      enrollment_id:       group.enrollment_group_id || '',
      reporter_email:      email,
      created_at:          group.created_at || '',
      reported_at:         nowIso,
      session_status_note: sessionStatusNote,
    });
  } catch (e) {
    Logger.log('reportUnsolicited_ swallowed error: ' + e.message);
  }
  return { reported: true };
}

// ─── DL-E38 REFINADO — recuperación única per-guardian (P215, GAP-1 a1) ──────
//
// La recuperación pasa de group-scoped a guardian-scoped SIN esquema nuevo:
// el `resume_token` sigue siendo de GRUPO (gate KAL-4 intacto), y el guardian
// que recupera se identifica server-side por el EMAIL que la familia tecleó,
// matcheado contra `enrEmails` del grupo filtrado a guardians. NUNCA se confía
// en un `guardian_person_id` crudo del payload. Los emails por-guardian ya
// viven en `enrEmails` (fuente canónica) — no se añade columna ad-hoc.

// ②17 (noveno tramo, 2026-08-15) — aquí vivía el GEMELO de `resolveGuardianForRecovery_`,
// el que resolvía de verdad: leía `enrPersons` y `enrEmails` del expediente —la ficha
// COMPLETA de cada persona, MENORES INCLUIDOS, solo para saber quién es tutor— y hasta DOS
// veces la cabecera, todo desde este proceso público y anónimo con la credencial de la
// aplicación entera. Su JSDoc y el del KMS decían, los dos, que DEBÍAN permanecer idénticos
// «hasta consolidación P245»; ya habían divergido (éste descartaba a quien la familia había
// quitado con `is_active` en falso, el del KMS no). Ésta ES esa consolidación: el resolvedor
// ÚNICO es `enr_resolveGuardianFromEmail_` del KMS, servido por `enr.tutorQueRecupera`,
// y aquí queda un cliente fino del mismo nombre — vive con el resto de la cadena de identidad,
// junto a `_tutorQueRecupera_`. PROHIBIDO escribir un segundo lector.

// ②17 (octavo tramo, 2026-08-15) — aquí vivía `findOpenGroupsByGuardianEmail_`, que
// localizaba los expedientes en los que el correo tecleado es de un TUTOR. Leía
// `enrEmails` por un correo ARBITRARIO y luego `enrEnrollmentGroups` + `enrPersons`
// —fichas COMPLETAS de menores incluidas— desde este proceso público y anónimo, solo
// para comprobar el papel de tutor. Esa comprobación es inseparable de la lectura, así
// que viajó CON ella al KMS (`enr.recuperacionDelCorreo` → `por_tutor`), y aquí
// no queda un segundo lector del mismo dato. Su ÚNICO llamante era la rama pública de
// `sendMagicLink_`, que hoy pide las dos listas por `_recuperacionDelCorreo_`.

/**
 * GAP-3 / P215: resuelve el estado real del expediente + (si Aprobado) el
 * contexto de firma del guardian que recuperó. Bloque ADITIVO — no rompe las
 * claves existentes de la respuesta de resumeSession_.
 *
 * Regla multi-enrollment (GAP step 1.1, default fijado): si las enrollments del
 * grupo divergen de estado, se elige el MENOS avanzado (menor display_order en
 * sysStates_T) para no exponer "Aprobada"/desbloquear firma mientras un hermano
 * sigue en revisión. Grupos de una sola enrollment (caso común) no se ven
 * afectados. La firma se ancla al GRUPO (sysSigningSessions.entity_id == group),
 * así que el gate AD es a nivel de grupo.
 *
 * P245 STRIKE 3 (anti-divergencia, 2026-06-11): la tripleta de campos de firma
 * `signing_ready` / `signing_status` / `signing_context` que emite esta función (el
 * PULSE del wizard, getAdmissionState) DEBE permanecer IDÉNTICA a la que emite el
 * hydrate del KMS (`kms-server/enr/wizard-datalayer.gs`, bloque admission +
 * `enr_resolveSigningStatus_`, port verbatim de `resolveSigningStatus_` de abajo).
 * Si divergen, el frontend recibe dos semánticas para el mismo grupo y el gate 7→8 se
 * rompe. Regla canónica de Diego: firma lista ⟺ existe signer con token (sesión DRAFT
 * cuenta; el envelope Click&Sign NO es la vara).
 *
 * ⚠️ ESTA divergencia SIGUE ABIERTA — la de P245 no. El 2026-08-15 (②17, noveno tramo) se
 * consolidó el resolvedor de la IDENTIDAD del tutor: hoy hay uno solo, y vive en el KMS.
 * Lo que aquí se describe es OTRA cosa —la tripleta de campos de FIRMA que emiten dos
 * sitios distintos— y ese emparejamiento sigue sostenido por disciplina, sin control que
 * lo vigile. No confundir el cierre de una con el de la otra.
 *
 * @param {string} groupId
 * @param {Array}  enrollments         filas enrEnrollments del grupo
 * @param {string|null} guardianPersonId  guardian resuelto server-side (a1)
 * @returns {{state_code, state_label, signing_available, signing_context, signing_ready, signing_status}}
 */
/**
 * DL-E41 ★ ACOTACIÓN 2026-08-02 — LAS TRES DERIVACIONES DE PANTALLA, EN UN SOLO SITIO.
 *
 * `editable`, `signing_available` y `signing_ready` **no son hechos del expediente**: son
 * decisiones de presentación de ESTE cliente («¿puedo editar?», «¿enseño el puente a la
 * firma?», «¿desbloqueo el avance?»). Diego lo cerró así: *«el KMS no tiene por qué saber
 * nada de la estructura o del funcionamiento del Wizard… los estados de pantalla del wizard
 * los gestiona el wizard»*.
 *
 * Hasta el 2026-08-03 se calculaban en DOS sitios —aquí y en el KMS— y **YA DIVERGÍAN**, no
 * en teoría: para un expediente admitido cuyo contexto de firma no resuelve, el KMS decía
 * `signing_available` derivado de la situación → **true**, y este cliente decía `!!signing_context`
 * → **false**. Ese campo gobierna el avance 7→8. El propio KMS lo admitía en un comentario:
 * «DEBEN permanecer idénticos a buildAdmissionContext_ del wizard». Dos cosas que «deben
 * permanecer idénticas» a base de buena voluntad acaban divergiendo — y aquí ya lo habían
 * hecho.
 *
 * Son funciones PURAS de datos que quien llama ya tiene: cero lecturas nuevas, cero latencia
 * (esta ruta es justo donde vivió la regresión de 68 s, así que eso importa).
 *
 * @param {string|null} stateCode       fase real del expediente (HECHO, viene del KMS).
 * @param {string|null} signingStatus   estado de la firma (HECHO, viene del KMS).
 * @param {Object|null} signingContext  contexto de firma ya resuelto por este cliente.
 * @returns {{editable:boolean, signing_available:boolean, signing_ready:boolean}}
 */
var WIZ_EDITABLE_STATE_CODES_ = { 'DRAFT': true, 'IN': true, 'NEEDS_MORE_INFO': true };

function derivarPantallaAdmision_(stateCode, signingStatus, signingContext) {
  return {
    // Sin estado real (pre-envío) el borrador es editable; con estado, lo gobierna el estado.
    editable:          stateCode ? !!WIZ_EDITABLE_STATE_CODES_[stateCode] : true,
    // Hay puente a la firma si HAY contexto de firma resuelto — no por la situación del expediente.
    signing_available: !!signingContext,
    signing_ready:     (signingStatus !== 'NOT_INITIATED'),
  };
}

function buildAdmissionContext_(groupId, enrollments, guardianPersonId, persons, admHints) {
  // admHints (OPCIONAL) = {situaciones, sessions, signersBySession, resumeToken}.
  //  · `situaciones` — ②17 (decimotercer tramo): el catálogo de situaciones **servido por el
  //    KMS**, YA ACOTADO al colegio y a la máquina de estados DECLARADA del expediente
  //    (`enr.estadoDeLaAdmision`). Aquí NO se vuelve a filtrar por colegio ni por tipo:
  //    ese filtro es inseparable de la lectura y viajó con ella. **Y con él se fue el literal
  //    `ENR_ADMISSION_SCHOOL`, que DL-E48 prohíbe escribir a mano**: el dominio lo resuelve el
  //    KMS por la cadena `program_id → enrPrograms → enrProgramTypes`. Si el caller no las
  //    trae, se piden aquí con `resumeToken` (mismo patrón que las filas de firma).
  //  · `sessions` / `signersBySession` — ②17: filas de firma **servidas por el KMS**. Si el
  //    caller no las trae, se piden aquí con `resumeToken` (ver el bloque de la puerta por hito).
  //    YA NO hay lectura directa de AppSheet para estas dos: sin filas se degrada como
  //    siempre hizo el `catch` (NOT_INITIATED / null).
  admHints = admHints || {};
  // URGENT-PASS3 BUG A (2026-06-11): `editable` deriva del ESTADO REAL (no de submitted_at).
  // Sin enrollments → pre-submit puro → editable (borrador). Con estado real, lo gobierna el
  // estado: ∈ {DRAFT,IN,NEEDS_MORE_INFO} ⟺ editable; resto (RQ,PS,RS,AD,…) ⟺ enviada/locked.
  var out = { state_code: null, state_label: null, signing_available: false, signing_context: null, signing_ready: false, editable: true };
  if (!enrollments || !enrollments.length) return out;

  // Catálogo de situaciones del expediente — lo sirve el KMS, ya acotado (②17).
  var perfS0 = Date.now(); // PERF-KMS2 (no-op si PERF2_.adm inactivo)
  var allStates = admHints.situaciones;
  if (!Array.isArray(allStates)) {
    // ⛔ FALLA CERRADO. La lectura que esto sustituye (`appsheetRequest_`) LANZABA, y aquí no
    // había `try`: seguir con el catálogo vacío devolvería `editable:true` para una familia
    // que ya envió, que es la degradación que este tramo vino a corregir.
    var pulso = _pulsoDeLaAdmision_(admHints.resumeToken);
    if (!pulso.ok) {
      var ePulso = new Error('No se pudo leer el catálogo de situaciones del expediente.');
      ePulso.code = 'KMS_UNREACHABLE';
      throw ePulso;
    }
    allStates = pulso.situaciones;
  }
  if (PERF2_.adm) PERF2_.adm.states_ms = Date.now() - perfS0;
  var statesById = {};
  allStates.forEach(function(s) {
    if (s && s.state_id) statesById[s.state_id] = s;
  });

  var enrStates = enrollments
    .map(function(e) { return statesById[e.current_state_id] || null; })
    .filter(Boolean);
  if (!enrStates.length) return out;

  enrStates.sort(function(a, b) {
    return (Number(a.display_order) || 0) - (Number(b.display_order) || 0);
  });
  var chosen = enrStates[0];
  out.state_code  = chosen.state_code  || null;
  out.state_label = chosen.designation || null; // 'designation' = label canónico (DL-S34)

  // ⭐ 2026-08-24 (D103, campaña E2E) — **LOS HECHOS POR HIJO**. Decisión de Diego (2026-08-23):
  // *«el asistente habla POR HIJO»*. Hasta hoy esta función emitía UN SOLO Estado —el del hermano
  // menos avanzado— y con Jara admitida y Pepito en lista de espera la familia **no podía firmar
  // la matrícula de Jara**.
  //
  // ⛔ **El motivo de la regla vieja sigue vivo y NO se pierde**: no decirle «Aprobada» a secas a
  // una familia cuando solo lo está uno. Por eso `state_code`/`state_label` **se quedan como
  // estaban** (el menos avanzado) — son el resumen conservador del que sale `editable`, y
  // cambiarlos habría bloqueado la edición de una familia que todavía puede editar. Lo que habla
  // por hijo es `por_alumno`, y **cada línea dice de qué hijo habla**, que es la condición que el
  // encargo pone para que el mensaje mejore en vez de empeorar.
  //
  // Espejo declarado del `admission.por_alumno` que emite el hydrate del KMS
  // (`kms-server/enr/wizard-datalayer.gs`) — mismos campos y mismo significado.
  out.por_alumno = enrollments.map(function(e) {
    var st = statesById[e.current_state_id] || null;
    return {
      enrollment_id:       e.enrollment_id || null,
      applicant_person_id: e.applicant_person_id || null,
      state_code:          st ? (st.state_code || null) : null,
      state_label:         st ? (st.designation || null) : null,
    };
  });

  // ⛔ AQUÍ SE COMPARABA `state_code === 'AD'` PARA DECIDIR SI SE ABRE LA FIRMA. Se retira el
  // 2026-08-27 por decisión de Diego: *«nada de eso debe ir por código, sino por configuración de
  // hitos. Debe poderse generar por configuración.»* Ordenar situaciones en el código tenía además
  // una consecuencia que nadie decidió: **rechazar a un hermano DESBLOQUEABA la firma y ponerlo en
  // lista de espera la BLOQUEABA**, porque el resumen se quedaba con el hijo menos avanzado por
  // `display_order` (`TD`=10 > `AD`=6 > `WL`=4).
  //
  // Hoy el asistente **no evalúa ninguna regla: pregunta si un hito está completo** — el mismo
  // patrón que `steps.gdpr_completed`/`steps.review_completed`. Quién lo completa y cuándo es
  // CONFIGURACIÓN (efecto `SYS_COMPLETE_MILESTONE` con `guard` en la arista que resuelve cada
  // expediente). El conjunto de situaciones vive en `state_in`, no aquí.

  // URGENT-PASS3 BUG A: editabilidad state-driven (mismo conjunto que el KMS hydrate
  // wizard-datalayer.gs). Con estado real, locked salvo {DRAFT,IN,NEEDS_MORE_INFO}.
  // Lector ÚNICO de las derivaciones de pantalla (ver derivarPantallaAdmision_).
  out.editable = derivarPantallaAdmision_(out.state_code, out.signing_status, null).editable;

  // ⭐ 2026-08-27 — LA PUERTA, y no nombra ni una situación:
  //     firma_desbloqueada ⟺ el hito «admisión resuelta» de ESTA solicitud está COMPLETO
  //                       Y  hay al menos UNA sesión de firma para este tutor.
  // El segundo requisito NO es una segunda regla: es un HECHO. Las sesiones se crean solo para
  // los hijos admitidos, así que «hay algo que firmar» ⟺ «hay sesión». Nada de contar admitidos.
  //
  // ⚠️ LA LECTURA DEL KMS SALE DEL `if`, y es obligatorio: antes se pedía solo cuando algún hijo
  // estaba en `AD`, pero ahora la puerta DEPENDE de lo que trae esa misma lectura (el hito), así
  // que dejarla dentro sería una dependencia circular — la puerta nunca se abriría. El coste es
  // una llamada al KMS en el caso «enviada pero aún sin resolver»; la amortiguan la memoria de
  // ejecución (`_FIRMA_MEMO_`) y la caché del pulso (`wz_adm_`, 1800 s), que ya existen.
  if (!Array.isArray(admHints.sessions) && admHints.resumeToken) {
    // ★ CLI 403: se pasa el tutor para que el KMS devuelva ADEMÁS los pasos 8/9/10 POR HIJO.
    var firmaKms = _datosDeFirmaDelExpediente_(admHints.resumeToken, guardianPersonId);
    if (firmaKms) {
      admHints = {
        situaciones:        admHints.situaciones,
        resumeToken:        admHints.resumeToken,
        selectedEnrollmentId: admHints.selectedEnrollmentId || null,  // ★ CLI 403: el hijo del selector
        sessions:           firmaKms.sessions,
        signersBySession:   firmaKms.signersBySession,
        pasosPorExpediente: firmaKms.pasosPorExpediente || {},        // ★ CLI 403
        firmaAbiertaPorExpediente: firmaKms.firmaAbiertaPorExpediente || {},  // ★ v1019
        admisionResuelta:   firmaKms.admisionResuelta,
      };
    }
  }
  // ★ CLI 403 — LOS PASOS POR HIJO EN `por_alumno` (la pieza que el selector del tramo 8-11 lee).
  // Es el espejo del `pasos_por_expediente` que sirve el KMS (`enr.datosDeFirma`). Va aquí, en el
  // builder, para que lo lleven las proyecciones que salen de él (el retorno vivo y la copia del
  // pulso); las otras —la copia caliente del warm y el hydrate— lo adjuntan con el MISMO helper.
  // Con el mapa vacío (sin tutor, o KMS viejo) `out.por_alumno` queda BYTE-IDÉNTICO.
  out.por_alumno = _pasosEnPorAlumno_(out.por_alumno, admHints.pasosPorExpediente);
  // ★ drenaje `:08` v1019 — y «este hijo tiene algo que firmar» por la etiqueta DECLARADA
  // `SIGNING_OPEN` que responde el KMS (el criterio que monta los sobres), para que la pantalla
  // deje de compararlo con `'AD'`. Mapa vacío ⇒ byte-idéntico.
  out.por_alumno = _firmaAbiertaEnPorAlumno_(out.por_alumno, admHints.firmaAbiertaPorExpediente);

  // ⛔ FALLA CERRADO: un hito que no consta NO es un hito cumplido. Y una lista de sesiones
  // ausente tampoco desbloquea nada — «todavía no se sabe» nunca es «todos resueltos».
  out.firma_desbloqueada = (admHints.admisionResuelta === true) &&
                           Array.isArray(admHints.sessions) && admHints.sessions.length > 0;

  if (out.firma_desbloqueada) {
    // Path 1 — guardian resolved from the email the family typed (a1, KAL-4).
    if (guardianPersonId) {
      var perfP1 = Date.now(); // PERF-KMS2
      out.signing_context = resolveGuardianSigningContext_(groupId, guardianPersonId,
        admHints.sessions, admHints.signersBySession, admHints.selectedEnrollmentId);
      if (PERF2_.adm) PERF2_.adm.ctx_path1_ms = Date.now() - perfP1;
    }
    // Path 2 (DL-E38 cross-device fix) — the magic link carries NO guardian
    // discriminator (recovered_email is empty when the link is clicked on a
    // device where the family never typed their email, e.g. the email inbox on
    // the phone). Without a fallback, signing_available stays false forever and
    // the Step 7 → signing bridge never unlocks even though the file is AD and
    // a signing_token exists. Resolve the signer DETERMINISTICALLY from the
    // active signing session anchored to THIS group (entity_id == groupId),
    // which is itself authorised by the resume_token validated upstream. KAL-4
    // is preserved: the guardian/signer is derived server-side from real DB
    // rows tied to the token's group, NEVER from a free payload field. The
    // signing act protections (single-use/TTL/binding, P222) still live on the
    // signing endpoints — this only unlocks the entry bridge.
    if (!out.signing_context) {
      var perfP2 = Date.now(); // PERF-KMS2
      out.signing_context = resolveSigningContextFromSession_(groupId, persons,
        admHints.sessions, admHints.signersBySession, admHints.selectedEnrollmentId);
      if (PERF2_.adm) PERF2_.adm.ctx_path2_ms = Date.now() - perfP2;
    }
    // ⚠️ `derivarPantallaAdmision_` NO MIRA el Estado que recibe: `signing_available` es
    // `!!signingContext` y `signing_ready` es `signingStatus !== 'NOT_INITIATED'` — medido. Antes
    // se le pasaba el Estado del hijo admitido; hoy no hay tal comparación, así que se le pasa el
    // del resumen. **El valor que sale es el mismo**, y así este fichero deja de nombrar `AD`.
    out.signing_available = derivarPantallaAdmision_(out.state_code, out.signing_status, out.signing_context).signing_available;

    // P215 opción (a) RESUELTA (CLI AD-SPLIT, decisión Diego 2026-06-07): la
    // identidad de firma se deriva SOLO server-side — Path 1 (Vía 1, recovery link
    // per-guardian: guardian del recovered_email) o Path 2 (determinista cuando es
    // inequívoco). La opción (b) (selector in-app "¿quién eres?" / signing_candidates)
    // queda ELIMINADA: una auto-declaración de identidad in-app ANTES del acto de
    // firma debilita el binding legal del firmante. Familias con ≥2 guardians se
    // resuelven por el recovery link per-guardian (cada guardian recupera con SU
    // email → Path 1 deriva su signing_token, sin selector). CERO auto-declaración.

    // WIZARD-STEP7-COMPLETED (2026-06-07): terminal signing state. With both
    // guardians already signed, the deterministic paths above ALL resolve empty
    // (eligible signers filtered by !signed_at → 0; terminal session filtered out
    // by the non-terminal filter) → signing_available=false → the family fell
    // through to the "firma en preparación" banner forever, looking stuck even
    // though signing is DONE. Expose an ADDITIVE signing_status ∈
    // {NOT_INITIATED, IN_PROGRESS, COMPLETED} so the frontend can render a terminal
    // success state. Does NOT touch signing_available (the entry-bridge gate).
    // KAL-4: the group is token-authorised; nothing comes from the payload.
    var perfSt = Date.now(); // PERF-KMS2
    out.signing_status = resolveSigningStatus_(groupId, admHints.sessions, admHints.signersBySession);
    if (PERF2_.adm) PERF2_.adm.status_ms = Date.now() - perfSt;

    // WIZARD — AD unlocks step 8 (state-driven, Option A; decisión Diego 2026-06-07):
    // the ENTRY DOOR to step 8 (signing) is the AD admission state — NOT the
    // per-guardian signing_context resolution. The old door required
    // signing_available (a resolved per-guardian signing_token), which for
    // genuinely-ambiguous multi-guardian groups never resolved → the Step 7 banner
    // showed "la documentación de firma se está preparando" FOREVER even though
    // the file was AD. Per-guardian resolution was being enforced at the WRONG
    // place (the door); the door must be the AD state plus the existence of a
    // signing session anchored to the group. `signing_ready` is exactly that
    // coarse, group-level gate (a session exists ⟺ signing_status !== NOT_INITIATED).
    // The per-guardian, legally-binding identity still lives at the signing ACT
    // (the /sign endpoints, requireSigningToken_, single-use/TTL/binding per P222);
    // signing_context (when resolved) is just the convenience token the frontend
    // carries into /sign. If it can't be resolved here, the door still opens on AD
    // (signing_ready) and /sign resolves the signer from the email/link — never
    // silently locked. KAL-4 intact: everything is derived server-side from the
    // token's group, nothing from the payload.
    out.signing_ready = derivarPantallaAdmision_(out.state_code, out.signing_status, out.signing_context).signing_ready;
  }
  return out;
}

// ─── ②17 · LAS FILAS DE FIRMA LAS SIRVE EL KMS, NO AppSheet ────────────────────
//
// **Éste es el MODELO, no un respaldo** (cola `②17`, `kis-app/docs/kms/loop-backlog.md`).
// Este backend es público y anónimo (`ANYONE_ANONYMOUS`) y guarda la credencial de
// AppSheet de la aplicación ENTERA: la URL lleva la tabla como parámetro, así que esa
// llave alcanza CUALQUIER tabla. Las tres resoluciones de firma de aquí abajo leían con
// ella `sysSigningSessions` y `sysSigningSessionSigners` — detrás hay identidades de
// firmantes y sus `signing_token`. Ahora las filas vienen del KMS
// (`enr.datosDeFirma`), que las acota **al expediente del `resume_token`** y no
// acepta ningún identificador del cuerpo de la petición.
//
// ⚠️ NO queda respaldo que vuelva a leer AppSheet a pelo, y es deliberado: dos lectores
// del mismo dato divergen (precedente §"refactors preservan el código probado"). Sin
// filas, cada resolución degrada EXACTAMENTE como su `catch` de siempre
// ('NOT_INITIATED' la de estado, `null` las dos de contexto).
//
// Lo que este cambio NO cierra, y hay que decirlo: la credencial de AppSheet **sigue
// haciendo falta** para el resto de lecturas directas de este fichero. Esto ESTRECHA el
// agujero; no lo cierra.

/**
 * Memoria de ESTA ejecución (no ScriptCache): varias resoluciones del mismo expediente
 * en la misma petición comparten una sola llamada al KMS. Una ejecución de GAS es un
 * hilo, así que es seguro; y al vivir solo lo que vive la petición, no puede servir
 * filas rancias.
 * @private
 */
var _FIRMA_MEMO_ = {};

/**
 * Las filas de firma del expediente del `resume_token`, pedidas al KMS (②17).
 *
 * KAL-4: el expediente lo deriva el KMS del token; aquí NO se manda ningún id de grupo,
 * sesión ni firmante. KAL-11: log redactado, nunca el token entero.
 *
 * ★ CLI 403: `guardianPersonId` OPCIONAL. Con él, el KMS devuelve ADEMÁS `pasos_por_expediente`
 * —el estado de las pantallas 8/9/10 POR HIJO para ESE tutor— que alimenta el selector del tramo
 * 8-11 (`out.por_alumno[].pasos`). Sin él es byte-idéntico a antes (la clave llega vacía). La
 * memoria lleva el tutor en la clave: dos tutores ven pasos distintos del MISMO expediente.
 *
 * @param {string} resumeToken
 * @param {string=} guardianPersonId  el tutor que opera (ya resuelto del enlace, KAL-4)
 * @returns {{sessions:Object[], signersBySession:Object<string,Object[]>, pasosPorExpediente:Object}|null}
 *          `null` si no hay token, si el KMS falla o si la respuesta no trae sesiones —
 *          quien llama degrada como si la lectura hubiera fallado (que es lo que pasó).
 * @private
 */
function _datosDeFirmaDelExpediente_(resumeToken, guardianPersonId) {
  var token = resumeToken ? String(resumeToken).trim() : '';
  if (!token) return null;
  try { assertValidUuid_(token, 'resume_token'); } catch (e) { return null; }
  var gid = guardianPersonId ? String(guardianPersonId).trim() : '';
  var memoKey = token + '|' + gid;   // ★ CLI 403: los pasos son del tutor ⇒ la clave lo lleva
  if (Object.prototype.hasOwnProperty.call(_FIRMA_MEMO_, memoKey)) return _FIRMA_MEMO_[memoKey];

  var out = null;
  try {
    var cuerpo = { resume_token: token };
    if (gid) cuerpo.guardian_person_id = gid;   // ★ CLI 403: de QUÉ tutor son los pasos por hijo
    var r = kmsProxy_('enr.datosDeFirma', cuerpo) || {};
    if (Array.isArray(r.sessions)) {
      var porSesion = (r.signers_by_session && typeof r.signers_by_session === 'object')
        ? r.signers_by_session : {};
      // `admision_resuelta` (2026-08-27): el hito que gobierna el desbloqueo de la firma. Se
      // normaliza a booleano ESTRICTO — un KMS que aún no lo mande deja `false`, que es fallar
      // cerrado: un hito que no consta no es un hito cumplido.
      out = { sessions: r.sessions, signersBySession: porSesion,
              // ★ CLI 403: pasos 8/9/10 por hijo para este tutor; `{}` si el KMS no los manda.
              pasosPorExpediente: (r.pasos_por_expediente && typeof r.pasos_por_expediente === 'object')
                ? r.pasos_por_expediente : {},
              // ★ v1019: ¿la situación de cada expediente lleva `SIGNING_OPEN`? `{}` si el KMS no lo manda.
              firmaAbiertaPorExpediente: (r.firma_abierta_por_expediente && typeof r.firma_abierta_por_expediente === 'object')
                ? r.firma_abierta_por_expediente : {},
              admisionResuelta: r.admision_resuelta === true };
    } else {
      Logger.log('[_datosDeFirmaDelExpediente_] respuesta sin sesiones — se degrada');
    }
  } catch (e) {
    Logger.log(redact_('[_datosDeFirmaDelExpediente_] lectura KMS fallida — ' + (e && e.message)));
  }
  _FIRMA_MEMO_[memoKey] = out;
  return out;
}

/**
 * ★ CLI 403 — ADJUNTA los pasos 8/9/10 por hijo (del tutor que opera) a cada línea de `por_alumno`,
 * sin tocar el resto. Lo usan las CINCO proyecciones del estado de admisión («o en todas, o en
 * ninguna»): el builder (de donde salen el retorno vivo y la copia del pulso), la copia caliente del
 * warm y el hydrate. Así el selector del tramo 8-11 sabe, POR HIJO, qué pantallas le faltan.
 *
 * ⛔ Con `pasosPorExpediente` vacío —sin tutor resuelto, o un KMS que aún no manda la clave— devuelve
 * `por_alumno` BYTE-IDÉNTICO (ni añade `pasos`): es lo que hace que esto degrade al comportamiento
 * viejo sin pintar un selector a medias.
 * @private
 */
function _pasosEnPorAlumno_(porAlumno, pasosPorExpediente) {
  if (!Array.isArray(porAlumno)) return porAlumno;
  var mapa = (pasosPorExpediente && typeof pasosPorExpediente === 'object') ? pasosPorExpediente : {};
  return porAlumno.map(function(a) {
    var pasos = mapa[String((a && a.enrollment_id) || '')] || null;
    return pasos ? Object.assign({}, a, { pasos: pasos }) : a;
  });
}

/**
 * ★ drenaje `:08` v1019 (`2026-11-15-el-segundo-hermano-no-puede-firmar`) — ADJUNTA a cada línea de
 * `por_alumno` si su situación lleva la etiqueta declarada `SIGNING_OPEN` (`firma_abierta`), tal como
 * la responde el KMS (`enr.datosDeFirma` → `firma_abierta_por_expediente`, el MISMO criterio con el
 * que monta los sobres). Es lo que lee `frontend/src/lib/hermanos.js` en vez de `state_code === 'AD'`.
 *
 * ⛔ Este proceso NO decide: solo transporta. Solo se adjunta un BOOLEANO; un mapa vacío —KMS viejo o
 * etiquetas ilegibles— devuelve `por_alumno` BYTE-IDÉNTICO y la pantalla degrada a lo de antes.
 * @private
 */
function _firmaAbiertaEnPorAlumno_(porAlumno, firmaAbiertaPorExpediente) {
  if (!Array.isArray(porAlumno)) return porAlumno;
  var mapa = (firmaAbiertaPorExpediente && typeof firmaAbiertaPorExpediente === 'object') ? firmaAbiertaPorExpediente : {};
  return porAlumno.map(function(a) {
    var v = mapa[String((a && a.enrollment_id) || '')];
    return (typeof v === 'boolean') ? Object.assign({}, a, { firma_abierta: v }) : a;
  });
}

/**
 * Memoria de ESTA ejecución (no ScriptCache) — misma justificación que `_FIRMA_MEMO_`: el
 * pulso resuelve el mismo expediente hasta dos veces en la misma petición (una en
 * `getAdmissionState_` y otra en el respaldo de `buildAdmissionContext_`). Vive lo que vive
 * la petición ⇒ cero riesgo de servir filas rancias.
 * @private
 */
var _PULSO_MEMO_ = {};

/**
 * EL PULSO DE LA ADMISIÓN — lo que hace falta para saber en qué situación está el
 * expediente del `resume_token`, servido por el KMS (②17, decimotercer tramo).
 *
 * **LECTOR ÚNICO.** Sustituye al lote de TRES lecturas directas a AppSheet que hacía
 * `getAdmissionState_` —una acción PÚBLICA del despachador anónimo, disparada repetidamente
 * mientras la familia espera— más el respaldo de `buildAdmissionContext_`. Bajaba la ficha
 * COMPLETA de cada persona **—MENORES INCLUIDOS**— y el catálogo de situaciones ENTERO.
 * **PROHIBIDO escribir un segundo lector**: es la regresión que documenta §"Regla — refactors
 * preservan el código probado".
 *
 * KAL-4: el expediente lo deriva el KMS del token; aquí NO se manda ningún id de grupo, y el
 * nombre de la tabla no viaja. KAL-11: log redactado, nunca el token entero.
 *
 * ⛔ **DEVUELVE DOS COSAS, y hay que respetarlo** (mismo motivo que `_expedienteDelToken_`):
 *   · `{ok:true,  expedientes, personas, situaciones}` → los datos.
 *   · `{ok:false, motivo}`                             → **no se pudo preguntar** (o el KMS
 *     rechazó). NO es «no hay expediente»: quien llama **falla cerrado**, porque decir «no hay
 *     nada» hace que `buildAdmissionContext_` devuelva `editable:true` para una familia que ya
 *     envió, y borra de su pantalla la situación real y el puente a la firma.
 *
 * @param {string} resumeToken
 * @returns {{ok:boolean, expedientes:Object[], personas:Object[], situaciones:Object[], motivo:(string|null)}}
 * @private
 */
function _pulsoDeLaAdmision_(resumeToken) {
  var token = resumeToken ? String(resumeToken).trim() : '';
  var fallo = function(motivo) {
    // 0º.tricies.octies (B): con el pulso caído NO se afirma «todos tus guardados llegaron».
    // Lista vacía + «no se pudo mirar» — la diferencia entre las dos es EL defecto que se cierra.
    return { ok: false, expedientes: [], personas: [], situaciones: [], motivo: motivo,
             guardados_sin_aterrizar: [], guardados_no_consultables: true };
  };
  if (!token) return fallo('sin resume_token');
  try { assertValidUuid_(token, 'resume_token'); }
  catch (e) { return fallo('resume_token con forma inválida'); }
  if (Object.prototype.hasOwnProperty.call(_PULSO_MEMO_, token)) return _PULSO_MEMO_[token];

  var out;
  try {
    var r = kmsProxy_('enr.estadoDeLaAdmision', { resume_token: token }) || {};
    if (Array.isArray(r.expedientes) && Array.isArray(r.personas) && Array.isArray(r.situaciones)) {
      out = {
        ok:          true,
        expedientes: r.expedientes,
        personas:    r.personas,
        situaciones: r.situaciones,
        motivo:      null,
        // 0º.tricies.octies (B) — los pasos cuyo último guardado murió en la cola. El KMS manda
        // CÓDIGOS de paso, nunca el motivo literal del rechazo (puede nombrar columna y valor).
        // Un KMS viejo no manda el campo ⇒ lista vacía y «no consultable», que es la verdad.
        guardados_sin_aterrizar:   Array.isArray(r.guardados_sin_aterrizar) ? r.guardados_sin_aterrizar : [],
        guardados_no_consultables: (r.guardados_sin_aterrizar === undefined) || !!r.guardados_no_consultables,
      };
    } else {
      Logger.log('[_pulsoDeLaAdmision_] respuesta incompleta del KMS — se falla cerrado');
      out = fallo('respuesta incompleta');
    }
  } catch (e2) {
    var msg = (e2 && e2.message) || String(e2);
    Logger.log(redact_('[_pulsoDeLaAdmision_] lectura KMS fallida — ' + msg));
    out = fallo(msg);
  }
  _PULSO_MEMO_[token] = out;
  return out;
}

/**
 * La fila de UN documento del expediente del `resume_token`, pedida al KMS (②17).
 *
 * Sustituye a la lectura directa de `recFiles` que hacía la guarda de IDOR de
 * `getDocument_`. Mismo filtro (el documento **y** el expediente del token), y del otro
 * lado solo salen los cuatro campos que hacen falta para servir los bytes: el resto de la
 * ficha del documento ya no cruza a este proceso público.
 *
 * KAL-4: el expediente lo deriva el KMS del token; aquí NO se manda ningún id de grupo.
 * KAL-11: log redactado.
 *
 * ⚠️ **Devuelve TRES cosas, no dos, y por eso no basta con `null`:** quien llama tiene que
 * poder distinguir «este documento no está en tu expediente» (→ se prueba el camino del
 * paquete de firma, como siempre) de «no se pudo preguntar» (→ se lanza, como lanzaba la
 * lectura de AppSheet). Colapsarlas haría que un fallo pasajero le dijera «no es tuyo» a
 * la familia dueña del documento.
 *
 * ★★ CLI 470 (2026-11-16) — **Y PUEDE TRAER LOS BYTES** (`conBytes`). Este proceso los leía
 * con su propio `DriveApp`, y para eso el manifiesto declaraba el permiso `drive` COMPLETO,
 * que es RESTRINGIDO. Hoy no tiene ninguno, así que el único que puede leer el fichero es el
 * KMS, con la cuenta licenciada del COLEGIO — la misma con la que lo escribió. Los bytes
 * llegan dentro de la MISMA respuesta, sin un viaje más que el que ya se pagaba.
 *
 * ⛔ **Y la fila SIGUE llegando aunque los bytes no puedan traerse** (`fila.bytes_error`
 * nombra el código del KMS): eso deja que quien llama aplique su cadena de respaldo en vez de
 * leer un fallo de Drive como «este documento no es tuyo».
 *
 * @param {string} resumeToken
 * @param {string} fileId
 * @param {boolean} [conBytes] pedir además el contenido. Omitido ⇒ solo la ficha, como siempre.
 * @returns {{ok:boolean, fila:Object|null}} `ok:false` ⇒ no se pudo preguntar ·
 *          `ok:true, fila:null` ⇒ no está en este expediente.
 * @private
 */
function _ficheroDelExpediente_(resumeToken, fileId, conBytes) {
  var token = resumeToken ? String(resumeToken).trim() : '';
  if (!token) return { ok: true, fila: null };
  try { assertValidUuid_(token, 'resume_token'); } catch (e) { return { ok: true, fila: null }; }

  try {
    var r = kmsProxy_('enr.ficheroDelExpediente', {
      resume_token: token,
      file_id:      fileId,
      con_bytes:    !!conBytes,
    }) || {};
    return { ok: true, fila: r.fichero || null };
  } catch (e2) {
    Logger.log(redact_('[_ficheroDelExpediente_] lectura KMS fallida — ' +
      ((e2 && e2.message) || e2)));
    return { ok: false, fila: null };
  }
}

/**
 * ②17 (sexto tramo · ampliado en el DUODÉCIMO) — LA CABECERA del expediente que deriva el
 * `resume_token`, pedida al KMS. **UN SOLO lector.** Lo llaman:
 *   · los TRES puntos del camino de ENTRADA (sexto tramo) — `hydrateSession_` dos veces (la
 *     rama con el candado puesto y el hint de identidad) y `warmSession_`, cuyo propio
 *     comentario decía «VERBATIM de hydrateSession_»;
 *   · **LA PUERTA y sus tres hermanas** (duodécimo tramo) — `requireResumeToken_`,
 *     `abandonSession_` y `reportUnsolicited_`, que repetían la MISMA lectura directa de
 *     `enrEnrollmentGroups` por `resume_token` desde este proceso público y anónimo.
 *
 * PROHIBIDO escribir un segundo lector de esto: dos lectores del mismo dato divergen, y esa
 * es la regresión que documenta §"Regla — refactors preservan el código probado".
 *
 * KAL-4: aquí NO se manda ningún identificador de grupo — el KMS lo deriva del token con su
 * puerta. El nombre de la tabla tampoco viaja. KAL-11: log redactado.
 *
 * ── `opciones.tolerarSesionCerrada` (duodécimo tramo) ──────────────────────────────────
 * Sin ella, la puerta del KMS aplica su TTL de 7 días y su rechazo de sesión abandonada —el
 * comportamiento de siempre, y el de los TRES llamantes del sexto tramo, que **quedan
 * byte-idénticos**—. Con ella, el KMS **acepta el token caducado o abandonado y devuelve la
 * fila**, para que el asistente aplique SUS PROPIOS rechazos con sus MENSAJES EXACTOS
 * (`resume_token abandoned` · `resume_token expired (7 days); …`). Ensancha **qué token se
 * acepta**, JAMÁS qué expediente: sigue saliendo del token y solo del token. Un token
 * INEXISTENTE se rechaza siempre.
 *
 * ⚠️ **Devuelve TRES cosas, y hay que respetarlo** (mismo motivo que `_ficheroDelExpediente_`,
 * que distingue sus dos fallos):
 *   · `{ok:true,  fila:<obj>}`                → la cabecera.
 *   · `{ok:true,  fila:null}`                 → no había token que preguntar (vacío o mal
 *     formado). No es un fallo: es que no hay nada que resolver.
 *   · `{ok:false, rechazo:<msg>}`             → **el KMS CONTESTÓ que ese token no vale**
 *     (`UNAUTHORIZED`/`BAD_REQUEST`). Es una RESPUESTA, no una avería.
 *   · `{ok:false, rechazo:null, motivo:<msg>}` → **no se pudo preguntar** (transporte: el KMS
 *     no responde, no está configurado, o devuelve algo ilegible). NO es «no hay expediente»,
 *     y decírselo así a una familia legítima sería peor que el fallo.
 *
 * ⛔ **`ok` NO cambió de valor al añadirse `rechazo`**: un rechazo del KMS ya caía en este
 * `catch` y salía como `ok:false`, y sigue saliendo así. Los tres llamantes del sexto tramo
 * leen `.fila` (y uno, `.ok`) y no ven diferencia alguna. `rechazo` es información NUEVA para
 * quien la quiera, no un cambio de contrato.
 *
 * Quién hace qué con cada caso, hoy:
 *   · la rama del candado de `hydrateSession_` LANZA si `!ok` (la lectura de AppSheet que
 *     vivía ahí no estaba envuelta en `try`, y `appsheetRequest_` lanza siempre);
 *   · el hint de identidad y el precalentado DEGRADAN a `null` (su `try/catch` de siempre)
 *     ⇒ identidad group-scoped, que es el comportamiento previo exacto;
 *   · `requireResumeToken_` / `abandonSession_` distinguen: `rechazo` ⇒ su propio
 *     `Unauthorized`/`not found`; transporte caído ⇒ LANZAN `KMS_UNREACHABLE`, nunca
 *     «tu enlace no vale»;
 *   · `reportUnsolicited_` da su acuse silencioso en los dos casos (anti-enumeración).
 *
 * ── ★ 0º.bis (2026-08-20) — `opciones.n` / `opciones.correo`: la IDENTIDAD en la MISMA
 * pregunta ──────────────────────────────────────────────────────────────────────────────
 * Medido en un registro real del asistente (2026-08-19): pedir la cabecera y, después,
 * de quién es el enlace (`_tutorQueRecupera_` → `enr.tutorQueRecupera`) son DOS viajes
 * de 13-31 s cada uno — y el segundo resuelve la MISMA sesión con el MISMO enlace que el
 * primero ya tenía en la mano. Si el llamante trae UNO de los dos discriminadores (nunca los
 * dos — precedencia `n` > `correo`, la de `effectiveRecoveredEmail_`, forzada aquí para que
 * jamás viajen juntos), el cuerpo se lo lleva a la MISMA pregunta, y **el resultado se archiva
 * donde `_tutorQueRecupera_` lo busca** (`_TUTOR_MEMO_`, misma clave, mismas dos entradas que
 * archiva su propia respuesta) — para que la primera llamada de `_tutorQueRecupera_` que venga
 * después en esta ejecución sea un acierto de memoria, no un segundo viaje.
 *
 * Solo se archiva el ACIERTO (`identidad.ok`) — un fallo de identidad NO se memoriza, por el
 * mismo motivo que la cabecera: es barato de repetir y memorizarlo convertiría un tropiezo
 * puntual en el veredicto de una llamada futura que ni siquiera lo pidió.
 *
 * @param {string} resumeToken
 * @param {{tolerarSesionCerrada?:boolean, n?:string, correo?:string}} [opciones]
 * @returns {{ok:boolean, fila:Object|null, rechazo:(string|null), motivo:(string|null)}}
 * @private
 */
function _expedienteDelToken_(resumeToken, opciones) {
  var token = resumeToken ? String(resumeToken).trim() : '';
  if (!token) return { ok: true, fila: null, rechazo: null, motivo: null };
  try { assertValidUuid_(token, 'resume_token'); }
  catch (e) { return { ok: true, fila: null, rechazo: null, motivo: null }; }

  var tolerante = !!(opciones && opciones.tolerarSesionCerrada);
  // ★ 0º.bis — precedencia n > correo, FORZADA aquí: nunca se mandan los dos juntos al KMS
  // (que los rechazaría enteros, cabecera incluida — el KMS no elige por el llamante).
  var nDisc      = (opciones && opciones.n)      ? String(opciones.n).trim() : '';
  var correoDisc = (opciones && opciones.correo && !nDisc)
    ? String(opciones.correo).toLowerCase().trim() : '';
  // ★ `0º.quindecies` hallazgo (2) — las DOS comprobaciones previas a subir un documento,
  // en la MISMA pregunta que la cabecera. Se pide POR SU NOMBRE (el llamante lo declara);
  // no se adivina de que el cuerpo traiga una marca suelta.
  var subida = (opciones && opciones.comprobarSubida && typeof opciones.comprobarSubida === 'object')
    ? opciones.comprobarSubida : null;
  // ★ 2026-09-16 — LA COPIA CALIENTE ENTERA, en la MISMA pregunta que la cabecera. Mismo
  // molde y mismo motivo que los dos discriminadores de arriba: se pide POR SU NOMBRE (lo
  // declara el llamante), nunca se adivina del cuerpo. Su ÚNICO llamante es
  // `_dejarElClicSinLlamadas_`, que corre DESPUÉS de mandar el correo ⇒ la copia entera se
  // deja escrita sin que el envío pague nada y sin depender de que el navegador devuelva el
  // vale de `warmBundle` (que es lo que fallaba: el tutor se va a su correo y cierra la
  // pestaña).
  var copiaCaliente = (opciones && opciones.copiaCaliente && typeof opciones.copiaCaliente === 'object')
    ? opciones.copiaCaliente : null;

  // ②17 (2026-08-19) — LA MISMA FICHA SE PEDÍA DOS VECES POR PETICIÓN. Medido en el log
  // real del asistente desplegado: `hydrateSession` emitía `enr.expedienteDelToken`
  // en t+410 ms (16 s) y otra vez en t+43 s (18 s); ídem `warmBundle` y `warmSession`. La
  // primera es la PUERTA (`requireResumeToken_`), la segunda el punto que necesita la
  // cabecera. Es la MISMA fila, del MISMO token, en la MISMA ejecución.
  //
  // La memoria de EJECUCIÓN ya existía (duodécimo tramo) pero SOLO se indexaba por
  // identificador de expediente, y aquí lo que hay es un TOKEN ⇒ nadie la encontraba.
  // Ahora se consulta por token. Sigue siendo memoria de EJECUCIÓN —muere con la
  // petición—: NO es caché, no tiene plazo, y no puede servir una fila de otra petición.
  //
  // El acierto de la cabecera SOLO sirve de atajo cuando NO se pide identidad: si se pide,
  // hace falta ir al KMS igual (la cabecera ya la tenemos, pero la identidad no).
  var clave = _memoCabeceraClave_(token, tolerante);
  var yaResuelta = _memoCabeceraEjecucion_[clave];
  var buzones = !!(opciones && opciones.buzones);   // F-02 — solo lo pide la puerta
  if (yaResuelta && !nDisc && !correoDisc && !subida && !copiaCaliente && !buzones) {
    return { ok: true, fila: yaResuelta, rechazo: null, motivo: null };
  }

  var cuerpo = { resume_token: token };
  if (tolerante) cuerpo.tolerar_sesion_cerrada = true;
  if (nDisc) cuerpo.n = nDisc; else if (correoDisc) cuerpo.correo = correoDisc;
  if (subida) cuerpo.comprobar_subida = subida;
  if (copiaCaliente) cuerpo.copia_caliente = copiaCaliente;
  if (buzones) cuerpo.buzones_del_enlace = true;

  try {
    var r = kmsProxy_('enr.expedienteDelToken', cuerpo) || {};
    var fila = r.expediente || null;
    // Solo se guarda el ACIERTO. Un rechazo o una avería NO se memorizan: son baratos de
    // repetir y memorizarlos convertiría un tropiezo puntual en el veredicto de toda la
    // petición.
    if (fila) _memoCabeceraEjecucion_[clave] = fila;
    if (fila && buzones) _guardarBuzonesDelEnlace_(token, r.buzones_del_enlace);
    // ★ 0º.bis — la identidad viajó en la MISMA respuesta: se archiva donde
    // `_tutorQueRecupera_` la busca (mismo formato `{correo,tutor,email_id}`, misma
    // convención de clave — la pedida, y si resolvió por `n`, también la de su correo).
    if ((nDisc || correoDisc) && r.identidad && r.identidad.ok) {
      var outIdent = {
        correo: r.identidad.correo || null,
        tutor: r.identidad.tutor || null,
        email_id: r.identidad.email_id || null,
      };
      _TUTOR_MEMO_[token + '|' + (nDisc ? 'n:' + nDisc : 'c:' + correoDisc)] = outIdent;
      if (nDisc && outIdent.correo) _TUTOR_MEMO_[token + '|c:' + outIdent.correo] = outIdent;
    }
    // ★ `0º.quindecies` hallazgo (2) — la comprobación de la subida viajó en la MISMA
    // respuesta: se archiva donde `uploadDocument_` la busca. Se guarda TAMBIÉN el rechazo
    // (`ok:false`), a diferencia de la cabecera: aquí el «no» ES la respuesta —el expediente
    // no es de esta familia— y quien la lee tiene que poder distinguirlo de «no pregunté».
    if (subida && r.comprobacion_subida) {
      _SUBIDA_MEMO_[_memoSubidaClave_(token, subida)] = r.comprobacion_subida;
    }
    // ★ 2026-09-16 — la copia caliente viajó en la MISMA respuesta: se archiva con el
    // escritor ÚNICO (`_espejoGuardarCopia_`, vía `_espejoArchivarCopiasDelKms_`), bajo la
    // MISMA clave que lee `hydrateSession_`. ⛔ Ni un segundo archivador ni un tercer canal.
    if (copiaCaliente && r.copia_caliente && r.copia_caliente.ok && fila) {
      var arch = _espejoArchivarCopiasDelKms_(
        r.copia_caliente.copias,
        [fila.enrollment_group_id]            // KAL-4: el expediente sale del TOKEN, nunca del cuerpo
      );
      Logger.log('[_expedienteDelToken_] copia caliente archivada — ' + arch.archivadas +
        '/' + (arch.archivadas + arch.descartadas));
    }
    return { ok: true, fila: fila, rechazo: null, motivo: null };
  } catch (e2) {
    var msg = (e2 && e2.message) || String(e2);
    // El KMS CONTESTÓ (error de negocio, llega en JSON con su código) vs. NO se pudo
    // preguntar (`kmsProxy_` marca el transporte ilegible con sus propios códigos
    // `KMS_HTTP_ERROR` / `KMS_BAD_RESPONSE` / `KMS_NOT_CONFIGURED`). Confundirlos es lo que
    // convertiría un KMS caído en «tu enlace no vale».
    var codigo = (e2 && e2.code) || '';
    var contestado = codigo === 'UNAUTHORIZED' || codigo === 'BAD_REQUEST';
    Logger.log(redact_('[_expedienteDelToken_] ' + (contestado ? 'token rechazado por el KMS' :
      'lectura KMS fallida') + ' — ' + msg));
    return { ok: false, fila: null, rechazo: contestado ? msg : null, motivo: msg };
  }
}

/**
 * ②17 (2026-09-12) — sibling de `_expedienteDelToken_` para el ÚLTIMO camino que quedaba
 * leyendo AppSheet directo: `sendVerificationCode_` rama step-up SIN `resume_token` (el
 * camino LEGADO de `signing_token`-solo). Mismo contrato `{ok, fila, rechazo, motivo}`.
 *
 * ⛔ NO se toca `_expedienteDelToken_` (10 llamantes, demasiado cargado para arriesgar) —
 * éste es un sibling deliberadamente mínimo, sin la memoria de ejecución ni los
 * discriminadores de identidad/subida (no hacen falta en este camino, que solo pregunta
 * por la cabecera UNA vez).
 *
 * ⛔ REUTILIZA el TERCER MODO de `enr.expedienteDelToken` (KMS, ②17 2026-09-12), que a su
 * vez reutiliza el recorrido YA AUDITADO de `enr.resolveSigningToken` — PROHIBIDO escribir
 * un segundo lector del `signing_token` en ningún lado.
 *
 * @param {string} signingToken
 * @returns {{ok:boolean, fila:(Object|null), rechazo:(string|null), motivo:(string|null)}}
 */
function _expedienteDelTokenPorFirma_(signingToken) {
  var token = signingToken ? String(signingToken).trim() : '';
  if (!token) return { ok: true, fila: null, rechazo: null, motivo: null };
  try { assertValidSigningToken_(token, 'signing_token'); }
  catch (e) { return { ok: true, fila: null, rechazo: null, motivo: null }; }

  try {
    var r = kmsProxy_('enr.expedienteDelToken', { signing_token: token }) || {};
    return { ok: true, fila: r.expediente || null, rechazo: null, motivo: null };
  } catch (e2) {
    var msg = (e2 && e2.message) || String(e2);
    var codigo = (e2 && e2.code) || '';
    var contestado = codigo === 'UNAUTHORIZED' || codigo === 'BAD_REQUEST';
    Logger.log(redact_('[_expedienteDelTokenPorFirma_] ' + (contestado ? 'token rechazado por el KMS' :
      'lectura KMS fallida') + ' — ' + msg));
    return { ok: false, fila: null, rechazo: contestado ? msg : null, motivo: msg };
  }
}

/**
 * ②17 (duodécimo tramo) — memoria de EJECUCIÓN de la cabecera que ya validó la puerta.
 *
 * NO es un segundo resolvedor y NO es una memoria de 300 s: vive solo mientras dura ESTA
 * ejecución de Apps Script (el ámbito global se recrea en cada petición) ⇒ cero riesgo de
 * servir una fila vieja, que es lo que descarta el reparo obvio a cachear una cabecera.
 *
 * Existe porque `assertGroupEditable_` era la SEGUNDA lectura de la MISMA fila en la MISMA
 * petición: sus CINCO llamantes van inmediatamente precedidos de `requireResumeToken_`
 * (medido contra `origin/main`: `saveStep_` `:4093/:4103`, `submitEnrollmentSession_`
 * `:4216/:4226`, `saveResponses_` `:5389/:5391`, `uploadDocument_` `:5710/:5716`,
 * `saveNeae_` `:6336/:6341`). La puerta ya trae la fila; guardarla aquí la ahorra entera.
 *
 * ⛔ Quien la lea y NO la encuentre **falla cerrado con el error de siempre** — JAMÁS vuelve
 * a leer por un identificador: derivar el expediente de un id es exactamente lo que KAL-4
 * prohíbe.
 * @private
 */
var _memoCabeceraEjecucion_ = {};

/**
 * ②17 (2026-08-19) — la CLAVE de esa memoria cuando lo que hay es un TOKEN.
 *
 * ⛔ **LLEVA LA MODALIDAD DENTRO, y no es decoración.** `_expedienteDelToken_` pregunta de
 * DOS maneras: la ESTRICTA (la puerta del KMS aplica su TTL de 7 días y su rechazo de
 * sesión abandonada) y la TOLERANTE (`tolerarSesionCerrada`, que acepta el token caducado o
 * abandonado y devuelve la fila igual). La FILA que vuelve es idéntica en ambas — lo que
 * cambia es QUÉ TOKEN se acepta. Si la clave no llevara la modalidad, una cabecera obtenida
 * CON tolerancia se le serviría a un llamante que NO la pidió, y ese llamante dejaría de
 * rechazar un enlace caducado o abandonado. Eso cambia comportamiento: prohibido.
 *
 * El prefijo evita chocar con el índice por identificador de expediente que
 * `assertGroupEditable_` lee (misma memoria, misma escritura, dos índices).
 * @private
 */
function _memoCabeceraClave_(token, tolerante) {
  return 'tok:' + String(token || '').trim() + '|' + (tolerante ? 'tolerarSesionCerrada' : 'estricto');
}

/**
 * ★ `0º.quindecies` hallazgo (2) (2026-08-23) — memoria de EJECUCIÓN de la comprobación
 * previa a subir un documento, cuando viajó pegada a la cabecera.
 *
 * Igual que su hermana de la cabecera: vive lo que dura ESTA ejecución de Apps Script y ni
 * un ms más ⇒ NO es caché, no tiene plazo y no puede servir la respuesta de otra petición.
 *
 * ⛔ **LA CLAVE LLEVA DENTRO LOS DOS DISCRIMINADORES**, y no es decoración: la respuesta
 * depende del `enrollment_id` (¿es de esta familia?) Y de la marca del envío (¿ya se
 * guardó?). Una clave que solo mirara el token le serviría a una subida la respuesta de
 * otra — que es exactamente el defecto que la idempotencia existe para evitar.
 * @private
 */
var _SUBIDA_MEMO_ = {};

/** @private — la clave de `_SUBIDA_MEMO_`; ver por qué lleva los dos discriminadores. */
function _memoSubidaClave_(token, subida) {
  var s = subida || {};
  return 'sub:' + String(token || '').trim() +
    '|e:' + String(s.enrollment_id || '') +
    '|m:' + String(s.upload_idempotency_token || '');
}

/**
 * ②17 (2026-08-19) — OLVIDA la cabecera guardada para un token (las DOS modalidades) y su
 * índice por expediente.
 *
 * ⛔ Existe por la ROTACIÓN del enlace: `sendMagicLink_` llama a `enr.renewApplicationSession`,
 * que minta un `resume_token` NUEVO y deja el viejo sin resolver. La ficha que la puerta
 * dejó en la memoria lleva DENTRO el token VIEJO ⇒ servirla después de rotar sería devolver
 * un enlace muerto. Se olvida en el acto: la memoria nunca es la autoridad, solo un ahorro.
 * @private
 */
function _olvidarCabeceraMemo_(token, groupId) {
  try {
    delete _memoCabeceraEjecucion_[_memoCabeceraClave_(token, true)];
    delete _memoCabeceraEjecucion_[_memoCabeceraClave_(token, false)];
    if (groupId) delete _memoCabeceraEjecucion_[groupId];
  } catch (e) { /* best-effort: olvidar no puede tumbar el envío del enlace */ }
  // ★ `0º.tricies.vicies.quinquies` (2026-08-26) — Y LA COPIA DE 30 MIN, que es la que de
  // verdad sobrevive a la petición. Desde que la puerta se resuelve de ella, olvidar solo la
  // memoria de EJECUCIÓN dejaría vivo el «sí» guardado: un enlace ROTADO seguiría abriendo
  // la solicitud media hora, y una sesión ABANDONADA o ya ENVIADA seguiría pareciendo
  // editable a `assertGroupEditable_`, que lee la ficha que la puerta le deja.
  //
  // ⛔ Los cambios que el asistente provoca ÉL MISMO —rotar el enlace, abandonar, enviar—
  // se olvidan EN EL ACTO: son los únicos que puede conocer sin preguntar. Lo que NO cubre,
  // y está aceptado por Diego, es un cambio hecho por el lado del COLEGIO: eso puede tardar
  // hasta 30 min en notarse (§`COPIA_PUERTA_TTL_S_`).
  try {
    if (token) CacheService.getScriptCache().remove(_claveCopiaPuerta_(token));
  } catch (e2) { /* best-effort */ }
  // ★ 2026-09-11 — Y EL SELLO DEL EXPEDIENTE, que es lo que invalida LA CACHÉ DE
  // RECUPERACIÓN (§`_recuperacionDeLaCache_`). Va AQUÍ y no en cada llamante a propósito:
  // éste es el ÚNICO sitio del asistente que ya declara «acabo de cambiar algo de este
  // expediente», y sus SIETE llamantes son exactamente los cambios que este proceso provoca
  // — rotar el enlace, abandonar, «esto no es mío», el auto-abandono de sesiones paralelas,
  // enviar la solicitud y la limpieza de huérfanas. Un segundo sitio divergiría.
  //
  // ⛔ Lo que esto impide es lo único que de verdad duele: servir un enlace ROTADO. La
  // rotación mata el token viejo, y sin este sello la entrada de OTRO tutor del mismo
  // expediente seguiría mandándolo.
  _bumparSelloDeGrupo_(groupId);
}

/**
 * ★ `0º.tricies.vicies.quinquies` PARTE (B) (2026-08-26) — MUEVE la copia de la puerta del
 * token VIEJO al NUEVO cuando el enlace rota. Decisión de Diego, 2026-08-26: *«que no tire
 * todo lo precalentado (en caché) por una rotación de token»*.
 *
 * ⛔ **LO QUE ROTAR EL ENLACE TIRABA DE VERDAD — MEDIDO, y NO es lo que se creía.** El
 * encargo daba por hecho que la rotación BUMPA la versión del grupo y con ella se caen
 * hidratación, admisión, miembros, documentos y simulación. **Es FALSO**, y se comprobó
 * leyendo el código vivo: `enr_wizardTouchSession` (KMS) escribe la fila y **no llama a
 * `enr_notifyWizardLiveState_` ni a `enr_bumpLiveStateVersion_`**, y los ONCE llamantes de
 * `_wzCacheInvalidate_` en este fichero son TODOS escritores de contenido — ninguno es una
 * rotación. Esas cinco copias van por `enrollment_group_id`, así que **sobreviven** a la
 * rotación sin que nadie haga nada.
 *
 * ⇒ Lo ÚNICO que la rotación dejaba frío es **esta copia**, que sí va por TOKEN: un token
 * recién acuñado no tiene historia, así que la primera acción de la familia tras pedir un
 * enlace limpio volvía a pagar el viaje en vivo al KMS (**12-31 s medidos**, §PIEZA 2).
 * Justo cuando la familia acaba de pedir el enlace y entra.
 *
 * ⛔ **CONSERVA, JAMÁS CREA — y por eso NO se fabrica una ficha.** Solo traslada una entrada
 * que YA existe, escrita en su día por una validación VIVA que resolvió y pasó los tres
 * rechazos (`requireResumeToken_`, único escritor). Si no hay copia del token viejo, aquí no
 * pasa nada y el camino de hoy se recorre entero: **una copia ausente nunca puede dejar a
 * una familia fuera de su solicitud**.
 *
 * ⛔ **NO alarga el techo de 30 min.** Hereda el `exp` ABSOLUTO de la entrada de origen y
 * calcula el plazo restante; agotado, no traslada nada. Encadenar rotaciones no compra ni un
 * segundo de más. Una entrada de forma VIEJA (sin `exp`, escrita antes de este cambio) NO se
 * traslada — degrada al comportamiento de ayer, nunca revienta.
 *
 * ⛔ **KAL-4 intacta.** El expediente sale de la ficha que resolvió el token viejo; el
 * `groupId` que recibe esta función solo puede provocar que NO se traslade, nunca elegir otro
 * expediente.
 *
 * ⚠️ **`created_at` SE REFRESCA, y es obligatorio.** `enr_wizardTouchSession` reescribe
 * `created_at` al rotar (reinicia el plazo de 7 días). Conservar el viejo haría que
 * `_rechazosDelEnlace_` rechazara por CADUCADO un enlace recién emitido — dejando fuera a la
 * familia justo después de pedirlo. Se refresca al ahora, que es lo que el KMS acaba de
 * escribir en la fila: la ficha trasladada es fiel a la fila, no más permisiva.
 *
 * @param {string} tokenViejo  el token que acaba de morir
 * @param {string} tokenNuevo  el que el KMS acaba de mintar y persistir (`renewed:true`)
 * @param {string} groupId     el expediente, ya derivado server-side
 * @private
 */
function _moverLaCopiaDeLaPuerta_(tokenViejo, tokenNuevo, groupId) {
  try {
    if (!tokenViejo || !tokenNuevo || !groupId) return false;
    if (String(tokenViejo).trim() === String(tokenNuevo).trim()) return false;
    const cache = CacheService.getScriptCache();
    const crudo = cache.get(_claveCopiaPuerta_(tokenViejo));
    if (!crudo) return false;                       // sin copia que mover: nada que hacer
    let entrada = null;
    try { entrada = JSON.parse(crudo); } catch (eP) { return false; }
    const fila = entrada && entrada.fila;
    if (!fila || !fila.enrollment_group_id) return false;            // forma vieja o rota
    if (fila.enrollment_group_id !== groupId) return false;          // KAL-4: no es la suya
    if (!entrada.exp) return false;                 // sin vencimiento absoluto: no se traslada
    const restanteS = Math.floor((Number(entrada.exp) - Date.now()) / 1000);
    if (!(restanteS > 0)) return false;             // ya agotada: se deja morir
    const filaNueva = {};
    Object.keys(fila).forEach(function (k) { filaNueva[k] = fila[k]; });
    filaNueva.resume_token = String(tokenNuevo).trim();
    filaNueva.created_at   = new Date().toISOString();
    cache.put(_claveCopiaPuerta_(tokenNuevo),
      JSON.stringify({ gid: groupId, fila: filaNueva, exp: entrada.exp }), restanteS);
    return true;
  } catch (e) { return false; }   // best-effort: mover no puede tumbar el envío del enlace
}

/**
 * ⛔ `2026-09-23-el-enlace-se-sustituye-antes-de-mandarlo` — **EL ÚNICO SITIO de este
 * proceso que decide qué pasa con el enlace cuando el correo no sale.**
 *
 * **El invariante, y es lo único que esto consigue:** *una familia NUNCA se queda sin
 * enlace válido por un correo que no salió.* Rotar y enviar son UNA sola cosa: o pasa
 * entera o no pasa. Si el envío no se acepta, la solicitud queda **exactamente como
 * estaba**, con el enlace que la familia ya tenía, funcionando.
 *
 * **Lo que pasaba hasta hoy**, medido el 2026-09-23: se rotaba primero y se mandaba
 * después, así que un `EMAIL_SEND_FAILED` dejaba el enlace de la familia YA MUERTO y el
 * nuevo **solo dentro del correo que no salió** — ni se podía deshacer ni reenviar. En la
 * rama pública, además, el `catch` de WIZ-ENUM se lo tragaba y la pantalla decía «te lo
 * hemos mandado».
 *
 * ⛔ **UN SOLO SITIO, a propósito.** Las dos ramas de `sendMagicLink_` —la pública y la de
 * «Guardar y seguir luego»— pasan por aquí. Escribir este `try/catch` dos veces sería
 * escribir la misma decisión dos veces, que es justo el defecto que la casa paga una y
 * otra vez. **Y la ESCRITURA no está aquí**: reponer es del KMS
 * (`enr.reponerEnlaceAnterior` → `enr_reponerTokenDelGrupo_`), que es el único que escribe
 * tablas — este proceso no escribe ninguna (P1-A/P1-B).
 *
 * ⚠️ **Dentro de `enviar` va SOLO el envío.** Lo que viene después (dejar el clic sin
 * llamadas, el ticket de calentamiento) ocurre con el correo YA fuera: reponer por un
 * fallo de ahí le mandaría a la familia un correo con un enlace muerto, que es peor que
 * el defecto que esto cierra.
 *
 * @param {Array<{token_viejo:string, token_nuevo:string, grupo_id:string}>} rotaciones
 *   las rotaciones que SÍ persistieron en esta petición (`renewed:true`). Vacío ⇒ no hay
 *   nada que deshacer y esto es transparente.
 * @param {function():*} enviar  lo que manda el correo. Si lanza, se repone TODO lo rotado
 *   y **el error se propaga tal cual** — quien lo trate decide qué enseñar.
 * @returns {*} lo que devuelva `enviar`.
 * @private
 */
function _conLosEnlacesRotados_(rotaciones, enviar) {
  try {
    return enviar();
  } catch (eEnvio) {
    (rotaciones || []).forEach(function (r) { _reponerElEnlace_(r); });
    throw eEnvio;
  }
}

/**
 * Deshace UNA rotación cuyo correo no salió. Llamado SOLO desde `_conLosEnlacesRotados_`.
 *
 * ⛔ **Best-effort absoluto y NUNCA lanza**: el error que de verdad importa es el del
 * envío, y una excepción aquí lo taparía.
 *
 * ⛔ **Y si la reposición TAMPOCO se puede, no se calla** — es lo peor que puede pasar:
 * esa solicitud se queda sin enlace ninguno. Se registra nombrando el caso, sin un solo
 * dato personal (`redact_`, KAL-11).
 *
 * **La copia de la puerta VUELVE con él** (`_moverLaCopiaDeLaPuerta_`, el mismo ayudante
 * que la trajo al rotar): conserva un «sí» que ya existía, jamás lo crea. Y se OLVIDA la
 * del token nuevo, que a partir de aquí no resuelve — con ella se va el sello del
 * expediente, que es lo que invalida la caché de recuperación: sin eso quedaría guardada
 * una entrada **con un token muerto**, que es justo lo que esa caché tiene prohibido.
 * @private
 */
function _reponerElEnlace_(r) {
  if (!r || !r.token_viejo || !r.token_nuevo || !r.grupo_id) return false;
  var repuesto = false;
  try {
    var res = kmsProxy_('enr.reponerEnlaceAnterior', {
      resume_token:   r.token_nuevo,     // KAL-4: el expediente sale del token, no del cuerpo
      token_anterior: r.token_viejo,
      // ★ D213 — DE QUIÉN es el enlace que se repone. Sin esto el KMS repondría la casilla de la
      // ficha y dejaría la ranura de ese tutor apuntando al enlace nuevo, el que NADIE recibió.
      n:              r.n || undefined,
    });
    repuesto = !!(res && res.repuesto);
  } catch (e) {
    repuesto = false;
  }
  try {
    if (repuesto) _moverLaCopiaDeLaPuerta_(r.token_nuevo, r.token_viejo, r.grupo_id);
  } catch (e2) { /* best-effort */ }
  try { _olvidarCabeceraMemo_(r.token_nuevo, r.grupo_id); } catch (e3) { /* best-effort */ }
  if (!repuesto) {
    Logger.log(redact_('[_reponerElEnlace_] ⛔ EL ENLACE NO SE PUDO REPONER — el correo no '
      + 'salió y el KMS no repuso el anterior: esta solicitud se ha quedado SIN enlace '
      + 'válido. expediente=' + r.grupo_id));
  } else {
    Logger.log(redact_('[_reponerElEnlace_] enlace repuesto tras un envío que no se aceptó. '
      + 'expediente=' + r.grupo_id));
  }
  return repuesto;
}

/**
 * ②17 (séptimo tramo) — los expedientes de UN correo, servidos por el KMS.
 *
 * ÚNICO lector de lo que `initEnrollmentSession_` hacía con TRES lecturas directas a
 * AppSheet desde este proceso, que es **público y anónimo**: los expedientes ya enviados
 * de ese correo, los abiertos, y las personas de los candidatos —que solo se CUENTAN—.
 * Las sirve `enr.expedientesDelCorreo` con los MISMOS filtros y proyectadas a los
 * campos que este fichero demuestra usar.
 *
 * ⛔ **FALLA CERRADO — LANZA, no degrada, y es deliberado.** Las dos lecturas de
 * expedientes que sustituye lanzaban (`appsheetRequest_` lanza siempre y aquí no había
 * `try`). Devolver «no hay ninguno» cuando en realidad no se pudo preguntar le abriría un
 * expediente NUEVO a una familia que ya tiene el suyo, y le mandaría un enlace a un
 * borrador vacío. El único fallo que SÍ degrada es el recuento de personas, que viaja en
 * `recuentoFallido` para que el llamante conserve su respaldo (ordenar solo por fecha).
 *
 * @param {string} email correo ya normalizado y validado por el llamante (KAL-5 capa 1).
 * @returns {{enviados:Array, abiertos:Array, personasPorExpediente:Object, recuentoFallido:boolean}}
 */
function _expedientesDelCorreo_(email) {
  var r = kmsProxy_('enr.expedientesDelCorreo', { email: email }) || {};
  return {
    enviados:              Array.isArray(r.enviados) ? r.enviados : [],
    abiertos:              Array.isArray(r.abiertos) ? r.abiertos : [],
    personasPorExpediente: r.personas_por_expediente || {},
    recuentoFallido:       !!r.recuento_fallido,
  };
}

/**
 * ━━━ LA CACHÉ DE RECUPERACIÓN (2026-09-11) ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 *
 * **Qué ahorra, y por qué vive AQUÍ y no en el KMS.** Responder la recuperación cuesta hoy
 * UN viaje al KMS, y **el viaje es el gasto, no la consulta**: medido el 2026-09-11 con
 * `manual_diagTimelineDelCorreo` sobre un envío real, el paso `kms_recuperacion_del_correo`
 * costó **16,8 s**, y las otras dos llamadas al KMS del mismo recorrido costaron
 * **18,7 s** y **14,3 s** *haciendo trabajos completamente distintos* ⇒ ~15 s son el salto.
 * El manejador del KMS (`enr_wizardRecuperacionDelCorreo`) hace **2-4 lecturas ligeras**.
 * Por eso la copia vive en el almacén de ESTE proceso: si viviera en el KMS habría que
 * seguir yendo a preguntar, que es justo lo que se quiere evitar.
 *
 * ⚠️ **Y lo que la hace admisible es que este almacén NO SE PUEDE VOLCAR DESDE LA WEB.**
 * Comprobado el 2026-09-11 contra `origin/main`: `doGet` devuelve `{status:'ok'}` y nada más;
 * el `switch(action)` del `doPost` **no tiene ni una acción que lea `CacheService` ni
 * `PropertiesService` a granel** (0 usos de `getProperties()`/`getAll()`/`getKeys()` en todo
 * el fichero). Solo lo lee el código de este script.
 *
 * ⛔ **NUNCA SE GUARDA NI SE SIRVE UNA RESPUESTA VACÍA**, y no es un detalle de estilo: cuando
 * `sendMagicLink_` no encuentra expediente **CREA UNO NUEVO** y le manda el enlace de un
 * borrador vacío a una familia que ya tenía el suyo. Un «no hay ninguno» guardado convertiría
 * ese agujero —ya documentado en `enr_wizardRecuperacionDelCorreo`— en permanente.
 *
 * ⛔ **NI UNA ENTRADA CON UN TOKEN MUERTO. CÓMO SE GARANTIZA: EL SELLO POR EXPEDIENTE.**
 * El `resume_token` es un portador de 7 días y **rotarlo mata al viejo** (por eso existe
 * `_olvidarCabeceraMemo_`). Una entrada con un token rotado sería **peor que no tener
 * caché**: la familia recibiría un enlace que no abre. Por eso cada expediente lleva un
 * **sello** (`recu_sello_<grupo>`, un contador) que se **sube en el MISMO sitio** donde el
 * asistente ya olvida la copia de la puerta — `_olvidarCabeceraMemo_` —, o sea en los SIETE
 * puntos donde este proceso provoca un cambio: rotar el enlace, abandonar, «esto no es
 * mío», el auto-abandono de sesiones paralelas, enviar la solicitud y la limpieza de
 * huérfanas. La entrada guarda el sello que vio; si no casa, **no se sirve**.
 *
 * ⛔ **Y FALLA HACIA EL LADO SEGURO POR CONSTRUCCIÓN: un sello AUSENTE es un FALLO DE
 * CACHÉ**, nunca un acierto. Sin esa regla, desalojar el sello (`CacheService` desaloja
 * cuando quiere) resucitaría una entrada vieja. Con ella, cualquier pérdida —del sello, de
 * la entrada o de las dos— acaba en el camino de siempre.
 *
 * ⚠️ **LO QUE ESTO NO CUBRE, dicho para que nadie se sorprenda.** El sello solo conoce lo
 * que hace ESTE proceso. Un cambio del lado del COLEGIO —invitar a una familia que ya tenía
 * solicitud, añadir un tutor a una existente— puede tardar hasta el plazo de la entrada en
 * notarse. La INVITACIÓN sí está cubierta: el KMS reescribe la entrada por el canal firmado
 * (`sembrarRecuperacion_`). **Añadir un tutor NO lo está** — ese tutor recuperaría con la
 * respuesta anterior hasta que la entrada venza. Y como nunca se guarda una respuesta vacía,
 * el caso que de verdad duele (crear un expediente de más) no puede ocurrir por esta vía.
 *
 * ⚠️ **EL PLAZO SON 6 HORAS — y esa cifra NO es una decisión de diseño, es el TECHO de
 * `CacheService`.** Se dice porque tiene una consecuencia medida: **el sembrado del KMS al
 * invitar solo sirve dentro de esas 6 horas**, y una familia invitada que pierde su correo
 * suele volver días después. La única forma de que durara más sería `PropertiesService`
 * (sin vencimiento), y **NO se usa a propósito**: comparte el cupo de 500 KB con los
 * secretos del proyecto (`QB_SERVICE_TOKEN`, `NOTIFY_HMAC_SECRET`…) y llenarlo de entradas
 * por correo arriesga romper la configuración. Esa compensación la decide Diego, no un
 * agente.
 * @private
 */
var RECU_CACHE_TTL_S_ = 21600;   // 6 h — el techo de ScriptCache; ver el bloque de arriba
var RECU_SELLO_TTL_S_ = 21600;   // el sello NUNCA vence antes que la entrada que protege

/** @private — la clave de la entrada. El correo se guarda RESUMIDO, jamás en claro (KAL-11). */
function _claveRecuperacion_(email) {
  return 'recu_' + sha256Hex_(Utilities.newBlob(String(email || '').toLowerCase().trim()).getBytes()).slice(0, 40);
}

/** @private — la clave del sello de un expediente. */
function _claveSelloDeGrupo_(groupId) {
  return 'recu_sello_' + String(groupId || '').trim();
}

/**
 * @private El sello ACTUAL de un expediente, o `null` si no hay ninguno.
 * ⛔ `null` NO es «cero»: quien lo lea tiene que tratarlo como FALLO DE CACHÉ.
 */
function _selloDeGrupo_(groupId) {
  try {
    if (!groupId) return null;
    var v = CacheService.getScriptCache().get(_claveSelloDeGrupo_(groupId));
    return v === null || v === undefined ? null : String(v);
  } catch (e) { return null; }
}

/** @private Lee el sello y, si no hay, lo CREA — para que el lector nunca vea un hueco. */
function _asegurarSelloDeGrupo_(groupId) {
  try {
    if (!groupId) return null;
    var actual = _selloDeGrupo_(groupId);
    if (actual !== null) return actual;
    CacheService.getScriptCache().put(_claveSelloDeGrupo_(groupId), '1', RECU_SELLO_TTL_S_);
    return '1';
  } catch (e) { return null; }
}

/**
 * @private SUBE el sello de un expediente ⇒ toda entrada de recuperación que lo mencione
 * deja de servirse. Lo llama `_olvidarCabeceraMemo_`, que es el único sitio donde este
 * proceso ya declara «acabo de cambiar algo de este expediente».
 */
function _bumparSelloDeGrupo_(groupId) {
  try {
    if (!groupId) return;
    var cache = CacheService.getScriptCache();
    var actual = Number(cache.get(_claveSelloDeGrupo_(groupId)) || 0);
    if (!isFinite(actual)) actual = 0;
    cache.put(_claveSelloDeGrupo_(groupId), String(actual + 1), RECU_SELLO_TTL_S_);
  } catch (e) { /* best-effort: subir el sello no puede tumbar nada */ }
}

/** @private Todos los expedientes que menciona una respuesta de recuperación. */
function _gruposDeLaRecuperacion_(r) {
  return [].concat((r && r.por_correo_principal) || [], (r && r.por_tutor) || []);
}

/**
 * @private La respuesta de recuperación guardada para un correo, o `null` si no se puede
 * servir. **NUNCA lanza** — cualquier duda es un fallo de caché y el camino vivo sigue.
 */
function _recuperacionDeLaCache_(email) {
  try {
    var crudo = CacheService.getScriptCache().get(_claveRecuperacion_(email));
    if (!crudo) return null;
    var entrada = null;
    try { entrada = JSON.parse(crudo); } catch (eP) { return null; }
    var r = entrada && entrada.r;
    var sellos = entrada && entrada.sellos;
    if (!r || !sellos) return null;
    var grupos = _gruposDeLaRecuperacion_(r);
    if (!grupos.length) return null;                 // jamás se sirve una respuesta vacía
    for (var i = 0; i < grupos.length; i++) {
      var g = grupos[i];
      if (!g || !g.enrollment_group_id || !g.resume_token) return null;
      var actual = _selloDeGrupo_(g.enrollment_group_id);
      if (actual === null) return null;              // sello ausente ⇒ FALLO (fail-safe)
      if (actual !== String(sellos[g.enrollment_group_id])) return null;
    }
    return {
      porCorreoPrincipal:    r.por_correo_principal || [],
      porTutor:              r.por_tutor            || [],
      identificadorDeCorreo: r.identificador_de_correo || {},
      identificadorFallido:  false,
    };
  } catch (e) { return null; }
}

/**
 * @private Guarda la respuesta de recuperación de un correo, con el sello de cada
 * expediente. Devuelve `false` —sin escribir nada— si la respuesta está vacía o si algún
 * expediente no trae token: las dos cosas son motivos para NO tener caché, no para tener una
 * mala. **NUNCA lanza.**
 */
function _guardarRecuperacionEnCache_(email, r) {
  try {
    var grupos = _gruposDeLaRecuperacion_(r);
    if (!grupos.length) return false;
    var sellos = {};
    for (var i = 0; i < grupos.length; i++) {
      var g = grupos[i];
      if (!g || !g.enrollment_group_id || !g.resume_token) return false;
      var sello = _asegurarSelloDeGrupo_(g.enrollment_group_id);
      if (sello === null) return false;
      sellos[g.enrollment_group_id] = sello;
    }
    CacheService.getScriptCache().put(
      _claveRecuperacion_(email),
      JSON.stringify({ r: {
        por_correo_principal:    r.por_correo_principal || [],
        por_tutor:               r.por_tutor            || [],
        identificador_de_correo: r.identificador_de_correo || {},
      }, sellos: sellos }),
      RECU_CACHE_TTL_S_);
    return true;
  } catch (e) { return false; }
}

/** @private Olvida la entrada de un correo. Lo llama quien CREA un expediente para él. */
function _olvidarRecuperacionEnCache_(email) {
  try { CacheService.getScriptCache().remove(_claveRecuperacion_(email)); }
  catch (e) { /* best-effort */ }
}

/**
 * ②17 (octavo tramo) — los expedientes RECUPERABLES de un correo tecleado, servidos por
 * el KMS. **Lector ÚNICO** de lo que la rama pública de `sendMagicLink_` hacía con lecturas
 * directas a AppSheet desde este proceso, que es **público y anónimo**:
 *
 *   · los expedientes cuyo **correo principal** casa con el tecleado,
 *   · los que le tocan **como tutor** (vía `enrEmails` → `enrPersons`, la comprobación que
 *     evita mandarle la recuperación al buzón de un menor),
 *   · y el `email_id` de ese buzón en cada uno — el `n` del enlace.
 *
 * Los sirve `enr.recuperacionDelCorreo` con los MISMOS filtros y proyectados a los
 * cinco campos que este fichero demuestra usar. **Deja de cruzar**: las filas enteras de
 * `enrEmails` de ese buzón, la **ficha COMPLETA de cada persona —MENORES INCLUIDOS— de los
 * expedientes que casen** (que solo servía para comprobar el papel de tutor), y la fila
 * entera del expediente con `magic_link_token` dentro.
 *
 * ⛔ **LO QUE SE DECIDE NO SE MUEVE:** preferir la lista del correo principal y caer a la
 * del tutor solo si aquélla está vacía, ordenar por antigüedad, renovar o no el enlace,
 * mandar uno o la lista de varios — todo eso se queda AQUÍ, verbatim. Por eso este ayudante
 * devuelve **las dos listas por separado**, nunca una ya elegida.
 *
 * ⛔ **FALLA CERRADO — LANZA, no degrada, y es deliberado.** El llamante envuelve todo su
 * camino en un `try` que devuelve el acuse constante, así que una lectura caída acaba en el
 * MISMO acuse **y sin crear nada**. Devolver «no hay ninguno» en su lugar haría que
 * `initEnrollmentSession_` le abriera un expediente NUEVO a una familia que ya tiene el
 * suyo, y le mandara el enlace a un borrador vacío. *(Eso era un agujero REAL del código
 * anterior: su lectura de expedientes degradaba a `null` y no se distinguía de «ninguno».)*
 *
 * @param {string} email correo ya normalizado y validado por el llamante (KAL-5 capa 1).
 * @returns {{porCorreoPrincipal:Array, porTutor:Array, identificadorDeCorreo:Object,
 *            identificadorFallido:boolean}}
 */
function _recuperacionDelCorreo_(email) {
  var r = kmsProxy_('enr.recuperacionDelCorreo', { email: email }) || {};
  return {
    porCorreoPrincipal:    Array.isArray(r.por_correo_principal) ? r.por_correo_principal : [],
    porTutor:              Array.isArray(r.por_tutor) ? r.por_tutor : [],
    identificadorDeCorreo: r.identificador_de_correo || {},
    identificadorFallido:  !!r.identificador_fallido,
  };
}

/**
 * ②17 (décimo tramo) — QUIÉNES pueden ser sujeto de una respuesta en el expediente del
 * `resume_token`, servido por el KMS. **Lector ÚNICO** de lo que `saveResponses_` armaba
 * bajando la ficha COMPLETA de cada persona del expediente —MENORES INCLUIDOS: nombre,
 * fecha de nacimiento, documento— a este proceso, que es **público y anónimo**, solo para
 * quedarse con sus identificadores. De la entrada del KMS salen ids y nada más.
 *
 * ⛔ **Y CIERRA UNA DIVERGENCIA MEDIDA.** Este conjunto se armaba aquí con OTRO criterio que
 * el del escritor: aquí solo contaban las personas (`enrPersons`) y se descartaba además a
 * quien la familia hubiera quitado con la bandera `is_active`; el escritor
 * (`enr_persistResponses_`) cuenta además el propio expediente y sus expedientes de alumno, y
 * filtra solo por `deleted_at`. Resultado: el asistente rechazaba con `UNAUTHORIZED`
 * respuestas que el KMS sí habría guardado — y `UNAUTHORIZED` **no está declarado como
 * rechazo definitivo** (`frontend/src/lib/rechazos.js`), así que la cola del asistente lo
 * reintentaba **para siempre**. Ahora hay UN solo recorrido, y es el del escritor.
 *
 * KAL-4: aquí NO se manda ningún identificador de grupo — el KMS lo deriva del token con su
 * puerta (mismo plazo de 7 días y mismo rechazo de sesión abandonada que
 * `requireResumeToken_`, que además ya corrió antes). El nombre de la tabla tampoco viaja.
 *
 * ⛔ **FALLA CERRADO — LANZA, no degrada.** La lectura que sustituye lanzaba
 * (`appsheetRequest_` lanza siempre y ahí no había `try`). Devolver un conjunto vacío
 * rechazaría a TODA familia con un `UNAUTHORIZED` falso; devolver «todo vale» abriría la
 * comprobación de acceso.
 *
 * @param {string} resumeToken el token del que el KMS deriva el expediente (KAL-4)
 * @returns {Object} conjunto `{ id: true }` de sujetos autorizados
 * @private
 */
function _respondentesAutorizados_(resumeToken) {
  var r = kmsProxy_('enr.respondentesAutorizados', { resume_token: resumeToken }) || {};
  var conjunto = {};
  (Array.isArray(r.ids) ? r.ids : []).forEach(function(id) { if (id) conjunto[String(id)] = true; });
  return conjunto;
}

/**
 * WIZARD-STEP7-COMPLETED (2026-06-07): coarse signing lifecycle of the group,
 * INCLUDING the terminal COMPLETED case (which the entry-bridge resolvers
 * deliberately ignore — they only unlock pending signers). Returns one of:
 *
 *   - 'NOT_INITIATED' — no signing session anchored to the group at all.
 *   - 'COMPLETED'     — the relevant session is terminal COMPLETED, OR every
 *                       expected signer has a signed_at (the robust signal:
 *                       current_state_code may be unseeded, so signed_at takes
 *                       precedence).
 *   - 'IN_PROGRESS'   — a session exists with expected signers but not all have
 *                       signed yet (and it is not terminal-completed).
 *
 * Unlike the entry-bridge resolvers, this does NOT filter out terminal sessions
 * (COMPLETED is terminal, and that's exactly what we need to detect). Defensive:
 * any lookup failure logs (redacted, KAL-11) and degrades to the safest default
 * ('NOT_INITIATED'), never throwing. KAL-5: assertValidUuid_ + appsheetEscape_.
 *
 * @param {string} groupId  token-authorised enrollment_group_id (KAL-4)
 * @returns {'NOT_INITIATED'|'IN_PROGRESS'|'COMPLETED'}
 */
function resolveSigningStatus_(groupId, sessionsHint, signersBySessionHint) {
  try {
    assertValidUuid_(groupId, 'enrollment_group_id');
  } catch (e) { return 'NOT_INITIATED'; }

  // ②17: `sessionsHint` = filas de `sysSigningSessions` del expediente, servidas por el
  // KMS (`enr.datosDeFirma`, mismo filtro `entity_id` de siempre);
  // `signersBySessionHint[session_id]` = sus firmantes (mismo filtro `session_id`).
  // SIN filas se degrada EXACTAMENTE como la rama `catch` de antes: 'NOT_INITIATED'.
  if (!Array.isArray(sessionsHint)) {
    Logger.log('[resolveSigningStatus_] sin filas de firma (②17) → NOT_INITIATED');
    return 'NOT_INITIATED';
  }
  var sessions = sessionsHint;
  var live = sessions.filter(function(s) { return s && !s.deleted_at; });
  if (!live.length) return 'NOT_INITIATED';

  // ⛔ `0º.tricies.novemtricies` (2026-08-29) — LA FIRMA DEL GRUPO ESTÁ HECHA CUANDO LO ESTÁN
  // TODAS SUS SESIONES, no cuando lo está UNA.
  //
  // **El defecto que cierra**: aquí se PREFERÍA la sesión `COMPLETED` de entre todas las del
  // grupo (`live.find(... === 'COMPLETED')`). Desde DL-S105 §10 hay **una sesión POR HIJO**, así
  // que con la matrícula de Jara ya firmada y la de Pepito abierta el grupo salía `COMPLETED`, y
  // la puerta del paso 7 exige `signing_status !== 'COMPLETED'` ⇒ **firmar la primera CERRABA el
  // paso a la segunda**. Decisión de Diego (2026-08-27): *«La firma se debe abrir para todos los
  // admitidos, en el mismo proceso.»*
  //
  // ⛔ Con UNA sola sesión el resultado es **byte-idéntico** al de antes: el mismo criterio por
  // sesión, aplicado a un solo elemento. Lo único que cambia es cómo se agregan varias.
  var estadoDeUnaSesion = function(session) {
    // El código de estado es la señal barata pero puede no estar sembrada — por eso abajo
    // manda `signed_at`, que es la robusta. Criterio COPIADO VERBATIM del que había.
    var stateSaysCompleted = (session.current_state_code || '') === 'COMPLETED';
    var signers = (signersBySessionHint && Array.isArray(signersBySessionHint[session.session_id]))
      ? signersBySessionHint[session.session_id]
      : null;
    if (!signers) {
      // ②17: sin firmantes legibles — MISMA salida que la rama `catch` de antes. Hay sesión
      // anclada: si el estado dice COMPLETED se le cree, si no, en curso.
      Logger.log('[resolveSigningStatus_] sin firmantes de la sesión (②17)');
      return stateSaysCompleted ? 'COMPLETED' : 'IN_PROGRESS';
    }
    // Expected signers = not soft-deleted, expected_to_sign not explicitly false
    // (column may be unseeded → undefined, which we treat as "expected").
    var expected = signers.filter(function(r) {
      return r && !r.deleted_at && r.expected_to_sign !== false;
    });
    if (!expected.length) {
      // No expected signers known: trust the state code only.
      return stateSaysCompleted ? 'COMPLETED' : 'IN_PROGRESS';
    }
    var allSigned = expected.every(function(r) { return !!r.signed_at; });
    if (allSigned || stateSaysCompleted) return 'COMPLETED';
    return 'IN_PROGRESS';
  };

  // Basta UNA sesión sin terminar para que el grupo NO esté terminado. Es el lado seguro:
  // equivocarse hacia `IN_PROGRESS` deja la puerta abierta a quien ya firmó (que no vuelve a
  // firmar: sus hitos lo dicen); equivocarse hacia `COMPLETED` deja a un hijo SIN matricular.
  var todasHechas = live.every(function(s) { return estadoDeUnaSesion(s) === 'COMPLETED'; });
  return todasHechas ? 'COMPLETED' : 'IN_PROGRESS';
}

/**
 * DL-E38 cross-device fallback: resolve the per-guardian signing context WITHOUT
 * a recovered_email discriminator, by reading the active (non-terminal) signing
 * session anchored to the group and its signer rows. Deterministic only — never
 * guesses among ambiguous signers:
 *
 *   - exactly ONE non-deleted signer with a signing_token → use it (the common
 *     single-guardian family, and the unambiguous multi-signer-but-one-pending
 *     case once others have signed).
 *   - multiple eligible signers BUT the group has exactly one guardian person →
 *     match the signer for that guardian.
 *   - otherwise (genuinely ambiguous: ≥2 guardians, ≥2 pending signers) → return
 *     null. P215 opción (a): cada guardian recupera con SU email (recovery link
 *     per-guardian) → Path 1 deriva su signing_token. SIN selector in-app
 *     (opción b descartada por razón legal — CERO auto-declaración de identidad).
 *
 * KAL-4: groupId is the token-authorised group; nothing comes from the payload.
 * KAL-5: assertValidUuid_ + appsheetEscape_ on every Filter.
 *
 * @param {string} groupId
 * @param {Array}  persons  enrPersons rows of the group (to count guardians)
 * @returns {{signer_id, session_id, guardian_person_id, signing_token}|null}
 */
/**
 * ★ CLI 403 — ELIGE la sesión de firma que alimenta la pantalla. UN solo criterio para los dos
 * resolvedores: si el selector del tramo 8-11 pidió un hijo concreto (`selectedEnrollmentId`), se
 * elige la sesión de ESE hijo (`entity_id === selectedEnrollmentId`), viva y no terminal; si no la
 * hay (o no se pidió ninguno), la PRIMERA no terminal, como siempre.
 *
 * ⛔ KAL-4: `selectedEnrollmentId` SOLO sirve para elegir entre las sesiones que ya vienen acotadas
 * al grupo del token (`sessionsHint`). Un id que no case ninguna sesión degrada a la primera — nunca
 * alcanza nada ajeno ni rompe el flujo de quien no manda selección.
 * @private
 */
function _elegirSesionDeFirma_(sessions, selectedEnrollmentId) {
  var TERMINAL = { COMPLETED: 1, CANCELLED: 1, EXPIRED: 1 };
  var viva = function(s) { return s && !s.deleted_at && !TERMINAL[s.current_state_code || '']; };
  var sel = selectedEnrollmentId ? String(selectedEnrollmentId).trim() : '';
  if (sel) {
    var elegida = sessions.find(function(s) { return viva(s) && String(s.entity_id || '') === sel; });
    if (elegida) return elegida;
  }
  return sessions.find(viva) || null;
}

function resolveSigningContextFromSession_(groupId, persons, sessionsHint, signersBySessionHint, selectedEnrollmentId) {
  try {
    assertValidUuid_(groupId, 'enrollment_group_id');
  } catch (e) { return null; }

  // ②17: las filas las sirve el KMS y llegan como hints (mismos filtros de siempre).
  // Sin ellas se degrada EXACTAMENTE como la rama `catch` de antes: null.
  if (!Array.isArray(sessionsHint)) {
    Logger.log('[resolveSigningContextFromSession_] sin filas de firma (②17) → null');
    return null;
  }
  var sessions = sessionsHint;
  // ★ CLI 403: la sesión del hijo SELECCIONADO (selector del tramo 8-11), o la primera no terminal.
  var session = _elegirSesionDeFirma_(sessions, selectedEnrollmentId);
  if (!session) return null;
  try {
    assertValidUuid_(session.session_id, 'session_id');
  } catch (e) { return null; }

  var signers = (signersBySessionHint && Array.isArray(signersBySessionHint[session.session_id]))
    ? signersBySessionHint[session.session_id]
    : null;
  if (!signers) {
    Logger.log('[resolveSigningContextFromSession_] sin firmantes de la sesión (②17) → null');
    return null;
  }
  // Eligible = not soft-deleted, has a token, not already signed.
  var eligible = signers.filter(function(r) {
    return r && !r.deleted_at && r.signing_token && !r.signed_at;
  });
  if (!eligible.length) {
    // Everyone already signed (or no tokens) — nothing to unlock.
    return null;
  }

  var chosen = null;
  if (eligible.length === 1) {
    chosen = eligible[0];
  } else {
    // Ambiguous among signers → disambiguate only if the group has a single
    // guardian person (then the eligible signer for that guardian is the one).
    var guardianIds = {};
    var guardianCount = 0;
    (persons || []).forEach(function(per) {
      if (per && per.person_type_id === 'guardian' && per.person_id && !guardianIds[per.person_id]) {
        guardianIds[per.person_id] = true;
        guardianCount++;
      }
    });
    if (guardianCount === 1) {
      var onlyGuardian = Object.keys(guardianIds)[0];
      chosen = eligible.find(function(r) { return r.signer_person_id === onlyGuardian; }) || null;
    }
  }
  if (!chosen) return null; // ambiguo → recovery link per-guardian (Vía 1), sin selector in-app

  // KAL-7/11: never log the full token.
  Logger.log(redact_('[resolveSigningContextFromSession_] signing_token resuelto (cross-device) signer=' +
             chosen.signer_person_id + ' grupo=' + groupId + ' token=' +
             String(chosen.signing_token).substring(0, 8) + '...'));

  return {
    signer_id:          chosen.signer_id || null,
    session_id:         session.session_id || null,
    // `0º.tricies.novemtricies` (b), 2026-09-08: desde DL-S105 §10 la sesión ancla al
    // EXPEDIENTE DEL HIJO (`sysSigningSessions.entity_id = enrollmentId`), no al grupo.
    // Sin esto el cliente no podía saber de QUÉ hijo es la sesión activa, y su matriz de
    // consentimientos de imagen (Step9Gdpr.jsx) enseñaba a TODOS los solicitantes de la
    // solicitud en cada pasada — un tutor que encadena la firma de sus dos hijos veía la
    // misma pantalla dos veces. Sesiones legadas (ancladas al grupo) devuelven aquí el
    // `enrollment_group_id`, que `admissionState.por_alumno` nunca casa como `enrollment_id`
    // ⇒ el cliente degrada solo, sin tocar nada más.
    entity_id:          session.entity_id || null,
    guardian_person_id: chosen.signer_person_id || null,
    signing_token:      chosen.signing_token,
  };
}

/**
 * GAP-3 / P215: lookup INVERSO (lo que hacía `getSigningTokenFromResumeToken_`
 * borrado en CLI 60, ahora PER-GUARDIAN): dado {grupo, guardian} → encuentra la
 * fila signer en una sesión de firma no-terminal anclada al grupo y devuelve su
 * `signing_token`. Read-only, gateado por el resume_token ya validado aguas
 * arriba. KAL-5: assertValidUuid_ + appsheetEscape_ en cada Filter.
 *
 * @param {string} groupId
 * @param {string} guardianPersonId
 * @returns {{signer_id, session_id, guardian_person_id, signing_token}|null}
 */
function resolveGuardianSigningContext_(groupId, guardianPersonId, sessionsHint, signersBySessionHint, selectedEnrollmentId) {
  try {
    assertValidUuid_(groupId, 'enrollment_group_id');
    assertValidUuid_(guardianPersonId, 'guardian_person_id');
  } catch (e) { return null; }

  // ②17: las filas las sirve el KMS y llegan como hints (mismos filtros de siempre).
  // Sin ellas se degrada EXACTAMENTE como la rama `catch` de antes: null.
  if (!Array.isArray(sessionsHint)) {
    Logger.log('[resolveGuardianSigningContext_] sin filas de firma (②17) → null');
    return null;
  }
  var sessions = sessionsHint;
  // ★ CLI 403: la sesión del hijo SELECCIONADO (selector del tramo 8-11), o la primera no terminal.
  var session = _elegirSesionDeFirma_(sessions, selectedEnrollmentId);
  if (!session) return null;
  try {
    assertValidUuid_(session.session_id, 'session_id');
  } catch (e) { return null; }

  var signers = (signersBySessionHint && Array.isArray(signersBySessionHint[session.session_id]))
    ? signersBySessionHint[session.session_id]
    : null;
  if (!signers) {
    Logger.log('[resolveGuardianSigningContext_] sin firmantes de la sesión (②17) → null');
    return null;
  }
  var signer = signers.find(function(r) {
    return r && !r.deleted_at && r.signer_person_id === guardianPersonId;
  });
  if (!signer || !signer.signing_token) return null;

  // KAL-7/11: nunca loguear el token completo.
  Logger.log(redact_('[resolveGuardianSigningContext_] signing_token resuelto para guardian=' +
             guardianPersonId + ' grupo=' + groupId + ' token=' + String(signer.signing_token).substring(0, 8) + '...'));

  return {
    signer_id:          signer.signer_id || null,
    session_id:         session.session_id || null,
    // `0º.tricies.novemtricies` (b) — ver el comentario gemelo en
    // `resolveSigningContextFromSession_`, arriba: mismo campo, mismo motivo.
    entity_id:          session.entity_id || null,
    guardian_person_id: guardianPersonId,
    signing_token:      signer.signing_token,
  };
}

/**
 * PERF (2026-06-08): endpoint LIGERO de estado de admisión para el pulse de la
 * página de firma. `resumeSession_` relee TODO el expediente (persons + sub-reads
 * por persona + relations + documents + responses + interviews → ~20+ reads, 30-40s)
 * y el pulse lo disparaba repetidamente solapado → saturación. El pulse SOLO necesita
 * el estado de admisión + el contexto de firma, NO el expediente completo.
 *
 * ②17 (decimotercer tramo): **este manejador YA NO lee AppSheet.** Los expedientes de alumno,
 * las personas (proyectadas a papel + identificador, para la Vía 2 de
 * `buildAdmissionContext_`) y el catálogo de situaciones —ya acotado al colegio y a la máquina
 * DECLARADA— los sirve el KMS en UNA pregunta (`_pulsoDeLaAdmision_`). Las filas de firma, la
 * cabecera y la identidad del tutor ya venían del KMS de tramos anteriores. NO lee
 * relations/documents/responses/interviews ni los sub-reads por persona.
 *
 * ⛔ **FALLA CERRADO**: si el KMS no contesta, LANZA. Antes el lote de AppSheet degradaba en
 * silencio (`appsheetRequestBatch_` nunca lanza) y devolvía `editable:true` con `state_code`
 * vacío — el servidor afirmando que la solicitud de una familia que ya envió se puede editar,
 * y su situación real y el puente a la firma borrados de la pantalla. El cliente ya sabe tratar
 * un fallo del pulso (`WizardPage.jsx`: `.catch` + no avanza la versión ⇒ reintenta al tick
 * siguiente conservando lo que ya tenía).
 *
 * KAL-4: el grupo se deriva del resume_token server-side (requireResumeToken_), nunca
 * del payload. El guardian (Path 1) se re-resuelve del recovered_email contra datos
 * reales del grupo. step_up_fresh: si llega un nonce de magic-link válido lo consume
 * y marca fresco; si no, REPORTA la frescura actual del grupo (_isStepUpFresh_).
 *
 * @param {{ resume_token: string, recovered_email?: string, n?: string }} p
 * @returns {{ ok, state_code, state_label, signing_ready, signing_status, signing_context, signing_available, step_up_fresh }}
 */
function getAdmissionState_(p) {
  // KAL-4: grupo autorizado derivado del token (valida UUID + TTL + abandoned_at).
  const perfT0 = Date.now(); // PERF-KMS2
  const id = requireResumeTokenMemo_(p) /* PERF V2.1: lectura pura — memo del gate (mutaciones siguen en vivo) */;
  const perfGateMs = Date.now() - perfT0;

  // Magic-link grace (IDENTITY-FROM-LINK): anclada al resume_token recién rotado
  // (mlgrace_<resume_token>); single-use, 10 min → consume + marca fresco. Si no hay
  // marcador, REPORTAMOS la frescura vigente del grupo (no la cambiamos).
  // ②24 — de qué buzón es la marca (UN SOLO resolvedor, con memoria).
  //
  // ★ 0º.octies (2026-08-21) — se resuelve PEREZOSAMENTE, y esto es lo único que cambió aquí.
  // Resolverlo cuesta un viaje al KMS de 20-30 s cuando su memoria (`idlinkd_`, con el plazo
  // de `IDENTIDAD_MEMO_TTL_S_`) no acierta, y el pulso late una y otra vez mientras la familia
  // mira la pantalla. Medido en el
  // registro real del 2026-08-20: `getAdmissionState` tardó 31.467 ms diciendo «HIT adm» —el dato
  // ESTABA guardado— porque antes se habían pagado 29.086 ms en `enr.tutorQueRecupera`.
  // ⛔ NO es un segundo resolvedor ni una identidad de repuesto: es EL MISMO, llamado solo cuando
  // su valor puede cambiar el resultado (ver `_leerMarcaStepUp_`). Se memoiza en la ejecución para
  // que dos usos dentro de esta misma petición no paguen dos veces.
  let _identidadHecha = false;
  let _identidadValor = null;
  const identidadDelBuzon = function () {
    if (!_identidadHecha) { _identidadValor = _identidadDelEnlace_(p, id); _identidadHecha = true; }
    return _identidadValor;
  };
  let stepUpFresh = _consumeMagicLinkNonce_(p && p.resume_token, id, identidadDelBuzon);
  const paginaViva = _huellaDePagina_(p);
  let stepUpRestanteS = 0;
  let stepUpCierre = 'INACTIVIDAD';
  if (stepUpFresh) {
    // La gracia CREA la marca ⇒ aquí el buzón hace falta SIEMPRE (es a quien queda atada).
    _markStepUpFresh_(id, 'GRACE', identidadDelBuzon(), paginaViva, _discriminadorDeMarca_(p));
    stepUpRestanteS = Math.ceil(STEPUP_INACTIVITY_MS / 1000);
  } else {
    // ⛔ EL PULSO ES UNA LECTURA — REPORTA la frescura vigente y lo que le queda, y NUNCA
    // la re-extiende. Esto es SEC-STEPUP (#55) y sigue exactamente igual de cerrado tras
    // el cambio del 2026-08-20: el pulso late SOLO cada pocos segundos, así que dejarle
    // tocar la marca mantendría viva una pestaña abandonada sin nadie delante. Quien
    // estira la ventana es `refrescarVentanaDeInactividad_`, y lo dispara la ACTIVIDAD
    // REAL de una persona, no un temporizador. NO llamar aquí a `_markStepUpFresh_` ni a
    // `_extenderVentanaStepUp_`.
    const marca = _leerMarcaStepUp_(id, identidadDelBuzon, paginaViva, _discriminadorDeMarca_(p));
    stepUpFresh = marca.fresh;
    stepUpRestanteS = marca.restante_s;
    stepUpCierre = marca.cierre;
  }

  // WIZARD-CACHE (2026-06-12) — cache-first: si el warm dejó wz_adm_<token> y la
  // versión liveState wizard-side NO subió desde que se cocinó, servimos de cache.
  // El pulse de live_version existente sigue gobernando el refresh: si la versión
  // subió respecto al cacheado → invalida y ve al vivo. Gates intactos:
  // requireResumeToken_ (KAL-4) + gracia/step-up ya corrieron arriba; step_up_fresh
  // SIEMPRE se computa en vivo (estado per-llamada, nunca del cache).
  //
  // ⛔ LA CLAVE LLEVA EL BUZÓN DENTRO A PROPÓSITO, Y NO SE AFLOJA PARA GANAR VELOCIDAD (②24).
  // Es una frontera de PRIVACIDAD ENTRE TUTORES: en un expediente ya enviado el `resume_token` NO
  // rota, así que dos tutores de la misma familia comparten token. Sin el buzón en la clave, a uno
  // se le serviría la foto guardada del OTRO — muchísimo peor que cualquier espera. Quien venga a
  // «simplificar» esta clave, que lea antes ②24 y el §"Un COMENTARIO del código no es criterio
  // normativo" de `kis-app/CLAUDE.md`.
  //
  // ★ 0º.octies — el discriminador sale de `_wzN_` con el `n`/`recovered_email` CRUDOS del payload,
  // NO de la identidad resuelta ⇒ construir esta clave no cuesta ni un viaje al KMS. Por eso el
  // reorden perezoso de arriba es posible sin tocar el alcance de la clave.
  try {
    // ★ CLI 467 — el HIJO ELEGIDO entra en la clave (un solo sitio la compone, `_sufijoCopiaDelPulso_`):
    // la entrada guarda `signing_context`, que es de UN hijo. Sin selección, byte a byte la de hoy.
    const wzAdmKey = _wzCacheKey_('adm', _sufijoCopiaDelPulso_(id, p));
    const wzAdmRaw = _wzCacheGetChunked_(CacheService.getScriptCache(), wzAdmKey);
    if (wzAdmRaw) {
      const wzEntry = JSON.parse(wzAdmRaw);
      // IDENTIDAD (multi-tutor, 2026-06-12): en grupos submitted el token NO rota ->
      // dos tutores comparten clave. La entrada guarda el `n` con el que se cocino;
      // si el caller trae otro `n` (otro guardian) -> MISS al camino vivo (que
      // re-resuelve la identidad real). Mismo patron en wz_mem.
      if (wzEntry && wzEntry.admission && wzEntry.v === _versionDeClase_(id, 'adm')) {
        const admC = wzEntry.admission;
        Logger.log('[WZCACHE] HIT adm token=' + String(p.resume_token).slice(0, 8) +
                   '… ms=' + (Date.now() - perfT0));
        _dbgEv_('cache', 'HIT adm');
        return {
          _perf:             (p && p._perf === true) ? { cache_hit: true, t_gate_ms: perfGateMs, t_total_ms: Date.now() - perfT0 } : undefined,
          ok:                true,
          state_code:        admC.state_code,
          state_label:       admC.state_label,
          // ⭐ 2026-08-27 — los hechos POR HIJO y la puerta por hito, también en el pulso.
          por_alumno:        Array.isArray(admC.por_alumno) ? admC.por_alumno : [],
          firma_desbloqueada: admC.firma_desbloqueada === true,
          signing_ready:     admC.signing_ready,
          signing_status:    admC.signing_status || null,
          signing_available: admC.signing_available,
          // ★ SEC WIZ-SIGNTOKEN: no servir el signing_token pre-step-up.
          signing_context:   _redactSigningTokenIfNotFresh_(admC.signing_context, stepUpFresh),
          editable:          admC.editable,
          guardados_sin_aterrizar:   Array.isArray(admC.guardados_sin_aterrizar) ? admC.guardados_sin_aterrizar : [],
          guardados_no_consultables: (admC.guardados_sin_aterrizar === undefined) || !!admC.guardados_no_consultables,
          step_up_fresh:     stepUpFresh,
          step_up_restante_s: stepUpRestanteS,
          step_up_cierre:     stepUpCierre,
        };
      }
      if (wzEntry && wzEntry.admission) {
        // live_version subió respecto al cacheado → NUNCA servir stale: invalida y ve al vivo.
        CacheService.getScriptCache().remove(wzAdmKey + '_meta');
        Logger.log('[WZCACHE] STALE adm (live_version) token=' + String(p.resume_token).slice(0, 8) + '… — invalidado');
      }
    }
  } catch (eWzAdm) { /* best-effort → camino vivo */ }

  // ②17 (decimotercer tramo) — las TRES lecturas de AppSheet que vivían aquí (los expedientes
  // de alumno, las personas y el catálogo de situaciones SIN FILTRO) las sirve el KMS en UNA
  // pregunta, por el lector ÚNICO `_pulsoDeLaAdmision_`. El expediente lo deriva el KMS del
  // `resume_token` (KAL-4): aquí no viaja ningún id ni ningún nombre de tabla.
  //
  // Lo que ya venía del KMS de tramos anteriores y NO se toca: la CABECERA (sexto tramo,
  // `_expedienteDelToken_`), la IDENTIDAD del tutor (noveno, `enr.tutorQueRecupera`) y
  // las FILAS DE FIRMA (`enr.datosDeFirma`, pedidas dentro de `buildAdmissionContext_`
  // y solo si el expediente está admitido).
  //
  // ⛔ FALLA CERRADO, y esto CORRIGE el oro: el lote `appsheetRequestBatch_` NUNCA lanzaba,
  // así que un fallo de AppSheet dejaba `enrollments = []` ⇒ `editable:true` para una familia
  // que ya envió, con su situación real y el puente a la firma borrados de la pantalla.
  const perfB0 = Date.now(); // PERF-KMS2
  const pulso = _pulsoDeLaAdmision_(p && p.resume_token);
  const perfBatchMs = Date.now() - perfB0;
  if (!pulso.ok) {
    const ePulso = new Error('No se pudo leer el estado de la solicitud.');
    ePulso.code = 'KMS_UNREACHABLE';
    throw ePulso;
  }
  // Las personas llegan YA filtradas a quien sigue en la solicitud (el KMS aplica
  // `sys_rowIsActiveLiveOptionalFlag_`, gemelo declarado de `wizardSoloVivas_`) y proyectadas
  // a `{person_id, person_type_id}` — los DOS únicos campos que la Vía 2 toca.
  const enrollments = pulso.expedientes;
  const persons     = pulso.personas;
  const statesHint  = pulso.situaciones;

  // IDENTITY-FROM-LINK (2026-06-11): la identidad viaja en el ENLACE — `p.n` (email_id) →
  // email del guardian, resuelto contra el expediente del token (KAL-4). Prioridad `n` >
  // recovered_email (compat).
  // ②17 (noveno tramo): la resolución la hace el KMS; la cabecera va como hint del respaldo
  // «tutor 1» para no volver a pedirla (lector ÚNICO del sexto tramo). Degrada a null igual.
  const perfG0 = Date.now(); // PERF-KMS2
  const groupRow = _expedienteDelToken_(p && p.resume_token).fila;
  const effRecoveredEmail = effectiveRecoveredEmail_(p && p.resume_token, p && p.recovered_email, p && p.n, groupRow);
  const guardianId = resolveGuardianForRecovery_(p && p.resume_token, effRecoveredEmail);
  const perfGuardianMs = Date.now() - perfG0;

  const perfA0 = Date.now();
  PERF2_.adm = {}; // recoge segmentos internos de buildAdmissionContext_
  // ②17: las filas de firma ya no viajan desde el batch de AppSheet — se piden al KMS
  // con este token, y solo si el expediente está admitido.
  // ★ CLI 403 — el selector del tramo 8-11 pide un hijo concreto con `selected_enrollment_id`. Se
  // valida la FORMA (KAL-5 capa 1); el expediente sigue saliendo del token (KAL-4) y una selección
  // que no case ninguna sesión del grupo degrada a la primera, sin alcanzar nada ajeno.
  // ★ CLI 467 — la MISMA lectura validada que compone la clave de la copia (`_hijoElegidoDelPayload_`):
  // dos validaciones del mismo campo divergen, y aquí divergir significa servir una copia de un hijo
  // bajo la clave de otro.
  const selEnr = _hijoElegidoDelPayload_(p);
  const admission = buildAdmissionContext_(id, enrollments, guardianId, persons,
    { situaciones: statesHint, resumeToken: (p && p.resume_token) || null, selectedEnrollmentId: selEnr });
  const perfAdmMs = Date.now() - perfA0;
  Logger.log('[PERF] getAdmissionState t_gate=' + perfGateMs + ' t_batch=' + perfBatchMs +
             ' t_guardian=' + perfGuardianMs + ' t_admission=' + perfAdmMs +
             ' adm=' + JSON.stringify(PERF2_.adm));
  const perfOut = (p && p._perf === true) ? { // post-gate (KAL-4); solo ms (KAL-11)
    t_gate_ms: perfGateMs, t_batch_ms: perfBatchMs, t_guardian_ms: perfGuardianMs,
    t_admission_ms: perfAdmMs, adm_segments: PERF2_.adm, t_total_ms: Date.now() - perfT0,
  } : undefined;

  // WIZARD-CACHE write-through (best-effort): el próximo pulse del MISMO estado sirve
  // de cache hasta que live_version suba (notify del KMS) o un write lo invalide.
  try {
    _wzCachePutChunked_(CacheService.getScriptCache(),
      _wzCacheKey_('adm', _sufijoCopiaDelPulso_(id, p)),   // ★ CLI 467: la MISMA clave que la lectura
      JSON.stringify({ v: _versionDeClase_(id, 'adm'), admission: {
        state_code:        admission.state_code,
        state_label:       admission.state_label,
        // ⭐ 2026-08-27 — los hechos POR HIJO y la puerta por hito, también en el pulso.
        por_alumno:        Array.isArray(admission.por_alumno) ? admission.por_alumno : [],
        firma_desbloqueada: admission.firma_desbloqueada === true,
        signing_ready:     admission.signing_ready,
        signing_status:    admission.signing_status || null,
        signing_available: admission.signing_available,
        signing_context:   admission.signing_context,
        editable:          admission.editable,
        // Viaja en la cache porque el KMS BUMPA la versión del grupo al morir un guardado
        // (`sys_jobQueue_markFailed_`) ⇒ una entrada con un aviso caducado ya no se sirve.
        guardados_sin_aterrizar:   pulso.guardados_sin_aterrizar,
        guardados_no_consultables: pulso.guardados_no_consultables,
      } }), 1800);
  } catch (eWzWt) { /* best-effort */ }

  return {
    _perf:             perfOut,
    ok:                true,
    state_code:        admission.state_code,
    state_label:       admission.state_label,
    // ⭐ 2026-08-27 — los hechos POR HIJO y la puerta por hito, también en el pulso.
    por_alumno:        Array.isArray(admission.por_alumno) ? admission.por_alumno : [],
    firma_desbloqueada: admission.firma_desbloqueada === true,
    signing_ready:     admission.signing_ready,
    signing_status:    admission.signing_status || null,
    signing_available: admission.signing_available,
    // ★ SEC WIZ-SIGNTOKEN: no servir el signing_token pre-step-up.
    signing_context:   _redactSigningTokenIfNotFresh_(admission.signing_context, stepUpFresh),
    editable:          admission.editable,   // URGENT-PASS3 BUG A: state-driven editabilidad
    guardados_sin_aterrizar:   pulso.guardados_sin_aterrizar,
    guardados_no_consultables: pulso.guardados_no_consultables,
    step_up_fresh:     stepUpFresh,
    step_up_restante_s: stepUpRestanteS,
    step_up_cierre:     stepUpCierre,
  };
}

/**
 * Partial save for any wizard step — DL-E15.
 *
 * The payload key is `enrollment_group_id`; legacy `application_id` is accepted
 * as alias. All staging-table writes (persons/addresses/emails/phones/relations)
 * now FK to enrollment_group_id, not application_id.
 *
 * Step semantics:
 *   - `application` step name is kept (legacy) but its target is the GROUP row.
 *     desired_start_date and source_locale are written to enrEnrollmentGroups;
 *     they are propagated to each enrEnrollments at submit time.
 *   - `review` step is staff-side and drives status transitions on each enrollment
 *     in the group (the group itself has no state). Uses sysStates_T + sysStateTransitionLog.
 *
 * @param {Object} p - { enrollment_group_id?|application_id?, step, payload }
 */
function saveStep_(p) {
  // KAL-4: derive authorised group_id from resume_token; never trust the
  // payload's enrollment_group_id directly. Cross-check inside the helper.
  const enrollmentGroupId = requireResumeToken_(p);
  const { step, payload } = p;
  if (!step || !payload) throw new Error('Missing required fields');

  // CLI 26 (2026-06-01) — state-gate defense in depth. A submitted group is
  // locked for the family; only KMS staff can reopen it back to NEEDS_MORE_INFO
  // (which clears submitted_at via the reopen branch of hydrateSession_).
  // The 'review' step in this handler used to be a staff-side state-transition
  // helper from a legacy flow; no current frontend caller invokes it, and the
  // canonical state-machine API lives in KMS — so gating it too is correct.
  assertGroupEditable_(enrollmentGroupId);
  // ⛔ REGLA 3 — **AQUÍ NO SE REHACE LA COPIA, Y NO ES UN OLVIDO**: el KMS ENCOLA esta
  // escritura (`{ok:true, queued:true}`) y contesta antes de escribir nada. Pedirle la copia
  // ahora traería la foto de ANTES del cambio y la archivaría sellada como nueva. Se queda
  // marcada vieja —el tutor paga el viaje— hasta que el KMS avise o el repaso la rehaga:
  // lento, pero honesto (§`_wzCopiaAlDia_`).
  // `0º.quinquagies` B — SIN motivo A PROPÓSITO: escribe LA CLASE QUE DIGA `step`, y declarar ese mapa aquí sería una segunda
  // declaración de qué escribe cada paso —la primera vive en el escritor del KMS— que un día
  // diría otra cosa. Sin motivo se tiran las cinco: exactamente lo de ayer.
  _wzCacheInvalidate_(p && p.resume_token); // WIZARD-CACHE: NUNCA servir stale tras un write del grupo

  // ── DL-E39 step-up gate (PII-primero) ──────────────────────────────────────
  // Los steps que mutan PII sensible (Persons / Relations / Health) exigen un
  // step-up fresco. El step 'application' es de campos a nivel de grupo
  // (program_id, fechas, source) — no PII de personas — y NO se gatea para no
  // romper el avance temprano del wizard. 'questions'/'documents' no escriben
  // aquí (lo hacen saveResponses_/uploadDocument_, gateados por separado).
  // KAL-4: enrollmentGroupId ya viene de requireResumeToken_ (token), no payload.
  if (p.step === 'persons' || p.step === 'relations' || p.step === 'health') {
    // ②24 — la puerta pregunta por el BUZÓN que opera: la marca de otro tutor no vale.
    assertStepUpFresh_(enrollmentGroupId, _identidadDelEnlace_(p, enrollmentGroupId), _huellaDePagina_(p), _discriminadorDeMarca_(p));
  }
  // ★ SEC-STEPUP (finding #55): NO re-extender la ventana en un save (eso era
  // P-STEPUP-SLIDING — convertía 10 min en infinitos por uso → bypass del gate en
  // recarga). El gate de arriba ya exige frescura DURA de ≤10 min desde el OTP.

  // ── Thin-client (DL-E41 / WPERF-3): la escritura la hace el KMS (encola). ─────
  // El wizard valida (KAL-4 + step-up arriba) y PROXEA al endpoint del step; el KMS
  // re-deriva el grupo del resume_token (KAL-4) y encola la persistencia. Para
  // 'persons' el KMS pre-asigna los person_id y devuelve personIdMap (el frontend
  // estampa los IDs reales). NOTA WPERF-INT: smoke de las shapes persons/relations/
  // health (frontend payload ↔ enr_persist*_) tras integrar wperf-2 + deploy.
  // 18.bis.84 — `extra` guarda la respuesta del KMS de ESTE paso, sea cual sea el paso.
  // Antes solo se recogía la de 'persons' (por el `personIdMap`) y las otras tres se
  // tiraban a la basura: con ellas se iba el `job_id` del trabajo que el KMS deja
  // APUNTADO, y sin ese identificador nadie puede preguntar después cómo acabó.
  let extra = null;
  switch (step) {
    case 'application':
      extra = kmsProxy_('enr.wizardSaveStep', {
        resume_token:       p.resume_token,
        step:               'application',
        program_id:         payload.program_id || null,
        desired_start_date: payload.desired_start_date ? normalizeDate_(payload.desired_start_date) : null,
        source_locale:      payload.source || null,
      });
      break;
    // KAL-NEW-3 (2026-06-05): `case 'review'` eliminado — las transiciones ADMISSION
    // viven en el KMS (staff). step='review' cae al default → 'Unknown step: review'.
    case 'persons':
      // CLI 8: guard email único por tutor (defensa en profundidad) ANTES de proxear.
      assertUniqueGuardianEmails_(payload);
      extra = kmsProxy_('enr.savePersons', {
        resume_token: p.resume_token,
        persons:      Array.isArray(payload) ? payload : (payload.persons || []),
        // DL-E49 §2 — defensa en profundidad: el KMS rechaza tocar la fila YA EXISTENTE
        // de OTRO tutor. Resuelto del enlace (IDENTITY-FROM-LINK), NUNCA del payload.
        writer_person_id: wizardTutorQueOpera_(p, enrollmentGroupId),
      });
      // 2026-08-23: aquí había un viaje al KMS por la declaración de tutor único que NO
      // ESCRIBÍA NADA — retirado. `p.sole_guardian_attestation` SIGUE viajando en este
      // payload y llega hasta el ENVÍO, que es donde se registra (libro de
      // consentimientos, DL-E49 §3). Ver la lápida de `persistSoleGuardianAttestation_`.
      break;
    case 'relations':
      extra = kmsProxy_('enr.saveRelations', {
        resume_token: p.resume_token,
        relations:    Array.isArray(payload) ? payload : (payload.relations || []),
        writer_person_id: wizardTutorQueOpera_(p, enrollmentGroupId),
      });
      break;
    case 'health':
      extra = kmsProxy_('enr.saveHealth', {
        resume_token: p.resume_token,
        health:       Array.isArray(payload) ? payload : (payload.health || []),
      });
      break;
    case 'questions':
      // Responses are saved individually via saveResponses_ — nothing to do here
      break;
    case 'documents':
      // Documents are saved individually via uploadDocument_
      break;
    default:
      throw new Error('Unknown step: ' + step);
  }

  // El frontend (Step2 → WizardPage) consume _debug.personIdMap para estampar los
  // person_id reales. El KMS lo devuelve en `extra.personIdMap` (sin PII — solo
  // pares _uid ↔ person_id).
  const safeDebug = (extra && extra.personIdMap) ? { personIdMap: extra.personIdMap } : null;
  // 18.bis.84 — el identificador del trabajo APUNTADO viaja de vuelta para que el
  // asistente pueda preguntar después cómo acabó. Es opaco (no lleva ni un dato de la
  // familia) y `null` cuando el paso no encola nada ('questions'/'documents', que guardan
  // por su propio camino). Nadie AUTORIZA nada con él: la puerta sigue siendo el token.
  return { saved: true, step, _debug: safeDebug, job_id: (extra && extra.job_id) || null };
}

/**
 * Submits an enrollment session — DL-E15.
 *
 * Materialises N enrEnrollments rows (one per applicant person captured in the
 * staging tables), stamps submitted_at on the group, writes per-enrollment
 * status_log + consent rows y genera el PDF de consentimiento.
 *
 * NO MANDA NINGUN CORREO (retirados el 2026-08-07, re-verificado el 2026-08-08).
 * Ni la confirmacion a la familia ni el aviso interno a admisiones salen de aqui:
 * los dos los gobierna el motor de avisos del KMS a partir de la entrada en RQ
 * (kis-rule-0014 y kis-rule-0015, ancladas a SUBMITTED_STATE_ENTERED_AT). Ver el
 * comentario largo al final de esta funcion. Este JSDoc afirmo lo contrario hasta
 * el 2026-08-08 y tres agentes distintos lo repitieron a Diego como si fuera cierto.
 *
 * The initial state on each enrollment is resolved from sysStates_T
 * with state_code = 'RQ' (Requested). Per DL-E15
 * pendientes-flagged decision, RQ is the on-submit state (IN is reserved for
 * "wizard in progress" which post-DL-E15 no longer applies per row).
 *
 * @param {Object} p - { enrollment_group_id?|application_id?, esignature, consents, language }
 */
function submitEnrollmentSession_(p) {
  // KAL-4: derive authorised group_id from resume_token; never trust the
  // payload's enrollment_group_id directly. Cross-check inside the helper.
  const enrollmentGroupId = requireResumeToken_(p);

  // CLI 81 (S9 / SUBMIT-REPLAY): block re-submit of an already-submitted (or
  // abandoned) group. Without this gate a re-POST re-stamps submitted_at y
  // regenera el PDF. (La coletilla "and re-sends the confirmation emails" era
  // cierta en CLI 81 y dejo de serlo el 2026-08-07: este handler ya no manda
  // correo alguno. Corregida el 2026-08-08.) The other three
  // mutation handlers (saveStep_, saveResponses_, uploadDocument_) already call
  // this guard since CLI 26 — submit was the one that slipped through. Throws
  // Error{code:'NOT_EDITABLE'} → doPost maps it to HTTP 200 {ok:false,error}.
  assertGroupEditable_(enrollmentGroupId);

  // ②27 — ENVIAR EXIGE LO MISMO QUE EDITAR. Este manejador llevaba token + expediente
  // editable, pero NO el código de un solo uso, que sí piden los pasos de PII
  // (`saveStep_` persons/relations/health, `saveResponses_`, `uploadDocument_`). Y el
  // envío es el acto MÁS consecuente de todo el asistente: estampa `submitted_at`, cambia
  // la situación del expediente a RQ y escribe N filas del libro de consentimientos
  // ATRIBUIDAS A UN TUTOR REAL (RGPD + declaración de exactitud). El código de un solo uso
  // es exactamente lo que acredita que ese tutor está delante. Puerta copiada literal de
  // `saveStep_`: identidad del enlace (②24) + ventana DURA de 10 min (SEC-STEPUP #55).
  // El cliente comprueba la frescura ANTES de navegar (Step7Review) para que la familia
  // pueda re-verificar donde sí hay pantalla para hacerlo; esto es el suelo del servidor.
  assertStepUpFresh_(enrollmentGroupId, _identidadDelEnlace_(p, enrollmentGroupId), _huellaDePagina_(p), _discriminadorDeMarca_(p));

  // `0º.quinquagies` B — SIN motivo A PROPÓSITO: materializa los expedientes, estampa el envío y engancha los papeles: toca casi
  // todas las clases a la vez. Tirarlas todas no es un descuido, es lo correcto.
  _wzCacheInvalidate_(p && p.resume_token); // WIZARD-CACHE: NUNCA servir stale tras un write del grupo

  // ── UN CONSENTIMIENTO QUE NADIE DIO NO SE REGISTRA (2026-08-04) ──────────────────────
  //
  // Aquí vivía esto, con el comentario «Ensure GDPR consent is captured even if frontend
  // forgot to include it»:
  //
  //     if (!consents.some(c => c.type === 'gdpr' || …)) {
  //       consents.push({ type: 'gdpr', accepted: true, consent_text_shown: … });
  //     }
  //
  // Es decir: si el consentimiento RGPD no llegaba, **el servidor lo inventaba y lo marcaba
  // como ACEPTADO**, y lo escribía en `sysConsentsLog` firmado con la identidad del primer
  // tutor. Eso no es un dato por defecto: es **registrar que una familia consintió algo que
  // nunca consintió**, en la tabla que existe precisamente para probar lo contrario. Y el
  // dispatcher de este backend es `ANYONE_ANONYMOUS`: cualquiera en internet podía provocarlo
  // llamando a `submitEnrollmentSession` sin consentimientos.
  //
  // MEDIDO antes de quitarlo, para saber si rompía algo: el cliente **siempre** manda el
  // consentimiento (`Step7Review.jsx:188-189`, incondicional) y **siempre aceptado**, porque
  // el envío está gateado antes (`:145-146`: sin marcar, `return` con error y no se envía).
  // El único otro llamante es `manual_testSubmitReplayRejected`, que espera `NOT_EDITABLE` —
  // lanza mucho antes de llegar aquí. ⇒ Para el camino de la familia esto es **byte-neutro**.
  //
  // Y donde antes había una invención silenciosa ahora hay un **error explícito**: cambiar una
  // mentira callada por una caída callada no habría sido arreglarlo. El servidor exige lo
  // mismo que exige la pantalla — ni más (no inventa) ni menos (no deja pasar un expediente
  // sin la base legal para tratarlo).
  // Se comprueba ANTES de crear nada: si faltara el consentimiento y se lanzara al final,
  // el envío quedaría a medias — expedientes creados y transición hecha, sin base legal.
  var _consentsIn = Array.isArray(p.consents) ? p.consents : [];
  var gdprDado = _consentsIn.filter(function (c) {
    return c && (c.type === 'gdpr' || c.type === 'gdpr_data_processing');
  })[0];
  if (!gdprDado) {
    var eSinGdpr = new Error('La solicitud no incluye el consentimiento de protección de datos. ' +
      'Sin él no se puede tramitar, y el servidor no lo da por dado en tu nombre: márcalo en la ' +
      'pantalla de revisión y vuelve a enviar.');
    eSinGdpr.code = 'GDPR_CONSENT_REQUIRED';
    throw eSinGdpr;
  }
  if (gdprDado.accepted !== true) {
    var eNoAcep = new Error('El consentimiento de protección de datos figura como NO aceptado. ' +
      'La solicitud no se envía: sin esa base legal no se pueden tratar los datos de la familia.');
    eNoAcep.code = 'GDPR_CONSENT_REFUSED';
    throw eNoAcep;
  }

  // ── LA ATESTACIÓN DE EXACTITUD SE EXIGE, PERO NO ES UN CONSENTIMIENTO ────────────────
  // La pantalla de revisión la exige (`Step7Review.jsx:146`) y hasta hoy el servidor NO la
  // comprobaba: solo la ESCRIBÍA, con un código inventado (ver `wizardCodigoDeConsentimiento_`).
  // Ahora el servidor exige lo mismo que la pantalla, y no la registra como consentimiento.
  var _atestacion = _consentsIn.filter(function (c) { return c && c.type === 'legal'; })[0];
  if (!_atestacion || _atestacion.accepted !== true) {
    var eSinAtest = new Error('Falta la declaración de que los datos de la solicitud son exactos. ' +
      'Márcala en la pantalla de revisión y vuelve a enviar.');
    eSinAtest.code = 'ACCURACY_ATTESTATION_REQUIRED';
    throw eSinAtest;
  }
  // Y los tipos se resuelven ANTES de crear nada: si alguno no tuviera correspondencia en el
  // catálogo, el envío no puede quedarse a medias (expedientes creados, transición hecha) por
  // un fallo que se destapa al escribir los consentimientos.
  _consentsIn.forEach(function (c) { wizardCodigoDeConsentimiento_(c && c.type); });

  const now = new Date().toISOString();

  // ── ②17 — lo que el envío necesita para validarse se lo PREGUNTA AL KMS ────────────
  // Aquí había TRES lecturas directas a AppSheet —la cabecera del expediente, las personas
  // y los teléfonos—, hechas desde este proceso, que es público y anónimo, con la
  // credencial de AppSheet de la aplicación entera. Ahora son UNA sola pregunta
  // (`enr.datosDelEnvio`), con los MISMOS filtros por expediente y el mismo criterio
  // de fila viva, y el nombre de la tabla no viaja en la petición. KAL-4 intacta: el
  // expediente lo re-deriva el KMS del `resume_token`, nunca del cuerpo.
  //
  // Y la ficha de cada persona ya NO cruza entera: el KMS proyecta el papel y el
  // identificador, y de los teléfonos solo el número. Nombres, fechas de nacimiento y
  // documentos se quedan dentro del KMS.
  //
  // FALLA CERRADO, igual que antes: `appsheetRequest_` lanzaba siempre, y `kmsProxy_`
  // propaga. Degradar aquí sería peor que el fallo — «no hay nadie» dejaría pasar un envío
  // sin alumno, y «no hay teléfonos» rechazaría a toda familia con un motivo falso.
  const datosEnvio = kmsProxy_('enr.datosDelEnvio', { resume_token: p.resume_token });

  const allPersons = (datosEnvio && datosEnvio.personas) || [];
  const guardians  = allPersons.filter(per => per.person_type_id === 'guardian');
  const applicants = allPersons.filter(per => per.person_type_id === 'applicant');

  if (!applicants.length) {
    throw new Error('No applicant person found in enrollment group');
  }

  // ── CLOSING VALIDATION (IMPL-H / W1 + W2) — VALIDATE BEFORE ANY WRITE ───────
  // W1 (order): every closing validation MUST run BEFORE the first write that
  // materialises the submission (requester Edit, enrEnrollments Add/Edit,
  // sysStateTransitionLog, submitted_at on enrEnrollmentGroups, consents). The
  // old gate sat at the end (after submitted_at was already stamped): a failed
  // gate left the group half-submitted (submitted_at set) and the retry hit
  // assertGroupEditable_'s NOT_EDITABLE → the family was stuck. Moving it here
  // makes the submit atomic for the user: validate everything, then materialise,
  // or abort clean writing nothing.
  //
  // Guardian phone gate: each guardian (the signer; Click & Sign requires it at
  // Step 11) must have ≥1 valid E.164 phone. SOSPECHA-2 fix — la puerta vieja leía una
  // lista de teléfonos que SIEMPRE venía vacía, así que lanzaba INVALID_PHONE pasara lo
  // que pasara, tuviera la familia teléfono o no. Se arregló leyendo los teléfonos reales
  // del expediente y agrupándolos por persona, y desde ②17 (2026-08-15) esos teléfonos
  // los sirve el KMS (`enr.datosDelEnvio`) con el mismo filtro por expediente.
  //
  // W2 (P259): AppSheet strips the leading '+' from enrPhones.value, so an E.164
  // value '+34609211201' is stored as '34609211201'. Normalise the STORED value
  // (re-prepend '+' when all-digits) before the strict regex; this only restores
  // the '+' AppSheet removed — it still requires a valid E.164 after normalising,
  // NOT "any digits". Fresh input keeps the strict-with-'+' check elsewhere.
  //
  // ②17: los teléfonos vienen de la MISMA pregunta al KMS de más arriba, ya acotados al
  // expediente y ya filtrados de vivos. La normalización P259 y el E.164 estricto se
  // conservan aquí VERBATIM: lo que se movió es de dónde sale el dato, no el criterio.
  const gPersonIdsForGate = guardians.map(g => g.person_id).filter(Boolean);
  if (gPersonIdsForGate.length) {
    const allGuardianPhones = (datosEnvio && datosEnvio.telefonos) || [];
    const phonesByPerson = {};
    allGuardianPhones.forEach(ph => {
      const pid = ph.person_id;
      if (!pid) return;
      (phonesByPerson[pid] = phonesByPerson[pid] || []).push(ph);
    });
    guardians.forEach(g => {
      const phones = phonesByPerson[g.person_id] || [];
      const hasValidPhone = phones.some(ph => {
        let s = String(ph.value || ph.phone_number || '').trim();
        if (s && s[0] !== '+' && /^\d+$/.test(s)) s = '+' + s;   // P259: AppSheet quita el +
        return /^\+[1-9]\d{6,14}$/.test(s);                       // E.164 estricto tras normalizar
      });
      if (!hasValidPhone) {
        const e = new Error('Each guardian needs at least one valid E.164 phone');
        e.code = 'INVALID_PHONE';
        throw e;
      }
    });
  }

  // ── P1-B (WIZARD-DIRECT-WRITE-MIGRATION): materialización enr* del submit → KMS ──
  // requester (primer guardian) + 1 enrEnrollments por aplicante (Add, o Edit→RQ en
  // re-submit de reopen) + dual-write P71 + submitted_at en el grupo — TODO lo persiste
  // el KMS (enr.persistSubmitEnrollments → writer único enr_persistSubmit_,
  // paridad verbatim con el código histórico de este handler, incluida la resolución
  // del estado RQ fetch-all-then-filter y su fail-fast de configuración). KAL-4: el
  // grupo se re-deriva del resume_token server-side; aplicantes/guardians salen de
  // enrPersons del grupo en el KMS — nada de ids del payload. Síncrono: un fallo
  // propaga (sin éxito falso), coherente con la semántica histórica.
  // Devuelve enrollment_ids con los que este handler construye los consentimientos que
  // persiste enr.persistSubmitSideEffects (P1-A). El wizard YA NO fija ni registra el
  // estado (D33 / DL-S115): la ficha nace en su estado de partida y la marca
  // APPLICATION_FORM_COMPLETED —completada KMS-side por enr.persistSubmitEnrollments—
  // dispara la transición por el motor, que deja el rastro en sysStateTransitionLog.

  // QUIÉN OPERA se resuelve ANTES de escribir nada, y en sus DOS lecturas del mismo
  // resolvedor — que dan lo mismo salvo en un caso, y ese caso es justo el que ②24.bis vino
  // a arreglar:
  //   · `tutorQueOpera` (CON respaldo) acredita la parte del tutor (DL-E49 §1). Si la sesión
  //     entra sin discriminador, sigue diciendo «el tutor 1», exactamente como hasta hoy —
  //     y el KMS lo re-valida contra los tutores declarados del grupo.
  //   · `tutorAtribuible` (SIN respaldo) es el único que puede alimentar la ATRIBUCIÓN del
  //     consentimiento: ahí «el tutor 1» por defecto no es un dato, es una suposición
  //     escrita en un registro legal. Cuando no consta devuelve null, y entonces las reglas
  //     2 y 3 de `wizardFirmanteDelConsentimiento_` —que con el respaldo NO SE ALCANZABAN
  //     NUNCA— deciden: un solo tutor vivo ⇒ firma ese; varios ⇒ no se registra.
  // Que diverjan es DELIBERADO. No cuesta lecturas: los dos comparten la memoria de la
  // identidad declarada (`_identidadDelEnlace_`), y solo el primero paga el respaldo.
  const tutorQueOpera   = wizardTutorQueOpera_(p, enrollmentGroupId);
  const tutorAtribuible = wizardTutorAtribuible_(p, enrollmentGroupId);

  const desiredStartDate = p.desired_start_date || null;
  const persistRes = kmsProxy_('enr.persistSubmitEnrollments', {
    resume_token:       p.resume_token,
    desired_start_date: desiredStartDate,
    // DL-E49 §1 — el envío es POR TUTOR: quien envía se resuelve server-side desde su
    // propio enlace, y el KMS lo re-valida contra los tutores declarados del grupo.
    submitted_by_person_id: tutorQueOpera,
  });
  const enrollmentIds = (persistRes && persistRes.enrollment_ids) || [];
  // ★ `0º.tricies.vicies.quinquies` — el KMS acaba de estampar `submitted_at`, así que la
  // ficha guardada (que dice «sin enviar») ya no es verdad. Sin olvidarla,
  // `assertGroupEditable_` seguiría dejando escribir sobre una solicitud YA ENVIADA hasta
  // 30 min (§`COPIA_PUERTA_TTL_S_`).
  _olvidarCabeceraMemo_(p.resume_token, enrollmentGroupId);
  Logger.log('submitEnrollmentSession_: KMS persisted enrollments=' + enrollmentIds.length);

  // D33 / DL-S115 — el wizard YA NO fabrica la fila de transición de estado. La transición
  // IN→RQ la ejecuta el motor del KMS al completarse la marca APPLICATION_FORM_COMPLETED, y
  // es él quien deja el rastro en sysStateTransitionLog. El KMS ya descartaba estas filas
  // (enr_wizardPersistSubmitSideEffects → state_transitions_ignored); aquí se retiran de raíz.

  // ②17: el idioma del expediente lo devuelve la misma pregunta al KMS. Antes salía de la
  // cabecera que este manejador releía por su cuenta —la TERCERA lectura de la misma fila
  // en un solo envío, después de `requireResumeToken_` y `assertGroupEditable_`—; hoy la
  // sirve la puerta del KMS, que ya la tenía leída. Mismo respaldo a 'es' que siempre.
  const lang = p.language || (datosEnvio && datosEnvio.idioma) || 'es';

  // ── Log GDPR + legal consents (per enrollment) ─────────────────────────────
  // sysConsentsLog (DL-S44): polymorphic on entity_type_code + entity_id.
  // The GDPR consent that the family accepted on the consent page (deferred at
  // init time) is also recorded here, once per enrollment, alongside any
  // additional consents from the review step.
  //
  // ② 29 (2026-08-10) — QUIÉN FIRMA. Aquí ponía `guardians[0].person_id`: el firmante del
  // registro legal era **el primero que devolviera AppSheet**. Con el envío por partes
  // (DL-E49 §5) eso le atribuye a un tutor lo que consintió el otro. Ahora lo decide
  // `wizardFirmanteDelConsentimiento_` a partir del tutor que opera (resuelto arriba desde
  // su propio enlace). Si no se puede atribuir a nadie, NO se escribe el consentimiento —
  // ni con un firmante inventado ni con `signer_id` vacío.
  // ②24.bis — y se le pasa `tutorAtribuible`, NO `tutorQueOpera`: con el respaldo, «no
  // consta» llegaba aquí disfrazado de «el tutor 1» y las reglas 2 y 3 eran inalcanzables.
  const signerPersonId = wizardFirmanteDelConsentimiento_(tutorAtribuible, guardians);
  let consentRows = [];
  const consents = Array.isArray(p.consents) ? p.consents.slice() : [];
  // El mapa de tipos y su resolvedor viven en el ámbito del módulo
  // (`wizardCodigoDeConsentimiento_`): un solo sitio, y comprobable desde fuera.

  // ②29 — SIN FIRMANTE NO SE REGISTRA, Y SE DICE. Se llega aquí con el envío YA
  // materializado (`enr.persistSubmitEnrollments`, arriba: expedientes creados y
  // `submitted_at` estampado) ⇒ lanzar dejaría el expediente A MEDIAS y a la familia
  // atascada en `NOT_EDITABLE` al reintentar — el mismo fallo que la regla W1 de esta
  // función documenta y que por eso mueve TODAS las validaciones antes de la primera
  // escritura. Y retener el envío por esto también sería peor: es la doctrina que el KMS
  // ya tomó para el caso gemelo («sin saber QUIÉN envía no se puede acreditar a nadie… se
  // comporta como antes y se DICE, con el motivo, en vez de dejar un atasco sin
  // diagnóstico», `enr_persistSubmit_`). Así que no se atribuye, no se calla: queda en el
  // registro (redactado, KAL-11) y VUELVE al llamante en la respuesta.
  if (!signerPersonId) {
    Logger.log(redact_('[submitEnrollmentSession_] ②29: no se puede atribuir el consentimiento ' +
      'a ningún tutor (no consta quién opera —¿llegó el `n` del enlace?— y hay ' +
      guardians.length + ' tutores vivos, así que tampoco hay uno solo posible). ' +
      'NO se registra en el libro de consentimientos en nombre de nadie. grupo=' +
      String(enrollmentGroupId)));
  }

  (signerPersonId ? enrollmentIds : []).forEach(eid => {
    consents.forEach(c => {
      // `null` ⇒ NO es un consentimiento (la atestación de exactitud del paso 7). Se exigió
      // arriba; no se registra en el libro de consentimientos con un código que no existe.
      var codigo = wizardCodigoDeConsentimiento_(c && c.type);
      if (!codigo) return;
      consentRows.push({
        consent_id:             generateUuid_(),
        school_id:              SCHOOL_ID,
        entity_type_code:       'ENR_ADMISSION_SCHOOL',
        entity_id:              eid,
        signer_table:           'enrPersons',
        signer_id:              signerPersonId,
        consent_type:           codigo,
        consent_use:            null,
        consented:              c.accepted,
        // B7/②52 (2026-09-07): `c.consent_text_shown` es lo que el CLIENTE dice haberle
        // enseñado a quien consintió; sin cota, un valor arbitrariamente largo se escribe tal
        // cual en el libro APPEND-ONLY de consentimientos. El respaldo del servidor
        // (`CONSENT_TEXTS`) sigue intacto; solo se acota lo que llega del cliente.
        consent_text_shown:     (c.consent_text_shown ? String(c.consent_text_shown).slice(0, 4000) : null)
                                   || (CONSENT_TEXTS[c.type] && CONSENT_TEXTS[c.type][lang]) || null,
        consent_text_version:   'v1',
        language:               lang,
        signed_method:          'WIZARD_CLICK_AND_SIGN',
        evidence_document_id:   null,
        signing_session_id:     null,
        consent_timestamp:      now,
        ip_address:             null,
        user_agent:             null,
        evidence_metadata_json: null,
        tsa_seal_id:            null,
        tsa_seal_timestamp:     null,
        created_at:             now,
        created_by:             'SYSTEM:WIZARD',
      });
    });
  });
  // P1-A: `consentRows` (registro LEGAL de consentimientos) se PORTA al KMS al final
  // del submit — el wizard anónimo ya no escribe sysConsentsLog directo.

  // NOTE (IMPL-H): the guardian E.164 phone gate moved UP — it now runs as part
  // of the CLOSING VALIDATION block BEFORE any write (W1), reading real phones
  // from enrPhones (W2 / SOSPECHA-2 fix). It is intentionally gone from here so
  // no write precedes the validation. See the block right after the applicant
  // check above.

  // ②17 (2026-08-15) — AQUÍ VIVÍAN TRES LECTURAS A APPSHEET QUE NADIE LEÍA. Se retiran.
  //
  // Eran las de `enrEmails` por `email_id`, `enrPhones` por `phone_id` y `qbResponses`
  // (profesión, empleador y adaptación). Las dos primeras estaban guardadas tras
  // `if (gEmailIds.length)` / `if (gPhoneIds.length)`, y sus dos orígenes —`gEmailJoins`
  // y `gPhoneJoins`— eran literales `[]` desde que `enrPersonEmails`/`enrPersonPhones`
  // se borraron (2026-05-17): **no se ejecutaban nunca**. La tercera SÍ se ejecutaba en
  // CADA envío, y su resultado (`qbResponseMap`) tampoco tenía un solo lector — su único
  // consumidor histórico era `buildApplicationSubmittedBody_`, que se quedó sin llamantes
  // al retirarse el PDF (P262) y los dos correos del envío (2026-08-07).
  //
  // ⚠️ Y no era solo trabajo tirado: esa lectura ocurría DESPUÉS de que el KMS ya hubiera
  // materializado los expedientes y estampado `submitted_at` (`enr.persistSubmitEnrollments`,
  // más arriba), y NO estaba dentro de ningún `try`. Si AppSheet fallaba —y
  // `appsheetRequest_` lanza siempre, sin degradar—, la familia se quedaba con la
  // solicitud MEDIO ENVIADA y su reintento chocaba contra `NOT_EDITABLE`: exactamente el
  // atasco que describe el bloque W1 de más arriba, provocado por un dato que nadie mira.
  //
  // Con esto el envío deja de hacer una ida y vuelta a AppSheet y pierde un modo de fallo
  // que dejaba familias encalladas. La isla entera —las cuatro constantes `QB_*`,
  // `buildApplicationSubmittedBody_` y `_kmsRenderApplicantsTable_`— se retira también:
  // medido contra `origin/main`, ninguna de las dos funciones tenía llamantes.

  // P262 (2026-06-25) — ELIMINADA la generación del "Signed Consent Record" PDF en el submit.
  // Por el principio de Diego (el wizard NO fabrica documentos; el motor del KMS genera) y tras
  // una auditoría read-only cross-repo: este PDF era REDUNDANTE — los consentimientos GDPR ya se
  // persisten CANÓNICAMENTE en `sysConsentsLog` (handler KMS `enr_submitGdprConsents`, Step 9: 24
  // campos por consentimiento incl. texto mostrado, versión, persona, timestamp, IP/UA y SELLO
  // TSA criptográfico). El PDF era WRITE-ONLY: NINGÚN lector en NINGUNO de los dos repos lo
  // consume (cero hits de `SIGNED_CONSENT`/`WIZARD_SUBMIT` como evidencia requerida; no se adjunta
  // a emails ni al paquete de firma). Las filas `recFiles` históricas con origin='WIZARD_SUBMIT'
  // quedan intactas (no se borra dato) — solo se deja de escribir y se elimina `generateConsentPdf_`.
  // Cross-ref: kis-app operational-pending §P262 + KMS `enr/signing-status.gs` (sysConsentsLog canónico).

  // ②17 (2026-08-16) — AQUÍ VIVÍAN LAS DOS ÚLTIMAS LECTURAS DIRECTAS A APPSHEET DEL ENVÍO.
  //
  // Eran las que enganchaban los documentos del paso 6 a los expedientes que acaban de nacer:
  // `recFiles` (los ficheros con `origin_reference = <el grupo>`) y `recScopes` (el guarda que
  // evita duplicar al reintentar). Las hacía ESTE proceso, que es público y anónimo, con la
  // credencial de AppSheet de la aplicación entera — y la segunda corría UNA VEZ POR FICHERO.
  //
  // Ahora las etiquetas las compone el KMS, en `enr.persistSubmitSideEffects` (helper
  // `enr_ambitosDelEnvio_`), que ya tiene lo que hace falta: el grupo derivado del
  // `resume_token` por su propia puerta (KAL-4) y los expedientes que él mismo acaba de
  // materializar. El asistente ya NO manda `rec_scopes`: si las mandara, habría DOS
  // composiciones del mismo dato y divergirían.
  //
  // ⚠️ LA PREMISA QUE BLOQUEÓ ESTE TRAMO CUATRO VUELTAS ERA FALSA, y conviene dejarlo escrito:
  // se decía que este trozo no se podía mover porque «lleva dentro el literal
  // `enr_admission_school` y DL-E48 prohíbe escribir a mano el tipo de expediente».
  // `enr_admission_school` en MINÚSCULAS **no es un tipo de expediente**: era un
  // `scope_type_code` de `recScopes` —y desde D78 uno RETIRADO—. El tipo de expediente es
  // `ENR_ADMISSION_SCHOOL`, en mayúsculas y contra `sysEntityTypes`, y aquí no aparecía.
  //
  // Y el guarda del reintento estaba MIRANDO UN VALOR QUE EL KMS YA NO ESCRIBE: filtraba por
  // ese ámbito retirado mientras el KMS escribe el TEMA del documento (D78/DL-R16), así que no
  // casaba nunca ⇒ un reenvío duplicaba las etiquetas de todos los documentos. El KMS pregunta
  // ahora lo que el guarda siempre quiso preguntar: ¿ya está este documento enganchado a un
  // expediente de este grupo?

  // ── P1-A: escrituras cross-cutting del submit → KMS (único escritor) ──────────
  // sysConsentsLog + recScopes se persisten en el KMS, que re-deriva el grupo del
  // resume_token (KAL-4) y fuerza school_id server-side. El wizard anónimo ya NO tiene
  // write directo a sys*/rec*. Síncrono (mirror del proxy de documentos): un fallo se
  // propaga (sin éxito falso) — coherente con la semántica síncrona del código original.
  kmsProxy_('enr.persistSubmitSideEffects', {
    resume_token:      p.resume_token,
    consents:          consentRows,
  });

  // ── Los dos correos del envio los pide el KMS, NO el wizard (tramo D, Paso 2) ──
  // Retirados el 2026-08-07. El wizard reporta un HECHO ("la familia envio el
  // formulario") y quien decide que se manda es la configuracion del centro:
  //   · a la familia   -> kis-rule-0014 "Solicitud recibida - confirmacion a la familia"
  //   · a admisiones   -> kis-rule-0015 "Solicitud recibida - aviso interno staff"
  // Las dos cuelgan de la entrada en RQ (SUBMITTED_STATE_ENTERED_AT, occurrence FIRST).
  //
  // POR QUE AHORA, medido el 2026-08-07: Diego encendio kis-rule-0014, y hay 13 pasos a
  // RQ registrados => la regla YA tiene de donde arrancar. Con estas dos llamadas vivas,
  // la siguiente solicitud enviada mandaria el MISMO correo DOS VECES a la misma familia.
  // (Un agente sostuvo que no podia dispararse "porque el envio no registra paso alguno";
  // la medicion lo desmiente: los pasos se registran, y los fabrica este mismo fichero.)
  //
  // PROHIBIDO devolver estas llamadas: duplicarian el correo. Si algun dia la familia deja
  // de recibirlo, lo que falla es la regla del centro, y se arregla en su pantalla.

  // -- DL-E49 §5 · ACUSE AL QUE ENVIA ANTES QUE LOS DEMAS -------------------------------
  // Espejo exacto de DL-E43 §2: su envio esta REGISTRADO, y se le dice que aun falta que
  // los demas tutores completen su parte. Sin esto envia, no pasa nada visible, y no
  // entiende por que. Estos conteos los calcula el KMS (unico sitio que sabe que partes
  // constan); aqui solo se reenvian a la pantalla de confirmacion.
  //
  // El CORREO de ese acuse NO se encadena aqui: cuelga del paso «la parte de un tutor esta
  // enviada» y lo declara el centro en su pantalla de avisos (DL-E44 §4), igual que los dos
  // correos del envio que se retiraron de este mismo fichero el 2026-08-07.
  var respuestaDelEnvio = {
    submitted:           true,
    enrollment_group_id: enrollmentGroupId,
    enrollment_ids:      enrollmentIds,
    // legacy alias \u2014 frontend builds reading application_id keep working
    application_id:      enrollmentGroupId,
    // Parcial = tu parte quedo registrada, pero la solicitud todavia NO pasa a revision.
    parcial:              !!(persistRes && persistRes.partial),
    tutores_total:        (persistRes && persistRes.tutores_total) || 0,
    tutores_que_enviaron: (persistRes && persistRes.tutores_que_enviaron) || 0,
    falta_por_enviar:     (persistRes && persistRes.falta_por_enviar) || 0,
    // ②29 — el libro de consentimientos es el REGISTRO LEGAL: si no se pudo atribuir a
    // quien consintió, no se escribe a nombre de nadie, y el hecho SALE de aquí en vez de
    // quedarse solo en el registro del servidor. Campos añadidos (nadie los leía antes):
    // el que no los conoce sigue funcionando igual.
    consentimientos_registrados: consentRows.length,
    consentimiento_sin_firmante: !signerPersonId,
  };

  // ⭐ REGLA 3 — LA COPIA AL DÍA, Y AQUÍ ES DONDE MÁS SE NOTA.
  //
  // El envío escribe SIN ENCOLAR (`enr.persistSubmitEnrollments` + `enr.persistSubmitSideEffects`,
  // los dos síncronos): cuando llegamos aquí, los expedientes están materializados, el envío
  // sellado y los consentimientos escritos. La copia se puede rehacer de verdad.
  //
  // Y el tutor NO está esperando esta respuesta: el paso 7 es «dispara y navega»
  // (`Step7Review`), así que el viaje que esto cuesta **no lo paga nadie** — mientras que lo
  // que ahorra sí lo pagaba: lo siguiente que hace el asistente es hidratar para pintar los
  // pasos 8-11.
  //
  // ⛔ Va DESPUÉS de componer la respuesta y ANTES de devolverla, y es best-effort: el envío ya
  // está hecho y nada de esto puede tocarlo. Se le pasa `respuestaDelEnvio` porque la guarda de
  // `_wzCopiaAlDia_` lee la confirmación de lo que contestó el KMS, no de una lista de nombres.
  _wzCopiaAlDia_(p, respuestaDelEnvio);
  return respuestaDelEnvio;
}

/**
 * Generates and emails a 6-digit verification code.
 *
 * Cache key uses the enrollment_group_id (accepts legacy application_id alias).
 *
 * @param {Object} p - { enrollment_group_id?|application_id?, primary_email }
 */
// ★ 2026-09-05 (D123) — ESTE PROYECTO NO ENVÍA NINGÚN CORREO. Ni el texto ni el envío son
// suyos: le PIDE al KMS que lo mande (`_kmsPideQueEnvie_`). Decisión de Diego: *«El wizard
// no hace envíos. El wizard solo y exclusivamente se comunica como un control remoto del KMS
// y es el KMS el que hace los envíos de email.»* El motivo por el que entre el 2026-08-19 y
// hoy sí enviaba —`MailApp` no admite remitente, así que el correo del KMS salía desde la
// cuenta que lo publicó— ya no existe: el KMS manda por la API de Gmail en nombre de la
// CUENTA LICENCIADA del centro, desde el buzón que el centro declara. Aquí no queda ni una
// plantilla, ni una línea de HTML de correo, ni el permiso `gmail.send`.

function sendVerificationCode_(p) {
  let enrollmentGroupId;
  let primary_email;
  // ②24 — huella del buzón al que va el código. Namespacea el código, su contador de
  // intentos y su cupo, y es lo que `verifyEmail_` estampa en la marca de step-up.
  let personaEmail = null;

  if (p && p.stepup === true) {
    // ── DL-E39 step-up: re-verifica acceso-al-inbox antes de revelar/mutar PII.
    // KAL-4: el grupo SIEMPRE se deriva del bearer token (resume_token o
    // signing_token), NUNCA del payload. El email destino se resuelve
    // server-side leyendo el grupo — NUNCA del payload, para que un atacante
    // no pueda redirigir el código a su propio buzón.
    const ctx = _resolveStepUpGroup_(p);
    enrollmentGroupId = ctx.enrollment_group_id;
    if (!enrollmentGroupId) {
      const errBad = new Error('Unauthorized: token resolved to no group');
      errBad.code = 'UNAUTHORIZED';
      throw errBad;
    }
    // ②24 (2026-08-10) — EL CÓDIGO VA AL BUZÓN DEL TUTOR QUE ESTÁ OPERANDO.
    //
    // Hasta hoy salía SIEMPRE a `primary_email`, que no es «el correo del expediente»:
    // es el correo personal del TUTOR 1 (artefacto Stage-1, ver §"Modelo canónico de
    // email de recuperación" del CLAUDE.md de este repositorio). Con el envío por tutor
    // de DL-E49 §1, el tutor 2 que agotaba los 10 minutos de gracia de su enlace pedía
    // el código y el código se iba al buzón del otro: no podía volver a entrar en su
    // propia solicitud.
    //
    // El buzón lo resuelve el MISMO sitio que todo lo demás (`_identidadDelEnlace_` →
    // `effectiveRecoveredEmail_`, identidad DEL ENLACE con la validación KAL-4 de que la
    // fila es de este expediente). Nunca del cuerpo de la petición: un atacante no puede
    // redirigirse el código a su propio buzón.
    //
    // Sin discriminador (`n` ni `recovered_email`) ese resolvedor cae, por su propio
    // diseño, al `primary_email` del expediente ⇒ una sesión que no se identifica se
    // comporta EXACTAMENTE como hasta hoy. La lectura de la fila de grupo de abajo se
    // conserva como último respaldo (y para el error claro si el expediente no tiene
    // ningún correo con el que hacer nada).
    //
    // Sin `else` a propósito: `scripts/verja-publica.mjs` parte este manejador en sus dos
    // ramas por el PRIMER `} else {`, así que un if/else anidado aquí le movería el corte
    // y le haría ver la lectura de abajo como si fuera de la rama de alta. Es el límite
    // declarado de ese control (detector por líneas, no analizador sintáctico) y la
    // respuesta correcta es no darle una forma ambigua, no aflojarlo.
    personaEmail = _identidadDelEnlace_(p, enrollmentGroupId);
    primary_email = personaEmail;
    // ⛔ (A2) Dijo quién es y no se ha podido comprobar: no se manda el código a otro buzón.
    if (!personaEmail && p && p.resume_token && (p.n || p.recovered_email)) {
      const errId = new Error('No se pudo comprobar el enlace ahora mismo; inténtalo de nuevo en un momento');
      errId.code = 'KMS_UNREACHABLE';
      throw errId;
    }
    // ②17 (2026-08-23) — el respaldo del respaldo pasa por el lector ÚNICO cuando puede.
    //
    // CON `resume_token` —el camino que recorren las dos pantallas vivas
    // (`StepUpGate`/`StepUpReverify`, que mandan lo que arma `signingIdentity_`, el cual
    // PREFIERE el `resume_token`)— la fila la da `_expedienteDelToken_` y **cuesta CERO
    // viajes**: `_resolveStepUpGroup_` ya pasó por `requireResumeToken_`, que la dejó en la
    // memoria de EJECUCIÓN bajo la clave estricta.
    //
    // ⛔ SIN `else`, Y NO ES ESTILO: `scripts/verja-publica.mjs` parte este manejador en sus
    // dos ramas por el PRIMER `} else {` (límite declarado en su cabecera — es un detector
    // por líneas, no un analizador sintáctico). Un if/else anidado aquí le mueve el corte y
    // le hace ver la lectura de abajo como si fuera de la rama de alta: se comprobó, y el
    // control salió ROJO. La respuesta correcta es no darle una forma ambigua, no aflojarlo.
    if (!primary_email && p && p.resume_token) {
      const consultaSU = _expedienteDelToken_(p.resume_token);
      primary_email = (consultaSU.ok && consultaSU.fila && consultaSU.fila.primary_email) || null;
    }
    if (!primary_email && p && p.signing_token) {
      // ②17 (2026-09-12) — el ÚLTIMO respaldo directo a AppSheet del asistente se RETIRA.
      // Leía `enrEnrollmentGroups` con la credencial de la aplicación entera desde un
      // proceso público y anónimo, y desde que el KMS lee PostgreSQL esa lectura iba a la
      // base VIEJA — ya no era solo una brecha de credencial, era INCORRECTO.
      //
      // El camino LEGADO de `signing_token`-solo (sin `resume_token`, el único que llegaba
      // hasta aquí) pregunta ahora al KMS por el MISMO `signing_token` que
      // `_resolveStepUpGroup_` ya usó para resolver `enrollmentGroupId` arriba — tercer
      // modo de `enr.expedienteDelToken`, que reutiliza el recorrido YA AUDITADO de
      // `enr.resolveSigningToken` (PROHIBIDO escribir un segundo lector).
      const consultaFirma = _expedienteDelTokenPorFirma_(p.signing_token);
      primary_email = (consultaFirma.ok && consultaFirma.fila && consultaFirma.fila.primary_email) || null;
    }
    // ⛔ SIN `signing_token` que preguntar (p.ej. un fallo de transporte del KMS con
    // `resume_token` ya intentado arriba, línea :6625), NO se degrada a AppSheet — esa
    // lectura apuntaría a la base VIEJA. El expediente se rechaza abajo con el mismo
    // mensaje de siempre: es más honesto que servir un dato que puede ser falso.
    if (!primary_email) {
      const errNoEmail = new Error('No primary_email on file for this group');
      errNoEmail.code = 'BAD_REQUEST';
      throw errNoEmail;
    }
  } else {
    // ── Flujo NO-stepup (signup inicial). El grupo y el email vienen del PAYLOAD
    // (la familia aún no tiene token de sesión).
    //
    // ②12 (2026-08-09) — VERJA PÚBLICA fail-closed. Esta rama es alcanzable desde
    // internet sin identificarse (`case 'sendVerificationCode'` del despachador,
    // manifest ANYONE_ANONYMOUS) y toma el correo de destino del propio cuerpo de
    // la petición ⇒ sin verja, cualquiera manda un código de un solo uso al buzón
    // que quiera: bombardeo de correo y coste de reputación del remitente. Aquí NO
    // hay oráculo de existencia que proteger (el llamante ya conoce un
    // identificador de grupo) y este manejador SÍ propaga el error al cliente, así
    // que se usa la forma que LANZA. La decisión sigue viviendo en UN solo sitio
    // (`_verjaPublicaVeredicto_`); esto es su envoltorio, no una verja nueva.
    //
    // Va ANTES del cupo por-correo (`_checkMagicLinkRateLimit_`, más abajo) por el
    // mismo motivo que en `sendMagicLink_`: un sondeo que no pasa la verja tampoco
    // debe poder agotarle a una familia real su cupo de enlaces.
    //
    // La rama step-up NO la lleva y no debe llevarla: su cliente no manda token de
    // reCAPTCHA, deriva grupo y correo del bearer (KAL-4) y ponerle verja rompería
    // la comprobación de identidad de las familias.
    _asegurarVerjaPublica_(p && p.recaptcha_token);

    enrollmentGroupId = p.enrollment_group_id || p.application_id;
    primary_email     = p.primary_email;
    if (!enrollmentGroupId || !primary_email) throw new Error('Missing enrollment_group_id or primary_email');
    // B6/②52 (2026-09-07): sin esto, `enrollmentGroupId` entraba sin validar la forma en la
    // clave de caché del código de un solo uso (`codeKey`, más abajo) — una colisión de clave
    // dejaría a una familia con "demasiados intentos" durante 10 min, renovable. Solo esta
    // rama (alta): la de step-up ya deriva el grupo del bearer (KAL-4), nunca del payload.
    assertValidUuid_(enrollmentGroupId, 'enrollment_group_id');
  }

  // Rate-limit antes de generar/enviar (throw RATE_LIMITED).
  // KAL-NEW-13 (2026-06-06): el step-up usa su PROPIO bucket (`stepup_count_<group>`,
  // cap 8/h) — NO el de magic-link. Compartirlo agotaba el cupo (5/h) tras un par de
  // recuperaciones + revelados y el OTP dejaba de llegar ("el código no llega"). El
  // signup inicial mantiene el bucket de magic-link por-email (anti-abuso de enlaces).
  if (p && p.stepup === true) {
    // ②24 — el cupo es POR BUZÓN, no por expediente: con dos tutores operando a la vez,
    // un cupo compartido hacía que el primero en gastar 8 dejara al otro sin códigos.
    _checkStepUpCodeRateLimit_(enrollmentGroupId, personaEmail);
  } else {
    _checkMagicLinkRateLimit_(primary_email.toLowerCase().trim());
  }

  // KAL-NEW-2.a (audit 2026-05-30): código de 6 dígitos CSPRNG-grade. Math.random() es un
  // PRNG no-criptográfico cuyo estado se puede inferir; Utilities.getUuid() es crypto-grade
  // (mismo criterio que KAL-1 generateUuid_). Tomamos 8 hex chars → módulo al rango 6-díg
  // manteniendo la forma UX (XXXXXX).
  const uuidHex = Utilities.getUuid().replace(/-/g, '').slice(0, 8);
  const code = (100000 + (parseInt(uuidHex, 16) % 900000)).toString();
  const cache = CacheService.getScriptCache();
  // ★ SEC WIZ-STEPUP-CACHE (audit 2026-07-22): NAMESPACING de la clave OTP. El
  // camino step-up y el camino signup NO comparten la clave de cache. El camino
  // signup (NO-stepup, sin token/reCAPTCHA) toma group+email del PAYLOAD, así que
  // un atacante con un resume_token filtrado podía POST signup con SU propio email
  // → el servidor cacheaba el código bajo `verify_<G>` y se lo enviaba al atacante,
  // que luego lo canjeaba en el canje step-up (que leía esa MISMA clave) → step-up
  // fresco → PII completa del menor (colapso de DL-E39). Con el namespacing, el
  // canje step-up SOLO confía en `stepup_verify_<G>`, sembrado EXCLUSIVAMENTE por el
  // camino step-up (que deriva el grupo del token, KAL-4, y envía al primary_email
  // REAL del grupo — nunca a un email del payload). El signup no puede sembrar esa
  // clave. El camino signup conserva `verify_<G>` intacto (byte-neutro).
  //
  // ②24 (2026-08-10): la clave del step-up lleva además la HUELLA DEL BUZÓN al que se
  // manda el código. Dos motivos, los dos medidos contra el envío por tutor de DL-E49:
  // (1) con los dos tutores operando a la vez, la clave compartida hacía que el segundo
  // código PISARA al primero y el primer tutor tecleara un código ya inválido; (2) un
  // código emitido para un buzón no puede canjearse en nombre de otro (`verifyEmail_`
  // deriva la misma huella del mismo sitio).
  const codeKey = (p && p.stepup === true)
    ? _stepUpCodeKey_(enrollmentGroupId, personaEmail)
    : 'verify_' + enrollmentGroupId;
  cache.put(codeKey, code, 600); // 10 min TTL

  const lang = p.preferred_language || 'es';
  // WIZARD-TERMINAL P4 (P253): el render+env\u00edo del email OTP lo gobierna el KMS v\u00eda el
  // endpoint S\u00cdNCRONO sys-public.sendAuthCode (el c\u00f3digo NO se persiste en sysNotificationLog).
  // La generaci\u00f3n/cache/rate-limit del c\u00f3digo siguen AQU\u00cd (l\u00f3gica de auth) \u2014 solo el email
  // sale por el KMS. Sin fallback local: si el KMS falla, el throw propaga \u2192 {ok:false}.
  sendViaKmsAuthCode_(primary_email, { OTP_CODE: code, LANG: lang });

  return { sent: true };
}

/**
 * Verifies a 6-digit code.
 *
 * Per DL-E15 the legacy `email_confirmed` / `email_confirmed_at` columns are
 * eliminated (modeled as an EMAIL_VERIFICATION milestone, out of wizard scope).
 * Stage-1: we only validate the code from cache and return success. No DB
 * write is performed. The cache key uses enrollment_group_id (legacy
 * application_id accepted).
 *
 * @param {Object} p - { enrollment_group_id?|application_id?, code }
 */
function verifyEmail_(p) {
  // DL-E39 step-up: si p.stepup, el group se deriva del bearer token server-side
  // (KAL-4), ignorando el group del payload. El cache de código/lockout ya quedó
  // emitido bajo ese mismo group por sendVerificationCode_ (rama stepup).
  let enrollmentGroupId;
  if (p && p.stepup === true) {
    enrollmentGroupId = _resolveStepUpGroup_(p).enrollment_group_id;
    if (!enrollmentGroupId) {
      const errBad = new Error('Unauthorized: token resolved to no group');
      errBad.code = 'UNAUTHORIZED';
      throw errBad;
    }
  } else {
    enrollmentGroupId = p.enrollment_group_id || p.application_id;
  }
  const code = p.code;
  if (!enrollmentGroupId || !code) throw new Error('Missing enrollment_group_id or code');

  const cache    = CacheService.getScriptCache();

  // ★ SEC WIZ-STEPUP-CACHE (audit 2026-07-22): el canje step-up lee/limpia bajo la
  // clave NAMESPACED `stepup_verify_<G>` (+ su propio bucket de lockout), NUNCA la
  // clave `verify_<G>` del signup. Así el código canjeado en step-up SOLO puede
  // haber sido emitido por el camino step-up (que envía al primary_email real del
  // grupo derivado del token). El camino signup conserva `verify_<G>` /
  // `verify_attempts_<G>` intactos (byte-neutro). Ver sendVerificationCode_.
  //
  // ②24 (2026-08-10): en el step-up la clave lleva la HUELLA DEL BUZÓN, derivada del
  // MISMO sitio que la usó al emitir (`_identidadDelEnlace_` → `_stepUpCodeKey_`). Así un
  // código que se mandó al buzón de un tutor no se puede canjear en nombre de otro, y dos
  // tutores operando a la vez no se pisan el código.
  const isStepUp = (p && p.stepup === true);
  const personaEmail = isStepUp ? _identidadDelEnlace_(p, enrollmentGroupId) : null;
  const codeKey = isStepUp
    ? _stepUpCodeKey_(enrollmentGroupId, personaEmail)
    : 'verify_' + enrollmentGroupId;

  // KAL-NEW-2.b: lockout de intentos (anti fuerza-bruta 10^6). 5 intentos fallidos
  // por group → TOO_MANY_ATTEMPTS sin revelar si el código era correcto. TTL 10 min
  // (mismo que el código). Acierto → borra contador + código.
  const attemptsKey = isStepUp
    ? _stepUpAttemptsKey_(enrollmentGroupId, personaEmail)
    : 'verify_attempts_' + enrollmentGroupId;
  const attempts = parseInt(cache.get(attemptsKey) || '0', 10);
  if (attempts >= 5) {
    const errLock = new Error('Too many verification attempts; request a new code');
    errLock.code = 'TOO_MANY_ATTEMPTS';
    throw errLock;
  }

  const stored = cache.get(codeKey);
  if (!stored) throw new Error('Verification code expired or not found');
  if (stored !== code.toString()) {
    cache.put(attemptsKey, String(attempts + 1), 600);
    throw new Error('Invalid verification code');
  }

  cache.remove(attemptsKey);
  cache.remove(codeKey);

  // DL-E39 step-up: acierto en flujo step-up → marca el grupo como fresco
  // durante STEPUP_INACTIVITY_MS. Los handlers de PII (assertStepUpFresh_)
  // pasarán hasta que la ventana expire. (Flujo NO-stepup intacto.)
  // ②24: la marca se estampa A NOMBRE DEL BUZÓN al que se mandó el código — es lo único
  // que el acierto demuestra. Ver `_leerMarcaStepUp_` para la regla de comparación.
  //
  // 2026-08-20 · Y TAMBIÉN A NOMBRE DE LA PÁGINA VIVA QUE ACERTÓ (`pv`). Es EL sitio donde
  // el atado se acuña: quien tecleó el código estaba en ESTA carga de página, y una recarga
  // —que pierde la variable de memoria y acuña otra— vuelve a pedir el código. Si esta
  // llamada se quedara sin la huella, el atado no existiría para el camino principal y todo
  // lo demás sería decorativo.
  if (isStepUp) {
    _markStepUpFresh_(enrollmentGroupId, 'OTP', personaEmail, _huellaDePagina_(p), _discriminadorDeMarca_(p));
  }

  // No DB write — `email_confirmed` columns are removed in DL-E15. The
  // EMAIL_VERIFICATION milestone (sysMilestones) will replace this when wired.
  return { verified: true };
}

/**
 * AppSheet almacena booleanos como "Y"/"N" (no true/false). Normaliza a boolean
 * JS los valores que AppSheet devuelve para columnas Yes/No. Usar SIEMPRE para
 * evaluar is_active y similares en memoria — nunca filtrar `= true` server-side.
 * @private
 */
function qbTruthy_(v) {
  return v === true || v === 'Y' || v === 'true' || v === 'TRUE' || v === '1';
}

// ═══════════════════════════════════════════════════════════════════════════════
// «Dos llamadas menos al entrar» (2026-09-14) — EL CUESTIONARIO, EN LA COPIA
// ═══════════════════════════════════════════════════════════════════════════════
//
// MEDIDO en el clic REAL de Diego (2026-09-14 14:31 UTC, `manual_trazaDelArranque`):
//   `qb-public.resolveSetForConsumer  pared=11.109ms  kms=453ms  salto=10.656ms  viajes=1`
// ⇒ el KMS contesta en medio segundo y **10,6 s son el SALTO**. Afinar el motor `qb` no
// arregla nada: lo único que quita ese tiempo es **no hacer el viaje**.
//
// ⛔ DE QUÉ DEPENDE EL CONJUNTO — MEDIDO ANTES DE CACHEAR NADA, que es la pregunta que
//    decide si esta copia es segura o si le sirve a una familia el cuestionario de otra.
//
//    ★ 2026-09-16 (D181) — ESTO CAMBIÓ, y el párrafo anterior quedó FALSO. Decía: *«Ni el
//    expediente, ni el tutor, ni el PROGRAMA, ni una persona entran en la llamada»* y de ahí
//    concluía que el catálogo es idéntico para todas las familias del tenant. **Desde D181 el
//    PROGRAMA sí entra**: Diego decidió que las preguntas se vinculen al programa —*«No es lo
//    mismo la renovación que la nueva inscripción. Las preguntas son diferentes.»*— y esa
//    vinculación se declara **en cada BLOQUE de preguntas, como una regla más** de las que ya
//    se editan en su ficha (nunca en el programa, y JAMÁS escrita en código).
//
//    ⇒ De qué depende HOY la respuesta, y por tanto qué lleva la clave:
//      · `context_code`  — lo manda el llamante
//      · `language`      — lo manda el llamante
//      · `consumer_code` — constante de módulo (`ADMISSIONS_WIZARD`)
//      · `school_id`     — constante de módulo
//      · **`program_id`** — lo manda el llamante desde D181
//
//    ⛔ SIN EL PROGRAMA EN LA CLAVE, un programa vería el cuestionario del otro **SERVIDO DE
//    UNA COPIA** — peor que no filtrar, porque el filtro del KMS estaría bien y la respuesta
//    mal. Es el mismo motivo por el que el KMS mete el programa en la suya
//    (`qb_core_prewarmCacheKey_`, `kis-app kms-server/qb/qb-core.gs`, clave `:v2`). Esta copia
//    no inventa criterio: **copia el del KMS**, un salto más cerca de la familia.
//
//    Y los dos campos que hoy son constantes se quedan en la clave igualmente: el día que el
//    asistente sirva a un segundo colegio, una clave sin `school_id` cruzaría catálogos.
//
// ⛔ UN FALLO NO SE GUARDA, y el criterio está COPIADO del KMS (`qb_core_catalogoImposible_`):
//    un catálogo con secciones y CERO preguntas sumando todas es la forma exacta que toma
//    una lectura a medias, y es indistinguible de un colegio que declaró secciones vacías.
//    No se guarda ⇒ ese caso recalcula cada vez (sin ahorro) en vez de apagar el
//    cuestionario de todo el colegio durante media hora. **CERO secciones SÍ se guarda**:
//    es el colegio que aún no ha declarado cuestionario, y es una respuesta legítima.
//
// ⚠️ LÍMITE HONESTO: no hay invalidación — igual que en el KMS, lo único que la refresca es
//    el plazo. Si el colegio edita una pregunta, su cambio puede tardar hasta
//    `CATALOGO_PREGUNTAS_TTL_S_` en verse por este camino, **encima** de la ventana de
//    revalidación que el navegador ya tiene (30 min, `QCACHE_LS_REVALIDATE_MS`). Es el
//    mismo trato que el KMS ya aceptó para su caché de 40 min.
var CATALOGO_PREGUNTAS_TTL_S_ = 1800;

/**
 * La clave de la copia del catálogo de preguntas. Lleva DENTRO todo de lo que la respuesta
 * depende (ver el bloque de arriba) — nada de lo que lleva es un dato de familia.
 *
 * ⛔ El `program_id` es un identificador de CONFIGURACIÓN del centro (qué programa), no un dato
 * de ninguna persona; ponerlo en la clave no filtra nada. Y sin él (D181) la copia de un
 * programa se le serviría a otro.
 *
 * ⛔ `v2` en el nombre: las entradas escritas ANTES de D181 no distinguen programa, así que se
 * abandonan en vez de servirse. Caducan solas por su propio plazo.
 * @private
 */
function _claveCatalogoPreguntas_(contextCode, lang, programId) {
  return 'wzqb_v2_' + SCHOOL_ID + '_ADMISSIONS_WIZARD_' + contextCode + '_' + (lang || '_')
    + '_' + (programId || '_');
}

/**
 * ¿Es este catálogo IMPOSIBLE? — hay ≥1 sección y CERO preguntas sumando todas.
 * Criterio COPIADO VERBATIM de `qb_core_catalogoImposible_` (KMS, `qb/qb-core.gs`): dos
 * criterios sobre lo mismo divergen, y éste tiene que decir lo que dice el suyo.
 * @private
 */
function _catalogoDePreguntasImposible_(valor) {
  var sets = (valor && valor.sets) || null;
  if (!sets || !sets.length) return false;
  for (var i = 0; i < sets.length; i++) {
    var items = sets[i] && sets[i].items;
    if (items && items.length) return false;
  }
  return true;
}

/** Lee la copia del catálogo. `null` si no hay, o si lo guardado no es utilizable. @private */
function _catalogoDePreguntasDeLaCopia_(contextCode, lang, programId) {
  try {
    var crudo = _wzCacheGetChunked_(CacheService.getScriptCache(),
      _claveCatalogoPreguntas_(contextCode, lang, programId));
    if (!crudo) return null;
    var v = JSON.parse(crudo);
    if (!v || !v.sets || !Array.isArray(v.sets)) return null;
    if (_catalogoDePreguntasImposible_(v)) return null;
    return v;
  } catch (e) { return null; }
}

// ═══════════════════════════════════════════════════════════════════════════════════════
// LA VERSIÓN DEL CATÁLOGO, Y QUÉ COMBINACIONES HAY GUARDADAS (2026-09-23)
// ═══════════════════════════════════════════════════════════════════════════════════════
//
// Dos piezas pequeñas que hacen falta para que el aviso del KMS sirva de algo:
//
// 1 · **LA VERSIÓN.** El navegador ya derivaba una (`_catalogVersion`, FNV-1a de 32 bits sobre
//     `sets`, `frontend/src/api.js`) pero **solo DESPUÉS de haberse traído el catálogo entero**
//     — o sea, justo cuando ya no sirve para decidir si traérselo. Su propio fichero lleva
//     escrito un `TODO(Diego)` pidiendo que el servidor la exponga barata. Esto es eso.
//     ⛔ **El cálculo está COPIADO VERBATIM del navegador**, mismo algoritmo y mismo campo
//     (`sets`), para que los dos lados digan el MISMO número sobre el mismo catálogo. Dos
//     versiones distintas del mismo dato no comparan nada.
//
// 2 · **EL ÍNDICE.** `CacheService` no sabe listar sus claves, así que sin esto el aviso del
//     KMS no tendría a qué combinación rehacer. Lo escribe **el escritor ÚNICO del catálogo**
//     (`_guardarCatalogoDePreguntas_`) y no hay un segundo sitio que lo toque.
//     · Va **MÁS RECIENTE PRIMERO**: el aviso rehace por ese orden, así que lo que de verdad
//       se está sirviendo se corrige antes que lo que nadie mira.
//     · Está **ACOTADO** (`CATALOGO_COMBINACIONES_TOPE_`): un colegio con muchos programas no
//       puede hacer crecer esto sin límite.
//     · **No lleva ni un dato de familia**: contexto, idioma e identificador de programa.
//     · Vence a las **6 h** (el techo de `CacheService`), por encima del plazo del propio
//       catálogo: si el índice se pierde, el aviso no rehace nada y el catálogo sigue
//       curándose por su plazo — se degrada a lo de ayer, nunca a una pantalla en blanco.
var CATALOGO_INDICE_TTL_S_ = 21600;
var CATALOGO_COMBINACIONES_TOPE_ = 24;

/** La versión de un catálogo. COPIA VERBATIM de `_catalogVersion` del navegador. @private */
function _versionDelCatalogo_(valor) {
  try {
    var str = JSON.stringify((valor && valor.sets) || []);
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  } catch (e) { return ''; }
}

/**
 * Devuelve el catálogo con su versión puesta (`catalog_version`).
 *
 * ⛔ **La versión se calcula SOLO sobre `sets`**, así que añadir este campo NO la cambia: el
 * número que dice el servidor y el que deriva el navegador de los mismos `sets` son el MISMO.
 * Si algún día dejaran de serlo, el navegador se creería un cambio que no hubo y revalidaría
 * de más — molesto, nunca incorrecto.
 * @private
 */
function _conVersionDelCatalogo_(valor) {
  try {
    if (!valor || typeof valor !== 'object') return valor;
    valor.catalog_version = _versionDelCatalogo_(valor);
  } catch (e) { /* best-effort: sin versión el navegador deriva la suya, como ayer */ }
  return valor;
}

/**
 * La versión del catálogo que ESTE servidor tiene guardado para esa combinación, sin viajar a
 * ningún sitio (es una lectura de su propia copia). `null` si no consta — y «no consta» NO es
 * «no cambió»: el que pregunta no debe concluir nada de un `null`.
 * @private
 */
function _versionGuardadaDelCatalogo_(contextCode, lang, programId) {
  try {
    var v = _catalogoDePreguntasDeLaCopia_(contextCode, lang, programId);
    if (!v) return null;
    return _versionDelCatalogo_(v) || null;
  } catch (e) { return null; }
}

/** La clave del índice de combinaciones. Una sola por colegio. @private */
function _claveIndiceDelCatalogo_() {
  return 'wzqb_v2_' + SCHOOL_ID + '_combinaciones';
}

/** Las combinaciones guardadas, más reciente primero. `[]` si no consta. @private */
function _combinacionesDelCatalogo_() {
  try {
    var crudo = CacheService.getScriptCache().get(_claveIndiceDelCatalogo_());
    if (!crudo) return [];
    var v = JSON.parse(crudo);
    return Array.isArray(v) ? v : [];
  } catch (e) { return []; }
}

/**
 * Apunta esta combinación como la más reciente. Best-effort: si falla, el aviso del KMS
 * rehará una combinación de menos y el plazo la cura igual.
 * @private
 */
function _apuntarCombinacionDelCatalogo_(contextCode, lang, programId) {
  try {
    var yo = { c: String(contextCode || ''), l: String(lang || ''), p: String(programId || '') };
    var lista = _combinacionesDelCatalogo_().filter(function (x) {
      return !(x && x.c === yo.c && x.l === yo.l && x.p === yo.p);
    });
    lista.unshift(yo);
    if (lista.length > CATALOGO_COMBINACIONES_TOPE_) lista = lista.slice(0, CATALOGO_COMBINACIONES_TOPE_);
    CacheService.getScriptCache().put(_claveIndiceDelCatalogo_(), JSON.stringify(lista),
      CATALOGO_INDICE_TTL_S_);
    return true;
  } catch (e) { return false; }
}

/** Guarda el catálogo. Best-effort: un fallo aquí NO puede tocar la respuesta. @private */
function _guardarCatalogoDePreguntas_(contextCode, lang, programId, valor) {
  try {
    if (!valor || !valor.sets || !Array.isArray(valor.sets)) return false;
    if (_catalogoDePreguntasImposible_(valor)) {
      Logger.log('[cuestionario] NO se guarda — catálogo imposible: ' + valor.sets.length +
        ' secciones y CERO preguntas. Suele ser una lectura a medias, no un colegio sin cuestionario.');
      return false;
    }
    var guardado = _wzCachePutChunked_(CacheService.getScriptCache(),
      _claveCatalogoPreguntas_(contextCode, lang, programId), JSON.stringify(valor),
      CATALOGO_PREGUNTAS_TTL_S_);
    // El ÍNDICE se apunta aquí, en el escritor ÚNICO, y solo si la escritura salió bien:
    // apuntar una combinación que no se llegó a guardar haría que el aviso del KMS fuera a
    // rehacer algo que no existe. Best-effort — nunca cambia lo que devuelve esta función.
    if (guardado) _apuntarCombinacionDelCatalogo_(contextCode, lang, programId);
    return guardado;
  } catch (e) { return false; }
}

// ═══════════════════════════════════════════════════════════════════════════════════════
// EL TECHO DEL REFRESCO SIN VIAJE (2026-09-23) — un catálogo se sostiene por su plazo,
// NUNCA indefinidamente
// ═══════════════════════════════════════════════════════════════════════════════════════
//
// ⚠️ ESTO ES UN PARCHE, Y SE DICE: tapa el síntoma, no la causa. La causa es que **nadie le
// avisa al asistente cuando el colegio toca una pregunta** — el catálogo es configuración del
// centro y no tiene el aviso que las SOLICITUDES sí tienen (`notifyLiveStateChange_`). Por eso
// existe este temporizador hecho a mano. El arreglo de fondo —que el KMS avise— es OTRA ficha.
//
// **Qué se rompió el 2026-09-22 (`@297`)**: el repaso del espejo, al encontrar el catálogo ya
// caliente, lo RE-ESCRIBE tal cual para refrescarle el plazo y **sin volver a preguntar**.
// Cada 30 minutos y sin tope ⇒ **lo que se guardó una vez se quedaba PARA SIEMPRE**. Antes de
// eso caducaba solo a los 30 min y la siguiente lectura lo traía bien: el refresco se
// construyó para ahorrar viajes y se llevó por delante la única cura automática que había.
//
// **Qué se pone, y es lo mínimo**: un TECHO. Un viaje de verdad deja una marca con su propio
// plazo (`CATALOGO_PREGUNTAS_TECHO_S_`); mientras esa marca viva, el repaso puede refrescar
// sin viaje (el ahorro se conserva); cuando caduca, el repaso **vuelve a preguntar de verdad**.
//
// ⛔ **El techo lo hace cumplir la propia caducidad de la marca, no una cuenta guardada**: sin
// aritmética que pueda salir mal, y **si la marca falta por lo que sea, se pide el viaje** —
// falla hacia la cura, nunca hacia el atasco.
//
// ⛔ **NO se ensancha `_catalogoDePreguntasImposible_`**: ese criterio está copiado VERBATIM del
// KMS (`qb_core_catalogoImposible_`) y dos criterios sobre lo mismo divergen.
//
// **Por qué DOS HORAS y no seis** (el techo de `CacheService`): quien paga el viaje aquí es el
// repaso de fondo, no una familia, así que un techo más corto sale gratis en espera y solo
// cuesta llamadas de fondo. Con el repaso cada 15 min, dos horas dejan **siete refrescos sin
// viaje de cada ocho** —el ahorro que `@297` vino a dar— y **acotan en 2 h** lo que un
// catálogo malo puede durar. En cupo público (②54, 300 por hora e idioma, COMPARTIDO por todo
// el colegio) son **12 llamadas al día por (programa × idioma)**: el 0,17 % de una sola hora.
var CATALOGO_PREGUNTAS_TECHO_S_ = 7200;

/** La marca de «aquí hubo un viaje de verdad». Vive al lado del catálogo, con su propio plazo
 *  (el TECHO), y su sola PRESENCIA es la respuesta: no se guarda ninguna fecha ni contador.
 *  @private */
function _claveViajeDelCatalogo_(contextCode, lang, programId) {
  return _claveCatalogoPreguntas_(contextCode, lang, programId) + '_viaje';
}

/** Deja la marca de viaje. Best-effort: un fallo aquí solo adelanta el viaje siguiente. @private */
function _marcarViajeDelCatalogo_(contextCode, lang, programId) {
  try {
    CacheService.getScriptCache().put(
      _claveViajeDelCatalogo_(contextCode, lang, programId), '1', CATALOGO_PREGUNTAS_TECHO_S_);
    return true;
  } catch (e) { return false; }
}

/** ¿Queda techo? `false` ⇒ toca viaje de verdad. ⛔ Ante cualquier duda devuelve `false`:
 *  pedir de más cuesta una llamada de fondo; pedir de menos deja un catálogo malo clavado.
 *  @private */
function _quedaTechoDelCatalogo_(contextCode, lang, programId) {
  try {
    return !!CacheService.getScriptCache().get(
      _claveViajeDelCatalogo_(contextCode, lang, programId));
  } catch (e) { return false; }
}

/**
 * Fetches a question set with all translations, options, and conditions.
 *
 * Lookup uses qbContexts.context_code (stable UPPER_SNAKE id), not designation
 * (human-readable string subject to renaming/casing drift). Input is normalized
 * to UPPER + trim before the AppSheet Filter so case mismatches are impossible.
 * For backwards compat the legacy param name `context_designation` is still
 * accepted but treated as a code (must satisfy UPPER_SNAKE whitelist post-norm).
 *
 * @param {Object} p - { context_code, language, program_id? } (legacy: context_designation)
 * @returns {Object} Nested question set structure
 */
function fetchQuestions_(p, opciones) {
  const raw = p.context_code != null ? p.context_code : p.context_designation;
  if (raw == null || raw === '') throw new Error('Missing context_code');
  if (typeof raw !== 'string') {
    throw new Error('Invalid context_code: ' + JSON.stringify(raw));
  }
  const contextCode = raw.trim().toUpperCase();
  // KAL-5 defense-in-depth: whitelist regex prevents injection. UPPER_SNAKE:
  // 1-64 chars, starts with letter, then letters/digits/underscore. El motor
  // qb-core re-valida, pero validamos aquí primero para fail-fast antes de la red.
  if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(contextCode)) {
    throw new Error('Invalid context_code: ' + JSON.stringify(raw));
  }

  const lang = p.language || 'es';

  // ★ D181 (2026-09-16) — EL PROGRAMA, si el llamante lo declara. Aquí solo se valida la FORMA
  // (KAL-5 capa 1, la misma laxitud que un identificador de fichero legible: el centro puede dar
  // de alta identificadores con la forma que quiera). **QUIÉN es admisible lo dice el KMS** —
  // este proceso solo TRANSPORTA. Un valor con forma mala se ignora en vez de romper la pantalla:
  // el catálogo sin programa es el comportamiento de siempre, así que degradar aquí no miente.
  var programId = '';
  if (p.program_id != null && p.program_id !== '') {
    var crudoPid = String(p.program_id).trim();
    if (/^[A-Za-z0-9._-]{1,128}$/.test(crudoPid)) {
      programId = crudoPid;
    } else {
      Logger.log('[cuestionario] program_id con forma no admisible — se ignora.');
    }
  }

  // ②54 (2026-09-06) — acción pública SIN verja ni cupo hasta hoy. Antes del trabajo caro.
  _checkPublicCatalogRateLimit_('preguntas', lang);

  // ★ «Dos llamadas menos al entrar» (2026-09-14) — LA COPIA, ANTES DEL VIAJE. El clic de la
  // familia pagaba aquí 11,1 s de los que 10,6 eran SALTO (el KMS contesta en 453 ms). La
  // copia la deja lista el ENVÍO del enlace, después de mandar el correo. De qué depende
  // esta respuesta —y por qué la clave no puede servirle a una familia el cuestionario de
  // otra— está medido en el bloque `CATALOGO_PREGUNTAS_TTL_S_`, arriba.
  //
  // ⛔ VA DESPUÉS DEL CUPO, y es deliberado: el cupo público (②54) se comporta EXACTAMENTE
  // igual que ayer —se consume y se aplica antes de nada—, así que este cambio no toca una
  // puerta pública, solo evita el viaje. *(Se consideró ponerla delante, para que una copia
  // local no gaste un cupo que es COMPARTIDO por todas las familias del colegio; no se hizo:
  // mover un cupo público no es de este encargo. Queda PROPUESTO.)*
  //
  // ⛔ `opciones.sinCopia` SOLO lo pone el repaso de fondo cuando se le acabó el techo
  // (`CATALOGO_PREGUNTAS_TECHO_S_`, arriba). **No se puede pedir desde internet**: el
  // despachador público llama `fetchQuestions_(payload)` con UN solo argumento, así que este
  // segundo nunca llega del cuerpo de la petición. Si llegara, saltarse la copia sería una
  // forma de hacer viajar al KMS a voluntad.
  if (!(opciones && opciones.sinCopia)) {
    var deLaCopia = _catalogoDePreguntasDeLaCopia_(contextCode, lang, programId);
    if (deLaCopia) return _conVersionDelCatalogo_(deLaCopia);
  }

  // ── Q05-S5 (DL-Q05): proxy thin a KMS qb-public.resolveSetForConsumer ────
  // El motor reusable vive en kis-app/kms-server/qb/qb-core.gs y se expone
  // via doPost del KMS bajo `qb-public.resolveSetForConsumer` con auth por
  // service token. Script Properties `KMS_DEPLOYMENT_URL` + `QB_SERVICE_TOKEN`
  // son REQUERIDAS — el path legacy AppSheet fue eliminado (W1, 2026-06-11).
  //
  // ★ 2026-08-04 — este camino tenía su PROPIA copia del salto HTTP al KMS (el mismo
  // `UrlFetchApp.fetch` + Bearer + parseo, escrito aparte). Dos transportes del mismo
  // salto DIVERGEN, y éste divergió justo donde importa: cuando `kmsProxy_` aprendió a
  // reintentar el `echo` ilegible, las PREGUNTAS se habrían quedado sin reintento, y su
  // fallo medido —«KMS qb-public: non-JSON response: <!doctype html…»— es exactamente
  // el que el reintento cura. Ahora usa el transporte ÚNICO: uno solo que arreglar.
  //
  // ★ D181 — el `program_id` viaja DENTRO de `receptor`, que es el sobre declarado del sujeto
  // para el filtro de audiencia del KMS. ⛔ Se manda el IDENTIFICADOR, nunca el código: el KMS lo
  // traduce a sus DOS dimensiones (`program_code` y `program_type_code`) leyendo `enrPrograms`,
  // y así ningún código de programa se escribe a este lado.
  var receptor = { locale: lang };
  if (programId) receptor.program_id = programId;

  var catalogo = fetchQuestions_adaptKmsResponse_(kmsProxy_('qb-public.resolveSetForConsumer', {
    consumer_code: 'ADMISSIONS_WIZARD',
    context_code:  contextCode,
    receptor:      receptor,
    school_id:     SCHOOL_ID,
  }), lang);
  // Se guarda lo que ACABA de resolver el camino vivo — jamás un fallo (el `kmsProxy_`
  // lanza y no llegamos aquí) ni un catálogo imposible (`_guardarCatalogoDePreguntas_`).
  _guardarCatalogoDePreguntas_(contextCode, lang, programId, catalogo);
  // Y la marca del TECHO: aquí, y SOLO aquí, ha habido un viaje de verdad. A partir de este
  // momento el repaso de fondo puede refrescar sin viaje hasta que esta marca caduque.
  _marcarViajeDelCatalogo_(contextCode, lang, programId);
  // ★ 2026-09-23 — LA VERSIÓN VIAJA CON EL CATÁLOGO. Es lo que pedía el `TODO(Diego)` de
  // `frontend/src/api.js`: hasta hoy el navegador solo podía derivarla DESPUÉS de traerse el
  // catálogo entero, que es justo cuando ya no sirve para decidir si traérselo.
  // ⛔ Se pone DESPUÉS de guardar, no antes: lo que se guarda es el catálogo tal cual llegó
  // del KMS, sin campos que este proceso le haya añadido.
  return _conVersionDelCatalogo_(catalogo);
}

// ⛔ AQUÍ VIVÍAN `manual_diagQbRenderShape` y `manual_diagFetchQuestions`, Y NO VUELVEN A
//    VIAJAR AL PROYECTO: se fueron a `backend/_manual.gs` (2026-09-22) con las otras 49
//    sondas. Apps Script analiza el proyecto ENTERO en cada ejecución y esas 2.497 líneas
//    —el 17,1 % de este fichero— no las invoca ninguna familia. Cómo se vuelven a subir
//    para medir: el ciclo de tres órdenes de la cabecera de `_manual.gs`.


/*
 * ── `deriveAudienceCategoryId_` ELIMINADA (2026-08-04) ────────────────────────────────
 * Deducía si una pregunta era del alumno o del tutor **por el PREFIJO de su código**
 * (`hygiene_`, `voice_` → participante; `family_values_`, `applicant_` → cliente). Eso es
 * el cuestionario de UN colegio escrito dentro del wizard: cambia un código en el catálogo
 * y el wizard clasifica mal sin enterarse. Además **no tenía ni un llamante** (medido con
 * grep: solo su propia definición), así que se borra en vez de sustituirse. Si algún día
 * hace falta esa clasificación, la emite el KMS con la pregunta — no la adivina el cliente.
 */


/**
 * Adapta la response del motor qb-core del KMS al shape legacy que el
 * frontend `QbSetRenderer` ya consume hoy (Step5Questions + Step7Review).
 *
 * KMS qb-core (Q05-S1) devuelve:
 *   { consumer_code, context_code, context_id, locale,
 *     sets: [{ set_id, set_code, designation, description, is_default_for_context,
 *              questions: [{ question_id, question_code, response_type_code, ui_widget,
 *                            designation, description, is_required, sequence,
 *                            answer_options: [{ option_id, option_value, display_order, designation, description }],
 *                            conditions: [{ question_condition_id, condition_ref_table, condition_ref_id }] }] }] }
 *
 * Wizard frontend espera (legacy shape pre-Q05-S5):
 *   { context, sets: [{ ...s, items: [{ ..., question: { ..., question_text, help_text,
 *                                                       placeholder_text, options: [{ ..., text }],
 *                                                       conditions: [...], response_type_id,
 *                                                       ui_widget, audience_category_id, is_required } }] }] }
 *
 * Mapeo aplicado:
 *   - q.designation                   → question.question_text
 *   - q.description                   → question.help_text (placeholder_text vacío — KMS no expone aún)
 *   - q.response_type_code            → question.response_type_id (lowercased; el render hace toLowerCase)
 *   - q.ui_widget                     → question.ui_widget (③51 — el CONTROL declarado, passthrough)
 *   - q.max_words                     → question.max_words (el tope de palabras, passthrough)
 *   - q.answer_options[i].designation → option.text
 *   - q.answer_options[i].option_value → option.option_value (passthrough)
 *   - q.conditions                    → question.conditions (passthrough — condition_ref_table/_id)
 *   - set.questions[i] (with sequence)→ set.items[j].question (con item.display_order = sequence)
 *
 * `audience_category_id` — medido 2026-09-19 contra `origin/master`
 * (kis-app kms-server/qb/qb-core.gs:1310): el motor qb-core SÍ lo devuelve, resuelto por
 * `qb_core_enrichQuestion_` contra el catálogo `qbAudienceRules` (DL-Q05/DL-E49 §2), y aquí
 * se pasa VERBATIM (línea :7528 de este mismo fichero) para el fan-out per-applicant/
 * per-guardian de `QbSetRenderer`. Lo mismo para `repeat_over_person_type_id` (:7533),
 * resuelto por `qb_audienceRepeatOverPersonType_`.
 *
 * @param {Object} kmsData — payload `data` del envelope KMS
 * @param {string} lang    — locale solicitado (passthrough en context)
 * @returns {Object}       — shape legacy fetchQuestions_
 * @private
 */
function fetchQuestions_adaptKmsResponse_(kmsData, lang) {
  // «EL SERVIDOR NO CONTESTÓ» NO ES «ESTE COLEGIO NO TIENE PREGUNTAS» (2026-08-04).
  //
  // Aquí ponía `if (!kmsData) return { sets: [] };`: un payload AUSENTE del KMS —o sea,
  // un FALLO— salía por la misma puerta que un catálogo legítimamente vacío. Con las dos
  // cosas indistinguibles, ningún consumidor podía decidir bien: el frontend guardaba ese
  // vacío como catálogo bueno y lo servía media hora (`api.js`, ventana de revalidación).
  // Un catálogo vacío sigue siendo representable —`{sets:[]}` con `kmsData` presente—;
  // lo que ya no se representa como vacío es el fallo.
  if (!kmsData) {
    var eSinCatalogo = new Error('El servicio de preguntas no devolvió catálogo. ' +
      'No es que este colegio no tenga preguntas: es que la respuesta vino vacía.');
    eSinCatalogo.code = 'QUESTIONS_CATALOG_UNAVAILABLE';
    throw eSinCatalogo;
  }

  const ctx = {
    context_id:    kmsData.context_id,
    context_code:  kmsData.context_code,
    designation:   kmsData.context_code,
    is_active:     true,
  };

  const sets = (kmsData.sets || []).map(s => {
    const items = (s.questions || []).map((q, idx) => {
      const options = (q.answer_options || []).map(o => ({
        option_id:     o.option_id,
        question_id:   q.question_id,
        option_value:  o.option_value,
        display_order: Number(o.display_order) || 0,
        is_active:     true,
        text:          o.designation || o.option_value || '',
      }));

      const adaptedQuestion = {
        question_id:        q.question_id,
        question_code:      q.question_code || null,
        // Render del frontend hace .toLowerCase() sobre response_type_id;
        // mantenemos el response_type_code crudo (es UPPER_SNAKE como BOOLEAN/SELECT/...).
        response_type_id:   q.response_type_code || 'text',
        response_type_code: q.response_type_code || null,
        // ③51 (2026-08-16) — CON QUÉ CONTROL se pinta la pregunta, tal y como lo DECLARA la
        // ficha del tipo de respuesta en el KMS (`qbResponseTypes.ui_widget`, emitido por
        // `qb_core_enrichQuestion_`). Se pasa VERBATIM: quien decide es el renderer
        // (`QbSetRenderer/index.jsx`), que cae al código del tipo cuando no viene o no lo
        // reconoce — así una familia nunca se queda sin poder contestar. Aquí no se traduce
        // ni se valida contra ninguna lista: sería una segunda copia del vocabulario.
        ui_widget:          q.ui_widget || null,
        is_required:        !!q.is_required,
        // El tope de palabras que declara el colegio en la pregunta (`null` = sin tope). Lo cuenta
        // el cuestionario mientras se escribe.
        max_words:          q.max_words || null,
        // P116 cerrado (KMS deploy @283 commit kis-app e9a424a): el engine
        // qb_resolveSetForConsumer aplica runtime filtering qbAudienceRules a
        // nivel de SET server-side, por lo que el filtro AGE ya descarta sets
        // no-aplicables antes de llegar al frontend. Aquí pasamos VERBATIM el
        // campo que emite el KMS — resuelto por `qb_core_enrichQuestion_`
        // contra qbAudienceRules (medido 2026-09-19, ver JSDoc de arriba).
        audience_category_id: q.audience_category_id || null,
        // `0º.tricies.septies` (2026-09-09) — a qué `person_type_id` repite, YA RESUELTO
        // por el catálogo Capa 2 del KMS (`qb_audienceRepeatOverPersonType_`). Passthrough
        // verbatim: `QbSetRenderer` lo usa con caída al código crudo cuando este campo
        // todavía no llega (ventana de publicación entre repos).
        repeat_over_person_type_id: q.repeat_over_person_type_id || null,
        question_text:    q.designation  || '',
        help_text:        q.description  || '',
        placeholder_text: '',
        options:          options,
        conditions:       q.conditions   || [],
      };

      return {
        set_id:        s.set_id,
        question_id:   q.question_id,
        display_order: Number(q.sequence) || idx,
        question:      adaptedQuestion,
      };
    });

    return {
      set_id:                 s.set_id,
      set_code:               s.set_code || null,
      context_id:             kmsData.context_id,
      designation:            s.designation || '',
      description:            s.description || '',
      is_active:              true,
      is_default_for_context: !!s.is_default_for_context,
      items:                  items,
    };
  });

  return { context: ctx, sets: sets };
}

/**
 * Resuelve el catálogo de preguntas que viaja PLEGADO en la hidratación, distinguiendo
 * las dos cosas que hasta hoy se confundían:
 *
 *   - el KMS mandó catálogo → se adapta al shape `{ context, sets }` del cliente;
 *   - el KMS no lo mandó, o el adaptador reventó → **no hay catálogo**: se RETIRA la
 *     clave `questions` y se marca `questions_no_disponible`.
 *
 * Por qué retirar la clave en vez de mandar `{sets:[]}`: `{sets:[]}` significa «este
 * colegio no tiene preguntas», y el cliente tiene derecho a creérselo y cachearlo. Un
 * fallo no puede viajar con ese disfraz — la ausencia de la clave hace que el cliente
 * pida el catálogo por su cuenta (`fetchQuestions`), que es un fallo NO pegajoso.
 *
 * Muta `data` y lo devuelve (el llamante ya trabaja sobre ese objeto).
 *
 * @param {Object} data — payload de hidratación (se muta)
 * @param {string} lang
 * @returns {Object} el mismo `data`
 * @private
 */
function wizardResolverPreguntasDeHidratacion_(data, lang) {
  if (!data) return data;
  if (!data.questions) return data;   // el KMS no plegó catálogo: el cliente lo pedirá
  try {
    data.questions = fetchQuestions_adaptKmsResponse_(data.questions, lang || 'es');
  } catch (e) {
    delete data.questions;
    data.questions_no_disponible = true;
    Logger.log('[hydrate] catálogo de preguntas NO disponible (no se manda vacío para que ' +
               'nadie lo cachee como bueno): ' + redact_(String(e && e.message)).slice(0, 160));
  }
  return data;
}

/**
 * Fetches lookup options for health fields (allergies, dietary, medical).
 * @returns {{ allergies: Array, dietary: Array, medical: Array }}
 */
function fetchLookups_(p) {
  // Thin-client (DL-E41 / WPERF-3): los catálogos del wizard (sin PII) los sirve el
  // KMS — el wizard deja de leer AppSheet directo. kmsProxy_ añade service_token +
  // Bearer OAuth; el KMS (enr.fetchApplicationLookups) los valida y devuelve el mismo shape
  // { allergies, dietary, medical, relationTypes, programs } de { id, label }.
  //
  // ①31 — las fechas de programa (`period_starts_on` / `period_ends_on`) llegan en ISO
  // `YYYY-MM-DD`. Esta línea ya lo afirmaba desde antes y era FALSA: el KMS las mandaba
  // EN CRUDO, en el formato americano de AppSheet, y quien construyó los límites del paso 1
  // se creyó la afirmación ⇒ toda familia de «a mitad de curso» quedaba bloqueada. Desde el
  // 2026-08-09 es cierta, y lo es EN UN SOLO SITIO: `enr_wizardFetchLookups` normaliza con
  // `utils_appsheetDateToIso_` (`kis-app kms-server/enr/wizard-gateway.gs`). Si alguien
  // quita esa normalización, esta frase vuelve a ser mentira — se comprueba allí, no aquí.
  //
  // ★ 2026-08-19 — EL IDIOMA VIAJA. Los tipos de documento que la familia puede aportar
  // (`recTypesInterestedParty`, el desplegable del paso 6) salen del catálogo del centro, y
  // desde hoy en el idioma que la familia esté leyendo cuando el centro ha guardado esa
  // versión (primitivo de traducciones del KMS, resuelto en `rec_resolveInterestedPartyType_`).
  // Aquí NO se traduce nada ni se decide nada: se reenvía el idioma que manda la pantalla y
  // se devuelve lo que conteste el KMS. Sin idioma —o sin versión guardada— la respuesta es
  // exactamente la de siempre: la descripción de la ficha.
  var idioma = (p && p.language) ? String(p.language).trim() : '';

  // ②54 (2026-09-06) — acción pública SIN verja ni cupo hasta hoy. Antes del trabajo caro.
  _checkPublicCatalogRateLimit_('lookups', idioma);

  // ④31 (2026-09-12) — PERF-KMS2, flag SUELTO (sin gate de identidad).
  //
  // `getSavedBillingSplits_`/`initiateSigningSession_` exponen `_perf` SOLO tras resolver
  // identidad real (KAL-11: no filtrar timing junto a datos de familia). Esta acción es
  // `public`, no tiene identidad que resolver y NO devuelve ni un dato personal — solo
  // catálogos del centro (alergias, dieta, tipos de vínculo, programas…), iguales para
  // cualquier llamante. Por eso el flag se suelta: no hay nada que gatear detrás.
  //
  // `PERF2_.kms_fetch_ms` (kmsProxy_) aísla el salto HTTP puro asistente→KMS, separado del
  // resto del trabajo del asistente — es la medida PAREADA que `④31` pedía para esta acción,
  // la más lenta y más medida del asistente.
  var perfP0 = Date.now(); // PERF-KMS2
  var data = kmsProxy_('enr.fetchApplicationLookups', { school_id: SCHOOL_ID, language: idioma || null });
  var perfProxyMs = Date.now() - perfP0;
  Logger.log('[PERF] fetchLookups t_proxy=' + perfProxyMs + ' kms_fetch=' + PERF2_.kms_fetch_ms);
  if (p && p._perf === true) {
    data = Object.assign({}, data, { _perf: {
      t_proxy_ms: perfProxyMs, kms_fetch_ms: PERF2_.kms_fetch_ms,
    } });
  }
  return data;
}

/**
 * Batch-writes question responses.
 *
 * `respondent_id` defaults to the enrollment_group_id (pre-submit responses
 * are session-scoped). Legacy `application_id` is accepted as alias.
 *
 * @param {Object} p - { enrollment_group_id?|application_id?, respondent_id, respondent_type_category_id, responses: Array }
 */
/**
 * DL-E49 §1 · QUIÉN ESTÁ OPERANDO — el tutor que tiene el asistente delante.
 *
 * NO es un mecanismo nuevo: reusa la identidad que YA viaja en el propio enlace del tutor
 * (IDENTITY-FROM-LINK, `n` = email_id de `enrEmails`) y su resolvedor probado
 * (`effectiveRecoveredEmail_` → `resolveGuardianForRecovery_`, ambos con la validación
 * KAL-4 de que la fila pertenece al grupo del token). DL-E49 §9 lo dice tal cual: «la
 * identidad del tutor que entra ya se resuelve server-side desde el propio enlace».
 *
 * Devuelve el `person_id` del tutor, o `null` si no se puede identificar — y `null` NUNCA
 * bloquea: el KMS, que es quien decide, trata la ausencia de identidad como «no consta» y
 * se comporta como hasta hoy. Bloquear aquí convertiría un dato que falta en un asistente
 * que no guarda.
 *
 * @param {Object} p payload del handler (lleva resume_token y, si el tutor entró por su
 *                   enlace, `n`; `recovered_email` es el compat secundario).
 * @param {string} groupId grupo YA autorizado (derivado del resume_token — KAL-4).
 * @returns {string|null} person_id del tutor que opera.
 */
/**
 * DL-E49 §5 · ¿QUÉ TUTORES HAN ENVIADO SU PARTE Y CUÁLES FALTAN?
 *
 * Lectura. La usa la pantalla de confirmación para acusar recibo al que envía antes que
 * los demás: su envío consta, y falta que los otros completen su parte. Proxy fino al KMS
 * —el asistente no calcula nada— y la identidad del que pregunta se resuelve server-side
 * desde su propio enlace, no se acepta del cliente.
 *
 * @param {Object} p { resume_token, n? }
 */
function estadoDeLasPartes_(p) {
  // KAL-4: el grupo SIEMPRE del resume_token, nunca del payload.
  var groupId = requireResumeToken_(p);
  return kmsProxy_('enr.estadoDeLasPartes', {
    resume_token: p.resume_token,
    person_id:    wizardTutorQueOpera_(p, groupId),
  });
}

/**
 * 18.bis.84 · ¿CÓMO ACABÓ UN GUARDADO QUE EL KMS DEJÓ APUNTADO?
 *
 * ── El defecto que esto cierra ──────────────────────────────────────────────────────
 * El KMS NO guarda los pasos del asistente en el acto: los APUNTA para hacerlos después y
 * contesta «apuntado». Si el trabajador que los ejecuta falla, o descarta contenido a
 * propósito (el KMS rechaza que un tutor toque la ficha de otro, DL-E49 §2; y descarta las
 * respuestas del tutor que ya envió su parte, §6), **la familia ya leyó «Todos los cambios
 * guardados» y nadie se entera nunca**. Los seis guardados devuelven ahora el identificador
 * del trabajo; esto es lo que permite volver a preguntar por él.
 *
 * ── Por qué es un PROXY FINO y no un cálculo ────────────────────────────────────────
 * La verdad de cómo acabó un trabajo vive en el KMS, que es donde está la cola. El
 * asistente no deduce nada: pregunta y devuelve lo que le contesten.
 *
 * ── Autorización ────────────────────────────────────────────────────────────────────
 * KAL-4 LO PRIMERO: el expediente sale del bearer, jamás del cuerpo de la petición. Los
 * identificadores de trabajo NO autorizan nada — el KMS contesta `'desconocido'` para el
 * que no sea de ese expediente, sin delatar que exista.
 *
 * ── EXENTO del código de un solo uso (`assertStepUpFresh_`), con su motivo escrito ──
 * Es una LECTURA que **no muta ni un dato de la familia** y **no devuelve ni un dato
 * personal**: solo dice si un trabajo del PROPIO expediente —del que ya se tiene el token—
 * acabó bien, mal o sigue en marcha. Gatearla con el código sería peor que inútil: quien
 * más necesita enterarse de que su guardado se descartó es justamente quien lleva un rato
 * sin verificarse, y entonces el asistente se quedaría mudo en el único momento que
 * importa. Tampoco lleva verja reCAPTCHA: no es una puerta anónima, se llama desde dentro
 * de la sesión de la familia (§"Las CINCO puertas del asistente", regla 0).
 *
 * @param {Object} p { resume_token, job_ids: string[] }
 * @returns {Object} { trabajos: [{ job_id, estado, motivo, descartes }] } en el mismo orden.
 */
function estadoDelGuardado_(p) {
  requireResumeToken_(p);   // KAL-4, LO PRIMERO: sin bearer válido no se pregunta nada.
  // Tope de 10 — el mismo que acepta el KMS. Recortar aquí evita un rechazo por tamaño que
  // el asistente no sabría explicarle a nadie.
  var ids = (p && Array.isArray(p.job_ids) ? p.job_ids : [])
    .filter(function (x) { return typeof x === 'string' && x; })
    .slice(0, 10);
  if (!ids.length) return { trabajos: [] };
  return kmsProxy_('enr.estadoDelTrabajo', {
    resume_token: p.resume_token,
    job_ids:      ids,
  });
}

function wizardTutorQueOpera_(p, groupId, opts) {
  try {
    // ②24 — el buzón lo resuelve UN SOLO SITIO (`_identidadDelEnlace_`, con memoria):
    // el mismo que decide a quién se le manda el código de un solo uso y de quién es la
    // marca de step-up. Aquí solo se traduce ese buzón a persona.
    // ②24.bis — `opts` viaja tal cual: el modo estricto se DECLARA, no se duplica el
    // resolvedor (dos lectores del mismo dato divergen).
    var email = _identidadDelEnlace_(p, groupId, opts);
    if (!email) return null;
    // ②17 (noveno tramo): la traducción buzón→persona la hace el KMS. El expediente sale
    // del token (KAL-4), igual que antes lo sacaba `groupId`, que ya venía derivado de él.
    return resolveGuardianForRecovery_(p && p.resume_token, email) || null;
  } catch (e) {
    Logger.log(redact_('[wizardTutorQueOpera_] no se pudo identificar al tutor: ' + e.message));
    return null;
  }
}

/**
 * ②24.bis · EL TUTOR AL QUE SE PUEDE ATRIBUIR ALGO — sin respaldo, o nadie.
 *
 * NO es un resolvedor nuevo: es `wizardTutorQueOpera_` pidiéndole al ÚNICO resolvedor que
 * NO caiga a «el tutor 1» (`effectiveRecoveredEmail_`, paso 3). Existe con nombre propio
 * porque el uso es distinto y hay que poder buscarlo: quien ATRIBUYE un acto a una persona
 * —hoy, quién firmó el consentimiento (②29)— necesita saber cuándo NO consta, y el respaldo
 * nunca dice eso. Los otros dos usos del mismo buzón (a qué correo va el código de un solo
 * uso, de quién es la marca de step-up) SIGUEN con respaldo y no se tocan: ahí devolver «el
 * tutor 1» es, como mucho, el comportamiento de siempre.
 *
 * @param {Object} p payload del manejador (resume_token + `n` y/o recovered_email).
 * @param {string} groupId expediente YA autorizado (derivado del token — KAL-4).
 * @returns {string|null} person_id del tutor que consta, o null = «no consta».
 */
function wizardTutorAtribuible_(p, groupId) {
  return wizardTutorQueOpera_(p, groupId, { sinRespaldo: true });
}

/**
 * ②29 · EL CONSENTIMIENTO SE ATRIBUYE A QUIEN LO DIO — NUNCA «AL PRIMERO DE LA LISTA»
 *
 * El libro de consentimientos (`sysConsentsLog`) es el REGISTRO LEGAL: su `signer_id` dice
 * QUIÉN consintió. Hasta el 2026-08-10 el envío lo rellenaba con `guardians[0].person_id`,
 * es decir, con **el orden en que AppSheet devolviera las filas**. Desde que el envío es POR
 * TUTOR (DL-E49 §1/§5 — cada tutor manda su parte con su propio enlace), eso le atribuía a
 * un tutor un consentimiento que **no dio él**.
 *
 * Aquí NO se resuelve la identidad: la resuelve `wizardTutorAtribuible_` (el MISMO resolvedor
 * de siempre, desde el propio enlace del tutor —IDENTITY-FROM-LINK—, pidiéndole el modo SIN
 * respaldo). Esta función solo DECIDE si se puede atribuir el consentimiento a alguien, y es
 * pura a propósito (sin lecturas, sin fechas) para poder comprobarse desde fuera con
 * `scripts/`-style extraction.
 *
 * ②24.bis (2026-08-10) — LAS REGLAS 2 Y 3 NO SE ALCANZABAN NUNCA. El llamante le pasaba el
 * tutor resuelto CON respaldo, y el respaldo nunca devuelve null: ante «no consta» entregaba
 * el `primary_email` del expediente (el tutor 1). Así que este `if (tutorQueOpera)` se
 * cumplía SIEMPRE y las dos ramas honestas de abajo eran código muerto. Ahora recibe null
 * cuando de verdad no consta. Quien cambie el llamante tiene que seguir pasándole el
 * ESTRICTO: con el indulgente, esta función vuelve a ser un `if` con una sola salida.
 *
 * Las tres reglas, en orden:
 *   1. Si el tutor que opera resolvió Y es un tutor VIVO de este grupo → firma ÉL.
 *      (La pertenencia se re-comprueba aquí, KAL-4 en profundidad, igual que la re-comprueba
 *      el KMS con `submitted_by_person_id` en `enr_persistSubmit_`.)
 *   2. Si NO resolvió y el grupo tiene UN SOLO tutor vivo → firma ese. No es deducción por
 *      resta (prohibida, DL-E48): el conjunto de posibles remitentes tiene un solo elemento.
 *      Es la MISMA regla que ya aplica el KMS (`wizard-gateway.gs`, `partes.tutores.length === 1`).
 *   3. En cualquier otro caso → `null` = **no se atribuye a nadie**. El llamante NO escribe
 *      la fila: ni con un firmante inventado, ni con `null` en `signer_id`.
 *
 * @param {string|null} tutorQueOpera  person_id devuelto por `wizardTutorAtribuible_` (el modo
 *                                     SIN respaldo), o null = «no consta quién opera».
 * @param {Array}       tutoresVivos   tutores VIVOS del grupo (ya pasados por `wizardSoloVivas_`).
 * @returns {string|null} person_id del firmante, o null si no se puede atribuir.
 */
function wizardFirmanteDelConsentimiento_(tutorQueOpera, tutoresVivos) {
  var vivos = (Array.isArray(tutoresVivos) ? tutoresVivos : []).filter(function (g) {
    return g && g.person_id;
  });
  if (tutorQueOpera) {
    var esDeEsteGrupo = vivos.some(function (g) { return g.person_id === tutorQueOpera; });
    // Declarado pero ajeno al grupo ⇒ NO se cae al «primero»: eso es justo lo que había que
    // cerrar, y además sería registrar una firma de otra familia en un libro de solo añadir.
    return esDeEsteGrupo ? tutorQueOpera : null;
  }
  if (vivos.length === 1) return vivos[0].person_id;
  return null;
}

function saveResponses_(p) {
  // KAL-4: derive authorised group_id from resume_token; never trust the
  // payload's enrollment_group_id directly. Cross-check inside the helper.
  const enrollmentGroupId = requireResumeToken_(p);
  // CLI 26 (2026-06-01) — reject responses for submitted/abandoned groups.
  assertGroupEditable_(enrollmentGroupId);
  // DL-E39 step-up gate: las respuestas del cuestionario son PII del expediente.
  // enrollmentGroupId viene del resume_token (KAL-4), nunca del payload.
  // ②24: y la marca tiene que ser DEL BUZÓN que opera, no de cualquiera del expediente.
  assertStepUpFresh_(enrollmentGroupId, _identidadDelEnlace_(p, enrollmentGroupId), _huellaDePagina_(p), _discriminadorDeMarca_(p));
  // ⛔ REGLA 3 — **AQUÍ NO SE REHACE LA COPIA, Y NO ES UN OLVIDO**: el KMS ENCOLA esta
  // escritura (`{ok:true, queued:true}`) y contesta antes de escribir nada. Pedirle la copia
  // ahora traería la foto de ANTES del cambio y la archivaría sellada como nueva. Se queda
  // marcada vieja —el tutor paga el viaje— hasta que el KMS avise o el repaso la rehaga:
  // lento, pero honesto (§`_wzCopiaAlDia_`).
  _wzCacheInvalidate_(p && p.resume_token, 'RESPUESTAS'); // WIZARD-CACHE: nunca stale tras un write — y `0º.quinquagies` B dice QUÉ escribió
  // ★ SEC-STEPUP (finding #55): NO re-extender la ventana por uso (P-STEPUP-SLIDING retirado — convertía 10 min en infinitos → bypass del PII-gate en recarga).
  const { respondent_id, respondent_type_category_id, responses } = p;
  if (!responses || !responses.length) return { saved: 0 };

  // KAL-4 PER-FILA (RESP-FIX 2026-06-08): las respuestas son per-participante — cada
  // fila lleva su propio `r.respondent_id` (el applicant). Validamos que CADA
  // respondent distinto del group_id (top-level + por fila) pertenezca al grupo del
  // token. El grupo SIEMPRE se deriva del resume_token (enrollmentGroupId), NUNCA del
  // payload.
  //
  // ②17 (décimo tramo, 2026-08-15): el conjunto autorizado ya NO se arma aquí bajando la
  // ficha COMPLETA de cada persona del expediente —MENORES INCLUIDOS: nombre, fecha de
  // nacimiento, documento— a este proceso público y anónimo solo para quedarse con sus
  // identificadores. Lo sirve el KMS proyectado a ids, con el MISMO recorrido que aplica el
  // escritor. La validación de forma (KAL-5 capa 1) y el rechazo se quedan aquí, verbatim.
  var distinctRespondents = {};
  if (respondent_id && respondent_id !== enrollmentGroupId) distinctRespondents[respondent_id] = true;
  responses.forEach(function(r) {
    var rid = r && r.respondent_id;
    if (rid && rid !== enrollmentGroupId) distinctRespondents[rid] = true;
  });
  var respList = Object.keys(distinctRespondents);
  if (respList.length) {
    respList.forEach(function(rid) { assertValidUuid_(rid, 'respondent_id'); });  // KAL-5 capa 1
    var validPersonIds = _respondentesAutorizados_(p && p.resume_token);
    respList.forEach(function(rid) {
      if (!validPersonIds[rid]) {
        var err = new Error('Unauthorized: respondent_id does not belong to token group');
        err.code = 'UNAUTHORIZED';  // doPost → HTTP 200 {ok:false,error:{code,message}} (estructurado, no 403)
        throw err;
      }
    });
  }

  // Thin-client (DL-E41 / WPERF-3): la escritura de qbResponses la hace el KMS (encola
  // ENR_PERSIST_RESPONSES). El wizard valida (KAL-4 per-fila arriba) y proxea; el KMS
  // re-deriva el grupo del resume_token y re-valida que cada respondent ∈ grupo (KAL-4
  // defensa en profundidad). El response_id/responded_at los asigna el KMS.
  const outResponses = responses.map(r => ({
    set_id:                       r.set_id || null,
    question_id:                  r.question_id,
    respondent_id:                r.respondent_id || respondent_id || enrollmentGroupId,
    respondent_type_category_id:  respondent_type_category_id || 'client',
    response_text:                r.response_text || null,
    response_option_id:           r.response_option_id || null,
    response_numeric:             r.response_numeric || null,
    language:                     r.language || 'es',
  }));

  // DL-E49 §1 — QUIÉN contesta viaja aparte de DE QUIÉN es cada respuesta. Se resuelve
  // aquí, server-side, desde el enlace del tutor; el KMS lo re-valida contra el grupo.
  // Se resuelve UNA vez: lo usan la comprobación de abajo y el propio envío al KMS.
  const tutorQueContesta = wizardTutorQueOpera_(p, enrollmentGroupId);

  // ── DL-E49 §8 (2026-08-24) — AQUÍ VIVÍA EL RECHAZO PREVIO, Y SE RETIRA ───────────────
  //
  // Hasta hoy este manejador preguntaba `enr.estadoDeLasPartes` y, si constaba que este tutor
  // YA había enviado su parte, rechazaba con `PARTE_YA_ENVIADA` **antes de encolar nada** —
  // porque la regla del KMS (DL-E49 §6) descartaba esas respuestas en silencio.
  //
  // **Diego cambió el criterio el 2026-08-24**: *«Si edita algo se habilita de nuevo la
  // posibilidad de envío y se invalida el envío previo. Consta como no enviado hasta que le de a
  // enviar de nuevo.»* ⇒ el que ya envió **SÍ** sigue rellenando. El bloqueo del KMS se retiró
  // en el mismo cambio, y lo que ocurre ahora es que **su envío se invalida**
  // (`enr_invalidarParteDelQueEdita_`, en el despachador único del KMS).
  //
  // Se retira el rechazo **y su respaldo** (el que miraba `skipped_already_submitted` en la
  // respuesta): ese campo ya no lo emite nadie. Dejarlo sería vigilar algo que no puede ocurrir.
  //
  // `wizardTutorQueOpera_` **se queda**: sigue siendo quien identifica al tutor que contesta, y
  // ahora además es lo que permite al KMS saber **a quién** invalidarle la parte.

  const respuestaKms = kmsProxy_('enr.saveResponses', {
    resume_token:           p.resume_token,
    answered_by_person_id:  tutorQueContesta,
    responses:              outResponses,
  }) || {};

  // NO se dice «guardadas»: el KMS las ENCOLA y las escribe después. `saved: N` era una
  // afirmación que este código no está en condiciones de hacer — y era falsa entera cuando
  // el KMS las descartaba. Se dice lo que de verdad consta: cuántas se aceptaron para
  // guardar, y si el servidor confirmó haberlas puesto en cola.
  //
  // 18.bis.84 — y se devuelve el identificador del trabajo apuntado, que es lo único que
  // permite preguntar DESPUÉS cómo acabó. La comprobación de arriba solo caza lo que ya
  // consta ANTES de encolar; lo que el trabajador descarte al ejecutarse solo se sabe
  // preguntando por este identificador.
  return {
    encoladas: outResponses.length,
    queued:    respuestaKms.queued === true,
    job_id:    respuestaKms.job_id || null,
  };
}



/*
 * ── EL TIPO DE DOCUMENTO LO PONE EL CATÁLOGO, NO EL CLIENTE (2026-08-04) ──────────────
 *
 * Aquí vivían `REC_TYPE_BY_DOCUMENT_TYPE` (seis tipos tasados escritos a mano) y su
 * lectura inversa `_docTypeFromRecType_`. Los DOS quedan ELIMINADOS, y no por limpieza:
 * el mapa era el defecto.
 *
 * Medido en la corrida del robot del 2026-08-04, desde el navegador:
 *     ✗ el servidor RECHAZÓ uploadDocument — [INVALID_REC_TYPE]
 *       El tipo de documento "OTHER" no está entre los que la familia puede aportar…
 *       Permitidos: APPLICATION_DOCUMENTATION
 * La pantalla dejaba adjuntar el archivo y dejaba avanzar; el servidor lo tiraba. Para la
 * familia, un documento que cree haber entregado y que NO está.
 *
 * La causa exacta: desde WIZARD-DOCS (2026-06-13) el paso 6 es un **adjuntador genérico**
 * —la familia describe en texto libre qué es cada archivo y NO elige tipo
 * (`Step6Documents.jsx`, `gasCall('uploadDocument', …)` sin `document_type`)—, así que
 * `document_type` llegaba SIEMPRE `undefined` y el respaldo `|| 'OTHER'` inventaba un
 * código que **no existe en el catálogo del tenant**. Un respaldo escrito a mano no es una
 * red: es una invención que el catálogo no tiene por qué respaldar.
 *
 * Quien decide es `recTypes_T`, y lo resuelve el KMS en un solo sitio
 * (`enr_wizardPersistUpload` → `rec_resolveInterestedPartyType_`, DL-R16): **ninguno**
 * marcado como aportado por la familia ⇒ error que dice qué configurar; **uno** ⇒ lo asigna
 * el servidor; **varios** ⇒ **elige la familia**. En los tres casos el tipo sale del catálogo
 * del tenant, y ninguno es un default silencioso.
 *
 * ★ 18.bis.35 (2026-08-16) — EL TERCER CASO YA TIENE PANTALLA, Y ANTES NO LA TENÍA. Este
 * bloque decía «ahora el wizard **no manda tipo**», y con eso el caso de varios tipos estaba
 * ROTO de punta a punta: el KMS lanzaba `REC_TYPE_REQUIRED` («la subida tiene que decir
 * cuál») y el asistente no tenía forma de decirlo ⇒ ninguna familia podía adjuntar nada en
 * cuanto el centro marcaba un segundo tipo. Hoy el paso 6 pregunta **qué es** cada archivo
 * con las opciones que el propio KMS manda en las listas (`recTypesInterestedParty`), y la
 * respuesta viaja en `rec_type_code`. El asistente sigue sin elegir, sin listar códigos a
 * mano y sin respaldo: solo transporta lo que contestó la familia.
 */

/**
 * Accepts a base64-encoded file, saves to Drive, writes a recFiles row.
 *
 * DL-R09 / DL-R13: documents now live in the rec* module (canonical):
 *   - recFiles row with status='ACTIVE', origin='WIZARD',
 *     origin_reference=enrollment_group_id (so submit can find pre-submit
 *     uploads of this session). El `rec_type_code` viaja SOLO cuando la familia
 *     lo eligió en el paso 6 (a partir del segundo tipo marcado «lo aporta la
 *     familia»); el asistente nunca lo decide ni lo inventa, y quién es
 *     admisible lo dice el catálogo del tenant dentro del KMS (DL-R16) — ver el
 *     bloque «EL TIPO DE DOCUMENTO LO PONE EL CATÁLOGO» aquí arriba.
 *   - recScopes are NOT written here. The canonical scope_type for admissions
 *     ('enr_admission_school' per config/kis/recScopeTypes_T.json) targets
 *     enrEnrollments.enrollment_id, which does not exist pre-submit. Scopes
 *     are materialised by submitEnrollmentSession_, one per applicant enrollment.
 *
 * Idempotency: an upload_idempotency_token (generated by the frontend per
 * file selection) avoids duplicate recFiles rows on retry. If a row already
 * exists with that token, return it.
 *
 * Accepts either `enrollment_group_id` or the legacy `application_id` alias.
 * Post-submit uploads (rare — most uploads happen pre-submit at Step6) pass
 * enrollment_id directly; in that case the primary scope is written immediately.
 *
 * @param {Object} p - { enrollment_id?|enrollment_group_id?|application_id?,
 *                       base64, mimeType, filename, description?,
 *                       upload_idempotency_token? }
 * @returns {{ file_id: string, document_id: string }}
 *   (document_id is a legacy alias = file_id, kept for frontend compat)
 *   CLI 82 / KAL-NEW-5: drive_url removed — read-back is served on-demand via
 *   getDocument_ (proxy de bytes), never a public Drive link.
 */
/**
 * 18.bis.95 · ¿LA FICHA DEL DOCUMENTO QUEDÓ ESCRITA?
 *
 * A diferencia de los seis guardados que ENCOLAN (18.bis.84), `enr.persistUploadedDocument` es
 * SÍNCRONO: escribe `recFiles` y `recScopes` en el acto y **dice cómo le fue** —
 * `{ok:true, file_persisted, scope_persisted, file_id}` (`kis-app kms-server/enr/
 * wizard-gateway.gs:567`, `:586`, `:590`). Hasta hoy el asistente tiraba esa respuesta y
 * confirmaba igual. Los bytes SÍ están en Drive (los sube este mismo fichero, antes de
 * llamar al KMS), pero **sin la ficha, el documento no existe para nadie**: no lo ve el
 * colegio ni la familia al recargar. Confirmarlo era la mentira.
 *
 * DOS CASOS, y NO son el mismo — de ahí dos códigos:
 *   · `file_persisted !== true` → la ficha NO se escribió (rechazo silencioso P72). El
 *     documento no consta en ninguna parte ⇒ **volver a subirlo es lo correcto**.
 *   · `scope_persisted === false` → la ficha SÍ está (el colegio la ve por el expediente),
 *     pero **no quedó enganchada al alumno**. Volver a subir crearía un duplicado, así que
 *     el texto NO invita a reintentar: pide avisar al colegio.
 *
 * `scope_persisted === null` (o ausente) NO es un fallo: es que no se intentó ningún
 * enganche. Es el caso NORMAL de la familia — `recScopeRow` solo se construye cuando llega
 * `enrollment_id`, que hoy no manda ningún cliente vivo (medido el 2026-08-10:
 * `frontend/src/pages/steps/Step6Documents.jsx:66` no lo envía) porque los enganches los
 * materializa `submitEnrollmentSession_` al enviar.
 *
 * FALLA HACIA CERRADO A PROPÓSITO: si la respuesta no trae `file_persisted`, tampoco consta
 * que se escribiera, y confirmar sería exactamente el defecto que esto quita. El KMS lo
 * devuelve SIEMPRE en su único camino de éxito (los demás lanzan, y `kmsProxy_` propaga).
 *
 * @param {Object} respuestaKms lo que devolvió `enr.persistUploadedDocument`.
 * @returns {?{code: string, message: string}} null si la ficha consta escrita y enganchada.
 * @private
 */
function _veredictoDeLaSubida_(respuestaKms) {
  var r = respuestaKms || {};
  // ★ CLI 470 — EL PRIMER CASO ES QUE NO HAYA BYTE, y va primero porque es el peor: sin
  // contenido no hay documento, aunque su ficha esté escrita. Este proceso ya NO tiene cómo
  // guardarlo (se quedó sin permiso de Drive a propósito), así que lo único honesto es
  // NOMBRARLO. ⛔ Se exige el `true` EXPLÍCITO: un KMS que todavía no conozca el campo
  // devuelve `undefined` y eso NO es «sí» — ése es exactamente el caso en que el byte se
  // perdería sin que nadie lo dijera. El texto pide reintentar porque reintentar es seguro:
  // la subida es idempotente por `upload_idempotency_token`.
  if (r.bytes_recibidos !== true) {
    return {
      code: 'DOCUMENTO_SIN_CONTENIDO',
      message: 'El colegio no ha podido guardar el archivo: vuelve a intentarlo. Si sigue sin ' +
               'funcionar, avisa al colegio.',
    };
  }
  if (r.file_persisted !== true) {
    return {
      code: 'DOCUMENTO_NO_REGISTRADO',
      message: 'El archivo se subió pero no quedó registrado en la solicitud: vuelve a intentarlo.',
    };
  }
  if (r.scope_persisted === false) {
    return {
      code: 'DOCUMENTO_SIN_VINCULAR',
      message: 'El documento se guardó pero no se pudo asociar a la solicitud. No lo vuelvas a subir: avisa al colegio.',
    };
  }
  // DL-R17 — TERCER caso, y por la MISMA razón que los dos de arriba: con el archivo por
  // fecha, de quién es el documento no se deduce de dónde está guardado — solo consta si esa
  // fila se escribió (DL-R20). Si la familia dijo «este es el informe de Lucía» y ese vínculo
  // no quedó, el documento está pero no significa nada, y confirmarlo sería la misma mentira.
  // Volver a subirlo DUPLICARÍA (la ficha sí está) ⇒ el texto pide avisar al colegio.
  // `personas_pedidas === 0` es el caso normal de «de la solicitud»: no hay nada que fallar.
  if (r.personas_pedidas > 0 && r.personas_persisted !== r.personas_pedidas) {
    return {
      code: 'DOCUMENTO_SIN_DUENO',
      message: 'El documento se guardó pero no ha quedado registrado de quién es. No lo vuelvas a subir: avisa al colegio.',
    };
  }
  return null;
}

/**
 * DL-R17 · DE QUIÉN ES ESTE DOCUMENTO — y la REGLA DE REPARTO POR DEFECTO, en el servidor.
 *
 * El paso 6 pregunta de quién es cada archivo: **de la solicitud**, o de **una o varias
 * personas concretas** de la solicitud. Con el archivo por fecha (DL-R01), esa declaración es
 * el ÚNICO mapa que dice a quién pertenece el papel (DL-R20): sin ella el fichero existe y no
 * significa nada.
 *
 * ⛔ **LOS DOCUMENTOS SIN PERSONA ASIGNADA VAN AL TUTOR QUE LOS SUBIÓ.** Es la regla de reparto
 * por defecto, DECLARADA: no se quedan sin dueño ni se etiquetan en todos. Y vive AQUÍ, en el
 * servidor, no en el navegador — un cliente que no mande el campo (o una versión vieja de la
 * pantalla en la pestaña de alguien) obtiene exactamente el mismo reparto.
 *
 * «De la solicitud» es una respuesta EXPLÍCITA, no la ausencia de respuesta: llega como
 * `de_quien = 'SOLICITUD'` y significa «no lo cuelgues de ninguna persona». Sus etiquetas son
 * las del expediente, que estampa el envío (`submitEnrollmentSession_`). Por eso NO se le
 * aplica el reparto por defecto: la familia ya contestó.
 *
 * Quién es «el tutor que lo subió» lo resuelve el ÚNICO resolvedor que ya existe
 * (`wizardTutorAtribuible_` → `_identidadDelEnlace_` → `resolveGuardianForRecovery_`), en su
 * modo SIN respaldo (②24.bis): esto ATRIBUYE un documento a una persona, y el respaldo «el
 * tutor 1» atribuiría a un tutor un papel que subió otro. Si de verdad no consta quién opera,
 * el documento se queda como «de la solicitud» —que es lo que pasaba hasta hoy— y se REGISTRA;
 * inventar un dueño sería peor que no tenerlo.
 *
 * @param {Object} p payload del manejador (`de_quien`, `person_ids`, resume_token, `n`…).
 * @param {string} groupId expediente YA autorizado (derivado del token — KAL-4).
 * @returns {string[]} person_id de los dueños declarados. Vacío = «de la solicitud».
 * @private
 */
function _duenosDelDocumento_(p, groupId) {
  const pedidas = Array.isArray(p && p.person_ids) ? p.person_ids.filter(Boolean).map(String) : [];
  if (pedidas.length) return pedidas;
  // Respuesta explícita «de la solicitud» ⇒ no se cuelga de nadie, y el reparto NO se aplica.
  if (p && String(p.de_quien || '') === 'SOLICITUD') return [];
  const tutor = wizardTutorAtribuible_(p, groupId);
  if (!tutor) {
    Logger.log(redact_('[_duenosDelDocumento_] no consta quién opera y no se declaró dueño: ' +
      'el documento queda como «de la solicitud» (DL-R17) — no se inventa un dueño.'));
    return [];
  }
  return [tutor];
}

/**
 * DL-R16 · QUÉ ES EL DOCUMENTO — la respuesta que la familia dio en el paso 6, validada.
 *
 * Quien MANDA es el catálogo del centro, y lo resuelve el KMS en un solo sitio
 * (`rec_resolveInterestedPartyType_`): con **0** tipos marcados «lo aporta la familia» la
 * subida se rechaza con un error que NOMBRA qué configurar; con **1** lo asigna el servidor
 * («un desplegable de una opción no es elección», DL-R16) y la pantalla no pregunta nada; **a
 * partir del segundo elige la familia**, y entonces su respuesta TIENE que viajar — si no
 * viaja, el KMS rechaza con `REC_TYPE_REQUIRED` y el archivo se queda fuera.
 *
 * ⛔ Aquí NO se elige el tipo, ni se ofrece lista, ni hay respaldo: eso sería volver a decidir
 * en el cliente lo que decide el catálogo, que es exactamente el defecto que borró `'OTHER'`
 * (ver el bloque «EL TIPO DE DOCUMENTO LO PONE EL CATÁLOGO»). Lo único que pasa aquí es la
 * validación de FORMA (KAL-5 capa 1), para no gastar un viaje con basura; QUÉ códigos son
 * admisibles lo dice el KMS contra la lista viva del centro, y su rechazo es el suelo.
 *
 * La forma admitida es la MISMA que la de un identificador de fichero legible
 * (`^[A-Za-z0-9._-]{1,128}$`, sin comillas ⇒ no rompe el Selector de AppSheet). Los códigos de
 * fábrica son MAYÚSCULAS_CON_GUION_BAJO, pero el centro puede dar de alta el suyo y el KMS **no
 * le impone forma alguna** (medido el 2026-08-16: `rec_upsertRecType` solo exige que el código
 * exista y no colisione) — un validador más estricto aquí dejaría a una familia sin poder subir
 * un documento por un código perfectamente válido de su colegio. Mismo precedente que
 * `assertValidFileIdForRead_` (F-17·#10).
 *
 * @param {Object} p payload del manejador.
 * @returns {string|null} el código elegido, o `null` si la familia no eligió (0 ó 1 opción).
 * @private
 */
function _tipoDeDocumentoElegido_(p) {
  const raw = p && p.rec_type_code;
  if (raw == null || raw === '') return null;   // no eligió ⇒ lo resuelve el catálogo, en el KMS
  const v = String(raw).trim();
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(v)) {
    const err = new Error('Invalid rec_type_code: ' + JSON.stringify(raw));
    err.code = 'BAD_REQUEST';
    throw err;
  }
  return v;
}

function uploadDocument_(p) {
  // KAL-4: derive authorised group_id from resume_token; never trust the
  // payload's enrollment_group_id directly. Cross-check inside the helper.
  //
  // ★ `0º.quindecies` hallazgo (2) (2026-08-23) — LOS DOS DISCRIMINADORES DE LA COMPROBACIÓN
  // PREVIA SE PREPARAN AQUÍ, ANTES DE LA PUERTA, para que viajen pegados a ella. Son cálculo
  // PURO (leer el cuerpo y, si falta, acuñar una marca): no leen nada y no deciden nada.
  //
  // ⛔ NO SE VALIDA LA FORMA AQUÍ, y es deliberado: `assertValidUuid_` sigue donde estaba, más
  // abajo, para que el orden de los rechazos no cambie ni un ápice (hoy un `resume_token`
  // malformado se rechaza ANTES que un `enrollment_id` malformado, y así se queda). Lo que se
  // hace es NO PLEGAR lo que no tiene forma de UUID: si no la tiene, la comprobación se pide
  // aparte como siempre y el `assertValidUuid_` de abajo la rechaza igual.
  const idempotencyToken = p.upload_idempotency_token || generateUuid_();
  const enrollmentId     = p.enrollment_id || null;
  const _pareceUuid_ = function(v) { return !!v && /^[0-9a-fA-F-]{36}$/.test(String(v)); };
  const plegableSubida = (!enrollmentId || _pareceUuid_(enrollmentId)) && _pareceUuid_(idempotencyToken)
    ? { enrollment_id: enrollmentId || null, upload_idempotency_token: idempotencyToken }
    : null;

  const enrollmentGroupId = requireResumeToken_(p, { comprobarSubida: plegableSubida });
  // CLI 26 (2026-06-01) — reject uploads for submitted/abandoned groups.
  // The `enrollmentId` branch below covers post-submit uploads where a
  // specific enrollment is targeted; if that enrollment exists, the group
  // must NOT be in submitted state for the family to keep editing documents.
  // KMS-driven uploads bypass this endpoint entirely.
  assertGroupEditable_(enrollmentGroupId);
  // DL-E39 step-up gate: subir documentos del expediente es PII sensible.
  // enrollmentGroupId viene del resume_token (KAL-4), nunca del payload.
  // ②24: la marca tiene que ser del buzón que opera.
  assertStepUpFresh_(enrollmentGroupId, _identidadDelEnlace_(p, enrollmentGroupId), _huellaDePagina_(p), _discriminadorDeMarca_(p));
  // ⛔ REGLA 3 — el KMS SÍ escribe esto sin encolar, y aun así **la copia no se rehace aquí,
  // por COSTE**: los papeles se suben de uno en uno y seguidos, así que cada copia rehecha se
  // la lleva por delante el bump de la subida siguiente — N viajes al KMS de los que N-1 se
  // tiran, y todos ellos DENTRO de la espera del tutor (este manejador ya paga 2-3 viajes).
  // Lo que el paso 6 necesita después no es la hidratación, es el simulador del paso 7.
  _wzCacheInvalidate_(p && p.resume_token, 'DOCUMENTOS'); // WIZARD-CACHE: nunca stale tras un write — y `0º.quinquagies` B dice QUÉ escribió
  // ★ SEC-STEPUP (finding #55): NO re-extender la ventana por uso (P-STEPUP-SLIDING retirado — convertía 10 min en infinitos → bypass del PII-gate en recarga).
  const { base64, mimeType } = p;
  if (!base64) throw new Error('Missing base64');
  // B8/②52 (2026-09-07): `filename` viajaba tal cual del cliente hasta `Utilities.newBlob(...)`
  // y `recFiles.file_name`/`original_filename` — sin cota ni filtro de saltos de línea, a
  // diferencia de `description` (dos líneas más abajo), que ya se sanea. Mismo molde: sin
  // CR/LF/TAB (KAL-11, no contaminar logs) y con tope de longitud.
  let filename = (typeof p.filename === 'string') ? p.filename : '';
  filename = filename.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 255) || null;
  // WIZARD-DOCS (2026-06-13): adjuntador genérico. La familia describe en texto
  // libre qué es cada archivo ("informe médico", "documento personal"…). No hay
  // tipos tasados obligatorios. KAL-5: sanitizamos el texto (tope 200 chars,
  // sin CR/LF para no contaminar logs — KAL-11). Se guarda en recFiles.description.
  // appsheetEscape_ se aplica más abajo SOLO si llega a un Filter (aquí no — va a
  // un Add como valor de columna; AppSheet API v2 parametriza el body JSON).
  let uploadDescription = (typeof p.description === 'string') ? p.description : '';
  uploadDescription = uploadDescription.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200);
  // 18.bis.35 — QUÉ tipo de documento dijo la familia que es. Describir no es clasificar: la
  // casilla de texto de arriba no le asigna al papel ni su nivel de confidencialidad ni sus
  // etiquetas; el TIPO sí, y es lo único que decide quién puede verlo (DL-R16 + DL-R07).
  // Se valida la FORMA aquí y se decide el código en el catálogo, dentro del KMS.
  const tipoDeDocumento = _tipoDeDocumentoElegido_(p);
  if (enrollmentId) assertValidUuid_(enrollmentId, 'enrollment_id');

  // KAL-5: idempotency token is server-generated UUID by default; if the
  // frontend supplied one, it must match UUID shape.
  // (Se acuña arriba, antes de la puerta, para poder plegar la comprobación previa — ver el
  // bloque `0º.quindecies` del principio. La validación se queda AQUÍ, en su orden de siempre.)
  assertValidUuid_(idempotencyToken, 'upload_idempotency_token');

  // ②17 — LAS DOS COMPROBACIONES PREVIAS LAS HACE EL KMS, en una sola pregunta.
  //
  // Antes eran dos lecturas de AppSheet desde aquí: (1) ¿el expediente de alumno es de esta
  // familia? (KAL-4, sobre `enrEnrollments`) y (2) ¿este mismo envío ya se había guardado?
  // (idempotencia, sobre `recFiles`). Las dos las sirve ahora `enr.comprobarSubidaDeDocumento`,
  // con los MISMOS filtros, para que este proceso —público y anónimo— deje de necesitar la
  // credencial de AppSheet de la aplicación entera.
  //
  // Los dos fallos NO pesan igual, y se tratan igual que antes:
  //   · con `enrollment_id`, no poder comprobarlo ⇒ NO se sube (es una comprobación de
  //     acceso; antes la lectura de AppSheet también lanzaba si se caía).
  //   · sin `enrollment_id`, lo único en juego es la idempotencia ⇒ se sigue subiendo, que
  //     es lo que hacía el `catch (_)` de siempre. Como mucho se repite un documento.
  //
  // ★ `0º.quindecies` hallazgo (2) (2026-08-23) — Y AHORA LA RESPUESTA YA ESTÁ AQUÍ, sin un
  // segundo viaje. La puerta de arriba la trajo pegada a la cabecera (molde DL-E57), porque
  // `enr.comprobarSubidaDeDocumento` re-resolvía la sesión ENTERA desde cero para contestar
  // lo que la puerta acababa de contestar. **LA DECISIÓN NO SE MUEVE**: los dos fallos se
  // siguen pesando exactamente igual, unas líneas más abajo de donde se pesaban.
  //
  // ⛔ Si por lo que sea NO viene plegada (el KMS no la mandó, o los discriminadores no tenían
  // forma de UUID), se pide APARTE como siempre. Nunca se da por buena una comprobación de
  // acceso que no se ha hecho.
  let yaSubido = null;
  const plegada = plegableSubida
    ? _SUBIDA_MEMO_[_memoSubidaClave_(p.resume_token, plegableSubida)]
    : null;
  try {
    const previo = plegada || (kmsProxy_('enr.comprobarSubidaDeDocumento', {
      resume_token:             p.resume_token,
      enrollment_id:            enrollmentId || null,
      upload_idempotency_token: idempotencyToken,
    }) || {});
    if (previo && previo.ok === false) {
      // El KMS CONTESTÓ que no. Se re-lanza con su código para que el `catch` de abajo aplique
      // la MISMA decisión que aplicaba cuando esto era una llamada aparte.
      const eNo = new Error(previo.error || 'No se pudo comprobar el envío previo');
      eNo.code = previo.code || '';
      throw eNo;
    }
    yaSubido = (previo && previo.ya_subido) || null;
  } catch (eComprobar) {
    if (enrollmentId) throw eComprobar;   // fail-closed: la comprobación de acceso manda
    Logger.log(redact_('[uploadDocument_] no se pudo comprobar el envío previo — se sube igual: ' +
      ((eComprobar && eComprobar.message) || eComprobar)));
  }
  if (yaSubido && yaSubido.file_id) {
    return {
      file_id:     yaSubido.file_id,
      document_id: yaSubido.file_id, // legacy alias
    };
  }

  // === CLI 82 / KAL-NEW-5 segunda parte: validación server-side =================
  // Allowlist MIME + magic-bytes + tope de tamaño. Cierra la segunda mitad de
  // KAL-NEW-5 (el sharing era sólo la primera). Los magic-bytes se comparan a
  // nivel de BYTE (no string): Utilities.base64Decode devuelve bytes con signo
  // (Java byte[], 0xFF → -1) y getDataAsString() los mutaría con UTF-8 — un
  // JPEG/PNG válido daría un falso MIME_MAGIC_MISMATCH. Por eso enmascaramos
  // con `& 0xFF` y comparamos contra el prefijo esperado.
  const ALLOWED_MIMES = {
    'application/pdf': [0x25, 0x50, 0x44, 0x46], // %PDF
    'image/jpeg':      [0xFF, 0xD8, 0xFF],
    'image/png':       [0x89, 0x50, 0x4E, 0x47], // \x89PNG
  };
  const MAX_BYTES = 10 * 1024 * 1024; // 10 MB

  if (!ALLOWED_MIMES[mimeType]) {
    const err = new Error('UNSUPPORTED_MIME: ' + mimeType);
    err.code = 'UNSUPPORTED_MIME';
    throw err;
  }
  const decoded = Utilities.base64Decode(base64);
  if (decoded.length > MAX_BYTES) {
    const err = new Error('FILE_TOO_LARGE: ' + decoded.length + ' bytes (max ' + MAX_BYTES + ')');
    err.code = 'FILE_TOO_LARGE';
    throw err;
  }
  const expectedMagic = ALLOWED_MIMES[mimeType];
  let magicOk = decoded.length >= expectedMagic.length;
  for (let mi = 0; magicOk && mi < expectedMagic.length; mi++) {
    if ((decoded[mi] & 0xFF) !== expectedMagic[mi]) magicOk = false;
  }
  if (!magicOk) {
    const err = new Error('MIME_MAGIC_MISMATCH: declared=' + mimeType);
    err.code = 'MIME_MAGIC_MISMATCH';
    throw err;
  }

  // ── EL BYTE NO LO GUARDA ESTE PROCESO (★★ CLI 470, 2026-11-16) ─────────────
  // Aquí vivía la ÚNICA escritura a Drive del asistente: le preguntaba al KMS la carpeta
  // del día (`enr.carpetaDelArchivo`, 0º.undevicies) y creaba el fichero AHÍ con su propio
  // `DriveApp`. Como el proyecto corre `executeAs: USER_DEPLOYING`, el escaneo de una
  // familia acababa en el Drive de **la cuenta que publicó el asistente** — y para poder
  // hacerlo el manifiesto declaraba `https://www.googleapis.com/auth/drive` COMPLETO.
  //
  // ⛔ Ese permiso es RESTRINGIDO (Diego, 2026-08-11: *«Los únicos scopes que podemos
  // autorizar son sensibles, no restringidos»*), y su coste no es teórico: un restringido
  // obliga a verificar la aplicación ante Google y a pasar una **auditoría de seguridad
  // ANUAL**, por cada colegio nuevo ⇒ el alta del segundo colegio, que debe ser un botón,
  // se convierte en semanas y un trámite que no depende de nosotros
  // (`kis-app CLAUDE.md` §"RESTRICCIÓN DE DISEÑO — solo scopes SENSIBLES").
  //
  // ⛔ Y ESTRECHARLO A `drive.file` NO SERVÍA, medido: la carpeta la DICE el KMS y pertenece
  // al árbol de SU archivo, así que el asistente **no la creó** y con `drive.file` no podría
  // ni abrirla — habría roto TODA subida. La salida no era un permiso más pequeño: era no
  // tener ninguno.
  //
  // ⇒ hoy los BYTES VIAJAN AL KMS (abajo, en el mismo viaje que ya se pagaba para la ficha)
  // y el fichero lo crea la cuenta licenciada del COLEGIO, por el escritor que ya existía
  // (`rec_uploadWizardDocument_` → `rec_servicioSubirBytes_`, DL-R06/DL-S110). Este proceso
  // se queda con lo que es suyo por ser la cara pública: comprobar el tipo MIME, el número
  // mágico y el tope de tamaño (arriba) antes de gastar un viaje con basura.
  //
  // ⛔ La pregunta por la carpeta se RETIRA, no se conserva: pedir dónde va un fichero que
  // ya no se puede guardar es un viaje al KMS (~15 s en el camino de una familia) para tirar
  // la respuesta. Quién DECIDE el destino no cambia — sigue siendo el KMS, solo que ahora
  // también lo EJECUTA.
  const fileId        = generateUuid_();
  const now           = new Date().toISOString();

  // ── recFiles row (DL-R09) — P1-A: metadata VERBATIM; la escribe el KMS ───────
  // El BLOB ya está en Drive (arriba, wizard-side con el scope drive); aquí solo se
  // construye la fila de metadata (mismas columnas) que persistirá el KMS.
  const recFileRow = {
    file_id:                  fileId,
    school_id:                SCHOOL_ID,
    // QUÉ ES EL DOCUMENTO — la respuesta de la familia, CUANDO la hubo (18.bis.35, DL-R16).
    // Va solo si eligió, y solo se le pregunta a partir del SEGUNDO tipo marcado «lo aporta
    // la familia»: con 0 ó 1 no viaja nada y lo resuelve el catálogo del centro dentro del
    // KMS (`enr_wizardPersistUpload` → `rec_resolveInterestedPartyType_`), igual que hasta
    // hoy. Lo que NO puede pasar es que el asistente elija por su cuenta o invente un código
    // de respaldo — eso es lo que el servidor rechazaba con [INVALID_REC_TYPE].
    ...(tipoDeDocumento ? { rec_type_code: tipoDeDocumento } : {}),
    // ★ CLI 470 — `drive_file_id`/`drive_folder_id` YA NO VIAJAN, y no es que se hayan
    // quedado vacíos: es que este proceso **no sabe** dónde aterriza el byte ni debe saberlo.
    // Los pone el KMS al crear el fichero (y los ignora si un llamante los manda: dejar que
    // una entrada pública eligiera la carpeta sería elegir dónde acaba el papel de otro).
    file_name:                filename,
    original_filename:        filename,
    mime_type:                mimeType,
    // Los bytes EXACTOS que ya pasaron el tope y el número mágico. Antes se medía
    // `blob.getBytes().length` sobre el blob que se subía; es el mismo número, sin el blob.
    file_size_bytes:          decoded.length,
    // `file_hash_sha256` es REQUERIDA en recFiles: mandarla en `null` (o no mandarla)
    // hace que AppSheet rechace la fila ENTERA con HTTP 400 y `db_insert` lance
    // DB_ERROR — es decir, TODA subida de documento de una familia fallaba. Medido el
    // 2026-08-02 con `manual_capturarErrorSubida` (kis-app), columna a columna.
    // Se calcula aquí porque es aquí donde están los bytes: `decoded` ya pasó el límite
    // de tamaño y la comprobación de número mágico, así que es exactamente el
    // contenido que se acaba de subir a Drive.
    file_hash_sha256:         sha256Hex_(decoded),
    status:                   'ACTIVE',
    upload_idempotency_token: idempotencyToken,
    origin:                   'WIZARD',
    origin_reference:         enrollmentGroupId || enrollmentId,
    document_date:            null,
    signed_at:                null,
    // WIZARD-DOCS: texto libre del adjuntador genérico (qué es el archivo).
    description:              uploadDescription || null,
    language:                 null,
    was_originally_paper:     false,
    created_at:               now,
    created_by:               'SYSTEM:WIZARD',
    updated_at:               now,
    updated_by:               'SYSTEM:WIZARD',
  };

  // ── Primary scope (only if we already have an enrollment_id) ───────────────
  // Pre-submit uploads (enrollment_id == null) defer scopes to submitEnrollmentSession_.
  const recScopeRow = enrollmentId ? {
    scope_id:                generateUuid_(),
    school_id:               SCHOOL_ID,
    file_id:                 fileId,
    scope_type_code:         'enr_admission_school',
    scope_target_id:         enrollmentId,
    is_primary:              true,
    shortcut_drive_file_id:  null,
    created_at:              now,
    created_by:              'SYSTEM:WIZARD',
    updated_at:              now,
    updated_by:              'SYSTEM:WIZARD',
  } : null;

  // ── P1-A: recFiles + recScope → KMS (único escritor). El wizard anónimo ya NO
  // escribe recFiles/recScopes directo. KAL-4: grupo del resume_token; school_id +
  // origin_reference forzados server-side. Síncrono (mirror de enr_persistDocument_).
  // DL-R17 — DE QUIÉN es el documento. La regla de reparto por defecto ya se aplicó arriba
  // (`_duenosDelDocumento_`, en el servidor). El KMS comprueba que cada persona es de ESTE
  // expediente (KAL-4) y escribe una fila de `recScopes` por cada una.
  const duenos = _duenosDelDocumento_(p, enrollmentGroupId);

  // ★ CLI 470 — LOS BYTES VAN EN ESTE MISMO VIAJE. No es un viaje nuevo: es el que ya se
  // pagaba para la ficha, con `base64` dentro. El KMS crea el fichero con la cuenta del
  // COLEGIO antes de escribir la ficha, así que o están las dos cosas o no está ninguna.
  //
  // Lo que eso pesa, medido sobre los topes que este mismo manejador ya aplica: `MAX_BYTES`
  // son 10 MB y base64 los infla ×4/3 ⇒ como mucho ~13,4 MB de cuerpo, muy por debajo del
  // tope de `UrlFetchApp` (50 MB por petición). Es el MISMO contenido que ya viajaba del
  // navegador a este proceso, ahora un salto más — y es el salto que convierte el fichero en
  // uno del COLEGIO.
  const persistencia = kmsProxy_('enr.persistUploadedDocument', {
    resume_token:        p.resume_token,
    base64:              base64,
    rec_file:            recFileRow,
    rec_scope:           recScopeRow,
    rec_scope_personas:  duenos,
  });

  // 18.bis.95 — LA RESPUESTA DEL KMS SE MIRA. Este endpoint es SÍNCRONO y dice si la ficha
  // quedó escrita; tirar ese dato y devolver `{file_id}` era confirmarle a la familia una
  // subida que podía no constar en ninguna parte. El veredicto vive en UN solo sitio
  // (`_veredictoDeLaSubida_`), que es también el que distingue los dos casos.
  const problemaDeLaSubida = _veredictoDeLaSubida_(persistencia);
  if (problemaDeLaSubida) {
    Logger.log(redact_('[uploadDocument_] ' + problemaDeLaSubida.code +
      ' — la ficha del documento no consta escrita en el KMS (file_persisted=' +
      String(persistencia && persistencia.file_persisted) + ', scope_persisted=' +
      String(persistencia && persistencia.scope_persisted) + ')'));
    const errSubida = new Error(problemaDeLaSubida.message);
    errSubida.code = problemaDeLaSubida.code;   // doPost → HTTP 200 {ok:false,error:{code,message}}
    throw errSubida;
  }

  // ★ CLI 470 — el identificador que vuelve es el que CONSTA escrito. Es el mismo que se
  // acuñó arriba salvo en un caso: la rama idempotente del escritor del KMS devuelve la ficha
  // que YA existía con este mismo token de envío, y la fila del paso 6 tiene que apuntar a
  // ésa. Sin `file_id` en la respuesta (un KMS viejo) se usa el propio, como siempre.
  const fileIdEscrito = (persistencia && persistencia.file_id) || fileId;
  return {
    file_id:     fileIdEscrito,
    document_id: fileIdEscrito, // legacy alias for frontends still reading document_id
  };
}

/**
 * CLI 82 / KAL-NEW-5 / Anexo A Opción A: proxy de bytes de un documento.
 *
 * El frontend llama getDocument({resume_token|signing_token, file_id}) y recibe
 * los bytes base64. El backend (manifest executeAs: USER_DEPLOYING → corre con
 * la identidad y el scope `drive` completo del dueño) lee el fichero PRIVADO de
 * Drive y lo entrega él mismo. Los ficheros ya NO son públicos (el sharing
 * público se eliminó en uploadDocument_ y generateConsentPdf_).
 *
 * Acepta los DOS gates canónicos del wizard (ver CLAUDE.md §"Dos bearer tokens
 * canónicos del wizard"):
 *   - resume_token  → flujo /apply (familia pre-firma). Grupo vía requireResumeToken_.
 *   - signing_token → flujo /sign (guardian firmante post-AD). Grupo vía requireSigningToken_.
 *
 * ⚠️ Guard IDOR de LECTURA obligatorio: como el backend corre como dueño puede
 * leer CUALQUIER fichero del dueño. Verificamos que el recFiles del file_id
 * pertenece al grupo del token (origin_reference == groupId). Sin esa
 * comprobación esto sería un IDOR de lectura de todo Drive. Mismo patrón KAL-4
 * aplicado a la lectura (CLAUDE.md §"IDOR — token enforcement obligatorio").
 *
 * DOC-BYTES (decisión Diego 2026-06-11, finding #56): el blob es EL camino canónico
 * (drive_view_url retirada de los members del KMS — los ficheros NO están compartidos
 * por enlace y NO deben estarlo). El response propaga además `sha256` (hex sobre los
 * bytes EXACTOS servidos), `mime_type` y `size_bytes`. Invariante: ese mismo PDF
 * (mismo sha256) es el que recibe Click & Sign — el hash permite verificar la
 * identidad documento-mostrado == documento-firmado.
 *
 * @param {{ resume_token?: string, signing_token?: string, file_id: string }} p
 * @returns {{ filename: string, mimeType: string, mime_type: string, base64: string, sha256: string|null, size_bytes: number|null }}
 */
function getDocument_(p) {
  // ── Gate dual: resume_token (/apply) O signing_token (/sign) ────────────────
  // El enrollment_group_id autorizado se deriva SIEMPRE del token server-side,
  // NUNCA del payload (KAL-4 IDOR).
  let groupId;
  let usedSigningToken = false;
  let kmsSigningToken = null;   // IDENTITY-COMPLETION (#30): signing_token a usar para el
                                // proxy KMS de PDFs de firma — del payload (compat) o
                                // resuelto SERVER-SIDE del grupo+guardian (resume_token).
  let resolveKmsSigningToken = function () { return null; }; // lazy (resume_token path)
  if (p && p.resume_token) {
    // PERF V2 (2026-06-12, puerta <5s de SPEC-WIZ-WARMUP-V2): el gate KAL-4 pagaba
    // una lectura AppSheet (~2,5-5s) POR CADA documento servido — con el bundle ya
    // caliente era el coste dominante del e2e (8,5/6,8s medidos). Memo de LECTURA
    // (precedente #65/#67b: requireSignerIdentity_/token lazy, TTL 300s, solo
    // lecturas): getDocument_ sirve bytes YA autorizados, el step-up gate (ventana
    // dura 10 min) sigue aplicando en vivo más abajo, y los handlers de MUTACIÓN
    // siguen en requireResumeToken_ live sin memo.
    groupId = requireResumeTokenMemo_(p);
    // IDENTITY-COMPLETION (#30): los PDF del paquete de firma (Carta/Contrato) los genera
    // y guarda el KMS (origin_reference='signing_package:…', NO el grupo) → el read local
    // de abajo NO los encuentra. Para servirlos bajo resume_token (sesión que sobrevive a
    // F5/incógnito), resolvemos el signing_token del guardian SERVER-SIDE: el `n` (email_id
    // del enlace, IDENTITY-FROM-LINK) → email → guardian → resolveGuardianSigningContext_,
    // y proxyamos al KMS igual que el flujo signing_token. KMS INTACTO: sigue recibiendo un
    // signing_token válido. Resolución LAZY: solo si el read local falla (es un PDF de firma,
    // no un documento subido por la familia) — sin coste en el path común de previews /apply.
    // ★ CLI 468 — EL HIJO QUE EL TUTOR TIENE ELEGIDO EN EL TRAMO 8-11, por el criterio ÚNICO
    // (`_hijoElegidoDelPayload_`: KAL-5 capa 1, forma mala ⇒ AUSENTE). Decide las DOS cosas de
    // abajo —qué sesión se resuelve y bajo qué clave se memoiza— y las decide JUNTAS: meterlo
    // en una sola daría justo la mezcla que este cambio viene a cerrar.
    const selDoc = _hijoElegidoDelPayload_(p);
    resolveKmsSigningToken = function () {
      try {
        // IDENTITY-FROM-LINK: la identidad sale del `n` (email_id) del enlace, resuelto
        // server-side contra el grupo del token (effectiveRecoveredEmail_ nueva firma:
        // (clientEmail, groupId, nParam)). recovered_email es compat secundario.
        const effEmail = effectiveRecoveredEmail_(p && p.resume_token, p && p.recovered_email, p && p.n);
        const guardianId = effEmail ? resolveGuardianForRecovery_(p && p.resume_token, effEmail) : null;
        if (!guardianId) return null;
        // PERF (log real Diego 20:32 — getDocument 37-40s e2e): esta resolución del
        // signing_token quedó fuera del memo @166 y pagaba la cadena completa por
        // CADA documento. Memo ScriptCache TTL 300s — SOLO para este camino de
        // LECTURA (servir bytes); el KMS re-valida el token + IDOR en vivo por
        // llamada (KAL-4) y el ACTO de firma no pasa por aquí (P222 intacta).
        const cache = CacheService.getScriptCache();
        const memoKey = _claveMemoTokenDeFirma_(groupId, guardianId, selDoc);
        const hit = cache.get(memoKey);
        if (hit) return hit;
        // ②17: las filas de firma las sirve el KMS, acotadas al expediente del token.
        // Sin ellas → null, y el llamante degrada igual que antes (no hay PDF de firma
        // que servir por esta vía).
        // ★ CLI 468 — LA SESIÓN QUE SE RESUELVE ES LA DEL HIJO ELEGIDO, no la primaria. Hasta
        // aquí este camino llamaba al resolvedor SIN el quinto argumento ⇒ `_elegirSesionDeFirma_`
        // caía a la PRIMERA sesión viva y, con dos hermanos admitidos, el paquete cuyos bytes se
        // servían era el del PRIMERO: el segundo revisaba la carta y el contrato de su hermano.
        // ⛔ KAL-4 intacta: el expediente lo sigue derivando el enlace (`requireResumeTokenMemo_`,
        // arriba) y la selección SOLO escoge entre las sesiones de ESA solicitud; una que no case
        // ninguna viva degrada a la primaria, que es el criterio de `_elegirSesionDeFirma_` y no
        // se toca.
        const firmaDoc = _datosDeFirmaDelExpediente_(p && p.resume_token);
        const sctxSign = firmaDoc
          ? resolveGuardianSigningContext_(groupId, guardianId, firmaDoc.sessions, firmaDoc.signersBySession, selDoc)
          : null;
        const tok = (sctxSign && sctxSign.signing_token) || null;
        if (tok) cache.put(memoKey, tok, 300);
        return tok;
      } catch (eSign) { return null; }
    };
  } else if (p && p.signing_token) {
    const sctx = requireSigningToken_(p);
    groupId = sctx.enrollment_group_id;
    usedSigningToken = true;
    kmsSigningToken = sctx.signing_token;
  } else {
    const err = new Error('resume_token or signing_token required');
    err.code = 'BAD_REQUEST';
    throw err;
  }
  if (!groupId) {
    const err = new Error('Unauthorized: token resolved to no group');
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  // DL-E39 step-up gate: servir el documento en CLARO (bytes) revela PII.
  // groupId ya viene del token (resume_token o signing_token), nunca del payload.
  // ②24: la marca tiene que ser del buzón que opera.
  assertStepUpFresh_(groupId, _identidadDelEnlace_(p, groupId), _huellaDePagina_(p), _discriminadorDeMarca_(p));
  // ★ SEC-STEPUP (finding #55): NO re-extender la ventana por uso (P-STEPUP-SLIDING retirado — convertía 10 min en infinitos → bypass del PII-gate en recarga).

  const fileId = p.file_id;
  // F-17·#10 (2026-06-11): lectura tolera ids legacy semánticos (no-UUID) — validador
  // relajado + whitelist (sin comillas) + appsheetEscape_ abajo. NO usar assertValidUuid_
  // aquí: rechazaba `file-kis-admission-letter-2026-001` antes del lookup (Hallazgo #10).
  assertValidFileIdForRead_(fileId, 'file_id');

  // WIZARD-CACHE (2026-06-12) — cache-first POST-GATES (token + step-up YA corrieron;
  // el cache solo cambia el ORIGEN de los bytes, no salta ningún gate). Keyed por el
  // resume_token validado (KAL-4): un doc cacheado por el warm bajo el token X solo se
  // sirve al portador de X; la rotación del token invalida gratis. El camino vivo
  // (read local + proxy KMS) queda INTACTO como fallback.
  if (p && p.resume_token) {
    try {
      const wzDocT0 = Date.now();
      const wzDocKey = _wzCacheKey_('doc', fileId);
      const wzDocRaw = _wzCacheGetChunked_(CacheService.getScriptCache(), wzDocKey);
      if (wzDocRaw) {
        const dC = JSON.parse(wzDocRaw);
        // V2.4 — KAL-4: la clave ya no lleva token; la entrada guarda g=group_id de
        // ORIGEN y solo se sirve si coincide con el grupo del CALLER (derivado de su
        // token, post-gate). Mismatch → MISS → camino vivo (que re-valida pertenencia).
        if (dC && dC.base64 && dC.g === groupId) {
          Logger.log('[WZCACHE] HIT doc token=' + String(p.resume_token).slice(0, 8) +
                     '… file=' + String(fileId).slice(0, 8) + '… ms=' + (Date.now() - wzDocT0));
          return {
            filename:   dC.filename || null,
            mimeType:   dC.mime_type || dC.mimeType || null,
            mime_type:  dC.mime_type || dC.mimeType || null,
            base64:     dC.base64,
            sha256:     dC.sha256 || null,
            size_bytes: (typeof dC.size_bytes === 'number') ? dC.size_bytes : null,
          };
        }
      }
    } catch (eWzDoc) { /* best-effort → camino vivo intacto */ }
  }

  // P-DOCS: los PDF del paquete de firma (Carta/Contrato) los genera el KMS y viven en SU
  // Drive. En el flujo /sign (signing_token) proxyamos la lectura de bytes al KMS (dueño de
  // los ficheros), que re-valida el signing_token + IDOR server-side (KAL-4).
  // ★ CLI 470 — y los documentos que sube la familia en /apply (resume_token) **también los
  // sirve el KMS** desde hoy: este proceso se quedó SIN permiso de Drive, así que ya no hay
  // «lectura local» que valga. Lo único que distingue las dos ramas es por qué puerta entra
  // cada una, no quién tiene los bytes.
  // Flujo signing_token (compat): proxy directo al KMS con el token del payload.
  if (usedSigningToken) {
    const d = kmsProxy_('enr.serveSigningDocument', { signing_token: kmsSigningToken, file_id: fileId });
    return {
      filename:   d.filename || null,
      mimeType:   d.mime_type || d.mimeType || null,
      mime_type:  d.mime_type || d.mimeType || null,
      base64:     d.base64,
      // DOC-BYTES: hash/size calculados por el KMS sobre los bytes EXACTOS servidos
      // (mismo sha256 que el PDF que recibe Click & Sign).
      sha256:     d.sha256 || null,
      size_bytes: (typeof d.size_bytes === 'number') ? d.size_bytes : null,
    };
  }

  // ── Guard IDOR de lectura: el recFiles debe pertenecer al grupo del token ───
  // ②17: la fila la sirve el KMS (`enr.ficheroDelExpediente`), con el MISMO filtro
  // —`file_id` + `origin_reference` = el expediente del token— y proyectando solo los
  // cuatro campos que hacen falta para servir los bytes. Así este proceso —público y
  // anónimo— deja de leer `recFiles` con la credencial de AppSheet de la aplicación entera.
  //
  // Se distinguen las DOS respuestas, y la diferencia importa: «no está» sigue cayendo al
  // camino del paquete de firma (que es lo que hacía antes), mientras que «no se pudo
  // preguntar» LANZA — como lanzaba la lectura de AppSheet si se caía. Degradar un fallo a
  // «no está» le contestaría «no es tuyo» a una familia que sí es la dueña del documento.
  // ★ CLI 470 — Y LOS BYTES VIENEN EN LA MISMA RESPUESTA: este proceso ya no puede leer Drive.
  const consulta = _ficheroDelExpediente_(p && p.resume_token, fileId, true);
  if (!consulta.ok) {
    const errLect = new Error('No se pudo leer el documento del expediente.');
    errLect.code = 'INTERNAL_ERROR';
    throw errLect;
  }
  const row = consulta.fila;
  if (!row) {
    // IDENTITY-COMPLETION (#30): no es un documento subido por la familia (origin_reference
    // != grupo). Si bajo resume_token resolvemos (LAZY) un signing_token server-side, es un
    // PDF del paquete de firma (Carta/Contrato, origin_reference='signing_package:…') → lo
    // sirve el KMS (su dueño), que re-valida el signing_token + IDOR (KAL-4). KMS INTACTO.
    const lazyKmsToken = kmsSigningToken || resolveKmsSigningToken();
    if (lazyKmsToken) {
      const d = kmsProxy_('enr.serveSigningDocument', { signing_token: lazyKmsToken, file_id: fileId });
      // WIZARD-CACHE write-through (best-effort): la siguiente lectura del mismo doc
      // bajo este token sirve de cache (preview + reentradas), sin re-pagar el proxy.
      try {
        if (p && p.resume_token && d && d.base64) {
          _wzCachePutChunked_(CacheService.getScriptCache(),
            _wzCacheKey_('doc', fileId),
            JSON.stringify(Object.assign({ g: groupId }, d)), 21600);
        }
      } catch (eWzWt) { /* best-effort */ }
      return {
        filename:   d.filename || null,
        mimeType:   d.mime_type || d.mimeType || null,
        mime_type:  d.mime_type || d.mimeType || null,
        base64:     d.base64,
        // DOC-BYTES: mismo sha256 que el PDF que recibe Click & Sign (lo calcula el KMS).
        sha256:     d.sha256 || null,
        size_bytes: (typeof d.size_bytes === 'number') ? d.size_bytes : null,
      };
    }
    Logger.log(redact_('[getDocument_] UNAUTHORIZED file=' + fileId + ' group=' + groupId));
    const err = new Error('Unauthorized: file not in token group');
    err.code = 'UNAUTHORIZED';
    throw err;
  }
  if (!row.drive_file_id) {
    const err = new Error('Document has no drive file');
    err.code = 'NOT_FOUND';
    throw err;
  }

  // ★★ CLI 470 (2026-11-16) — LOS BYTES LOS SIRVE EL KMS, Y YA VIENEN EN LA MANO.
  //
  // Aquí vivía `DriveApp.getFileById(row.drive_file_id).getBlob()`: la ÚNICA lectura de Drive
  // de este proceso, y la segunda razón por la que su manifiesto declaraba el permiso `drive`
  // COMPLETO —RESTRINGIDO— con el coste de auditoría ANUAL por colegio nuevo que eso arrastra
  // (`kis-app CLAUDE.md` §"RESTRICCIÓN DE DISEÑO — solo scopes SENSIBLES").
  //
  // Y el camino bueno ya estaba escrito en el `catch` de esta misma rama desde el 2026-06-11:
  // *«Doctrina thin-client (decisión Diego, blob KMS→wizard): … el fallback es SIEMPRE el
  // proxy al KMS (dueño de los ficheros)»*. Lo que faltaba no era la doctrina: era que el KMS
  // pudiera servir **un documento que sube una familia** bajo `resume_token` —su único
  // servidor de bytes, `enr.serveSigningDocument`, exige un `signing_token` que una familia
  // que aún no ha enviado NO TIENE—. Desde hoy lo sirve `enr.ficheroDelExpediente` con
  // `con_bytes`, por la MISMA puerta y el MISMO filtro que ya traía esta fila (KAL-4).
  //
  // ⛔ CERO VIAJES NUEVOS: los bytes llegaron dentro de la respuesta que ya se pedía arriba.
  if (row.base64) {
    const resultado = {
      filename:   row.file_name,
      mimeType:   row.mime_type,
      mime_type:  row.mime_type,
      base64:     row.base64,
      // DOC-BYTES: la huella la calcula el KMS sobre los bytes EXACTOS que sirve, con el
      // MISMO criterio que `enr.serveSigningDocument` (`_enr_computeSha256Hex_`) ⇒ paridad de
      // contrato con el otro camino, y verificable por cualquier consumidor.
      sha256:     row.sha256 || null,
      size_bytes: (typeof row.size_bytes === 'number') ? row.size_bytes : null,
    };
    // WIZARD-CACHE write-through (best-effort), igual que las dos ramas del paquete de firma:
    // el visor del paso 6 vuelve a pedir el mismo documento al navegar, y sin esto cada vista
    // repetiría el viaje al KMS más la lectura de Drive. Es POST-GATE (el token y el código de
    // un solo uso ya corrieron arriba) y lleva el grupo dentro, así que no acorta ninguna
    // autorización: una entrada de otro grupo es un fallo de caché, no un acierto.
    try {
      if (p && p.resume_token && resultado.base64) {
        _wzCachePutChunked_(CacheService.getScriptCache(),
          _wzCacheKey_('doc', fileId),
          JSON.stringify(Object.assign({ g: groupId }, resultado)), 21600);
      }
    } catch (eWzWt0) { /* best-effort */ }
    return resultado;
  }

  // Los bytes NO llegaron (el KMS no los pudo traer: `row.bytes_error` nombra su código, y el
  // más probable es que la cuenta licenciada del centro no esté autorizada — DL-S110). Se
  // aplica la cadena de respaldo de SIEMPRE, sin cambiar ni un desenlace: el paquete de firma
  // si hay token resoluble, y si no el error ESTRUCTURADO (P72: ok:false, nunca HTTP 4xx).
  {
    Logger.log(redact_('[getDocument_] el KMS no entregó los bytes file=' + fileId +
      ' code=' + String(row.bytes_error || 'SIN_CODIGO') + ' — fallback proxy KMS.'));
    const fbToken = kmsSigningToken || resolveKmsSigningToken();
    if (fbToken) {
      const d = kmsProxy_('enr.serveSigningDocument', { signing_token: fbToken, file_id: fileId });
      // WIZARD-CACHE write-through (best-effort) — mismo motivo que el path lazy.
      try {
        if (p && p.resume_token && d && d.base64) {
          _wzCachePutChunked_(CacheService.getScriptCache(),
            _wzCacheKey_('doc', fileId),
            JSON.stringify(Object.assign({ g: groupId }, d)), 21600);
        }
      } catch (eWzWt2) { /* best-effort */ }
      return {
        filename:   d.filename || row.file_name || null,
        mimeType:   d.mime_type || d.mimeType || row.mime_type || null,
        mime_type:  d.mime_type || d.mimeType || row.mime_type || null,
        base64:     d.base64,
        sha256:     d.sha256 || null,
        size_bytes: (typeof d.size_bytes === 'number') ? d.size_bytes : null,
      };
    }
    const err = new Error('Document temporarily unavailable');
    err.code = 'DOC_UNAVAILABLE';
    throw err;
  }
}

/**
 * SHA256 hex (64 chars) de un array de bytes. DOC-BYTES 2026-06-11 — mismo
 * encoding que `_enr_computeSha256Hex_` del KMS (kms-server/enr/signing-status.gs).
 * @param {number[]} bytes
 * @returns {string}
 */
function sha256Hex_(bytes) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes);
  const hex = [];
  for (let i = 0; i < digest.length; i++) {
    const b = digest[i] < 0 ? digest[i] + 256 : digest[i];
    const h = b.toString(16);
    hex.push(h.length === 1 ? '0' + h : h);
  }
  return hex.join('');
}

var _RECAPTCHA_MEMO_ = {};   // lo que Google contestó de cada token EN ESTA EJECUCIÓN, ni un ms más

/**
 * Verifies a reCAPTCHA v3 token against Google's API.
 * ⛔ Google da por bueno un token UNA sola vez: la segunda pregunta por el mismo contesta que no.
 * Pedir el enlace con un correo nuevo cruza DOS puertas (`sendMagicLink_` y, dentro,
 * `initEnrollmentSession_`), así que sin este recuerdo la segunda rechazaba siempre: no se abría la
 * solicitud y no salía ningún correo, con la pantalla diciendo que sí. Se recuerda la RESPUESTA de
 * Google, también cuando es que no; si la red falla no se recuerda nada.
 * @param {Object} p - { token }
 * @returns {{ success: boolean, score: number, pass: boolean }}
 */
function verifyRecaptcha_(p) {
  const { token } = p;
  if (!token) throw new Error('Missing reCAPTCHA token');

  const secret   = PropertiesService.getScriptProperties().getProperty('RECAPTCHA_SECRET');
  // KAL-NEW-4: fail-closed — sin secret no se puede verificar → pass:false explícito
  // (evita la llamada de red con secret vacío que Google rechazaría igualmente).
  if (!secret) {
    return { success: false, score: 0, pass: false };
  }
  const recordado = _RECAPTCHA_MEMO_['t:' + token];
  if (recordado) return recordado;
  const response = UrlFetchApp.fetch('https://www.google.com/recaptcha/api/siteverify', {
    method:  'post',
    payload: { secret, response: token },
    muteHttpExceptions: true,
  });

  const result = JSON.parse(response.getContentText());
  return (_RECAPTCHA_MEMO_['t:' + token] = {
    success: result.success === true,
    score:   result.score || 0,
    pass:    result.success === true && (result.score || 0) >= 0.5,
  });
}

/**
 * LA VERJA PÚBLICA — el ÚNICO sitio donde se decide si una llamada ANÓNIMA puede
 * hacer trabajo caro (leer expedientes, mandar correo, crear una solicitud).
 *
 * Por qué existe en un solo sitio: este backend es `ANYONE_ANONYMOUS`, así que
 * TODA su superficie pública comparte el mismo problema, y hasta el 2026-08-09
 * la comprobación estaba COPIADA en dos manejadores y AUSENTE en el
 * tercero (`sendMagicLink_`, rama pública) — que es justamente la puerta de recuperación. Tres copias divergen; una sola no.
 *
 * FAIL-CLOSED, igual que las dos copias que sustituye (KAL-NEW-4): sin
 * `RECAPTCHA_SECRET` configurado NO se pasa (nunca se degrada a bypass), sin
 * token NO se pasa, y un fallo de red al verificar tampoco pasa.
 *
 * Devuelve un VEREDICTO en vez de lanzar, porque los tres llamantes tienen
 * contratos distintos: dos propagan el error (el cliente lo pinta) y el tercero
 * NO puede propagarlo — cualquier diferencia visible en su respuesta reabre el
 * oráculo de enumeración que `_magicLinkConstantAck_()` cierra (WIZ-ENUM).
 *
 * @param {?string} recaptchaToken token v3 que envió el cliente (puede faltar)
 * @returns {{ok: boolean, code: ?string, message: ?string}}
 * @private
 */
function _verjaPublicaVeredicto_(recaptchaToken) {
  var secret = PropertiesService.getScriptProperties().getProperty('RECAPTCHA_SECRET');
  if (!secret) {
    return { ok: false, code: 'RECAPTCHA_NOT_CONFIGURED', message: 'reCAPTCHA not configured — contact admin' };
  }
  if (!recaptchaToken) {
    return { ok: false, code: 'RECAPTCHA_MISSING', message: 'Missing reCAPTCHA token' };
  }
  var rc;
  try {
    rc = verifyRecaptcha_({ token: recaptchaToken });
  } catch (e) {
    // Fallo de red / respuesta ilegible de Google → NO se pasa (fail-closed).
    return { ok: false, code: 'RECAPTCHA_FAILED', message: 'reCAPTCHA verification failed' };
  }
  if (!rc || !rc.pass) {
    return { ok: false, code: 'RECAPTCHA_FAILED', message: 'reCAPTCHA verification failed' };
  }
  return { ok: true, code: null, message: null };
}

/**
 * Envoltorio que LANZA — para los manejadores públicos cuyo contrato SÍ propaga
 * el error al cliente. Conserva literalmente los mensajes y el `err.code` de siempre.
 *
 * @param {?string} recaptchaToken
 * @private
 */
function _asegurarVerjaPublica_(recaptchaToken) {
  var v = _verjaPublicaVeredicto_(recaptchaToken);
  if (v.ok) return;
  var err = new Error(v.message);
  if (v.code === 'RECAPTCHA_NOT_CONFIGURED') err.code = 'RECAPTCHA_NOT_CONFIGURED';
  throw err;
}

// ─── Step save helpers ────────────────────────────────────────────────────────


// NOTE: saveRelations_ DELETED 2026-06-26 (P280 dead-code). It had ZERO callers
// in the wizard — the live relations path moved to the KMS: saveStep_ → case
// 'relations' → kmsProxy_('enr.saveRelations', …). The local function was
// self-contained dead code (sysPersonRelations bidirectional insert lived here
// pre-DL-C migration). History preserved in git.

// NOTE: saveHealth_ DELETED 2026-07-12 (P1-B dead-code). It had ZERO callers —
// the live health path moved to the KMS: saveStep_ → case 'health' →
// kmsProxy_('enr.saveHealth', …) → enr_persistHealth_ (KMS is the single
// writer). The local function still wrote DIRECTLY to enrPersonFoodAllergies /
// enrPersonDietaryRequirements / enrPersonMedicalConditions (last direct enr*
// health writes in this backend). History preserved in git.

/**
 * NEAE staging capture — Paso 4 "Salud y apoyo" (DL-E16 append-only).
 *
 * Espejo del capture de salud del wizard, adaptado a NEAE (Necesidades
 * Específicas de Apoyo Educativo, RGPD Art. 9). Escribe SOLO a las tablas
 * staging `enrPersonNeae` + `enrPersonNeaeSupport` (nunca al core — el KMS
 * promociona a `neaeConditionsLog`/`neaeSupportLog` en otra ola). La familia es
 * anónima y sin identidad legal en el wizard → la declaración se captura como
 * borrador SIN firma; la atestación ocurre en la firma de matrícula (design §3).
 *
 * Seguridad (mismas capas que los demás handlers de mutación):
 *   - KAL-4 IDOR: `enrollment_group_id` derivado del `resume_token`, NUNCA del
 *     payload; cada `person_id` se valida contra las personas del grupo del token.
 *   - Edit-lock: `assertGroupEditable_` rechaza grupos ya enviados/abandonados.
 *   - KAL-5: `assertValidUuid_` + `appsheetEscape_` en todo filtro.
 *   - KAL-11: logs redactados (`redact_`).
 *
 * Código defensivo (Diego 2026-06-06 / P72): las tablas staging pueden no existir
 * todavía en AppSheet. Los writes se envuelven en try/catch — una tabla ausente
 * o un silent reject se LOGUEA (redactado) y degrada sin romper el flujo de la
 * familia y SIN fingir éxito de fila. La falta de tabla NO bloquea el paso.
 *
 * @param {Object} p - { resume_token, neae: [ { person_id, conditions:[…], supports:[…], source_locale } ] }
 */
function saveNeae_(p) {
  // KAL-4: derive the authorised group_id from resume_token; never trust the
  // payload's enrollment_group_id. The KMS re-derives the group from the token too.
  const enrollmentGroupId = requireResumeToken_(p);

  // Edit-lock defense in depth: a submitted/abandoned group is not editable by
  // the family. Throws Error{code:'NOT_EDITABLE'} → doPost maps to HTTP 200
  // {ok:false,error} (P72 structured reject, never HTTP 403).
  assertGroupEditable_(enrollmentGroupId);

  // ★ SEC WIZ-NEAE (audit 2026-07-22): los datos NEAE son PII de salud sensible del
  // menor — exigen step-up fresco (DL-E39), en paridad EXACTA con el case 'health'
  // de saveStep_ (que ya gatea persons/relations/health). Sin este gate un
  // resume_token filtrado podía escribir/enriquecer NEAE sin probar posesión del
  // buzón. KAL-4: enrollmentGroupId derivado del token, nunca del payload.
  // ②24: la marca tiene que ser del buzón que opera.
  assertStepUpFresh_(enrollmentGroupId, _identidadDelEnlace_(p, enrollmentGroupId), _huellaDePagina_(p), _discriminadorDeMarca_(p));
  // ⛔ REGLA 3 — **AQUÍ NO SE REHACE LA COPIA, Y NO ES UN OLVIDO**: el KMS ENCOLA esta
  // escritura (`{ok:true, queued:true}`) y contesta antes de escribir nada. Pedirle la copia
  // ahora traería la foto de ANTES del cambio y la archivaría sellada como nueva. Se queda
  // marcada vieja —el tutor paga el viaje— hasta que el KMS avise o el repaso la rehaga:
  // lento, pero honesto (§`_wzCopiaAlDia_`).
  _wzCacheInvalidate_(p && p.resume_token, 'SALUD'); // WIZARD-CACHE: nunca stale tras un write — y `0º.quinquagies` B dice QUÉ escribió

  const neaeData = Array.isArray(p && p.neae) ? p.neae
                 : (p && p.neae && Array.isArray(p.neae.neae) ? p.neae.neae : []);
  if (!Array.isArray(neaeData) || !neaeData.length) {
    // Nada que encolar ⇒ no hay trabajo por el que preguntar (18.bis.84).
    return { saved: true, step: 'neae', job_id: null };
  }

  // THIN-CLIENT (2026-07-12): la escritura del staging NEAE vive en el KMS (único
  // escritor con auth+validación) — espejo EXACTO del proxy de salud del case
  // 'health' de saveStep_. El wizard YA NO escribe enrPersonNeae/Support directo:
  // proxea al endpoint del KMS, que re-deriva el grupo del resume_token (KAL-4),
  // valida person∈grupo, y persiste append-only (DL-E16). Cero writes locales.
  const respuestaKms = kmsProxy_('enr.saveNeae', {
    resume_token: p.resume_token,
    neae:         neaeData,
  }) || {};

  // 18.bis.84 — igual que los demás guardados: el KMS APUNTA el trabajo y lo hace después,
  // así que este `saved: true` solo dice «aceptado», nunca «escrito». El identificador es
  // lo único que permite preguntar más tarde cómo acabó.
  return { saved: true, step: 'neae', job_id: respuestaKms.job_id || null };
}

// ENR-E6 (2026-06-06): saveInterviews_ + case 'interviews' eliminados del
// dispatcher anónimo. Las entrevistas son KMS staff-side (DL-E19), NO un step
// canónico del wizard (los 11 steps no incluyen 'interviews'); la función no
// tenía callers (0 hits frontend) y, bajo manifest ANYONE_ANONYMOUS, todo case
// es superficie de ataque sin auth. Paridad con la limpieza de case 'review'
// (KAL-NEW-3). Las entrevistas se gestionan en el KMS sobre tablas core.

// ─── Email helpers ────────────────────────────────────────────────────────────

// EMAIL-MIGRATION-2 (2026-06-25): sendInternalEmail_ ELIMINADO. Las 2 notificaciones
// staff-internas que lo usaban (sesión iniciada + magic-link no solicitado) pasaron al
// motor único del KMS vía sendViaKmsNotify_ (plantillas kis-tpl-wizard-session-started /
// kis-tpl-wizard-unsolicited-reported), y NO vuelven: aquí no se construye texto de correo.
// ★ 2026-09-05 (D123): el TRANSPORTE se ha ido otra vez, y esta vez para quedarse fuera.
// `sendAsAlias_` está RETIRADA y `gmail.send` ya no está en el manifiesto: el correo del
// colegio lo manda el KMS desde el buzón que el centro declara, en nombre de su cuenta
// licenciada. Aquí no se envía ni se construye texto de correo. (Entre el 2026-08-19 y hoy
// esta línea decía lo contrario, porque durante esa ventana era verdad.)

// NOTA (WIZARD-TERMINAL P3, 2026-06-25; ACTUALIZADA 2026-08-08): sendMagicLinkEmail_,
// sendMagicLinkMultiEmail_ y sendFamilyConfirmationEmail_ FUERON ELIMINADAS. El bloque GDPR /
// la lista multi-link / la tabla de solicitantes se pre-renderizan en helpers _kmsRender*_
// (junto a sendViaKmsNotify_).
//
// OJO — esta nota decia que el KMS gobierna "esos 3 emails + la notificacion interna de
// submit" via sendViaKmsNotify_, y se leia como si el wizard siguiera pidiendo la
// confirmacion a la familia. NO la pide. Desde el 2026-08-07 el wizard solo manda los
// CUATRO avisos de sendViaKmsNotify_ (los dos magic-link a la familia + los dos internos a
// admisiones) y el codigo de un solo uso; la lista exacta esta en el JSDoc de
// sendViaKmsNotify_. La confirmacion a la familia y los avisos del expediente los decide la
// configuracion del centro en el motor de avisos del KMS, a partir de los hitos.

// ─── Email builders ───────────────────────────────────────────────────────────

/**
 * Wraps content in a branded internal email HTML shell.
 * @param {string} subject
 * @param {string} bodyHtml
 * @returns {string} Full HTML email
 */
function buildInternalEmail_(subject, bodyHtml) {
  return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>' + subject + '</title>'
    + '<style>'
    + 'body{margin:0;padding:0;background:#f2f4f7;font-family:\'Plus Jakarta Sans\',Arial,sans-serif;color:#18222e}'
    + 'a{color:#00a19a}'
    + 'table{border-collapse:collapse;width:100%}'
    + 'td,th{padding:8px 12px;text-align:left;border-bottom:1px solid #e3e7ed}'
    + 'th{background:#f2f4f7;font-weight:600;color:#6b7c93;font-size:0.85em;text-transform:uppercase;letter-spacing:0.05em}'
    + '</style></head><body>'
    + '<table width="100%" cellpadding="0" cellspacing="0" style="background:#f2f4f7;padding:32px 0">'
    + '<tr><td align="center">'
    + '<table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.07)">'
    // Header
    + '<tr><td style="background:#ffffff;padding:20px 32px;border-bottom:3px solid #00a19a;">'
    + '<table><tr>'
    + '<td><img src="' + LOGO_URL + '" width="36" height="36" alt="KIS" style="border-radius:8px;vertical-align:middle;margin-right:12px;background:#e6f6f5;padding:4px"></td>'
    + '<td style="color:#007d77;font-size:1.15em;font-weight:700;vertical-align:middle">Kaleide International School</td>'
    + '</tr></table>'
    + '</td></tr>'
    // Body
    + '<tr><td style="padding:32px;">' + bodyHtml + '</td></tr>'
    // Footer
    + '<tr><td style="background:#f2f4f7;padding:20px 32px;font-size:0.85em;color:#6b7c93;border-top:1px solid #e3e7ed">'
    + 'KIS Admissions System &nbsp;&bull;&nbsp; '
    + '<a href="mailto:admissions@kaleide.org">admissions@kaleide.org</a> &nbsp;&bull;&nbsp; '
    + '<a href="https://www.kaleide.org">www.kaleide.org</a>'
    + '</td></tr>'
    + '</table>'
    + '</td></tr></table></body></html>';
}

/**
 * Wraps content in a family-facing branded email HTML shell.
 * @param {string} subject
 * @param {string} bodyHtml
 * @returns {string}
 */
function buildFamilyEmail_(subject, bodyHtml) {
  return buildInternalEmail_(subject, bodyHtml);
}

/**
 * Builds the HTML body for "Application Initiated" internal notification.
 */
function buildApplicationInitiatedBody_(applicationId, primaryEmail, timestamp) {
  const ts = formatTimestamp_(timestamp);
  return '<h2 style="color:#00a19a;margin-top:0">New Application Started</h2>'
    + '<table><thead><tr><th>Field</th><th>Value</th></tr></thead><tbody>'
    + '<tr><td><strong>Application ID</strong></td><td style="font-family:monospace">' + applicationId + '</td></tr>'
    + '<tr><td><strong>Primary Email</strong></td><td>' + primaryEmail + '</td></tr>'
    + '<tr><td><strong>Timestamp</strong></td><td>' + ts + '</td></tr>'
    + '<tr><td><strong>Status</strong></td><td><span style="background:#e6f6f5;color:#007d77;padding:2px 8px;border-radius:4px;font-size:0.9em">DRAFT</span></td></tr>'
    + '</tbody></table>';
}


// ─── AppSheet API helper ──────────────────────────────────────────────────────

/**
 * Parte una expresión por el operador dado, pero SOLO al NIVEL SUPERIOR: ignora los que
 * caen dentro de paréntesis o dentro de una cadena entrecomillada.
 *
 * Partir por texto plano (un `split('&&')`) rompería dos cosas reales de este backend:
 * los filtros que agrupan alternativas entre paréntesis —`(a || b) && c`, que hay— y
 * cualquier valor que contenga `&&` dentro de las comillas.
 *
 * @param {string} expr
 * @param {string} op  '&&' o '||'
 * @returns {string[]} las partes, sin espacios sobrantes y sin vacíos
 */
function wizardPartirNivelSuperior_(expr, op) {
  var partes = [], nivel = 0, comilla = false, actual = '';
  for (var i = 0; i < expr.length; i++) {
    var c = expr.charAt(i);
    if (c === '"') comilla = !comilla;
    if (!comilla) {
      if (c === '(') nivel++;
      if (c === ')') nivel--;
      if (nivel === 0 && expr.substr(i, op.length) === op) {
        partes.push(actual); actual = ''; i += op.length - 1; continue;
      }
    }
    actual += c;
  }
  partes.push(actual);
  return partes
    .map(function (p) { return p.trim(); })
    .filter(function (p) { return p.length; });
}

/**
 * Traduce un filtro estilo SQL al lenguaje de expresiones de AppSheet.
 *
 *   "columna" = "valor"   →   [columna] = "valor"
 *   a && b                →   AND(a, b)          ← FUNCIÓN, no infijo
 *   a || b                →   OR(a, b)
 *   true / false          →   TRUE / FALSE
 *
 * ── POR QUÉ ESTO NO ES UN `.replace(/&&/g,'AND')` (medido, 2026-08-03) ────────────────
 * Durante mucho tiempo lo fue, y producía `[a] = "x" AND [b] = "y"`. En AppSheet `AND` es
 * una FUNCIÓN, no un operador infijo, y esa forma **no da error**: se queda con la PRIMERA
 * condición y **descarta el resto en silencio**. Medido contra AppSheet real, sin margen:
 *
 *   · `recFiles` con `school_id` como primera condición → devolvía las 23 filas VIVAS DE LA
 *     ESCUELA (21 familias distintas) para un expediente que tenía 3. Cada familia recibía
 *     los documentos de todas las demás.
 *   · `enrEnrollmentGroups` con el email como primera condición → sin fuga (el email acota),
 *     pero las guardas se caían: `email` solo → 1 fila · `email && NOT(ISBLANK(submitted_at))
 *     && ISBLANK(abandoned_at)` infijo → 1 · la misma con `AND()` → 0. Es decir, un grupo
 *     ABANDONADO o SIN ENVIAR se trataba como «ya enviada» en `initEnrollmentSession_`.
 *
 * Un filtro inválido devolvería 0 y saltaría a la vista el primer día; éste devolvía de MÁS
 * o de menos sin quejarse. Por eso vivió tanto.
 *
 * Comprobado por `scripts/comprobar-selector-appsheet.mjs` (trabajo de integración continua),
 * que ejecuta esta misma función aislada. La batería de navegador NO cubre esto: corre contra
 * un backend simulado y nunca llega a construir un Selector.
 *
 * @param {string} filtro
 * @returns {string} la expresión en el lenguaje de AppSheet
 */
function wizardTraducirFiltro_(filtro) {
  function conv(expr) {
    expr = String(expr).trim();
    // Quita un paréntesis envolvente redundante — pero solo si de verdad envuelve al TODO.
    if (expr.charAt(0) === '(' && expr.charAt(expr.length - 1) === ')') {
      var dentro = expr.slice(1, -1);
      if (wizardPartirNivelSuperior_(dentro, '&&').length +
          wizardPartirNivelSuperior_(dentro, '||').length >= 2) expr = dentro;
    }
    var ands = wizardPartirNivelSuperior_(expr, '&&');
    if (ands.length > 1) return 'AND(' + ands.map(conv).join(', ') + ')';
    var ors = wizardPartirNivelSuperior_(expr, '||');
    if (ors.length > 1) return 'OR(' + ors.map(conv).join(', ') + ')';
    return expr
      .replace(/"(\w+)"\s*(=|!=|<=|>=|<|>)/g, '[$1] $2')
      .replace(/\btrue\b/g, 'TRUE')
      .replace(/\bfalse\b/g, 'FALSE');
  }
  return conv(filtro);
}

/**
 * Executes an AppSheet API v2 action on a table.
 * @param {string} table  - Table name
 * @param {string} action - 'Add', 'Edit', 'Find', 'Delete'
 * @param {Array}  rows   - Row objects (for Add/Edit)
 * @param {Object} selector - Optional selector options (for Find)
 * @returns {Array|null} Parsed rows array or null
 */
function appsheetRequest_(table, action, rows, selector, debugOut) {
  // DBG-TRACE: cada lectura/escritura AppSheet visible en el _dbg del frontend.
  const _dbgT0 = Date.now();
  _dbgEv_('as_call', table + '/' + action);
  const props  = PropertiesService.getScriptProperties();
  const appId  = props.getProperty('APPSHEET_APP_ID');
  const apiKey = props.getProperty('APPSHEET_ACCESS_KEY');

  if (!appId || !apiKey) throw new Error('AppSheet credentials not configured in Script Properties');

  const url  = APPSHEET_BASE_URL + appId + '/tables/' + encodeURIComponent(table) + '/Action';
  const body = { Action: action, Properties: { Locale: 'en-US' } };

  // AppSheet REST API v2 stores booleans as "TRUE"/"FALSE" strings in Google Sheets.
  // Sending JSON true/false causes silent row rejection — convert before sending.
  // null/undefined must also become "" — AppSheet silently rejects rows with JSON null values.
  const sanitize_ = (r) => {
    const out = {};
    for (const k in r) {
      const v = r[k];
      if (v === null || v === undefined) continue; // omit — AppSheet silently rejects "" on Enum/Ref columns
      else if (v === true)              out[k] = 'TRUE';
      else if (v === false)             out[k] = 'FALSE';
      else                              out[k] = v;
    }
    return out;
  };

  if (rows && rows.length > 0) body.Rows = rows.map(sanitize_);
  if (selector) {
    if (selector.Filter) {
      const expr = wizardTraducirFiltro_(selector.Filter);
      body.Properties.Selector = 'FILTER("' + table + '", ' + expr + ')';
    } else {
      body.Properties = { ...body.Properties, ...selector };
    }
  }

  const response = UrlFetchApp.fetch(url, {
    method:             'post',
    contentType:        'application/json',
    headers:            { ApplicationAccessKey: apiKey },
    payload:            JSON.stringify(body),
    muteHttpExceptions: true,
  });

  const statusCode = response.getResponseCode();
  const text       = response.getContentText();

  // KAL-11: response body can contain emails / UUIDs / PII verbatim (Add/Edit
  // echoes the row back). Redact before persisting to Stackdriver. Also trim
  // from 600 → 200 chars — enough for diagnostic HTTP errors, less surface
  // for PII to slip through the redactor.
  Logger.log('AppSheet ' + action + ' ' + table + ' → HTTP ' + statusCode + ' | ' + redact_(text.slice(0, 200)));
  if (debugOut) { debugOut.http = statusCode; debugOut.body = text.slice(0, 800); }

  if (statusCode < 200 || statusCode >= 300) {
    throw new Error('AppSheet HTTP ' + statusCode + ' on ' + table + '/' + action + ': ' + text.slice(0, 300));
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (_) {
    throw new Error('AppSheet non-JSON response on ' + table + '/' + action + ': ' + text.slice(0, 400));
  }
  if (parsed && typeof parsed.error === 'string') {
    throw new Error('AppSheet error on ' + table + '/' + action + ': ' + parsed.error);
  }
  const resultRows = parsed.Rows || parsed.rows || null;
  if ((action === 'Add' || action === 'Edit') && rows && rows.length > 0) {
    if (!resultRows || resultRows.length === 0) {
      throw new Error('AppSheet silently rejected ' + action + ' on ' + table + ' (0 rows returned). Response: ' + text.slice(0, 400));
    }
  }
  _dbgEv_('as_resp', table + ' ' + (Date.now() - _dbgT0) + 'ms');
  return resultRows || parsed || null;
}

// ─── appsheetRequestBatch_ — RETIRADO (②17, 2026-08-16) ──────────────────────
// El transporte en LOTE a AppSheet se ELIMINA: el decimotercer tramo de ②17 (el pulso de la
// admisión) se llevó a su ÚLTIMO llamante, y este proceso es PÚBLICO Y ANÓNIMO. No era solo
// código muerto — era un escritor GENÉRICO (Add/Edit/Delete sobre CUALQUIER tabla, con la
// credencial dentro) esperando a que alguien lo llamase, en el mismo fichero donde el
// invariante es que el asistente NO ESCRIBE NUNCA en AppSheet (§"El wizard NO escribe
// NINGUNA tabla AppSheet"). Lo vestigial se elimina en cuanto se detecta.
//
// Su nombre SÍ sobrevive en los tres controles del repositorio —escrituras-directas,
// personas-quitadas y verja-publica— y es DELIBERADO: ahí no es una exención que sobre, es
// la vigilancia de que no vuelva. El código retirado está en git.

// ─── PDF generation ───────────────────────────────────────────────────────────
// P262 (2026-06-25) — `generateConsentPdf_` (generaba el "Signed Consent Record" PDF en el
// submit) ELIMINADA. El wizard ya NO fabrica documentos (principio de Diego: el motor del KMS
// genera). Era REDUNDANTE con `sysConsentsLog` (KMS `enr_submitGdprConsents`, Step 9 — registro
// canónico de 24 campos por consentimiento incl. texto/versión/persona/timestamp/IP-UA + sello
// TSA) y WRITE-ONLY: ningún lector en ninguno de los dos repos lo consume. Las filas `recFiles`
// históricas con origin='WIZARD_SUBMIT' quedan intactas (no se borra dato). Ver el comentario en
// `submitEnrollmentSession_` + kis-app operational-pending §P262. (Helpers DocApp/Drive que SOLO
// usaba esta función quedan sin caller — inertes; no se borran por seguridad de blast-radius.)

// ─── Signing token resolution (Ola 4 — P37) ──────────────────────────────────

/**
 * ②17 (decimocuarto tramo, 2026-08-16) — LECTOR ÚNICO de la resolución del token de firma.
 *
 * Le pide al KMS `enr.resolveSigningToken` —ruta que YA existía y YA está declarada
 * `'public'` (`kis-app kms-server/_api.gs:75` + `:1265`, *«token-gated; signer may be a
 * family/external party»*)— lo que este fichero resolvía por su cuenta con SEIS lecturas
 * directas a AppSheet desde un proceso público y anónimo:
 *   · `sysSigningSessionSigners` + `sysSigningSessions` (`resolveSigningToken_`), y
 *   · `sysMilestones` + `sysMilestoneTypes`, DOS VECES, en los ayudantes de hitos
 *     `isMilestoneCompleted_` / `isDurableSigningMilestoneCompleted_`, hoy RETIRADOS.
 *
 * El comentario del bloque retirado se declaraba a sí mismo **«espejo VERBATIM del lector
 * canónico del KMS»** ⇒ eran DOS lectores del mismo dato, que es exactamente el anti-patrón
 * que §"Regla — refactors preservan el código probado" prohíbe. **PROHIBIDO escribir un
 * segundo**: la resolución de la firma se pide aquí y solo aquí.
 *
 * ⛔ **NO se manda ningún identificador de expediente ni el nombre de ninguna tabla.** El
 * bearer que viaja es el `signing_token`, que es la identidad de este camino (no hay
 * `resume_token` del que derivar nada: quien firma llega por su propio token). El KMS
 * resuelve firmante, sesión y expediente server-side desde la fila del token.
 *
 * ⚠️ **Devuelve TRES cosas, y hay que respetarlo** (mismo criterio que `_expedienteDelToken_`
 * y `_ficheroDelExpediente_`, que distinguen sus fallos):
 *   · `{ok:true,  resolucion:<obj>}`  → la respuesta del KMS, tal cual (válida o no válida:
 *     un `{valid:false, reason:'EXPIRED'}` es una RESPUESTA, no una avería).
 *   · `{ok:false, motivo:<msg>}`      → **no se pudo preguntar** (transporte: el KMS no
 *     responde, no está configurado, o devuelve algo ilegible).
 *
 * **Y esto CORRIGE el oro, a propósito.** El bloque retirado convertía un fallo de lectura
 * de AppSheet en `{valid:false, reason:'INVALID'}` ⇒ la familia leía *«tu enlace de firma no
 * vale»* cuando la verdad era que la base de datos no contestaba. Los dos caminos son
 * igual de CERRADOS (ninguno deja pasar a nadie), pero solo uno **nombra** el problema —
 * §"Falla hacia cerrado y NOMBRANDO". Mismo precedente que `KMS_UNREACHABLE` en la puerta.
 *
 * @param {string} token  el `signing_token` YA validado de forma por `assertValidSigningToken_`
 * @returns {{ok:boolean, resolucion:(Object|null), motivo:(string|null)}}
 * @private
 */
function _resolucionDelTokenDeFirma_(token) {
  try {
    var r = kmsProxy_('enr.resolveSigningToken', { signing_token: String(token).trim() }) || {};
    return { ok: true, resolucion: r, motivo: null };
  } catch (e) {
    var msg = (e && e.message) || String(e);
    Logger.log(redact_('[_resolucionDelTokenDeFirma_] no se pudo preguntar al KMS — ' + msg));
    return { ok: false, resolucion: null, motivo: msg };
  }
}

/**
 * Valida el `signing_token` de un tutor contra `sysSigningSessionSigners` y resuelve el
 * estado de su sesión de firma. Idempotente — solo lectura.
 *
 * ②17 (decimocuarto tramo, 2026-08-16): **ya NO lee AppSheet.** Lo resuelve el KMS por el
 * lector ÚNICO `_resolucionDelTokenDeFirma_` (ver su cabecera). Lo que se queda AQUÍ —y
 * hay que conservarlo— es la **validación de forma** del token (P211: acepta UUID v4 con
 * guiones Y `dashless` de 32 hex, porque el KMS emite los suyos así) y el **recorte de
 * `signing_url`**, que se explica abajo.
 *
 * ⛔ **`signing_url` SE RECORTA AQUÍ, en el CONSUMIDOR — y no es un detalle de estilo.**
 * El KMS SÍ lo devuelve, y hace bien: esa misma ruta la usa el panel del KMS, donde la URL
 * del proveedor es legítima. Pero CLI 81 / S5 / KAL-NEW-1 cerró que **la resolución
 * PRE-AUTENTICACIÓN no revele la URL materializada del proveedor con solo el bearer**;
 * devolverla desde aquí REABRIRÍA esa mitigación. La URL sigue llegando SOLO por
 * `initiateSigningSession_` (`session.signerUrls`), una vez el tutor ya está dentro del
 * paso S-SIGN y el token ya salió de la barra de direcciones (S4). `SigningSteps.jsx` lee
 * `signerUrls` de ahí, nunca de esta función — verificado CLI 81.
 *
 * ⭐ **Y esto arregla CUATRO divergencias medidas contra `origin/master` el 2026-08-16**,
 * todas a favor de la familia:
 *   1. **El ancla de la sesión (DL-S105 §10).** Desde ese cambio la sesión cuelga del
 *      EXPEDIENTE del alumno, no de la solicitud. El KMS traduce con el lector único
 *      `enr_signingGroupIdForSession_` antes de buscar los hitos durables; aquí se usaba
 *      `session['entity_id']` **crudo** ⇒ al tutor que YA consintió y YA revisó **se le
 *      volvía a pedir todo, cada vez**.
 *   2. **El tipo de expediente (DL-E48).** Estaba escrito a mano (`ENR_ADMISSION_SCHOOL`);
 *      el KMS usa la clase que la propia sesión de firma ya lleva escrita ⇒ en un
 *      campamento se buscaba el hito bajo una clase que no es la suya.
 *   3. **`gdpr_blocked`** se devolvía `false` a pelo («deferred per roadmap §4.5»); el KMS
 *      lo CALCULA contra `sysConsentsLog`. Cambia el comportamiento, a mejor.
 *   4. **El plazo y la invalidación por estado**: el KMS aplica el vencimiento de la sesión
 *      (`expires_at`) y el rol `INVALIDATES_SIGNING_TOKENS` del catálogo del colegio, que
 *      aquí no existían — solo se miraban tres códigos escritos a mano.
 *
 * Per roadmap §4.2 (wizard-admissions-roadmap.md) + DL-E24 §6.
 *
 * @param {{ signing_token: string }} p
 * @returns {{ valid: true, signer_id, session_id, enrollment_group_id,
 *             guardian_person_id, signer_role, signer_status, steps }
 *        | { valid: false, reason: 'INVALID'|'EXPIRED'|'REVOKED', state?: string }}
 * @throws code='KMS_UNREACHABLE' si no se pudo PREGUNTAR (transporte) — nunca se disfraza
 *         de «token inválido».
 */
function resolveSigningToken_(p) {
  if (!p || !p.signing_token) throw new Error('signing_token required');

  const token = String(p.signing_token).trim();

  // Auditoría: solo el prefijo (KAL-11) — nunca el token entero.
  Logger.log('[resolveSigningToken_] attempt token=' + token.substring(0, 8) + '...');

  // P211: el KMS emite signing_tokens dashless (32-hex); el layout estricto UUID-v4
  // (KAL-5) los rechazaba todos. assertValidSigningToken_ acepta v4-con-guiones Y
  // dashless 32-hex (sigue hex-only). Se conserva AQUÍ: rechazar la forma antes de
  // gastar un viaje al KMS es lo mismo que hacía antes de gastar una lectura.
  try {
    assertValidSigningToken_(token, 'signing_token');
  } catch (_) {
    Logger.log('[resolveSigningToken_] token format invalid');
    return { valid: false, reason: 'INVALID' };
  }

  // ②54 (2026-09-06) — el cupo va DESPUÉS de validar la forma (no gastar cache en basura)
  // y ANTES del viaje caro al KMS (mismo criterio que "Las CINCO puertas del asistente").
  _checkSigningTokenRateLimit_(token);

  const r = _resolucionDelTokenDeFirma_(token);
  if (!r.ok) {
    // No se pudo PREGUNTAR. Decirle a un tutor legítimo que su enlace de firma no vale
    // porque el KMS está caído es peor que el fallo: se nombra.
    const errK = new Error('No se pudo resolver el token de firma: ' + (r.motivo || 'KMS no disponible'));
    errK.code = 'KMS_UNREACHABLE';
    throw errK;
  }

  const res = r.resolucion || {};
  if (!res.valid) {
    const reason = res.reason || 'INVALID';
    Logger.log('[resolveSigningToken_] invalid token: ' + reason);
    const fuera = { valid: false, reason: reason };
    if (res.state) fuera.state = res.state;
    return fuera;
  }

  Logger.log(redact_('[resolveSigningToken_] valid=true signer=' + (res.signer_id || '') +
    ' group=' + (res.enrollment_group_id || '')));

  const steps = res.steps || {};
  return {
    valid:               true,
    signer_id:           res.signer_id           || null,
    session_id:          res.session_id          || null,
    enrollment_group_id: res.enrollment_group_id || null,
    guardian_person_id:  res.guardian_person_id  || null,
    signer_role:         res.signer_role         || null,
    signer_status:       res.signer_status       || null,
    steps: {
      billing_confirmed: !!steps.billing_confirmed,
      gdpr_completed:    !!steps.gdpr_completed,
      gdpr_blocked:      !!steps.gdpr_blocked,
      review_completed:  !!steps.review_completed,
      signed:            !!steps.signed,
    },
    // `signing_url` NO se copia — ver el ⛔ de la cabecera (CLI 81 / S5 / KAL-NEW-1).
  };
}

// ─── WS4 — Wizard pre-firma proxies a KMS (CLI 40, P118, GATE-D resuelto) ────
//
// Los 4 endpoints de firma (saveBillingInfo, submitGdprConsents, confirmReview,
// initiateSigningSession) son PROXIES finos al KMS con service token (patrón
// canónico fetchQuestions_, líneas ~1881-1945). El wizard family-facing es
// anónimo (`access: ANYONE_ANONYMOUS`) y NO puede llamar al KMS directamente
// — el KMS exige login Google (`Session.getActiveUser()`). Service token vía
// Script Properties `KMS_DEPLOYMENT_URL` + `QB_SERVICE_TOKEN` resuelve el
// puente anónimo↔KMS sin reimplementar lógica canónica.
//
// Cada proxy:
//   1. Valida el `signing_token` (flujo /sign) vía requireSigningToken_ (CLI 45).
//      El signing_token es el bearer canónico de las mutaciones /sign (paralelo
//      a resume_token para /apply). Resuelve signer/session/grupo server-side.
//   2. Reenvía `signing_token` al KMS (gate post-AD para Steps 8-11).
//   3. Construye envelope `{action, payload, requestId}` per contrato KMS
//      (apiCall en kms-server/_api.gs).
//   4. Devuelve la `data` del envelope (o re-lanza `error` para que el
//      wizard `doPost` lo mapee al `{ok:false, error:...}` canónico).
//
// MODO CONSERVADOR GATE-B (submitGdprConsents): un set de consentimientos por
// sesión / iniciador único, sin fan-out per-guardian. El estudio dual-parent
// (`docs/kms/research/dual-parent-question-respondent-model-2026-06.md`) sigue
// abierto — los proxies se ampliarán cuando GATE-B se resuelva.
//
// Cierra: P118 (4 endpoints firma) + HC-1 audit NIGHT-2.

/**
 * Helper común de proxy al KMS — réplica fina del patrón `fetchQuestions_`
 * (líneas ~1903-1945). Lee Script Properties, construye request al endpoint
 * `apiCall` del KMS y devuelve `envelope.data` o re-lanza `envelope.error`.
 *
 * @param {string} action — acción canónica del API_ROUTES del KMS
 *                          (`enr.saveBillingInfo`, `enr.submitGdprConsents`,
 *                          `enr.confirmReview`, `enr.initiateSigningSession`).
 * @param {Object} payload — payload del request KMS (sin envelope).
 * @returns {Object} `envelope.data` del KMS.
 * @throws {Error} con `.code` = código del KMS, `.message` = mensaje detallado.
 * @private
 */

// ─── PERF-KMS2 (2026-06-11) — timing por segmento, dueño de cada segundo ─────
// Acumulador por-ejecución (los globals GAS viven una sola execution). Los
// endpoints instrumentados adjuntan `_perf` al response SOLO si el payload trae
// `_perf:true` Y el gate del bearer (KAL-4) ya pasó — nunca timing incondicional
// al público. KAL-11: solo nombres de segmento + ms, sin PII ni tokens.
var PERF2_ = { kms_fetch_ms: null, adm: null };

// ─── DBG-TRACE (petición Diego 2026-06-12 17:05): cronología server-side por request
// para el debug log del frontend. Evento = {t: ms desde recepción, e: tipo, d: detalle
// SIN PII/tokens (KAL-11)}. doPost adjunta `_dbg` SOLO si el payload trae `_dbg:true`.
// Estado global por ejecución — seguro en GAS (una ejecución = un hilo).
var DBGT_ = { on: false, t0: 0, ev: [] };
// WIZ-ENUM residual (verificación 2026-07-28): actions ANÓNIMOS cuya propiedad de
// seguridad ES la respuesta CONSTANTE (anti-enumeración KAL-10). Para ellos el trace
// `_dbg` NO se activa NUNCA, aunque el caller lo pida: la LISTA DE EVENTOS delata el
// camino tomado y reabre justo el oráculo que cierra `_magicLinkConstantAck_`. Medido
// en producción: un email CON grupo emite `kms_call enr.renewApplicationSession` +
// `kms_call sys-public.sendNotification`; uno SIN grupo emite solo los dos Find. Es
// decir, `{"_dbg":true}` convertía el ack constante en un oráculo de existencia
// legible por cualquiera desde internet.
var DBG_ENUM_SENSITIVE_ACTIONS_ = ['sendMagicLink', 'reportUnsolicited'];

// ─── TRAZAR_ARRANQUE (docs/kms/prompts/cli-trazar-el-arranque-del-asistente.md) ─────
// Instrumentación OPT-IN para diagnosticar el retraso real de la recuperación por
// enlace: apagada por defecto (una Script Property, `TRAZAR_ARRANQUE`), sin cambio de
// comportamiento cuando está apagada. Cuando Diego la enciende, `kmsProxy_` pide al
// KMS que trace cada llamada (`payload._trazar=true`), registra una línea `[TRAZA]`
// por llamada, y ACUMULA aquí para que `hydrateSession_` pueda cerrar con un resumen
// del arranque entero. Sin PII (KAL-11): solo nombres de acción y milisegundos.
var _trazarArranqueCache_ = null; // null = sin comprobar todavía; true/false tras la 1ª lectura
function _trazarActivo_() {
  if (_trazarArranqueCache_ === null) {
    try {
      _trazarArranqueCache_ = PropertiesService.getScriptProperties().getProperty('TRAZAR_ARRANQUE') === 'true';
    } catch (eTr) { _trazarArranqueCache_ = false; }
  }
  return _trazarArranqueCache_;
}
var TRAZA_ARRANQUE_ = { llamadas: 0, sumaPared: 0, sumaSalto: 0, sumaKms: 0 };

// ─── LA TRAZA CAPTURADA (D171, 2026-09-14) ─────────────────────────────────────────
// Encender el interruptor no basta: las líneas `[TRAZA]` aterrizan en el REGISTRO DE
// EJECUCIONES del proyecto, y ese registro no se puede leer desde fuera — `clasp logs`
// necesita un `projectId` en `.clasp.json` que este proyecto no declara. Sin esto, Diego
// tendría que abrir «Ejecuciones», buscar las líneas y copiarlas a mano; y el objetivo de
// D171 es que él haga UN clic en su enlace y nada más.
//
// Por eso la traza, ADEMÁS de registrarse como siempre, se GUARDA — y se lee luego con
// `manual_trazaDelArranque()`.
//
// ⛔ SIN DATOS DE FAMILIA, y la garantía es estructural, no una promesa: se guarda
//    EXACTAMENTE la misma cadena que ya se registraba (nombres de acción, milisegundos,
//    contadores y acierto/fallo de la copia). No se compone ni un texto nuevo, así que
//    esto no puede ampliar lo que la traza enseña.
// ⛔ APAGADA, BYTE-IDÉNTICO: `_trazaApunte_` solo se alcanza desde dentro de los
//    `if (_trazarActivo_())` que ya existían, y `_trazaVolcar_()` —lo único que se añade al
//    camino de TODA petición— retorna en su primera línea si el buffer está vacío, que es
//    siempre que la traza está apagada. Ni una lectura de propiedad, ni un viaje a la caché.
// ⛔ Y EL GUARDADO NO FALSEA LO QUE MIDE: se acumula EN MEMORIA durante la petición y se
//    vuelca UNA vez al final (`finally` de `doPost`). Los `pared`/`kms`/`salto` de cada
//    línea y las sumas del resumen ya están calculados cuando se vuelca, así que el coste
//    del volcado (una lectura + una escritura de caché, ~ms) no entra en ninguna cifra
//    reportada. El candado corto es por si dos peticiones del mismo clic vuelcan a la vez:
//    sin él, la última en escribir borraría las líneas de la otra.
// ⚠️ LÍMITE HONESTO: si una ejecución muere por el tope de tiempo de Apps Script, su
//    `finally` no llega a correr y SUS líneas se pierden. Las de las demás peticiones del
//    mismo clic sí están, porque cada una vuelca la suya.
var TRAZA_CAPTURA_CLAVE_ = 'traza_arranque_capturada';
var TRAZA_CAPTURA_TTL_S_ = 1800;   // 30 min: lo que tarda un clic de Diego y un aviso
var TRAZA_CAPTURA_MAX_ = 300;      // se conservan las ÚLTIMAS; el arranque produce ~5-15
var _TRAZA_LINEAS_ = [];           // buffer de ESTA ejecución; vacío ⇒ traza apagada

/** Registra la línea como siempre Y la guarda para poder devolverla luego (D171). */
function _trazaApunte_(linea) {
  Logger.log(linea);
  try {
    var t = new Date();
    var hh = ('0' + t.getUTCHours()).slice(-2), mm = ('0' + t.getUTCMinutes()).slice(-2);
    var ss = ('0' + t.getUTCSeconds()).slice(-2), ms = ('00' + t.getUTCMilliseconds()).slice(-3);
    _TRAZA_LINEAS_.push(hh + ':' + mm + ':' + ss + '.' + ms + 'Z ' + linea);
  } catch (eAp) { /* el registro ya salió: no se rompe una petición por no poder guardar */ }
}

/** Vuelca lo apuntado en ESTA ejecución, APILÁNDOLO sobre lo que ya haya. No lanza nunca. */
function _trazaVolcar_() {
  if (!_TRAZA_LINEAS_.length) return;   // traza apagada ⇒ ni una operación más
  var lineas = _TRAZA_LINEAS_; _TRAZA_LINEAS_ = [];
  var candado = null;
  try {
    candado = LockService.getScriptLock();
    if (!candado.tryLock(10000)) {
      candado = null;
      Logger.log('[TRAZA] volcado PERDIDO: otra ejecución tenía el candado (' + lineas.length + ' líneas)');
      return;
    }
    var cache = CacheService.getScriptCache();
    var previo = _wzCacheGetChunked_(cache, TRAZA_CAPTURA_CLAVE_);
    var acum = [];
    if (previo) { try { acum = JSON.parse(previo) || []; } catch (ePr) { acum = []; } }
    acum = acum.concat(lineas);
    if (acum.length > TRAZA_CAPTURA_MAX_) acum = acum.slice(acum.length - TRAZA_CAPTURA_MAX_);
    _wzCachePutChunked_(cache, TRAZA_CAPTURA_CLAVE_, JSON.stringify(acum), TRAZA_CAPTURA_TTL_S_);
  } catch (eVo) {
    Logger.log('[TRAZA] volcado falló: ' + (eVo && eVo.message));
  } finally {
    if (candado) { try { candado.releaseLock(); } catch (eRe) {} }
  }
}

/** Lo capturado hasta ahora, o `[]`. Lectura pura: no borra y no escribe. */
function _trazaCapturada_() {
  try {
    var previo = _wzCacheGetChunked_(CacheService.getScriptCache(), TRAZA_CAPTURA_CLAVE_);
    return previo ? (JSON.parse(previo) || []) : [];
  } catch (eLe) { return []; }
}

/** Tira lo capturado. Lo llama el ON, para que cada medición empiece en limpio. */
function _trazaBorrarCapturada_() {
  try {
    var cache = CacheService.getScriptCache();
    cache.remove(TRAZA_CAPTURA_CLAVE_ + '_meta');
    for (var i = 0; i < 12; i++) cache.remove(TRAZA_CAPTURA_CLAVE_ + '_' + i);
  } catch (eBo) { /* best-effort */ }
}

// ─── ¿LA EJECUCIÓN LLEGA A TERMINAR? (MEDIDA 2 de `cli-el-timbre-y-la-respuesta-que-no-vuelve`) ──
//
// POR QUÉ EXISTE. Una de cada tres llamadas de la mañana del 2026-09-16 murió en el segundo tramo
// (el `echo` de Google), y **no se puede decir de quién es la culpa** porque no queda constancia
// de que una petición EMPIECE y ACABE:
//
//   · terminó  ⇒ el asistente hizo su trabajo y la respuesta se perdió ENTRE GOOGLE Y EL
//                NAVEGADOR. No es nuestro tiempo, y arreglar nuestro código no lo cambia.
//   · no terminó ⇒ la mataron (el tope de 6 min de Apps Script, o una excepción). Es nuestra.
//
// ⛔ LA TRAZA DE ARRIBA NO PUEDE CONTESTARLO, y por eso esto es OTRA cosa: `_trazaApunte_`
//    ACUMULA EN MEMORIA y `_trazaVolcar_` escribe **en el `finally`**. Si la ejecución muere, ese
//    `finally` no corre y sus líneas se pierden ⇒ **la ausencia no distingue «murió» de «no había
//    nada que apuntar»**. La marca de ENTRADA de aquí se escribe **YA**, antes de nada, para que
//    sobreviva a la muerte de su propia ejecución. Es la única diferencia, y es toda la medida.
//
// LAS BARANDILLAS, y ninguna es opcional:
//
// ⛔ NI UN DATO DE FAMILIA. La marca lleva **el nombre de la acción y milisegundos**, nada más.
//    Ni el correo, ni el enlace, ni el identificador de la solicitud. El identificador que casa la
//    entrada con la salida se ACUÑA AQUÍ (aleatorio, de esta petición) y no identifica a nadie:
//    no se reutiliza el `resume_token` ni ningún otro dato (KAL-11 · §"PII solo en GAS").
// ⛔ APAGADO POR DEFECTO, con la MISMA propiedad que la traza (`TRAZAR_ARRANQUE`) — no se inventa
//    una segunda. Apagado, el camino de toda petición paga **lo mismo que ya pagaba**: una lectura
//    de esa propiedad, cacheada en `_trazarArranqueCache_` para el resto de la ejecución (la misma
//    que `kmsProxy_` ya hace en toda petición que hable con el KMS).
// ⛔ NO PUEDE TUMBAR UNA PETICIÓN. Todo va en su `try/catch` y un fallo se traga. Una medición que
//    rompe el producto no es una medición.
// ⛔ ALMACÉN: el que el proyecto YA usa (`CacheService`), como la traza. Ni una tabla, ni Drive.
//
// POR QUÉ CADA MARCA VA EN SU PROPIA LLAVE, y el índice aparte — esto NO es un capricho:
// `CacheService` no sabe listar llaves, así que hace falta un índice; pero un índice compartido se
// lee-modifica-escribe, y dos peticiones a la vez **se pisan**. Perder una marca de ENTRADA solo
// hace que NO se cuente (se reporta de menos: lado seguro); perder un CIERRE haría que una
// ejecución sana saliera como «murió» — **un falso positivo, que es justo la conclusión
// equivocada**. Por eso el CIERRE escribe en su propia llave y **nunca toca el índice**: no hay
// forma de que se pierda por contención. El índice lo toca solo la ENTRADA, con un candado corto;
// si no lo consigue, la marca existe pero no se lista — falla hacia «no lo cuento».
var PET_INDICE_CLAVE_ = 'peticiones_en_vuelo_indice';
var PET_TTL_S_ = 1800;          // 30 min: el mismo horizonte que la traza
var PET_MAX_ = 150;             // tope: las ÚLTIMAS N. Un clic produce ~5-15
var PET_LOTE_ = 100;            // `getAll` va de 100 en 100
var PET_CANDADO_MS_ = 2000;     // si no se consigue, la marca no se indexa (lado seguro)

/**
 * Apunta que ESTA petición EMPEZÓ. Se escribe YA (no se acumula): es lo único que sobrevive si la
 * ejecución muere. Devuelve el identificador corto con el que se casará su cierre, o `null`.
 * NUNCA lanza.
 */
function _petMarcarEntrada_(accion) {
  try {
    var id = String(Utilities.getUuid()).replace(/-/g, '').slice(0, 8);
    var cache = CacheService.getScriptCache();
    // (1) la marca, en su PROPIA llave — sin contención con nadie.
    cache.put('pet_a_' + id, JSON.stringify({
      a: String(accion == null ? '(sin accion)' : accion).slice(0, 40),
      t: Date.now()
    }), PET_TTL_S_);
    // (2) el índice, bajo candado corto. Si no se puede, se pierde el LISTADO, no la marca.
    var candado = null;
    try {
      candado = LockService.getScriptLock();
      if (candado.tryLock(PET_CANDADO_MS_)) {
        var lista = [];
        var previo = cache.get(PET_INDICE_CLAVE_);
        if (previo) { try { lista = JSON.parse(previo) || []; } catch (ePr) { lista = []; } }
        lista.push(id);
        if (lista.length > PET_MAX_) lista = lista.slice(lista.length - PET_MAX_);
        cache.put(PET_INDICE_CLAVE_, JSON.stringify(lista), PET_TTL_S_);
      } else {
        candado = null;  // no se consiguió: nada que soltar
      }
    } finally {
      if (candado) { try { candado.releaseLock(); } catch (eRe) {} }
    }
    return id;
  } catch (eEn) { return null; }
}

/**
 * Apunta que ESTA petición TERMINÓ, en su PROPIA llave y SIN candado — así un cierre no se puede
 * perder por contención, que es lo que produciría un «murió» falso.
 * NUNCA lanza.
 */
function _petMarcarSalida_(id, t0, ok) {
  if (!id) return;
  try {
    CacheService.getScriptCache().put('pet_c_' + id, JSON.stringify({
      ms: t0 ? (Date.now() - t0) : -1,
      ok: !!ok
    }), PET_TTL_S_);
  } catch (eSa) { /* la petición ya contestó: no se rompe por no poder apuntar */ }
}

// ─── Fin de «¿la ejecución llega a terminar?» ────────────────────────────────────────

// ─── LA PUERTA PROPIA DE ESTE ASISTENTE ──────────────────────────────────────────────

/**
 * QUÉ ACCIONES SALEN POR LA PUERTA PROPIA. Es una LISTA: dar de alta otra es una línea aquí, cuando su
 * otro extremo ya la atienda (`kis-app services/data-api/asistente.mjs`, `ACCIONES_DEL_ASISTENTE`).
 * Todo lo que no está aquí sigue saliendo por donde siempre.
 */
var ACCIONES_POR_LA_PUERTA_ = {
  'enr.expedientesDelCorreo':     true,
  'enr.recuperacionDelCorreo':    true,
  'enr.createApplicationSession': true,
  'enr.renewApplicationSession':  true,
  'enr.reponerEnlaceAnterior':    true,
  'sys-public.sendNotification':  true,
  // Entrar: el enlace, el código y ver la solicitud. Y el repaso de fondo que la mantiene caliente.
  'enr.expedienteDelToken':       true,
  'enr.tutorQueRecupera':         true,
  'enr.hydrateApplication':       true,
  'enr.fetchApplicationLookups':  true,
  'qb-public.resolveSetForConsumer': true,
  'enr.estadoDeLaAdmision':       true,
  'enr.copiasDeLasSolicitudesVivas': true,
  'sys-public.sendAuthCode':      true,
  // Guardar los pasos 1 a 5, y preguntar después cómo acabó.
  'enr.estadoDeLasPartes':        true,
  'enr.respondentesAutorizados':  true,
  'enr.estadoDelTrabajo':         true,
  'enr.wizardSaveStep':           true,
  'enr.savePersons':              true,
  'enr.saveRelations':            true,
  'enr.saveHealth':               true,
  'enr.saveNeae':                 true,
  'enr.saveResponses':            true,
  // Los pasos 6 a 11: los importes, la forma de pago, quitar, avisar a otro tutor, enviar, cerrar y pedir ayuda.
  // ⛔ Subir y servir un papel e iniciar la firma siguen por donde siempre: necesitan Drive.
  'enr.simularCuotas':            true,
  'enr.huellaDeSimulacion':       true,
  'enr.getSubscriptionBudget':    true,
  'enr.getSavedBillingSplits':    true,
  'enr.datosDelEnvio':            true,
  'enr.comprobarSubidaDeDocumento': true,
  'enr.datosDeFirma':             true,
  'enr.resolveSigningToken':      true,
  'enr.applyPaymentModality':     true,
  'enr.saveBillingInfoQueued':    true,
  'enr.submitGdprConsentsQueued': true,
  'enr.confirmReviewQueued':      true,
  'enr.initiateSigningSessionQueued': true,
  'enr.retirarDeLaSolicitud':     true,
  'enr.persistSubmitSideEffects': true,
  'enr.avisarATutorDeLaSolicitud': true,
  'enr.persistSubmitEnrollments': true,
  'enr.abandonApplicationSession': true,
  'enr.requestCorrection':        true,
};

/** @private El testigo de esta ejecución: no se vuelve a pedir dentro de la misma petición. */
var _PUERTA_TESTIGO_ = null;
/** @private */
var PUERTA_CLAVE_TESTIGO_ = 'kms_puerta_testigo_v1';

/**
 * POR DÓNDE SALE UNA ACCIÓN — el ÚNICO sitio que lo decide. Lo piden los DOS transportes
 * (`kmsProxy_` y `_wzKmsFetchAll_`).
 *
 * ⛔ **SIN LAS PROPIEDADES, `null`: se sale por donde siempre, byte a byte.** Encenderla es poner las
 * dos (`KMS_PUERTA_URL` y `KMS_PUERTA_SA_KEY`), y apagarla, quitarlas.
 * ⛔ **ENCENDIDA, NO CAE A LA OTRA**: si esta puerta falla, la petición falla con su código y se ve. Un
 * respaldo silencioso repetiría una escritura por dos caminos y escondería la avería.
 *
 * @param {string} action
 * @returns {?{url:string, clave:string, base:string}} `null` ⇒ la de siempre.
 * @private
 */
function _puertaDeLaAccion_(action) {
  if (!Object.prototype.hasOwnProperty.call(ACCIONES_POR_LA_PUERTA_, action)) return null;
  var props = PropertiesService.getScriptProperties();
  var base  = String(props.getProperty('KMS_PUERTA_URL') || '').trim().replace(/\/+$/, '');
  var clave = String(props.getProperty('KMS_PUERTA_SA_KEY') || '').trim();
  if (!base && !clave) return null;
  if (!base || !clave) {
    var e = new Error('La puerta propia está a medias: hacen falta KMS_PUERTA_URL y KMS_PUERTA_SA_KEY');
    e.code = 'PUERTA_A_MEDIAS';
    throw e;
  }
  return { url: base + '/asistente', base: base, clave: clave };
}

/** El `Authorization` con el que sale una petición: el de esa puerta, o el de siempre. @private */
function _bearerDe_(puerta) {
  return 'Bearer ' + (puerta ? _testigoDeLaPuerta_(puerta) : ScriptApp.getOAuthToken());
}

/**
 * EL TESTIGO DE IDENTIDAD con el que la puerta deja pasar. Dura una hora y se guarda algo menos.
 * ⛔ No pide ningún permiso nuevo: se firma aquí y se canjea con `UrlFetchApp`.
 * ⛔ Ni la llave ni el testigo van JAMÁS a un registro ni a un mensaje de error.
 * @private
 */
function _testigoDeLaPuerta_(puerta) {
  if (_PUERTA_TESTIGO_) return _PUERTA_TESTIGO_;
  var cache = CacheService.getScriptCache();
  var guardado = cache.get(PUERTA_CLAVE_TESTIGO_);
  if (guardado) { _PUERTA_TESTIGO_ = guardado; return guardado; }

  var fallo = function (mensaje) { var e = new Error(mensaje); e.code = 'PUERTA_SIN_TESTIGO'; return e; };
  var sa = null;
  try { sa = JSON.parse(puerta.clave); } catch (e) { /* se dice abajo, sin repetir el contenido */ }
  if (!sa || !sa.client_email || !sa.private_key) {
    throw fallo('KMS_PUERTA_SA_KEY no es la llave JSON de una cuenta de servicio');
  }
  var ahora = Math.floor(Date.now() / 1000);
  var b64 = function (x) { return Utilities.base64EncodeWebSafe(x).replace(/=+$/, ''); };
  var sinFirma = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64(JSON.stringify({
    iss: sa.client_email,
    aud: 'https://oauth2.googleapis.com/token',
    iat: ahora,
    exp: ahora + 3600,
    target_audience: puerta.base,
  }));
  var jwt = sinFirma + '.' + b64(Utilities.computeRsaSha256Signature(sinFirma, sa.private_key));
  var resp = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', {
    method: 'post',
    payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt },
    muteHttpExceptions: true,
  });
  var cuerpo = {};
  try { cuerpo = JSON.parse(resp.getContentText() || '{}'); } catch (e) { /* cuerpo ilegible: sin testigo */ }
  if (!cuerpo.id_token) {
    throw fallo('Google no ha dado el testigo de la puerta: ' + String(cuerpo.error || resp.getResponseCode()));
  }
  cache.put(PUERTA_CLAVE_TESTIGO_, cuerpo.id_token, 3300);
  _PUERTA_TESTIGO_ = cuerpo.id_token;
  return cuerpo.id_token;
}

/** Un testigo que la puerta rechaza no se vuelve a presentar: el intento siguiente pide otro. @private */
function _olvidarTestigoDeLaPuerta_() {
  _PUERTA_TESTIGO_ = null;
  CacheService.getScriptCache().remove(PUERTA_CLAVE_TESTIGO_);
}

/**
 * ¿EL ASISTENTE **PUBLICADO** LLEGA? — la señal, que contesta `GET <este despliegue>?senal=puerta`.
 *
 * Existe porque `clasp run` corre con otro pase que el despliegue y puede salir bien mientras el
 * despliegue no llega: esto se pregunta a la dirección que usan las familias.
 * ⛔ **NO ACEPTA NADA Y NO DEVUELVE NINGÚN DATO**: tres campos de una lista cerrada. ⛔ No atiende a
 * nadie ni escribe nada. ⛔ Se pregunta como mucho una vez por minuto, la llame quien la llame.
 *
 * @returns {{puerta:string, llega:boolean, motivo:?string}} `motivo`: `A_MEDIAS` · `SIN_TESTIGO` ·
 *   `NO_ACEPTA` · `NO_CONTESTA` · `SIN_BASE` · `SIN_MEMORIA` · `FALTAN_DATOS`.
 * @private
 */
function _senalDeLaPuerta_() {
  var cache = CacheService.getScriptCache();
  var guardada = cache.get('kms_puerta_senal_v1');
  if (guardada) { try { return JSON.parse(guardada); } catch (e) { /* se vuelve a preguntar */ } }

  var senal = { puerta: 'ENCENDIDA', llega: false, motivo: 'NO_CONTESTA' };
  try {
    var puerta = _puertaDeLaAccion_('sys-public.sendNotification');
    if (!puerta) {
      senal = { puerta: 'APAGADA', llega: false, motivo: null };
    } else {
      var r = UrlFetchApp.fetch(puerta.base + '/salud', {
        headers: { Authorization: _bearerDe_(puerta) }, muteHttpExceptions: true,
      });
      var codigo = r.getResponseCode();
      var parte = {};
      try { parte = JSON.parse(r.getContentText() || '{}'); } catch (e) { /* no es la puerta quien contesta */ }
      if (codigo === 401 || codigo === 403)              { senal.motivo = 'NO_ACEPTA'; _olvidarTestigoDeLaPuerta_(); }
      else if (parte.solo_asistente !== true)            senal.motivo = 'NO_CONTESTA';
      else if (parte.base !== true)                      senal.motivo = 'SIN_BASE';
      else if (parte.memoria !== true)                   senal.motivo = 'SIN_MEMORIA';
      else if ((parte.falta || []).length)               senal.motivo = 'FALTAN_DATOS';
      else                                               { senal.llega = true; senal.motivo = null; }
    }
  } catch (err) {
    senal.motivo = err && err.code === 'PUERTA_A_MEDIAS' ? 'A_MEDIAS'
                 : err && err.code === 'PUERTA_SIN_TESTIGO' ? 'SIN_TESTIGO' : 'NO_CONTESTA';
    Logger.log('[puerta] ' + senal.motivo);
  }
  cache.put('kms_puerta_senal_v1', JSON.stringify(senal), 60);
  return senal;
}

function _dbgStart_(payload) {
  var action = payload && payload.action;
  var sensitive = DBG_ENUM_SENSITIVE_ACTIONS_.indexOf(String(action)) !== -1;
  DBGT_.on = !!(payload && payload._dbg === true) && !sensitive;
  DBGT_.t0 = Date.now();
  DBGT_.ev = [];
}
function _dbgEv_(type, detail) {
  if (!DBGT_.on) return;
  try { DBGT_.ev.push({ t: Date.now() - DBGT_.t0, e: String(type), d: detail == null ? undefined : String(detail).slice(0, 120) }); } catch (e) {}
}
function _dbgBlock_() {
  if (!DBGT_.on) return undefined;
  return { server_ms: Date.now() - DBGT_.t0, received_at: new Date(DBGT_.t0).toISOString(), events: DBGT_.ev };
}

function kmsProxy_(action, payload, opciones) {
  const props        = PropertiesService.getScriptProperties();
  const kmsUrl       = props.getProperty('KMS_DEPLOYMENT_URL');
  const serviceToken = props.getProperty('QB_SERVICE_TOKEN');

  if (!kmsUrl || !serviceToken) {
    const err = new Error(
      'KMS proxy no configurado: Script Properties KMS_DEPLOYMENT_URL y QB_SERVICE_TOKEN requeridas'
    );
    err.code = 'KMS_NOT_CONFIGURED';
    throw err;
  }

  // Por dónde sale ESTA acción (`null` ⇒ por donde siempre). Se decide una vez, fuera del bucle.
  const puerta = _puertaDeLaAccion_(action);

  const cuerpo = Object.assign({ service_token: serviceToken }, payload || {});
  // ★ D213 — el `?n=` de ESTA petición acompaña a todo cuerpo que lleve enlace y no lo
  // traiga ya. Sin enlace no se pone (no habría con qué casarlo) y lo que el llamante
  // declara MANDA (nunca se pisa). ⛔ Cero campos nuevos hacia el KMS cuando no hay `n`.
  if (cuerpo.resume_token && !cuerpo.n && _N_DE_LA_PETICION_) cuerpo.n = _N_DE_LA_PETICION_;
  const envelope = {
    action:    action,
    payload:   cuerpo,
    requestId: generateUuid_(),
  };
  if (_trazarActivo_()) envelope.payload._trazar = true;
  // ⛔ EL RELOJ DE PARED ES EL BUCLE ENTERO, NO EL ÚLTIMO INTENTO. Aquí abajo se reintenta
  //    hasta 3 veces con 1,2 s de espera entre intentos, y `PERF2_.kms_fetch_ms` se PISA en
  //    cada vuelta ⇒ leerlo como «pared» esconde los intentos fallidos y las esperas: hasta
  //    ~2,4 s de sueño más dos fetches completos. Justo en el caso que esta traza viene a
  //    diagnosticar —un arranque que se cuelga y un transporte que degrada— los reintentos
  //    son la mitad interesante, y sin esto el `salto` saldría más pequeño de lo que la
  //    familia espera de verdad.
  const _trPared0 = _trazarActivo_() ? Date.now() : 0;

  // ── El salto se REINTENTA, y por eso el `requestId` NO cambia entre intentos ──
  //
  // MEDIDO el 2026-08-04 contra el `/exec` del KMS (8 peticiones seguidas): **2 de 8**
  // devolvieron una página de Google —la de identificarse, y la de Drive con 404— en
  // vez del JSON. Es el segundo tramo del doble salto de una web app de GAS (el `echo`),
  // y **releerlo NO recupera**: 3 relecturas de cada `Location:` fallido dieron otra vez
  // la página. Lo que sí recupera es **repetir la petición**.
  //
  // Repetirla era inaceptable —la acción YA se ejecutó cuando el `echo` falla, así que un
  // reintento de `enr.createApplicationSession` crearía DOS expedientes y uno de
  // `sys-public.sendNotification` mandaría DOS correos—, así que primero se arregló el
  // otro lado: el `doPost` del KMS guarda su respuesta bajo el `requestId` y un POST
  // repetido con el MISMO `requestId` **devuelve la guardada sin re-ejecutar nada**
  // (`kis-app/kms-server/_index.gs`, caché `xsreq_`, 10 min). Por eso el sobre se arma
  // FUERA del bucle: reusar el `requestId` es lo que hace seguro el reintento.
  //
  // Solo se reintenta lo que NO se pudo LEER (respuesta no-JSON o HTTP ≠ 200). Un error
  // de negocio del KMS llega en JSON y se propaga tal cual, sin repetirse.
  //
  // Lo que la familia veía sin esto: «tu enlace no funciona» (rebote a la portada con
  // `resume_error=1`) cuando el que falló fue el transporte, no su expediente.
  const KMS_INTENTOS = 3;
  // ★ 2026-10-01 — EL REPASO DE FONDO NO REINTENTA, Y LA ACOTACIÓN ES DEL LLAMANTE.
  //
  // ACREDITADO EN PRODUCCIÓN (registro de la ejecución de las 07:12:02 del 1-oct, 152,01 s,
  // «Completed»): los tres intentos de `enr.copiasDeLasSolicitudesVivas` duraron
  // 38.254 / 46.885 / 62.341 ms y los tres salieron `KMS_BAD_RESPONSE` con una página HTML de
  // Google en vez de la respuesta. La vuelta terminó con TODOS sus contadores a cero ⇒
  // **147 s de la cuota del DESARROLLADOR para no refrescar NADA**, y en pantalla sale como
  // terminada porque el `catch` de la vuelta la deja salir normal.
  //
  // ⛔ **`KMS_INTENTOS` Y EL SUEÑO DE 1,2 s NO SE TOCAN**: los comparte el camino vivo de las
  // familias, donde repetir la petición ES lo que recupera (lo de arriba está medido). Lo que
  // se añade es que **EL LLAMANTE pueda pedir menos**, y hoy lo pide UNO SOLO:
  // `espejoRefrescarCopias`, que corre de fondo cada 15 min y cuya copia **se queda como
  // estaba** —lo que ese mecanismo ya declara tolerar— hasta la vuelta siguiente. La puerta y
  // la identidad se siguen re-calentando desde la memoria cada 15 min, así que un fallo de
  // transporte ya no deja a nadie en frío.
  //
  // ⛔ **SOLO PUEDE PEDIR MENOS, NUNCA MÁS**: se capa a `[1, KMS_INTENTOS]`, así que un
  // llamante que pidiera 50 no inventa un comportamiento nuevo. Sin `opciones`, o con algo
  // que no sea un número, el valor es **3 — byte-idéntico al de siempre**.
  const KMS_INTENTOS_DE_ESTA_LLAMADA = (function () {
    var pedidos = opciones && opciones.intentos;
    if (typeof pedidos !== 'number' || !isFinite(pedidos)) return KMS_INTENTOS;
    return Math.max(1, Math.min(KMS_INTENTOS, Math.floor(pedidos)));
  })();
  let status = 0;
  let text   = '';
  let resp   = null;
  let ultimoFallo = null;   // {codigo, mensaje} del último intento ilegible
  for (let intento = 1; intento <= KMS_INTENTOS_DE_ESTA_LLAMADA; intento++) {
    let httpResp;
    _dbgEv_('kms_call', action + (intento > 1 ? ' (reintento ' + intento + ')' : ''));
    const perfFetchT0 = Date.now(); // PERF-KMS2: aísla el hop HTTP wizard→KMS
    try {
      // El KMS es `access: ANYONE` → Google exige login a nivel de plataforma
      // ANTES de llegar al doPost. Un POST anónimo se redirige a la página de
      // sign-in (HTML) y nunca ejecuta el dispatcher → HTTP 401. El header
      // `Authorization: Bearer <OAuth token>` autentica la request como la
      // cuenta deployadora del wizard, pasando ese gate de plataforma. La
      // auth a nivel de aplicación sigue siendo el `service_token` en el
      // payload (DL-Q05 / QB_SERVICE_TOKEN) — el bearer solo abre la puerta.
      httpResp = UrlFetchApp.fetch(puerta ? puerta.url : kmsUrl, {
        method:             'post',
        contentType:        'text/plain',
        headers:            { Authorization: _bearerDe_(puerta) },
        payload:            JSON.stringify(envelope),
        followRedirects:    true,
        muteHttpExceptions: true,
      });
    } catch (netErr) {
      ultimoFallo = { codigo: (puerta && netErr.code) || 'KMS_NETWORK_ERROR', mensaje: 'KMS proxy network error: ' + netErr.message };
      httpResp = null;
    }
    if (httpResp) {
      PERF2_.kms_fetch_ms = Date.now() - perfFetchT0; // PERF-KMS2 (KAL-11: solo ms)
      _dbgEv_('kms_resp', action + ' ' + PERF2_.kms_fetch_ms + 'ms');
      Logger.log('[PERF] kmsProxy_ action=' + action + ' fetch_ms=' + PERF2_.kms_fetch_ms);
      status = httpResp.getResponseCode();
      text   = httpResp.getContentText();
      if (status !== 200) {
        ultimoFallo = { codigo: 'KMS_HTTP_ERROR', mensaje: 'KMS proxy HTTP ' + status + ': ' + redact_(text.slice(0, 200)) };
        if (puerta && (status === 401 || status === 403)) _olvidarTestigoDeLaPuerta_();
      } else {
        try {
          resp = JSON.parse(text);
          ultimoFallo = null;
          break;                                   // se leyó la respuesta: se acabó
        } catch (parseErr) {
          ultimoFallo = { codigo: 'KMS_BAD_RESPONSE', mensaje: 'KMS proxy non-JSON response: ' + redact_(text.slice(0, 200)) };
        }
      }
    }
    Logger.log('[kmsProxy_] transporte ilegible en el intento ' + intento + '/' +
               KMS_INTENTOS_DE_ESTA_LLAMADA + ' de ' + action + ' — ' +
               (ultimoFallo && ultimoFallo.codigo));
    if (intento < KMS_INTENTOS_DE_ESTA_LLAMADA) Utilities.sleep(1200);
  }
  if (ultimoFallo) {
    const err = new Error(ultimoFallo.mensaje);
    err.code = ultimoFallo.codigo;
    throw err;
  }

  // TRAZAR_ARRANQUE — una línea por llamada + acumulado de la petición. Va aquí, con
  // `resp` ya parseado, así que traza TANTO el éxito como un error DE NEGOCIO del KMS
  // (que sigue siendo `_traza` válida) — solo un fallo de transporte (ya lanzado arriba)
  // se queda sin línea, porque ahí no hay `_traza` que leer.
  // ⛔ NO SE EXIGE `_traza` PARA REGISTRAR. Los dos proyectos se publican por separado, así
  //    que puede haber un rato en que este asistente hable con un despliegue del KMS que aún
  //    no lo devuelve — y entonces la traza se quedaba MUDA justo cuando hace falta. `__perf`
  //    (con `ms` y `db_calls`) lo devuelve el KMS SIEMPRE desde el 2026-09-08, así que se cae
  //    a él: se sigue sabiendo el `kms` y el `salto`, y solo se pierde el recuento de viajes.
  if (_trazarActivo_() && resp) {
    const _tz = resp._traza || null;
    const _pf = resp.__perf || {};
    const _trPared = Date.now() - _trPared0;
    const _trKms = (_tz && typeof _tz.ms_handler === 'number') ? _tz.ms_handler
                 : (typeof _pf.ms === 'number') ? _pf.ms : null;
    const _trSalto = (_trKms === null) ? null : (_trPared - _trKms);
    const _trViajes = (_tz && _tz.viajes) || null;
    _trazaApunte_('[TRAZA] accion=' + action
      + ' pared=' + _trPared + 'ms'
      + ' kms=' + (_trKms === null ? '?' : _trKms) + 'ms'
      + ' salto=' + (_trSalto === null ? '?' : _trSalto) + 'ms'
      + ' viajes=' + (_trViajes ? _trViajes.n : 0)
      + (_trViajes && typeof _trViajes.msServicio === 'number' ? (' servicio=' + _trViajes.msServicio + 'ms') : '')
      + (_trViajes && typeof _trViajes.msTestigo === 'number' ? (' token=' + _trViajes.msTestigo + 'ms') : '')
      + (_trViajes && _trViajes.porVerbo ? (' verbos=' + JSON.stringify(_trViajes.porVerbo)) : '')
      // `db_calls` cuenta CONSULTAS LÓGICAS (una por tabla del lote) y `viajes` cuenta VIAJES
      // HTTP reales: bajo PostgreSQL un lote de ocho tablas es UN viaje. Los dos, o ninguno.
      + (typeof _pf.db_calls === 'number' ? (' consultas=' + _pf.db_calls) : '')
      + (_tz ? '' : ' (sin _traza: el KMS de esta direccion aun no la devuelve)'));
    TRAZA_ARRANQUE_.llamadas++;
    TRAZA_ARRANQUE_.sumaPared += _trPared;
    if (_trKms !== null) TRAZA_ARRANQUE_.sumaKms += _trKms;
    if (_trSalto !== null) TRAZA_ARRANQUE_.sumaSalto += _trSalto;
  }

  // Propaga el error del KMS tal cual al frontend (shape canónica
  // `{success:false, error:{code, message}}`).
  if (!resp || resp.success !== true) {
    const errPayload = resp && resp.error ? resp.error : { code: 'KMS_UNKNOWN', message: 'no error object' };
    const err = new Error(errPayload.message || ('KMS error: ' + errPayload.code));
    err.code = errPayload.code || 'KMS_UNKNOWN';
    throw err;
  }

  Logger.log('[kmsProxy_] action=' + action + ' ok requestId=' + envelope.requestId.substring(0, 8) + '...');
  return resp.data;
}

// ─── WIZARD-TERMINAL Parte 3/4 — envío de emails vía el motor único del KMS (P214) ──
// El contenido de los emails transaccionales del wizard lo gobierna el KMS (plantillas
// sysNotificationTemplates_T). El wizard ya NO renderiza/envía estos emails localmente:
// firma cada request con HMAC-SHA256 (secreto compartido NOTIFY_HMAC_SECRET) y delega.

/**
 * @private — hex estable de un byte[] firmado (output de computeHmacSha256Signature,
 * bytes -128..127). DEBE casar con notify_bytesToHex_ del KMS (notify-public.gs).
 */
function _kmsNotifyHex_(bytes) {
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = (bytes[i] & 0xFF).toString(16);
    if (b.length === 1) b = '0' + b;
    hex += b;
  }
  return hex;
}

/**
 * ⛔ AQUÍ VIVÍA `sendAsAlias_` — RETIRADA el 2026-09-05 (D123).
 *
 * Mandaba el correo del colegio desde este proyecto, por el servicio avanzado de Gmail y con
 * el permiso `gmail.send`. Decisión de Diego, literal: *«El wizard no hace envíos. El wizard
 * solo y exclusivamente se comunica como un control remoto del KMS y es el KMS el que hace
 * los envíos de email.»*
 *
 * Su MONTAJE del mensaje —cabeceras, asunto en RFC 2047, cuerpo en base64, RFC822 web-safe—
 * era código probado en producción y ERA la especificación: está **copiado** en
 * `sys_correoRfc822_` del KMS (`kms-server/sys/senders.gs`). Lo que no se pudo copiar es el
 * TRANSPORTE, y por un motivo que conviene retener: el servicio avanzado `Gmail` va con los
 * permisos de QUIEN EJECUTA, y el KMS es `USER_ACCESSING` + `ANYONE` ⇒ `gmail.send` en su
 * manifiesto lo consentiría cada familia y cada profesor. Allí el permiso sale de la CUENTA
 * LICENCIADA del centro (DL-S110), que lo concedió UNA vez el titular.
 *
 * ⛔ NO SE REINTRODUCE. Si un correo tiene que salir del buzón del colegio, el sitio es el
 * KMS. La historia está en git.
 */

/**
 * @private Firma y llama a una de las rutas de correo del KMS. UN solo sitio arma el
 * contrato canónico { template_code, recipient, context, nonce, timestamp, signature }
 * con canonical = template_code\nrecipient\nJSON.stringify(context)\nnonce\ntimestamp
 * (idéntico a `notify-public.gs`) — antes estaba copiado en las dos funciones de envío, y
 * dos copias del mismo cálculo divergen.
 *
 * Fail-closed: sin NOTIFY_HMAC_SECRET en Script Properties → throw NOTIFY_NOT_CONFIGURED.
 * KAL-11: NO loguea el context (PII) ni el código de un solo uso.
 *
 * @param {string} accion        p.ej. 'sys-public.renderNotification'.
 * @param {string} templateCode
 * @param {string} recipient
 * @param {Object} context       lo que se FIRMA (va tal cual en la petición).
 * @param {Object} [extra]       campos adicionales NO firmados (p.ej. el parte de entrega).
 */
function _kmsCorreoFirmado_(accion, templateCode, recipient, context, extra) {
  var secret = PropertiesService.getScriptProperties().getProperty('NOTIFY_HMAC_SECRET');
  if (!secret) {
    var e = new Error('NOTIFY_HMAC_SECRET no configurado en Script Properties del wizard — Diego debe copiarlo del KMS (manual_initNotifyHmacSecret)');
    e.code = 'NOTIFY_NOT_CONFIGURED';
    throw e;
  }
  context = context || {};
  var nonce = Utilities.getUuid();
  var ts = new Date().toISOString();
  var canonical = String(templateCode) + '\n' + String(recipient) + '\n' +
                  JSON.stringify(context) + '\n' + nonce + '\n' + ts;
  var sig = _kmsNotifyHex_(Utilities.computeHmacSha256Signature(canonical, secret));
  return kmsProxy_(accion, Object.assign({
    template_code: templateCode,
    recipient:     recipient,
    context:       context,
    nonce:         nonce,
    timestamp:     ts,
    signature:     sig,
  }, extra || {}));
}

/**
 * @private EL ÚNICO camino por el que este proyecto pide un correo: **se lo pide al KMS, que
 * es quien lo manda** (D123, 2026-09-05).
 *
 * Entre el 2026-08-19 y el 2026-09-05 aquí se hacían TRES cosas —pedir el texto, mandarlo con
 * el alias, y devolverle el parte al KMS— porque `MailApp` no admite remitente y el correo del
 * KMS salía desde la cuenta que lo publicó (`developer@`), el defecto que D45 cerró. Eso ya
 * NO hace falta: el KMS manda por la API de Gmail **en nombre de la cuenta licenciada** del
 * centro y desde el buzón que el centro declara. ⇒ vuelve a ser UNA sola llamada, y el
 * registro en `sysNotificationLog` vuelve a escribirlo quien envía, que es lo correcto: aquí
 * el parte se daba DESPUÉS, y un parte que se pierde deja un correo sin constancia.
 *
 * ⛔ ESTE PROYECTO NO VUELVE A ENVIAR. *«El wizard no hace envíos. El wizard solo y
 * exclusivamente se comunica como un control remoto del KMS»* (Diego, 2026-09-05).
 *
 * P253 INTACTO: el código de un solo uso va por `sys-public.sendAuthCode`, que **no** escribe
 * en `sysNotificationLog` — y la ruta del registro sigue sin admitir esa plantilla.
 *
 * @param {string} accion       'sys-public.sendNotification' | 'sys-public.sendAuthCode'
 * @param {string} templateCode
 * @param {string} recipient
 * @param {Object} context
 * @returns {{ sent: boolean, correlation_id: ?string }}
 */
function _kmsPideQueEnvie_(accion, templateCode, recipient, context) {
  var r = _kmsCorreoFirmado_(accion, templateCode, recipient, context || {});
  // Fail-closed: un `{ok:true}` sobre un correo que el KMS no aceptó sería peor que el fallo.
  if (!r || r.sent === false) {
    var e = new Error('El KMS no aceptó el envío de ' + templateCode
      + (r && r.failed ? ' — ' + r.failed : ''));
    e.code = 'EMAIL_SEND_FAILED';
    throw e;
  }
  return r;
}

/**
 * Pide al KMS que envíe una plantilla transaccional. **El texto Y el envío son suyos**
 * (D123, 2026-09-05): este proyecto firma la petición y ya está. No renderiza, no monta el
 * mensaje, no toca Gmail.
 *
 * QUÉ CAMBIÓ RESPECTO A ①51 (2026-08-19), porque el motivo importa: entonces este proyecto
 * mandaba el correo porque `MailApp` —lo único que el KMS podía usar— **no admite
 * remitente**, así que el correo del colegio salía desde la cuenta que publicó el KMS
 * (`developer@`), el defecto que D45 cerró. Hoy el KMS manda por la **API de Gmail en nombre
 * de la CUENTA LICENCIADA** del centro (DL-S110), desde el buzón que el centro DECLARA, con
 * cascada plantilla → módulo → centro. ⇒ ese motivo desapareció, y con él el permiso
 * `gmail.send` de este manifiesto.
 *
 * Y VUELVE A SER UNA SOLA LLAMADA. Durante ①51 eran dos —renderizar y, después de enviar,
 * dar el parte— porque el resultado solo se conocía aquí; un parte que se perdía dejaba un
 * correo sin constancia. Ahora el registro en `sysNotificationLog` lo escribe quien envía,
 * que es donde no puede perderse.
 *
 * Fail-closed: sin NOTIFY_HMAC_SECRET en Script Properties → throw NOTIFY_NOT_CONFIGURED;
 * si el KMS no acepta el envío → EMAIL_SEND_FAILED, nunca un `{ok:true}` sobre un correo que
 * no salió. KAL-11: NO loguea el context (PII) en claro.
 *
 * LO QUE ESTE FICHERO MANDA DE VERDAD (medido el 2026-08-08 contra origin/main con
 * `grep -oE "sendViaKmsNotify_\('[A-Z_]+'" backend/Code.js | sort -u` — son CUATRO):
 *   · WIZARD_MAGIC_LINK           -> a la familia: el enlace para volver a su solicitud
 *   · WIZARD_MAGIC_LINK_MULTI     -> a la familia: varios enlaces cuando tiene N grupos
 *   · WIZARD_SESSION_STARTED      -> a admisiones (interno): alguien empezo una solicitud
 *   · WIZARD_UNSOLICITED_REPORTED -> a admisiones (interno): enlace reportado como no pedido
 * Mas el codigo de un solo uso (WIZARD_OTP), que va por sendViaKmsAuthCode_, no por aqui.
 *
 * LA CONFIRMACION A LA FAMILIA Y LOS AVISOS DEL EXPEDIENTE NO LOS MANDA EL WIZARD:
 * los gobierna el motor de avisos del KMS a partir de los hitos. `WIZARD_FAMILY_CONFIRMATION`
 * y `WIZARD_INTERNAL_NOTIFICATION` figuraban aqui como valores admitidos hasta el 2026-08-08
 * y NINGUNO tenia ni tiene llamador — el nombre de una plantilla dentro de un comentario NO
 * es un envio. Ese renglon hizo que tres agentes distintos le afirmaran a Diego que el wizard
 * manda la confirmacion de "solicitud recibida"; es falso, y estuvo a punto de frenar un
 * despliegue. Si anades una plantilla, anadela aqui Y comprueba el grep de arriba.
 *
 * @param {string} templateCode  uno de WIZARD_MAGIC_LINK | WIZARD_MAGIC_LINK_MULTI |
 *                               WIZARD_SESSION_STARTED | WIZARD_UNSOLICITED_REPORTED.
 * @param {string} recipient     email destino.
 * @param {Object} context       valores de placeholder (resume_url, gdpr_block, etc.).
 *                               Incluye `lang` — el IDIOMA de la familia. El KMS lo lee
 *                               para elegir la version de la plantilla en ese idioma
 *                               (18.bis.18). Antes no viajaba y por eso la plantilla
 *                               llevaba los dos idiomas dentro del mismo cuerpo.
 * @returns {Object} respuesta del KMS ({ sent, correlation_id }).
 */
function sendViaKmsNotify_(templateCode, recipient, context) {
  Logger.log(redact_('[sendViaKmsNotify_] template=' + templateCode + ' to=' + recipient));
  return _kmsPideQueEnvie_('sys-public.sendNotification', templateCode, recipient, context || {});
}

/**
 * Pide al KMS que mande el código de un solo uso. Mismo camino que `sendViaKmsNotify_` —el
 * KMS renderiza Y envía (D123)— pero por **OTRA RUTA**, y la diferencia NO es opcional:
 * `sys-public.sendAuthCode` **no escribe en `sysNotificationLog`** (P253), mientras que
 * `sys-public.sendNotification` sí. Además, la ruta del registro sigue sin admitir
 * `WIZARD_OTP`, así que P253 es estructura y no una nota al margen. La generación / cache /
 * cupo del código siguen aquí (lógica de auth); el texto y el envío son del KMS.
 *
 * @param {string} recipient  email destino (primary_email del grupo).
 * @param {Object} context    { OTP_CODE, LANG }.
 * @returns {Object} respuesta del KMS ({ sent }).
 */
function sendViaKmsAuthCode_(recipient, context) {
  // KAL-11: NO loguear el OTP_CODE. Solo el destinatario redactado.
  Logger.log(redact_('[sendViaKmsAuthCode_] OTP to=' + recipient));
  return _kmsPideQueEnvie_('sys-public.sendAuthCode', 'WIZARD_OTP', recipient, context || {});
}

/**
 * @private — bloque HTML del aviso GDPR (bilingüe EN/ES), pre-renderizado por el wizard
 * para la plantilla magic-link (placeholder {{GDPR_BLOCK}}). Solo en la 1ª solicitud de
 * la familia (isFirstApp). Movido aquí desde el builder sendMagicLinkEmail_ (golden).
 * @param {boolean} isFirstApp
 * @returns {string} HTML o '' si no aplica.
 */
function _kmsRenderGdprBlock_(isFirstApp) {
  if (!isFirstApp) return '';
  return '<div style="margin:24px 0;padding:16px;background:#f2f4f7;border-left:4px solid #00a19a;border-radius:4px;font-size:0.9em;color:#4a5568;">'
    + '<strong>EN — Data Protection:</strong><br>' + CONSENT_TEXTS.gdpr.en
    + '<br><br>'
    + '<strong>ES — Protección de datos:</strong><br>' + CONSENT_TEXTS.gdpr.es
    + '<br><br><em>You accepted these terms when submitting the consent form. / Aceptaste estos términos al enviar el formulario de consentimiento.</em>'
    + '</div>';
}

/**
 * @private — bloque HTML de la lista de magic-links (recuperación multi-guardián),
 * pre-renderizado para la plantilla magic-link-multi (placeholder {{RESUME_LINKS_BLOCK}}).
 * Movido aquí desde el builder sendMagicLinkMultiEmail_ (golden). Cada link lleva su `?n=`
 * (email_id) paralelo al token, igual que el builder original.
 * @param {string[]} resumeTokens
 * @param {string[]} nEmailIds
 * @param {string}   lang
 * @returns {string} HTML.
 */
function _kmsRenderResumeLinksBlock_(resumeTokens, nEmailIds, lang) {
  var isEn = String(lang || '').toLowerCase().startsWith('en');
  return (resumeTokens || []).map(function(token, idx) {
    var nEmailId = (nEmailIds && nEmailIds[idx]) || null;
    var url = RESUME_BASE_URL + token + (nEmailId ? '?n=' + nEmailId : '');
    var label = isEn ? ('Application ' + (idx + 1)) : ('Solicitud ' + (idx + 1));
    return '<p style="margin:12px 0;"><a href="' + url + '" style="background:#00a19a;color:#fff;padding:10px 24px;border-radius:6px;text-decoration:none;font-weight:600;">' + label + '</a>'
      + '<span style="color:#6b7c93;font-size:0.85em;margin-left:12px;">' + url + '</span></p>';
  }).join('');
}


/**
 * Step 8 S-BILLING — datos fiscales pagador (P49 — DL-E28 §4.3).
 *
 * Proxy fino al KMS `enr.saveBillingInfoQueued`. El wizard valida la identidad
 * del firmante (signing_token o resume_token+recovered_email) y reenvía los
 * datos fiscales del pagador. El KMS persiste en `finBillingParties` vía
 * `fin_saveBillingPartyFromWizard` (refactor CLI 84, P49/enrGroupBilling
 * CANCELADO 2026-06-03 — DL-E28 §4/§12) y completa el milestone BILLING_STEP_COMPLETED.
 *
 * Payload esperado (del frontend Step8Billing):
 *   { resume_token, signing_token, payer_type, payer_person_id?, fiscal_name,
 *     fiscal_tax_id?, fiscal_address_line1?, fiscal_address_city?,
 *     fiscal_postal_code?, fiscal_country?, billing_email,
 *     payers?: [{ payer_type:'GUARDIAN', payer_person_id, fiscal_name,
 *       fiscal_tax_id, fiscal_address_line1, fiscal_address_city,
 *       fiscal_postal_code, billing_email, split_percentage }] }
 * El reparto (`payers[]`) es solo entre tutores del grupo (sin facturación a
 * terceros). Se reenvía cuando el frontend lo manda; los campos single-payer
 * top-level se conservan por backwards-compat.
 *
 * @param {Object} p
 * @returns {Object} `data` del KMS (`{ billing_id, confirmed_at, already_confirmed? }`).
 */
/**
 * ★ 2026-11-14 (ficha `2026-11-12-el-candado-de-la-firma-echa-al-otro-tutor`) — añade al cuerpo
 * que va al KMS el hijo que el tutor tiene elegido en el tramo 8-11 (`selected_enrollment_id`,
 * CLI 403), para que el paso 8/9/10 se escriba —y mire el candado— sobre ESE hijo y no sobre el
 * primero. Solo por la vía del enlace (con `signing_token` la sesión ya es la del token).
 * ⛔ No autoriza nada: el KMS solo ESCOGE entre las sesiones de la solicitud del token (KAL-4).
 * Forma inválida (KAL-5 capa 1) ⇒ no se manda, y el KMS resuelve la primaria de siempre.
 * @private
 */
function _conElHijoElegido_(body, p) {
  if (!body || !body.resume_token) return body;
  var sel = _hijoElegidoDelPayload_(p);   // ★ CLI 467: criterio ÚNICO (misma validación que la clave)
  if (sel) body.selected_enrollment_id = sel;
  return body;
}

function saveBillingInfo_(p) {
  // DL-A.3 — identidad unificada (★ CANÓNICA: colapso del signing_token). Acepta
  // (resume_token+recovered_email) [canónico] o signing_token [back-compat].
  // DL-A.4 — endpoint encolado: el KMS devuelve al instante {queued,job_id}.
  const sctx = requireSignerIdentity_(p); // PERF-WIZ: guardian lo valida el resolver único del KMS (anti-P245)
  // ★ SEC WIZ-SIGNTOKEN (audit 2026-07-22): step-up fresco OBLIGATORIO antes de
  // persistir datos de firma (paridad con initiateSigningSession_). Un resume_token
  // filtrado NO puede forjar consentimientos/billing sin probar posesión del buzón.
  // enrollment_group_id derivado del token (KAL-4), nunca del payload.
  // ②24: el buzón ya lo resolvió `requireSignerIdentity_` — se reusa, no se vuelve a
  // resolver (dos lectores del mismo dato divergen; y aquí además costaría lecturas).
  assertStepUpFresh_(sctx.enrollment_group_id, sctx.identity && sctx.identity.recovered_email, _huellaDePagina_(p), _discriminadorDeMarca_(p));
  // ★ SEC-STEPUP (finding #55): NO re-extender la ventana por uso (P-STEPUP-SLIDING retirado — convertía 10 min en infinitos → bypass del PII-gate en recarga).
  // ⛔ REGLA 3 — **AQUÍ NO SE REHACE LA COPIA, Y NO ES UN OLVIDO**: el KMS ENCOLA esta
  // escritura (`{ok:true, queued:true}`) y contesta antes de escribir nada. Pedirle la copia
  // ahora traería la foto de ANTES del cambio y la archivaría sellada como nueva. Se queda
  // marcada vieja —el tutor paga el viaje— hasta que el KMS avise o el repaso la rehaga:
  // lento, pero honesto (§`_wzCopiaAlDia_`).
  _wzCacheInvalidate_(p && p.resume_token, 'FACTURACION'); // WIZARD-CACHE: nunca stale tras un write — y `0º.quinquagies` B dice QUÉ escribió

  return kmsProxy_('enr.saveBillingInfoQueued', _conElHijoElegido_(Object.assign({}, sctx.identity, {
    // Canonical multi-payer reparto entre tutores (GUARDIAN only — sin facturación
    // a terceros). Se reenvía cuando el frontend lo manda; el KMS deriva grupo+signer
    // del token (KAL-4). Los campos single-payer top-level se mantienen por
    // backwards-compat con proxies/handlers que aún no leen `payers`.
    // CLI 10 (DL-E42 §3/§5): array de repartos PER-PARTICIPANTE (N subscriptions,
    // solo %). El KMS deriva grupo+enrollments del token (KAL-4) y valida que cada
    // enrollment_id ∈ grupo y cada pagador es guardian del grupo. Se reenvía solo en
    // modo "personalizar por hijo"; el default (un pagador para todos) sigue por
    // `payers`/single-payer (compat byte a byte con lo desplegado).
    per_participant:      (p.per_participant && p.per_participant.length) ? p.per_participant : undefined,
    payers:               (p.payers && p.payers.length) ? p.payers : undefined,
    payer_type:           p.payer_type           || null,
    payer_person_id:      p.payer_person_id      || null,
    fiscal_name:          p.fiscal_name          || null,
    fiscal_tax_id:        p.fiscal_tax_id        || null,
    fiscal_address_line1: p.fiscal_address_line1 || null,
    fiscal_address_city:  p.fiscal_address_city  || null,
    fiscal_postal_code:   p.fiscal_postal_code   || null,
    fiscal_country:       p.fiscal_country       || 'ES',
    billing_email:        p.billing_email        || null,
  }), p));
}

/**
 * WPERF-4 (bug 1) — Lee el reparto de facturación YA GUARDADO para rehidratar el
 * Step 8. Proxy fino a `enr.getSavedBillingSplits` (el KMS deriva grupo del token,
 * KAL-4). Devuelve `{ payers:[{payer_person_id, split_percentage, is_primary}],
 * per_participant:[{applicant_person_id, payers:[...]}] }`. Best-effort: si no hay
 * reparto guardado, ambos arrays vienen vacíos y el frontend cae a su seed default.
 *
 * @param {Object} p — { signing_token }
 * @returns {Object} `data` del KMS.
 */
function getSavedBillingSplits_(p) {
  // DL-A.3 — identidad unificada (colapso del signing_token). El KMS resuelve el
  // signer de (grupo+guardian) o del bearer legacy. Lectura → no se encola.
  const perfT0 = Date.now(); // PERF-KMS2
  const sctx = requireSignerIdentity_(p); // PERF-WIZ: guardian lo valida el resolver único del KMS (anti-P245)
  const perfIdentMs = Date.now() - perfT0;
  const perfP0 = Date.now();
  let data = kmsProxy_('enr.getSavedBillingSplits', sctx.identity);
  const perfProxyMs = Date.now() - perfP0;
  Logger.log('[PERF] getSavedBillingSplits t_identity=' + perfIdentMs + ' t_proxy=' + perfProxyMs +
             ' kms_fetch=' + PERF2_.kms_fetch_ms);
  if (p && p._perf === true) { // post-gate (KAL-4 ya pasó); solo segmentos+ms (KAL-11)
    data = Object.assign({}, data, { _perf: {
      t_identity_ms: perfIdentMs, t_proxy_ms: perfProxyMs,
      kms_fetch_ms: PERF2_.kms_fetch_ms, t_total_ms: Date.now() - perfT0,
    } });
  }
  return data;
}

/**
 * DL-080-A (B1) — Step 8: PRESUPUESTO del borrador + previews de modalidad.
 *
 * Proxy fino a `enr.getSubscriptionBudget`. El KMS deriva el grupo del
 * `resume_token` (KAL-4) y devuelve el presupuesto REAL del/los borrador(es) —
 * partidas, fechas, importes, descuento, reparto — más el preview read-only de cada
 * modalidad activa del catálogo del tenant. LECTURA → NO invalida caché.
 *
 * El wizard NO calcula dinero: solo formatea `amount_cents/100` (un solo lector,
 * guardarraíl money DL-080-A).
 *
 * @param {Object} p — { resume_token, n?, recovered_email? } o { signing_token }
 * @returns {Object} `data` del KMS — { subscriptions:[…], modalities_available }
 */
function getSubscriptionBudget_(p) {
  // Mismo gate de identidad que las demás LECTURAS del bloque Step 8
  // (getSavedBillingSplits_): el KMS re-valida token/guardián en el proxy.
  const sctx = requireSignerIdentity_(p);
  return kmsProxy_('enr.getSubscriptionBudget', sctx.identity);
}

/**
 * DL-080-A (B1) — Step 8: APLICA la modalidad elegida por la familia al BORRADOR.
 *
 * Proxy a `enr.applyPaymentModality`. El KMS valida server-side (KAL-4) que la
 * suscripción pertenece al grupo del token, exige estado BORRADOR (si no →
 * `NOT_EDITABLE`), y re-deriva el plan con el motor (`fin_upsertSubscriptionItem`
 * con `modality_id`). Devuelve el presupuesto YA refrescado — el frontend repinta
 * sin segunda llamada.
 *
 * KAL-5 capa 1 wizard-side: los dos UUID se validan ANTES de salir de aquí.
 * ESCRITURA → invalida la caché del grupo (nunca servir stale tras un write).
 *
 * @param {Object} p — { resume_token|signing_token, subscription_id, modality_id }
 * @returns {Object} `data` del KMS — { applied, already?, items_updated, budget }
 */
function applyPaymentModality_(p) {
  p = p || {};
  const subscriptionId = p.subscription_id ? String(p.subscription_id).trim() : '';
  const modalityId     = p.modality_id     ? String(p.modality_id).trim()     : '';
  assertValidUuid_(subscriptionId, 'subscription_id');   // KAL-5 capa 1
  assertValidUuid_(modalityId,     'modality_id');

  const sctx = requireSignerIdentity_(p);
  // ②27 — LA MODALIDAD DE PAGO ES DINERO, Y SU HERMANO DE LA MISMA PANTALLA YA LO PEDÍA.
  // `saveBillingInfo_` (el reparto entre pagadores, mismo paso 8) exige el código de un
  // solo uso desde WIZ-SIGNTOKEN; elegir CÓMO se paga —que re-deriva el plan entero con el
  // motor del KMS— no lo pedía. Un `resume_token` filtrado podía cambiarle el calendario de
  // pagos a una familia sin acreditar el buzón. Puerta copiada literal de
  // `saveBillingInfo_`: el buzón ya lo resolvió `requireSignerIdentity_` y se REUSA (dos
  // lectores del mismo dato divergen, y aquí además costaría lecturas).
  assertStepUpFresh_(sctx.enrollment_group_id, sctx.identity && sctx.identity.recovered_email, _huellaDePagina_(p), _discriminadorDeMarca_(p));
  _wzCacheInvalidate_(p && p.resume_token, 'FACTURACION'); // WIZARD-CACHE: nunca stale tras un write — y `0º.quinquagies` B dice QUÉ escribió

  // REGLA 3 — `enr_wizardApplyModality` re-deriva el plan y lo escribe SIN ENCOLAR, así que
  // su respuesta acredita el cambio. Y aquí importa el doble: el tutor sigue al paso 9, que
  // rehidrata — sin esto pagaría el viaje entero justo después de elegir cómo paga.
  var respModalidad = kmsProxy_('enr.applyPaymentModality', Object.assign({}, sctx.identity, {
    subscription_id: subscriptionId,
    modality_id:     modalityId,
  }));
  _wzCopiaAlDia_(p, respModalidad);    // bumpado arriba, archivado aquí (§`_wzCopiaAlDia_`)
  return respModalidad;
}

/**
 * PASO 7 · EL SIMULADOR DE CUOTAS — lectura, orientativa y sin compromiso (Diego 2026-08-19).
 *
 * Cita literal de Diego: «el paso 7 debería mostrar un pequeño simulador de las tarifas que
 * se aplicarían, permitiendo elegir la modalidad de pago. […] Esto no es una elección en
 * firme, es una simulación. La elección en firme se da en el paso 8, porque es la que se va
 * a firmar.»
 *
 * Proxy FINO a `enr.simularCuotas`. El KMS deriva el expediente del `resume_token` (KAL-4),
 * resuelve qué plantilla le toca a cada alumno y ensaya el calendario SIN escribir nada
 * (`fin.previewTemplateSchedule`). **El asistente NO calcula dinero**: pide y formatea
 * `amount_cents/100`, exactamente igual que el paso 8 — un segundo sitio que calculara
 * importes es lo que DL-080-A prohíbe.
 *
 * LECTURA ⇒ no invalida caché. Y **no lleva el código de un solo uso a propósito**: no muta
 * nada y no devuelve ni un dato personal más allá de los identificadores que la propia
 * sesión ya tiene; pedirlo dejaría sin ver sus tarifas a la familia que lleva más de diez
 * minutos repasando su solicitud, que es justo cuando llega al paso 7.
 *
 * ⭐ `0º.vicies.quinquies` (2026-08-22) — CACHE-FIRST, con una comprobación BARATA
 * antes de creerse la caché. El calentado de fondo (`_warmSimularCuotasPhase_`,
 * fase 'sim' del precalentado) suele dejar el resultado listo ANTES de que la
 * familia llegue al paso 7. DOS niveles, del más barato al más caro:
 *
 *   1. **`v` casa** (nada ha escrito en el grupo desde que se cacheó) → la foto es
 *      byte-idéntica a la de hoy: se sirve TAL CUAL, sin ni una llamada más.
 *   2. **`v` no casa** (algo escribió — puede ser una alergia, puede ser el
 *      programa) → se pregunta la HUELLA por el camino barato
 *      (`enr.huellaDeSimulacion`, que NUNCA ensaya una plantilla). Si casa
 *      con la que se guardó, la simulación sigue siendo la misma — se sirve TAL
 *      CUAL. (Hasta `0º.vicies.sexies` se refrescaba además `preferred_modality_id`;
 *      ese concepto se retiró entero y ya no hay nada que refrescar.)
 *
 * Solo si no hay caché o la huella no casa se paga el cálculo completo —
 * EXACTAMENTE el mismo que hacía esta función antes de hoy.
 *
 * @param {Object} p — { resume_token }
 * @returns {Object} `data` del KMS — { ok, motivo, simulaciones, huella }
 */
function simularCuotas_(p) {
  // KAL-4: el expediente sale del token, nunca del cuerpo. El KMS lo re-deriva igual.
  var groupId = requireResumeToken_(p);
  var token = String(p.resume_token).trim();
  try {
    var cache = CacheService.getScriptCache();
    var raw = _wzCacheGetChunked_(cache, _wzCacheKey_('sim', groupId));
    if (raw) {
      var env = JSON.parse(raw);
      if (env && env.data && env.huella) {
        var liveNow = _versionDeClase_(groupId, 'sim');
        if (env.v === liveNow) {
          Logger.log('[WZCACHE] HIT sim (sin escrituras) token=' + token.slice(0, 8) + '…');
          return env.data;
        }
        var chequeo = kmsProxy_('enr.huellaDeSimulacion', { resume_token: token });
        if (chequeo && chequeo.huella && chequeo.huella === env.huella) {
          // ⭐ 0º.vicies.sexies — antes se refrescaba aquí `preferred_modality_id`, el único
          // campo que podía cambiar sin mover la huella. Ese concepto se RETIRÓ ENTERO
          // (la marca de la forma de pago vive ahora solo en el navegador), así que la foto
          // cacheada se sirve TAL CUAL: no queda nada que refrescar.
          var dataFresca = env.data;
          // Se re-archiva con la `v` de ahora para que la PRÓXIMA lectura entre por
          // el nivel 1 (sin ni siquiera preguntar la huella) mientras nada más cambie.
          try {
            _wzCachePutChunked_(cache, _wzCacheKey_('sim', groupId),
              JSON.stringify({ v: liveNow, huella: env.huella, data: dataFresca }), 1800);
          } catch (eRewrite) { /* best-effort */ }
          Logger.log('[WZCACHE] HIT sim (huella casa) token=' + token.slice(0, 8) + '…');
          return dataFresca;
        }
      }
    }
  } catch (eR) { /* degrada al cálculo completo — nunca romper el paso 7 por esto */ }
  return _wzComputeYCachearSimulacion_(groupId, token);
}


/**
 * La familia PIDE CORREGIR una solicitud que ya envió (cola 18.quater, decisión de
 * Diego 2026-08-07, opción C).
 *
 * Hasta hoy, la familia que se equivocaba no tenía ningún botón: tenía que escribir a
 * admisiones y esperar a que alguien del colegio devolviera la solicitud a borrador a
 * mano.
 *
 * Proxy FINO a `enr.requestCorrection`. El wizard NO decide nada: no mira en qué
 * situación está el expediente, no lo reabre, no manda ningún correo. El KMS completa
 * UNA MARCA —el hecho de que la familia lo pidió— y lo que ocurra después lo declara
 * el colegio con sus avisos automáticos.
 *
 * KAL-4: el grupo lo deriva el KMS del `resume_token`; aquí se valida primero con
 * `requireResumeToken_` (defensa en dos capas, igual que el resto de mutaciones).
 * ESCRITURA ⇒ se invalida la caché del grupo (nunca servir algo viejo tras escribir).
 *
 * El KMS puede responder `requested:false` con un motivo —por ejemplo si el colegio
 * todavía no ha declarado la marca—. Eso se devuelve TAL CUAL: la pantalla tiene que
 * poder decirle a la familia que escriba a admisiones en vez de dejarla esperando un
 * «hecho» que no ha hecho nada.
 *
 * @param {{ resume_token:string, note?:string }} p
 * @returns {{ ok:boolean, requested:boolean, marked:number, reason?:string }}
 */
function requestCorrection_(p) {
  p = p || {};
  requireResumeToken_(p);                    // KAL-4 capa wizard (el KMS re-valida)
  // `0º.quinquagies` B — SIN motivo A PROPÓSITO: completa una marca del expediente; qué copias mueve depende de lo que el colegio
  // pida corregir. Sin medirlo, se tiran las cinco.
  _wzCacheInvalidate_(p.resume_token);       // WIZARD-CACHE: nunca stale tras un write
  // REGLA 3 — el KMS ESCRIBE AQUÍ SIN ENCOLAR (`enr_wizardRequestCorrection`, síncrono), así
  // que cuando contesta el cambio YA está en la base: la copia se puede rehacer de verdad.
  var respCorreccion = kmsProxy_('enr.requestCorrection', {
    resume_token: String(p.resume_token),
    note: p.note ? String(p.note).slice(0, 500) : null,
  });
  _wzCopiaAlDia_(p, respCorreccion);   // bumpado arriba, archivado aquí (§`_wzCopiaAlDia_`)
  return respCorreccion;
}

/**
 * La familia QUITA de su solicitud algo que ella misma añadió: una persona, un correo, un
 * teléfono, un vínculo o un documento subido.
 *
 * Hasta hoy el asistente sabía añadir y corregir, y NO sabía quitar: este despachador tenía
 * 46 acciones y ninguna borraba. Una familia que metía un tutor por error no podía
 * deshacerlo, y esas personas acababan en el resumen y en el paquete de firma.
 *
 * Proxy FINO a `enr.retirarDeLaSolicitud`. El wizard NO decide nada: no mira en qué situación está
 * el expediente, no elige qué se puede quitar, no borra nada por su cuenta — y **no escribe
 * en ninguna tabla**, que es la regla de este repositorio desde P1-A/P1-B.
 *
 * KAL-4: el expediente lo deriva el KMS del `resume_token`; aquí se valida primero con
 * `requireResumeToken_`. Lo que se quita viaja IDENTIFICADO en `retirar[]` — nunca «lo que
 * no venga en el mensaje se borra», que con un envío a medias vaciaría el expediente entero.
 *
 * ②27 — y además EXIGE EL CÓDIGO DE UN SOLO USO, en paridad con los manejadores de edición:
 * quitar es destructivo e irreversible para la familia, así que no puede pedir menos que
 * corregir. Ver el cuerpo para por qué NO lleva `assertGroupEditable_`.
 *
 * ESCRITURA ⇒ se invalida la caché del grupo (nunca servir algo viejo tras escribir).
 *
 * La respuesta trae el veredicto DE CADA elemento (`QUITADO` / `YA_ESTABA` / `RECHAZADO` /
 * `NO_SE_PUEDE` / `NO_SE_PUDO`) y, cuando la solicitud ya está enviada, un `bloqueado` con
 * su `mensaje`. Se devuelve TAL CUAL: la pantalla tiene que poder distinguir «se fue» de
 * «no se pudo», porque decirle a una familia que quitó algo que sigue ahí es justo el fallo
 * que esto viene a cerrar.
 *
 * @param {{ resume_token:string, retirar:Array<{clase:string,id:string}> }} p
 * @returns {{ ok:boolean, retirados:number, resultados:Array<Object>,
 *             bloqueado?:string, mensaje?:string }}
 */
function retirarDelExpediente_(p) {
  p = p || {};
  var grupoDeQuitar = requireResumeToken_(p);  // KAL-4 capa wizard (el KMS re-valida)
  // ②27 — DESTRUIR EXIGE LO MISMO QUE CORREGIR. Hasta hoy este manejador llevaba SOLO el
  // token, mientras que cambiar una letra de un nombre (`saveStep_` paso 'persons') sí
  // pedía el código de un solo uso. O sea: con un token observado se podían borrar
  // personas, correos, teléfonos, vínculos y documentos —hasta 50 por llamada— sin
  // acreditar el buzón, y la familia no puede deshacerlo. La puerta es la MISMA que la de
  // los OCHO manejadores que ya la llevaban, copiada literal de `saveStep_`: identidad del enlace
  // (②24 — la marca es del buzón que operó, la de otro tutor no vale) y ventana DURA de
  // 10 min sin extensión por uso (SEC-STEPUP finding #55).
  assertStepUpFresh_(grupoDeQuitar, _identidadDelEnlace_(p, grupoDeQuitar), _huellaDePagina_(p), _discriminadorDeMarca_(p));
  // NO se añade `assertGroupEditable_` aquí, y es deliberado: el KMS ya exige el borrador
  // y contesta con un `{bloqueado:'YA_ENVIADA', mensaje:…}` ESCRITO PARA LA FAMILIA
  // (kis-app kms-server/enr/retirada.gs) que la pantalla enseña tal cual. Un `throw`
  // NOT_EDITABLE por delante cambiaría ese mensaje por el genérico «no se pudo» — sería
  // paridad de forma pagada con una peor respuesta a la familia.
  // `0º.quinquagies` B — SIN motivo A PROPÓSITO: quita personas, correos, teléfonos, vínculos Y documentos en el MISMO lote: el
  // motivo no es uno solo. Se tiran las cinco.
  _wzCacheInvalidate_(p.resume_token);       // WIZARD-CACHE: nunca stale tras un write
  var lote = Array.isArray(p.retirar) ? p.retirar : [];
  // Tope defensivo: quitar es un acto de la familia sobre su propia pantalla, no un lote
  // masivo. Un mensaje con miles de elementos es ruido o un abuso, no un uso.
  if (lote.length > 50) {
    var e = new Error('Demasiados elementos a quitar de una vez.');
    e.code = 'BAD_REQUEST';
    throw e;
  }
  // REGLA 3 — `enr_wizardRetirar` retira FILA A FILA y SIN ENCOLAR: cuando contesta, lo
  // quitado ya no está. La copia se rehace con lo que el KMS ve ahora, no con lo que
  // pedimos quitar — que es la diferencia entre actualizar y adivinar.
  var respRetirada = kmsProxy_('enr.retirarDeLaSolicitud', {
    resume_token: String(p.resume_token),
    retirar: lote.map(function (it) {
      return {
        clase: it && it.clase ? String(it.clase).toUpperCase().slice(0, 20) : '',
        id:    it && it.id    ? String(it.id).slice(0, 64) : '',
      };
    }),
  });
  _wzCopiaAlDia_(p, respRetirada);     // bumpado arriba, archivado aquí (§`_wzCopiaAlDia_`)
  return respRetirada;
}

/**
 * DL-E49 §4/§9 — LA FAMILIA AVISA AL TUTOR QUE ACABA DE DECLARAR.
 *
 * Manda a ESE tutor su propio enlace de la solicitud, para que no dependa de que alguien
 * se lo diga. Es el **EMPUJÓN** que faltaba: declarar al segundo tutor ya se podía, y él
 * ya podía pedir su enlace tecleando SU correo en la portada — pero nadie se lo decía.
 *
 * ⛔ NO ES UN SEGUNDO REMITENTE. Proxy fino a `enr.avisarATutorDeLaSolicitud`, que delega
 * en `enr_addGuardianCore_` — la MISMA pieza que usa la escuela (`enr.addGuardianToApplication`).
 * Aquí no se compone ningún correo ni se escribe en ninguna tabla.
 *
 * LAS DOS PUERTAS, EN ESTE ORDEN (§"El token es la PRIMERA capa…", ②27):
 *   1. KAL-4 — el expediente sale del `resume_token`, NUNCA del cuerpo.
 *   2. El código de un solo uso, **a nombre del buzón que opera** (②24) y **antes** del
 *      viaje al KMS. Esto MANDA UN ENLACE DE ACCESO a la solicitud: con un token observado
 *      y sin candado se podría colar a un tercero en silencio. Pide lo mismo que corregir
 *      una letra de un nombre, que es lo mínimo defendible.
 *
 * NO lleva `assertGroupEditable_` a propósito: el KMS ya exige el asistente abierto
 * (`enr_assertWizardOpen_`) y contesta con un motivo accionable que la pantalla enseña;
 * un `NOT_EDITABLE` por delante lo sustituiría por el genérico «no se pudo».
 *
 * @param {Object} p — { resume_token, person_id, n?/recovered_email? }
 * @returns {Object} `data` del KMS: `{ok:true, aviso_enviado, destino_enmascarado, …}` o
 *   `{ok:false, motivo:'AUN_NO_CONSTA'|'SIN_CORREO'|'NO_ES_TUTOR'}`.
 */
function avisarATutor_(p) {
  p = p || {};
  var grupoDelAviso = requireResumeToken_(p);   // KAL-4 — primero, y el KMS lo re-valida.
  assertStepUpFresh_(grupoDelAviso, _identidadDelEnlace_(p, grupoDelAviso), _huellaDePagina_(p), _discriminadorDeMarca_(p));
  return kmsProxy_('enr.avisarATutorDeLaSolicitud', {
    resume_token: String(p.resume_token),
    person_id:    p.person_id ? String(p.person_id).slice(0, 64) : '',
  });
}

/**
 * Step 9 S-GDPR — submit 7 consents GDPR (DL-E27 §2 reformulado per DL-S64 §2.4).
 *
 * MODO CONSERVADOR GATE-B (acordado 2026-06-01): un set de consentimientos por
 * sesión de firma / iniciador único, sin fan-out per-guardian. El estudio
 * dual-parent (`docs/kms/research/dual-parent-question-respondent-model-2026-06.md`)
 * sigue abierto — cuando GATE-B se resuelva, el proxy se ampliará per-guardian.
 *
 * Proxy fino al KMS `enr.submitGdprConsents`. El KMS:
 *   - Inserta N filas en sysConsentsLog (1 por consent).
 *   - Obtiene sello FreeTSA por consent (graceful fallback si TSA falla).
 *   - Si GDPR_SCHOOL rechazado → `{blocked:true}` SIN completar milestone.
 *   - Si no bloqueado → completa milestone GDPR_CONSENTS_SUBMITTED per signer.
 *
 * Payload esperado:
 *   { resume_token, signing_token, signer_ip?, consents: [
 *     { consent_type_code, consent_use?, consented, consent_text_shown,
 *       consent_text_version?, language?, signed_method?, user_agent?,
 *       evidence_metadata_json? }, ...
 *   ] }
 *
 * @param {Object} p
 * @returns {Object} `data` del KMS (`{ blocked, milestone?, consents_recorded, ... }`).
 */
function submitGdprConsents_(p) {
  // DL-A.3 — identidad unificada (colapso del signing_token). DL-A.4 — encolado
  // (era ~95s síncrono): el KMS devuelve al instante {queued,job_id}.
  const sctx = requireSignerIdentity_(p); // PERF-WIZ: guardian lo valida el resolver único del KMS (anti-P245)
  // ★ SEC WIZ-SIGNTOKEN (audit 2026-07-22): step-up fresco OBLIGATORIO antes de
  // persistir consentimientos GDPR (legalmente vinculantes). Paridad con
  // initiateSigningSession_. Grupo derivado del token (KAL-4), nunca del payload.
  // ②24: y a nombre del buzón que opera — la marca de un tutor no firma por el otro.
  assertStepUpFresh_(sctx.enrollment_group_id, sctx.identity && sctx.identity.recovered_email, _huellaDePagina_(p), _discriminadorDeMarca_(p));

  if (!Array.isArray(p.consents) || !p.consents.length) {
    throw new Error('consents must be a non-empty array');
  }
  // ★ SEC-STEPUP (finding #55): NO re-extender la ventana por uso (P-STEPUP-SLIDING retirado — convertía 10 min en infinitos → bypass del PII-gate en recarga).
  // ⛔ REGLA 3 — **AQUÍ NO SE REHACE LA COPIA, Y NO ES UN OLVIDO**: el KMS ENCOLA esta
  // escritura (`{ok:true, queued:true}`) y contesta antes de escribir nada. Pedirle la copia
  // ahora traería la foto de ANTES del cambio y la archivaría sellada como nueva. Se queda
  // marcada vieja —el tutor paga el viaje— hasta que el KMS avise o el repaso la rehaga:
  // lento, pero honesto (§`_wzCopiaAlDia_`).
  _wzCacheInvalidate_(p && p.resume_token, 'FIRMA'); // WIZARD-CACHE: nunca stale tras un write — y `0º.quinquagies` B dice QUÉ escribió

  // GATE-B modo conservador: pasamos el array consents[] tal cual sin
  // estructura per-guardian adicional. El handler KMS lo persiste como un
  // set para el signer del iniciador.
  return kmsProxy_('enr.submitGdprConsentsQueued', _conElHijoElegido_(Object.assign({}, sctx.identity, {
    signer_ip:     p.signer_ip || null,
    consents:      p.consents,
  }), p));
}

/**
 * Step 10 S-REVIEW — confirma lectura de documentos (DL-E28 §6.2 reformulado
 * per DL-S64 §2.4).
 *
 * Proxy fino al KMS `enr.confirmReview`. El KMS completa el milestone
 * `REVIEW_CONFIRMED` para el signer (idempotente — si ya estaba COMPLETED
 * devuelve `{idempotent:true}`).
 *
 * Payload esperado: `{ resume_token, signing_token }`.
 *
 * @param {Object} p
 * @returns {Object} `data` del KMS (`{ idempotent, milestone }`).
 */
function confirmReview_(p) {
  // DL-A.3 — identidad unificada (colapso del signing_token). DL-A.4 — encolado.
  const sctx = requireSignerIdentity_(p); // PERF-WIZ: guardian lo valida el resolver único del KMS (anti-P245)
  // ★ SEC WIZ-SIGNTOKEN (audit 2026-07-22): step-up fresco OBLIGATORIO antes de
  // confirmar la revisión (evidencia del acto de firma). Paridad con
  // initiateSigningSession_. Grupo derivado del token (KAL-4), nunca del payload.
  // ②24: y a nombre del buzón que opera.
  assertStepUpFresh_(sctx.enrollment_group_id, sctx.identity && sctx.identity.recovered_email, _huellaDePagina_(p), _discriminadorDeMarca_(p));
  // ★ SEC-STEPUP (finding #55): NO re-extender la ventana por uso (P-STEPUP-SLIDING retirado — convertía 10 min en infinitos → bypass del PII-gate en recarga).
  // ⛔ REGLA 3 — **AQUÍ NO SE REHACE LA COPIA, Y NO ES UN OLVIDO**: el KMS ENCOLA esta
  // escritura (`{ok:true, queued:true}`) y contesta antes de escribir nada. Pedirle la copia
  // ahora traería la foto de ANTES del cambio y la archivaría sellada como nueva. Se queda
  // marcada vieja —el tutor paga el viaje— hasta que el KMS avise o el repaso la rehaga:
  // lento, pero honesto (§`_wzCopiaAlDia_`).
  _wzCacheInvalidate_(p && p.resume_token, 'FIRMA'); // WIZARD-CACHE: nunca stale tras un write — y `0º.quinquagies` B dice QUÉ escribió

  // DL-E44 §2 (2026-06-12): reenviar accepted[] al KMS — antes se descartaba aquí
  // (solo viajaba la identidad) y el KMS no podía persistir las aceptaciones por
  // documento como evidencia del hito REVIEW_CONFIRMED. El KMS valida cada
  // file_id contra los documentos de la sesión del token (KAL-4) antes de persistir.
  const reviewBody = Object.assign({}, sctx.identity);
  if (Array.isArray(p && p.accepted)) reviewBody.accepted = p.accepted;
  return kmsProxy_('enr.confirmReviewQueued', _conElHijoElegido_(reviewBody, p));
}

/**
 * Step 11 S-SIGN — inicia sesión de firma (DL-E28 §7-§13, §9.1).
 *
 * Proxy fino al KMS `enr.initiateSigningSession`. El KMS orquesta:
 *   (a) Genera/obtiene `pre_sign_file_id` de Carta + Contrato (CLI 32,
 *       `enr_generateSigningPackage_`).
 *   (b) Crea UNA sesión multi-documento vía `sys_createSigningSession_`
 *       (WS1b, framework DL-S46 §6) anclada a
 *       `(ENR_ADMISSION_SCHOOL, enrollment_group_id)`.
 *   (c) Invoca `sys_initiateSigningSession_` que dispatcha al driver
 *       Click & Sign real (CLI 25) — si las credenciales sandbox no están,
 *       el driver puede operar en modo mock via `is_mock=true` en
 *       `sysTenantServiceProviders_T`.
 *   (d) Devuelve signing_url + envelope_id + estado de la sesión.
 *
 * Payload esperado: `{ resume_token, signing_token? }`. El KMS resuelve
 * guardians, documentos y proveedor de firma desde el tenant config.
 *
 * @param {Object} p
 * @returns {Object} `data` del KMS (`{ session_id, envelopeId, signerUrls, state }`).
 */
/**
 * Inicia la sesión de firma (acto legal) vía el KMS.
 *
 * DL-E39 step-up: el acto de firma exige step-up fresco SIEMPRE (incondicional,
 * independiente de la ventana de inactividad) — firmar es la operación más
 * sensible del flujo. El enrollment_group_id se deriva del signing_token
 * (KAL-4), nunca del payload.
 *
 * @param {Object} p - { signing_token, client_ip? }
 *   - client_ip: EVIDENCIA forense del acto, NUNCA un gate. Es auto-reportada
 *     por el cliente y por tanto spoofable; se adjunta a la metadata del acto
 *     (KMS enr.initiateSigningSession) solo como pista, jamás para autorizar.
 */
function initiateSigningSession_(p) {
  // P-REVIEW-READONLY: create_only sólo CREA/garantiza la sesión DRAFT + tokens y
  // devuelve members/docs SIN despachar el envelope (KMS wizard-firma.gs).
  // Es preparación/lectura del Step 10, NO el acto legal de firma → no exige el
  // step-up INCONDICIONAL (ese gate es exclusivo del acto real, Step 11 sin create_only).
  const createOnly = !!(p && (p.create_only === true || p.create_only === 'true'));

  // DL-A.3 — identidad unificada (colapso del signing_token). DL-A.4 — encolado
  // (era 54-65s síncrono) + de-dupe server-side de create_only. El KMS resuelve
  // guardians/documentos/proveedor del grupo derivado de la identidad (KAL-4).
  // PERF-WIZ: la LECTURA create_only usa la identidad LIGERA (la validación del
  // guardian la hace el resolver único del KMS, anti-P245); el ACTO real de firma
  // (Step 11, sin create_only) conserva el camino COMPLETO de requireSignerContext_
  // — P222: las protecciones del acto jamás se adelgazan.
  const perfT0 = Date.now(); // PERF-KMS2
  const sctx = createOnly ? requireSignerIdentity_(p) : requireSignerContext_(p);
  const perfIdentMs = Date.now() - perfT0;

  // DL-E39: step-up INCONDICIONAL antes de iniciar el ACTO de firma (Step 11).
  // enrollment_group_id derivado de la identidad (KAL-4), nunca del payload.
  // ②24: y a nombre del buzón que opera — nadie inicia la firma del otro con la marca
  // que se ganó él. El buzón ya lo resolvió el gate de identidad: se reusa.
  if (!createOnly) assertStepUpFresh_(sctx.enrollment_group_id, sctx.identity && sctx.identity.recovered_email, _huellaDePagina_(p), _discriminadorDeMarca_(p));
  // ★ SEC-STEPUP (finding #55): NO re-extender la ventana por uso (P-STEPUP-SLIDING retirado — convertía 10 min en infinitos → bypass del PII-gate en recarga).

  // IP forense (best-effort): adjunta client_ip a la metadata del acto si el
  // cliente la reporta. KAL-11: redacta la IP en logs locales (no la imprimimos
  // aquí; la pasamos al KMS, que registra el acto en sysLegalActsLog).
  const clientIp = (p && typeof p.client_ip === 'string') ? p.client_ip.trim() : null;

  // ★ CLI 468 — EL HIJO ELEGIDO VIAJA AL KMS, por el MISMO sitio que ya lo mandan los actos
  // 8/9/10 (`_conElHijoElegido_` → `_hijoElegidoDelPayload_`). Sin él, `enr_resolveSignerContext_`
  // resolvía SIEMPRE la sesión primaria (medido en el KMS: `enr_expedienteElegidoDelPayload_` ya
  // lo honra, y su memo `sigmemo_` ya lo lleva en la clave) ⇒ la LISTA de documentos que el paso
  // 10 le enseñaba al segundo hermano era la del primero. Solo por la vía del enlace: con
  // `signing_token` la sesión ya es la del token.
  const proxyPayload = _conElHijoElegido_(Object.assign({}, sctx.identity), p);
  if (createOnly) proxyPayload.create_only = true; // P-REVIEW-READONLY: NO despacha envelope
  if (clientIp) proxyPayload.client_ip = clientIp; // evidencia forense, NUNCA gate

  // DL-A.4 / DL-B — encolar SOLO el DISPATCH real (envelope, 54-65s síncronos). El
  // path create_only es una LECTURA/preparación idempotente del estado de la sesión
  // (members/state/signerUrls) que SignReview/SignSign consumen SÍNCRONAMENTE en el
  // mount + polling (initiateSigningRead) — encolarlo rompería esa lectura. El KMS ya
  // lo de-dupea/idempotentiza server-side; el single-flight de api.js lo de-dupea en
  // cliente. Por eso create_only → endpoint SÍNCRONO; dispatch → endpoint encolado.
  // SPEC-WIZ-WARMUP-V2 (2026-06-12) — cache-first POST-GATES de la LECTURA
  // create_only (members/state del paquete; 45-48s e2e en frio, #65). El warm la
  // cocina con el MISMO endpoint KMS; la entrada guarda live_version + `n` (stale
  // o guardian distinto → vivo). El ACTO real (sin create_only) JAMAS toca cache (P222).
  if (createOnly && p && p.resume_token) {
    try {
      // ★ CLI 468 — LA COPIA DEL PAQUETE VA POR (SOLICITUD × HIJO ELEGIDO). Guarda la respuesta
      // `create_only` de UNA sesión —o sea, de UN hijo— y su clave era solo la solicitud ⇒ el
      // acierto ocurría ANTES de preguntarle al KMS y le servía al segundo hermano la lista de
      // documentos del primero, hasta 1800 s. ⛔ Sin selección, la clave es byte a byte la de hoy.
      const selPaquete = _hijoElegidoDelPayload_(p);
      const wzMemKey = _wzCacheKey_('mem', _sufijoCopiaDelPaquete_(sctx.enrollment_group_id, p));
      const wzMemRaw = _wzCacheGetChunked_(CacheService.getScriptCache(), wzMemKey);
      if (wzMemRaw) {
        const memEntry = JSON.parse(wzMemRaw);
        if (memEntry && memEntry.data && memEntry.v === _versionDeClase_(sctx.enrollment_group_id, 'mem')) {
          Logger.log('[WZCACHE] HIT mem token=' + String(p.resume_token).slice(0, 8) + '...');
        _dbgEv_('cache', 'HIT mem');
          return (p._perf === true)
            ? Object.assign({}, memEntry.data, { _perf: { cache_hit: true, t_identity_ms: perfIdentMs, t_total_ms: Date.now() - perfT0 } })
            : memEntry.data;
        }
        if (memEntry && memEntry.data) {
          CacheService.getScriptCache().remove(wzMemKey + '_meta');
          Logger.log('[WZCACHE] STALE mem token=' + String(p.resume_token).slice(0, 8) + '... — invalidado');
        }
      }
      // V2.2 single-flight: si el warm está cocinando los members (log Diego 15:07 —
      // 2-3 lecturas create_only VIVAS de 37-49s compitiendo con el warm), esperar
      // su resultado (≤40s) antes de duplicar la lectura.
      // ⛔ CLI 468 — EL SINGLE-FLIGHT SOLO APLICA SIN SELECCIÓN, y no es una excepción cómoda:
      // el calentamiento cocina ÚNICAMENTE la clave sin selección, así que esperar bajo una clave
      // con hijo sería esperar por algo que NUNCA va a llegar a esa clave — segundos regalados
      // dentro de la espera del tutor, y al final el mismo camino vivo.
      if (!wzMemRaw && !selPaquete) {
        _dbgEv_('wait', 'single-flight mem');
        const awaitedMem = _wzAwaitWarm_('wzck_mem_' + sctx.enrollment_group_id, wzMemKey, 40000);
        if (awaitedMem) {
          const memE2 = JSON.parse(awaitedMem);
          if (memE2 && memE2.data && memE2.v === _versionDeClase_(sctx.enrollment_group_id, 'mem')) {
            Logger.log('[WZCACHE] HIT mem (single-flight) token=' + String(p.resume_token).slice(0, 8) + '...');
            return (p._perf === true)
              ? Object.assign({}, memE2.data, { _perf: { cache_hit: true, single_flight: true, t_total_ms: Date.now() - perfT0 } })
              : memE2.data;
          }
        }
      }
    } catch (eWzMem) { /* best-effort → camino vivo */ }
  }

  const action = createOnly ? 'enr.initiateSigningSession' : 'enr.initiateSigningSessionQueued';
  const perfP0 = Date.now(); // PERF-KMS2
  let data = kmsProxy_(action, proxyPayload);
  const perfProxyMs = Date.now() - perfP0;
  Logger.log('[PERF] initiateSigningSession create_only=' + createOnly + ' t_identity=' + perfIdentMs +
             ' t_proxy=' + perfProxyMs + ' kms_fetch=' + PERF2_.kms_fetch_ms);
  // WIZARD-CACHE write-through de la lectura create_only (best-effort).
  if (createOnly && p && p.resume_token && data && data.members && data.members.length) {
    try {
      _wzCachePutChunked_(CacheService.getScriptCache(),
        _wzCacheKey_('mem', _sufijoCopiaDelPaquete_(sctx.enrollment_group_id, p)),
        JSON.stringify({ v: _versionDeClase_(sctx.enrollment_group_id, 'mem'), data: data }), 1800);
    } catch (eWzWtM) { /* best-effort */ }
  }
  // PERF-KMS2: `_perf` SOLO en la LECTURA create_only (el ACTO real jamás se toca — P222)
  // y solo post-gate (KAL-4) bajo flag explícito. KAL-11: segmentos+ms, sin tokens.
  if (createOnly && p && p._perf === true) {
    data = Object.assign({}, data, { _perf: {
      t_identity_ms: perfIdentMs, t_proxy_ms: perfProxyMs,
      kms_fetch_ms: PERF2_.kms_fetch_ms, t_total_ms: Date.now() - perfT0,
    } });
  }
  return data;
}

// ─── DL-A — capa de datos del wizard (hidratación consolidada + liveState) ────

/**
 * DL-A.1 (spec §1) — Hidratación consolidada: UNA llamada devuelve TODO (datos 11 pasos
 * + lookups + qbResponses + contexto de firma + billing + versión liveState). Proxy fino
 * al KMS `enr.hydrateApplication` (DL-E41: el KMS es la fuente de verdad de datos; el wizard
 * transporta identidad y renderiza). KAL-4: el gate `requireResumeToken_` valida el
 * resume_token (grupo server-side); el guardian que recupera se resuelve server-side del
 * `recovered_email` (a1) — en el wizard para el gate, y de nuevo en el KMS.
 *
 * El frontend (DL-B) llena su store en memoria con este payload y NUNCA re-fetchea al
 * navegar (elimina resumeSession+fetchLookups+getSavedBillingSplits+resolveSigningToken
 * + los re-fetch por-navegación — causa raíz de la spec).
 *
 * @param {Object} p — { resume_token, recovered_email? }
 * @returns {Object} payload consolidado del KMS.
 */
/**
 * OTP-WARM pieza B (spec 2026-06-11): ceba la cache warm del hydrate DURANTE la ventana
 * del OTP, sin devolver PII. La idea de Diego ("por qué no está el wizard precargando
 * datos… sólo se pone a hidratar cuando introduzco el otp"): lo que el OTP autoriza es
 * VER la PII, no COCINARLA — la identidad (grupo) ya la da el resume_token. Este endpoint
 * dispara la MISMA ensamblación que hydrateSession_ (proxy enr.hydrateApplication, cuya cache
 * warm KMS-side se ceba en el write-through de SPEC-WIZ-WARMUP) y DESCARTA el resultado:
 * al cliente solo cruza {ok, warmed}. Tras validar el OTP, hydrateSession sirve warm-hit.
 *
 * Guardas: requireResumeToken_ (KAL-4) + rate-limit 1 warm/grupo/120s (es caro). El
 * frontend lo dispara fire-and-forget al pintar la pantalla OTP.
 *
 * `0º.septies` (2026-08-21): el freno se comprueba en DOS capas — primero por token (sin viaje),
 * después la de siempre por expediente. Ver el comentario dentro de la función.
 */
/**
 * Llave del freno del precalentado por TOKEN — `0º.septies` (2026-08-21).
 *
 * Existe para poder frenar ANTES de la puerta, que hoy cuesta un viaje al KMS de ~22 s. El token
 * es la única identidad que el llamante trae sin coste, y **un token pertenece a un solo
 * expediente**, así que por ese eje el freno no se afloja.
 *
 * Va RESUMIDA (`sha256` truncado, mismo molde que el memo de lectura del gate `rtmemo_`): el
 * `resume_token` es un secreto de portador y no se escribe en claro (KAL-11).
 *
 * Token ausente o malformado → `null` ⇒ NO se frena aquí y `requireResumeToken_` lo rechaza igual
 * que siempre (`assertValidUuid_` → `BAD_REQUEST`): comportamiento byte-idéntico al de antes.
 * @private
 */
function _warmRateLimitTokenKey_(token) {
  try {
    assertValidUuid_(token, 'resume_token');
    return 'warmrltok_' + sha256Hex_(Utilities.newBlob(String(token).trim()).getBytes()).slice(0, 40);
  } catch (e) {
    return null;
  }
}

function warmSession_(p) {
  // ⛔ `0º.septies` (2026-08-21) — EL FRENO VA DELANTE DEL TRABAJO CARO. Esto es EL MODELO, no un
  //    respaldo: mismo criterio que §"Las CINCO puertas del asistente" (*«la verja va ANTES del
  //    trabajo caro y del cupo»*). MEDIDO en el registro real de Diego del 2026-08-20: una SEGUNDA
  //    llamada de precalentado gastó 24.200 ms —22.023 de ellos en el viaje
  //    `enr.expedienteDelToken` que hace `requireResumeToken_`— para acabar contestando
  //    `RATE_LIMITED`. El freno mira una memoria local y cuesta microsegundos.
  //
  //    SON DOS CAPAS, y la segunda NO SE TOCA. La de abajo (por EXPEDIENTE, `warmrl_<groupId>`)
  //    sigue exactamente donde estaba y con la misma llave, así que el freno NO se afloja aunque el
  //    enlace ROTE — y rota: `sendMagicLink_` lo renueva por `enr.renewApplicationSession`, con cupo de
  //    hasta 5 por hora y buzón (`_checkMagicLinkRateLimit_`). La capa nueva va por TOKEN, la llave
  //    que el llamante YA trae sin coste, y solo puede AÑADIR cortes: nunca quitarlos. En el peor
  //    caso (token rotado) el comportamiento es el de siempre — se paga el viaje y frena la capa 2.
  //
  //    KAL-4 INTACTA: el expediente lo sigue derivando la puerta DEL ENLACE, jamás del cuerpo de la
  //    petición. La llave va resumida (`sha256`), como el memo del gate: el token es un secreto de
  //    portador y no se escribe en claro en ningún sitio (KAL-11).
  //    ★ «El enlace entra sin esperar» (2026-09-14) — **UN ENVÍO DE ENLACE NO SE FRENA AQUÍ.**
  //    MEDIDO con arnés sobre estas mismas funciones: con una copia ya caliente de los últimos
  //    120 s (una visita anterior, un clic al enlace viejo), el precalentado del envío salía por
  //    `RATE_LIMITED` **sin rehacer nada** ⇒ el clic recibía la copia VIEJA, justo lo contrario
  //    de lo que la especificación pide (*«aprovechas para mover el caché y refrescarlo con los
  //    últimos datos de la BD de esa solicitud»*).
  //    ⛔ NO se afloja «el cupo»: el de verdad —5 envíos por hora y buzón,
  //    `_checkMagicLinkRateLimit_`— sigue intacto y corre ANTES, en `sendMagicLink_`. Esto de
  //    aquí es el freno ANTI-ESTAMPIDA del precalentado que dispara el cliente, y el pase que
  //    lo exime es **de un solo uso** (`_mintWarmPass_`, consumido en `warmBundle_`) y solo lo
  //    minta un envío ⇒ como mucho UN refresco por envío, y los envíos ya están capados.
  //    ⚠️ Y se SIGUE SELLANDO el freno: el siguiente precalentado normal se frena igual.
  const _deUnEnvio = !!(p && p.refrescar);
  const rlCache = CacheService.getScriptCache();
  const rlTokenKey = _warmRateLimitTokenKey_(p && p.resume_token);
  if (rlTokenKey) {
    if (rlCache.get(rlTokenKey) && !_deUnEnvio) return { ok: true, warmed: false, reason: 'RATE_LIMITED' };
    rlCache.put(rlTokenKey, '1', 120);
  }

  const groupId = requireResumeToken_(p);
  const rlKey = 'warmrl_' + groupId;
  if (rlCache.get(rlKey) && !_deUnEnvio) return { ok: true, warmed: false, reason: 'RATE_LIMITED' };
  rlCache.put(rlKey, '1', 120);

  // Identidad efectiva — VERBATIM de hydrateSession_ (IDENTITY-FROM-LINK): la clave de
  // la cache warm KMS incluye recovered_email + locale; debe coincidir con la que usará
  // el hydrate real post-OTP o el warm no haría hit.
  // ②17 (sexto tramo): la cabecera la sirve el KMS (`_expedienteDelToken_`, lector ÚNICO).
  //   Degrada a null exactamente como el `try/catch` que había aquí — sin fila, la identidad
  //   vuelve a ser group-scoped, que es el comportamiento previo.
  const bindGroupRow = _expedienteDelToken_(p.resume_token).fila;
  const effRecoveredEmail = effectiveRecoveredEmail_(p && p.resume_token, p && p.recovered_email, p && p.n, bindGroupRow);

  // WIZARD-CACHE (decisión Diego 2026-06-12): el warm de la pantalla OTP cocina el
  // bundle ENTERO wizard-side (hydrate troceado + admission + PDFs del paquete), no
  // solo el warm KMS — cubre la entrada SIN link fresco (en el caso normal el trigger
  // del envío del magic-link ya lo dejó caliente; warmEntryBundle_ es idempotente:
  // si wz_hyd_<token> ya está, reusa y solo completa lo que falte). La misma llamada
  // enr.hydrateApplication de antes vive DENTRO del bundle → el warm KMS (L2) se ceba igual.
  var w = warmEntryBundle_(String(p.resume_token).trim(), effRecoveredEmail || null,
    (p && p.language) ? String(p.language).trim() : null, (p && p.n) || null, groupId,
    { refrescar: !!(p && p.refrescar) });
  if (!w.hydrate) {
    // Best-effort: un warm fallido no es error de cara al cliente (el hydrate real
    // post-OTP seguirá su camino normal). Log redactado para correlación.
    Logger.log(redact_('[warmSession_] warm FALLÓ group=' + groupId));
    return { ok: true, warmed: false, reason: 'WARM_FAILED' };
  }
  return { ok: true, warmed: true, docs: w.docs, members: w.members };
}

/**
 * SPEC-WIZ-WARMUP-V2 (2026-06-12, arquitectura dictada por Diego) — action pública del
 * precalentado del bundle de entrada. La dispara el frontend FIRE-AND-FORGET justo tras
 * pedir un magic link (auto-invocación concurrente del wizard a su propio /exec): la
 * ejecución invocada sigue viva server-side aunque el caller corte la conexión
 * (VERIFICADO 2026-06-12: curl -m 3 sobre warmSession → bundle cocinado, cache HIT).
 * PROHIBIDO el trigger temporal (mecanismo V1, retirado — no ganaba la carrera del
 * "minuto muerto"). NOTA de plataforma: UrlFetchApp NO soporta timeout configurable,
 * por eso el caller que corta es el frontend (browser), no el backend.
 *
 * Dos modos:
 *  - { ticket }: ticket opaco single-use (TTL 300s, _mintWarmTicket_) que mapea
 *    server-side a [{t,n,e,l}] — el frontend nunca conoce el resume_token nuevo.
 *    Ticket desconocido/expirado/reusado → NO hay nada que calentar: {ok:true} (la
 *    MISMA respuesta del ticket real y del señuelo — sin oráculo) + log. Solo un
 *    ticket MAL FORMADO es un fallo: {ok:false, error:{code:'TICKET_MALFORMADO'}}.
 *  - { resume_token, n?, language? }: passthrough a warmSession_ (gate KAL-4
 *    requireResumeToken_ dentro). Útil para verificación outside-in por curl.
 *
 * Seguridad: KAL-4 intacta (el warm se computa contra el grupo derivado del token
 * server-side; el servido re-valida gates token+step-up). Devuelve SOLO conteos.
 * Multi-familia: claves per-token/per-ticket, cero estructuras compartidas con RMW.
 */
function warmBundle_(p) {
  // ── Fase HIJA (V2.1): pase interno single-use minteado por el padre ──────────
  if (p && p.pass) {
    var ps = String(p.pass).trim();
    try { assertValidUuid_(ps, 'pass'); } catch (eVp) { return { ok: false }; }
    var pCache = CacheService.getScriptCache();
    var pKey = 'wzwp_' + ps;
    var pRaw = pCache.get(pKey);
    pCache.remove(pKey); // single-use SIEMPRE
    if (!pRaw) return { ok: false };
    var it0;
    try { it0 = JSON.parse(pRaw) || {}; } catch (ePp) { return { ok: false }; }
    if (!it0.t) return { ok: false };
    // El vale lo acuñó este servidor: su `n` acompaña a lo que se le pregunte al KMS (kmsProxy_).
    _N_DE_LA_PETICION_ = _esUuid_(it0.n) ? String(it0.n).trim() : '';
    if (it0.phase === 'mem') return _warmMembersDocsPhase_(it0);
    // `0º.vicies.quinquies` — fase 'sim': la simulación de cuotas del paso 7.
    if (it0.phase === 'sim') return _warmSimularCuotasPhase_(it0);
    // fase 'kms' — bundle KMS-side (hydrate+admission+members+docs), mismo gate
    // KAL-4 y rate-limit que el warm de la pantalla OTP (warmSession_).
    try {
      return warmSession_({ resume_token: it0.t, n: it0.n || null, recovered_email: it0.e || null,
                            language: it0.l || null, refrescar: !!it0.r });
    } catch (eWk) {
      Logger.log(redact_('[warmBundle_] fase kms non-fatal — ' + (eWk && eWk.message)));
      return { ok: false };
    }
  }
  if (p && p.ticket) {
    // ── «NO HABÍA NADA QUE CALENTAR» NO ES UN FALLO (2026-08-15) ──────────────
    // El ticket es SINGLE-USE y dura 300 s: que ya esté gastado (la familia recargó,
    // el navegador repitió la petición) o caducado es lo NORMAL, no una avería. Al
    // devolver `{ok:false}` sin más, el sobre de `doPost` sale con `ok:false`
    // (`jsonResponse_({ok:true, ...result})` — el resultado pisa al sobre), y el
    // cliente lo trata como error del servidor: `api.js` escribe un ERROR ROJO en la
    // consola de la familia («Unknown server error», porque tampoco había `error`)
    // para algo que fue bien. El precalentado es best-effort POR CONTRATO — no puede
    // usar el canal de error del sobre para decir "no había nada".
    //
    // Se distingue AQUÍ, en el único sitio que sabe cuál de las dos cosas pasó:
    //   · ticket mal formado          → FALLO del llamante  → `ok:false` NOMBRADO.
    //   · gastado / caducado / vacío  → nada que calentar   → `ok:true` y al log.
    // WIZ-ENUM: la respuesta del camino "nada que calentar" es la MISMA `{ok:true}`
    // del ticket real y del señuelo (`_magicLinkConstantAck_`), así que sigue sin
    // haber por dónde preguntar si ese correo tiene expediente.
    var tk = String(p.ticket).trim();
    try { assertValidUuid_(tk, 'ticket'); }
    catch (eV) { return { ok: false, error: { code: 'TICKET_MALFORMADO', message: 'ticket inválido' } }; }
    var cache = CacheService.getScriptCache();
    var key = 'wzwt_' + tk;
    var raw = cache.get(key);
    cache.remove(key); // single-use SIEMPRE (también si el parse falla)
    if (!raw) {
      Logger.log('[warmBundle_] nada que calentar: ticket gastado o caducado');
      return { ok: true };
    }
    var items = [];
    try { items = JSON.parse(raw) || []; }
    catch (eP) {
      Logger.log('[warmBundle_] nada que calentar: ticket ilegible en cache');
      return { ok: true };
    }
    // V2.1: por cada item, fases hijas CONCURRENTES (fetchAll al propio /exec):
    //  - 'kms': hydrate+admission+members+bytes PDF (30-90s, dominado por el pull KMS).
    //  - 'mem': members + bytes del paquete de firma, independiente del hydrate.
    //  - 'sim': la simulación de cuotas del paso 7 (`0º.vicies.quinquies`) — ~89 s,
    //    independiente de las otras dos, para que esté lista antes de que la familia
    //    llegue al paso 7 (el listón de Diego: «cuando lleguen todo debe ser
    //    instantáneo»). Best-effort: si no calienta a tiempo, el paso 7 la calcula
    //    ella misma, como hoy.
    // Antes secuencial: el warm no ganaba la carrera del minuto muerto (round 5).
    // ②17 (2026-08-15): había una fase 'res' que precocinaba el payload de
    // `resumeSession` con ~24 lecturas directas a AppSheet —salud, alergias, dieta y
    // NEAE de menores incluidas— en CADA envío de enlace. Se retiró con el manejador:
    // su memoria solo la leía `resumeSession`, y el frontal no lo llamaba desde que el
    // camino vivo pasó a ser `hydrateSession` → KMS. Lo que calienta el camino vivo es
    // la fase 'kms', que sigue intacta.
    var passes = [];
    items.forEach(function(it) {
      if (!it || !it.t) return;
      // ★ 2026-09-14 — `r` viaja del ticket al pase: un ticket minteado por un ENVÍO de enlace
      // pide REHACER la copia con los datos de ahora, no reusar la que hubiera.
      var pk = _mintWarmPass_({ t: it.t, n: it.n || null, e: it.e || null, l: it.l || null, phase: 'kms', r: it.r ? 1 : 0 });
      // V2.3: fase 'mem' CONCURRENTE e independiente del hydrate — el paso 10
      // (members+docs) queda caliente aunque el usuario llegue en <60s.
      var pm = _mintWarmPass_({ t: it.t, n: it.n || null, e: it.e || null, l: it.l || null, phase: 'mem' });
      var psim = _mintWarmPass_({ t: it.t, n: it.n || null, e: it.e || null, l: it.l || null, phase: 'sim' });
      if (pk) passes.push({ pass: pk });
      if (pm) passes.push({ pass: pm });
      if (psim) passes.push({ pass: psim });
    });
    _wzSelfFetchAll_(passes);
    // WIZ-ENUM: el CONTEO de fases se queda en el log, no en la respuesta — un
    // ticket señuelo (`_magicLinkConstantAck_`, 0 items) daría `phases:0` frente a
    // `phases:3` de uno real, reabriendo por esta puerta el oráculo de existencia.
    // Ningún consumidor lee `phases` (el frontend hace fire-and-forget `.catch()`).
    Logger.log('[warmBundle_] ticket kicked, phases=' + passes.length);
    return { ok: true };
  }
  // Sin ticket: mismo gate y semántica que el warm de la pantalla OTP (KAL-4 dentro).
  var wsOut = warmSession_(p);
  // `0º.vicies.quinquies` — esta llamada YA es fire-and-forget desde el cliente
  // (ResumePage.jsx, tras clicar el enlace: `setTimeout(...).catch(()=>{})`). El
  // hydrate de arriba YA quedó caliente antes de esta línea — no se le resta ni un
  // milisegundo—; AHORA, en la misma ejecución ya olvidada por el navegador, se
  // calienta TAMBIÉN la simulación del paso 7 en su propia fase (mismo mecanismo
  // del ticket — `_mintWarmPass_`/`_wzSelfFetchAll_` —, nunca uno nuevo). Sin
  // `resume_token` o con uno inválido, `_warmSimularCuotasPhase_` no hace nada.
  try {
    var psimDirecto = _mintWarmPass_({
      t: p && p.resume_token, n: (p && p.n) || null,
      e: (p && p.recovered_email) || null, l: (p && p.language) || null, phase: 'sim',
    });
    if (psimDirecto) _wzSelfFetchAll_([{ pass: psimDirecto }]);
  } catch (eSimDirecto) { /* best-effort — nunca puede tumbar el warm de siempre */ }
  return wsOut;
}

function hydrateSession_(p) {
  const groupId = requireResumeToken_(p);  // KAL-4 + TTL 7d + abandoned gate

  // DL-B — gracia magic-link + gate PII (espejo EXACTO de resumeSession_:2116-2198).
  // El endpoint consolidado de DL-A (enr.hydrateApplication) NO conoce el step-up/nonce del
  // wizard (viven en SU ScriptCache), así que esas dos semánticas se aplican AQUÍ:
  //  (1) Gracia (IDENTITY-FROM-LINK): anclada al resume_token recién rotado
  //      (mlgrace_<resume_token>), NO al `?n=` (que ahora lleva email_id, identidad). Si
  //      el token tiene marcador válido (<10 min) → step-up fresco → sin OTP (step_up_fresh:true).
  //  (2) Gate PII (DL-E39): si el step-up NO está fresco, el cliente ANÓNIMO recibe SOLO
  //      lo no-PII (estructura + admission + lookups + versión) con pii_gated:true; la PII
  //      (persons/relations/documents/responses + billing) NUNCA cruza al cliente antes
  //      del OTP. El wizard backend (trusted) sí recibe todo del KMS, pero lo filtra.
  // ②24 — la marca es del buzón que operó, no del expediente entero (un solo resolvedor).
  const personaEmail = _identidadDelEnlace_(p, groupId);
  const graceOk = _consumeMagicLinkNonce_(p && p.resume_token, groupId, personaEmail);
  const paginaViva = _huellaDePagina_(p);
  const discMarcaHyd = _discriminadorDeMarca_(p);   // ★ D213 — la ranura de este tutor
  if (graceOk) _markStepUpFresh_(groupId, 'GRACE', personaEmail, paginaViva, discMarcaHyd);
  const marcaStepUp = _leerMarcaStepUp_(groupId, personaEmail, paginaViva, discMarcaHyd);
  const stepUpFresh = marcaStepUp.fresh;
  // 2026-08-20 — el cliente necesita saber CUÁNTO le queda, no solo si está fresco: con
  // el booleano a secas su espejo local echaba su propia cuenta de 10 min y divergía de
  // la del servidor (el defecto que #30 documentó). Ahora la cuenta la manda quien la
  // tiene, y el aviso de los dos minutos se pinta sobre el tiempo REAL.
  const stepUpRestanteS = marcaStepUp.restante_s;
  const stepUpCierre = marcaStepUp.cierre;

  // A (WIZARD-STEPUP) — gate ANTES de pagar el hydrate pesado. El gate PII (DL-E39)
  // estaba DESPUÉS del kmsProxy_ (~30s) → el OTP de entrada salía tras la espera. Ahora,
  // si el step-up NO está fresco, NO montamos el expediente: el StepUpGate del frontend
  // solo necesita `group` (enrollment_group_id + resume_token), así que basta la CABECERA.
  //
  // ②17 (sexto tramo): esa cabecera la sirve el KMS (`_expedienteDelToken_`, lector ÚNICO)
  //   PROYECTADA a cinco campos — antes se leía `enrEnrollmentGroups` directamente y la
  //   fila ENTERA cruzaba a este proceso público y de ahí al navegador, `magic_link_token`
  //   incluido. Medido el 2026-08-15: en esta rama el cliente solo usa
  //   `enrollment_group_id` (`WizardContext.jsx:913`), `resume_token` (`:914`) y
  //   `submitted_at` (`ResumePage.jsx:120`, registro) — `hydrateFromResume` RETORNA en
  //   `:946` antes de tocar nada más. Por eso ya no se normaliza `desired_start_date`:
  //   no cruza (y su sede canónica es `enrEnrollments`, no la cabecera).
  //
  // Comportamiento ante fallo IDÉNTICO al de la lectura que vivía aquí: `appsheetRequest_`
  //   LANZA y este punto no la envolvía en `try` ⇒ «no se pudo preguntar» LANZA. «No hay
  //   fila» sigue siendo `group:null`, que el gate acepta (ya tiene el token en su closure).
  if (!stepUpFresh) {
    const consultaCab = _expedienteDelToken_(p.resume_token);
    if (!consultaCab.ok) {
      const eCab = new Error('No se pudo leer la cabecera del expediente.');
      eCab.code = 'INTERNAL_ERROR';
      throw eCab;
    }
    // ⛔ (A2) Sin el código no se dice de quién es la solicitud. El navegador no lo usa en esta rama.
    const group = consultaCab.fila ? Object.assign({}, consultaCab.fila) : null;
    if (group) { delete group.primary_email; delete group.requester_person_id; }
    return {
      group,
      enrollments:    [],
      admission:      null,
      lookups:        {},
      questions:      null,
      live_version:   0,
      persons:        [], relations: [], documents: [], responses: [],
      billing_splits: { payers: [], per_participant: [] },
      step_up_fresh:  false,
      step_up_restante_s: 0,
      pii_gated:      true,
    };
  }

  // IDENTITY-FROM-LINK (2026-06-11): deriva el recovered_email EFECTIVO server-side DEL
  // PROPIO ENLACE. `p.n` (email_id del enlace) → email del guardian, validado contra el
  // grupo del token (KAL-4) → el KMS recibe SIEMPRE la identidad del guardian que recuperó,
  // sin depender del cliente. Prioridad `n` > recovered_email (compat). La cabecera del
  // expediente va como groupHint (respaldo requester del email de creación).
  // ②17 (sexto tramo): la sirve el KMS (`_expedienteDelToken_`, lector ÚNICO). Los dos
  //   campos que el resolvedor lee del hint —`primary_email` y `requester_person_id`— están
  //   en la proyección, igual que `enrollment_group_id`, que es la guarda con la que
  //   `resolveGuardianForRecovery_` decide si el hint sirve. Degrada a null exactamente como
  //   el `try/catch` que había aquí ⇒ identidad group-scoped, comportamiento previo.
  const bindGroupRow = _expedienteDelToken_(p.resume_token).fila;
  const effRecoveredEmail = effectiveRecoveredEmail_(p && p.resume_token, p && p.recovered_email, p && p.n, bindGroupRow);

  // DL-A §1 — UNA llamada al KMS devuelve TODO (lookups + datos 11 pasos + qbResponses
  // + admission + signing_context + billing_splits + live_version).
  // WIZARD-CACHE (2026-06-12): cache-first — si el warm (magic-link / pantalla OTP)
  // dejó wz_hyd_<token> wizard-side, servimos de ScriptCache local y ahorramos el hop
  // al KMS. Estamos en el path step-up FRESCO (el gate PII de arriba ya corrió — el
  // cache solo cambia el ORIGEN). Las adaptaciones post-proxy de abajo (questions/
  // fechas/phones/reopen) son EL MISMO código para ambos orígenes (idempotentes — el
  // cache guarda la respuesta RAW del KMS, como el warm). Write-through best-effort
  // en el camino vivo; los writes del grupo invalidan via _wzCacheInvalidate_.
  let data = null;
  const wzHydCache = CacheService.getScriptCache();
  const wzHydKey = _wzCacheKey_('hyd', groupId + '_' + _wzN_(p && p.n, p && p.recovered_email));
  // TRAZAR_ARRANQUE — diagnóstico de acierto/fallo de la copia, SIN gastar ni un viaje
  // de más: reusa lo que este mismo bloque ya está leyendo (`wzHydRaw`, `envH.v` contra
  // `_versionDeClase_`). Se calcula siempre (es barato) y solo se REGISTRA si la traza
  // está encendida — el `if (_trazarActivo_())` de más abajo es el único coste.
  let _trazaCache = 'sin comprobar';
  try {
    const wzHydRaw = _wzCacheGetChunked_(wzHydCache, wzHydKey);
    if (wzHydRaw) {
      const envH = JSON.parse(wzHydRaw);
      const _vEnv = envH && envH.v;
      const _vActual = _versionDeClase_(groupId, 'hyd');
      data = (envH && _vEnv === _vActual) ? envH.data : null;
      _trazaCache = data ? 'HIT directo' : ('MISS — versión distinta (guardada=' + _vEnv + ' actual=' + _vActual + ')');
      // V2.4.1 (regresión cazada por el _dbg de Diego 17:33 — "resume_token not
      // recognized" intermitente): el payload cacheado por GRUPO puede haberse
      // cocinado en una sesión con token YA ROTADO y lo lleva EMBEBIDO en la fila
      // del grupo → el frontend lo adoptaba. El gate de ESTA llamada ya validó que
      // el token del caller pertenece a este grupo → sobrescribir SIEMPRE.
      if (data && data.group) data.group.resume_token = String(p.resume_token).trim();
      if (data) Logger.log('[WZCACHE] HIT hyd token=' + String(p.resume_token).slice(0, 8) + '…');
        _dbgEv_('cache', 'HIT hyd');
    } else {
      _trazaCache = 'MISS — clave ausente';
    }
  } catch (eWzHyd) { data = null; _trazaCache = 'MISS — lectura falló'; /* best-effort → camino vivo */ }
  if (!data) {
    // V2.2 single-flight (log Diego 15:06 — hydrate 73,7s por ESTAMPIDA): si el warm
    // está cocinando este token, esperar su resultado (≤60s) en vez de lanzar un
    // segundo pull KMS que compite con él. Marcador caído / timeout → pull vivo.
    try {
      _dbgEv_('wait', 'single-flight hyd (warm en curso)');
      const awaited = _wzAwaitWarm_('wzck_hyd_' + groupId + '_' + _wzN_(p && p.n, p && p.recovered_email), wzHydKey, 60000);
      if (awaited) {
        const envH2 = JSON.parse(awaited);
        data = (envH2 && envH2.v === _versionDeClase_(groupId, 'hyd')) ? envH2.data : null;
        if (data && data.group) data.group.resume_token = String(p.resume_token).trim(); // V2.4.1 (ver arriba)
        if (data) { Logger.log('[WZCACHE] HIT hyd (single-flight) token=' + String(p.resume_token).slice(0, 8) + '…'); _trazaCache = 'HIT single-flight'; }
      }
    } catch (eAw) { data = null; }
  }
  if (!data) {
    if (_trazaCache === 'sin comprobar') _trazaCache = 'MISS';
    data = kmsProxy_('enr.hydrateApplication', {
      resume_token:    String(p.resume_token).trim(),
      recovered_email: effRecoveredEmail || null,
      language:        (p && p.language) ? String(p.language).trim() : null,
    }) || {};
    // F-02 — el enlace que vuelve al navegador es el que se presentó, nunca el de la ficha (que
    // puede ser el del otro tutor). Lo mismo que ya hacen las dos ramas de la copia.
    if (data.group) data.group.resume_token = String(p.resume_token).trim();
    try {
      // ①97 — el write-through del camino vivo usa el MISMO escritor que el disparador
      // del espejo: una sola forma de archivar una copia (clave, sobre y plazo).
      _espejoGuardarCopia_(wzHydCache, groupId, null, data, { claveYa: wzHydKey });
    } catch (eWzWt) { /* best-effort */ }
  }
  if (_trazarActivo_()) {
    _trazaApunte_('[TRAZA] copia-de-la-puerta hyd=' + _trazaCache);
  }

  // DL-C-A (g): el KMS pliega el catálogo de preguntas (raw qb) en el hydrate. Lo
  // adaptamos aquí al shape { sets:[…] } que consume el frontend — mismo adaptador que
  // el path fetchQuestions legacy → el wizard ya NO necesita la llamada fetchQuestions
  // suelta (DL-C-B la elimina del frontend). No es PII (catálogo estático).
  //
  // ★ 2026-08-04 — aquí vivía `catch (e) { data.questions = { sets: [] }; }`: CUALQUIER
  //   excepción del adaptador se convertía en un catálogo VACÍO que viajaba al cliente
  //   con pinta de bueno. El cliente lo sembraba (`primeQuestions`) y lo servía de su
  //   caché durante la ventana de revalidación (30 min) SIN volver a salir a red: un
  //   fallo de un segundo apagaba el cuestionario media hora, con «Continuar» guardando
  //   vacío y sin que nada se lo dijera a la familia. Ahora el fallo NO se disfraza de
  //   catálogo: se retira la clave y se marca, para que el cliente sepa que no tiene
  //   catálogo (y lo pida por su cuenta) en vez de creerse que no hay preguntas.
  wizardResolverPreguntasDeHidratacion_(data, (p && p.language) || 'es');

  // B (WIZARD-STEPUP) — honrar la frescura REAL de 10 min (decisión Diego). Antes se
  //   reportaba `step_up_fresh: graceOk` (solo el nonce de magic-link) → en una recarga
  //   sin nonce salía false aunque stepup_ok_<group> siguiera fresco (TTL 10 min) y el
  //   frontend re-gateaba (re-OTP en cada recarga). Aquí estamos en el path fresco
  //   (stepUpFresh === true), así que reusar la variable evita una 2ª lectura del cache.

  // IMPL-F (regresión DL-C) — normaliza desired_start_date a ISO YYYY-MM-DD + fallback a
  //   program.period_starts_on. enr.hydrateApplication devolvía la fila del KMS TAL CUAL (sin
  //   normalizeDate_) → la fecha cruzaba en slash ("05/01/2026") y el <input type="date">
  //   del Step 1 quedaba vacío. Verbatim del lector probado resumeSession_:2317,2323-2329,
  //   adaptado: aquí los programas llegan en data.lookups.programs
  //   ({ program_id, period_starts_on, … } — KMS wizard-gateway.gs:265-274), NO en topRead.
  if (data.group) {
    data.group.desired_start_date = normalizeDate_(data.group.desired_start_date);
    if (!data.group.desired_start_date && data.group.program_id) {
      const progs = (data.lookups && data.lookups.programs) || [];
      const prog  = progs.find(function(pr) { return pr && pr.program_id === data.group.program_id; });
      if (prog && prog.period_starts_on) {
        data.group.desired_start_date = normalizeDate_(prog.period_starts_on);
      }
    }
  }
  // La fecha canónica vive en enrEnrollments (no en el group); normaliza también
  //   enrollments[0].desired_start_date para que ambas vías crucen en ISO coherente
  //   (frontend WizardContext.jsx:698 considera ambas en su baseline de completitud).
  if (data.enrollments && data.enrollments[0] && data.enrollments[0].desired_start_date) {
    data.enrollments[0].desired_start_date = normalizeDate_(data.enrollments[0].desired_start_date);
  }

  // IMPL-J (extensión de §1.bis a date_of_birth) — el round-trip 2026-06-09 cazó que
  //   persons[].date_of_birth volvía en slash (MM/DD/YYYY) → el <input type="date"> del Step 2
  //   quedaba VACÍO. resumeSession_ SÍ normalizaba (verbatim :2403); hydrateSession_ (IMPL-F)
  //   normalizó solo desired_start_date. Aquí extendemos a cada persona. Solo date_of_birth es
  //   fecha en persons[]; place_of_birth NO es fecha.
  if (data.persons && data.persons.length) {
    data.persons.forEach(function(person) {
      if (person && person.date_of_birth) {
        person.date_of_birth = normalizeDate_(person.date_of_birth);
      }
    });
  }

  // PHONE-STORE (P259 / §1.ter) — el KMS hydrate devuelve enrPhones.value RAW (sin '+',
  //   AppSheet/Sheets lo pela). Reconstruimos E.164 con '+' aquí, capa de presentación del
  //   wizard (espejo del IMPL-J de date_of_birth y de la firma _signing_normalizePhoneE164_).
  //   Línea de reconstrucción VERBATIM del código-de-oro submitEnrollmentSession_:2717.
  if (data.persons && data.persons.length) {
    data.persons.forEach(function(person) {
      if (!person || !person.phones || !person.phones.length) return;
      person.phones.forEach(function(ph) {
        ['phone_number', 'value'].forEach(function(k) {
          var s = String(ph[k] == null ? '' : ph[k]).trim();
          if (s && s[0] !== '+' && /^\d+$/.test(s)) ph[k] = '+' + s;   // P259: AppSheet quita el +
        });
      });
    });
  }

  // REOPEN-FIX (regresión DL-C) — honra la reapertura: si el grupo trae `submitted_at` pero
  //   el expediente está en una fase editable (reapertura del KMS), anulamos `submitted_at` en
  //   la respuesta. ②17 (2026-08-15): éste es ya el ÚNICO sitio donde vive la reapertura — el
  //   lector del que se copió (`resumeSession_`) se retiró con el resto de esa segunda
  //   hidratación, así que aquí no hay nada que «restaurar»: hay que conservarlo. El frontend
  //   (WizardContext) deriva el bloqueo de `group.submitted_at`, así que esto desbloquea la UI.
  //
  //   2026-08-03: antes esto lo CONDUCÍA el `editable` que mandaba el KMS. Ya no: esa bandera
  //   es una decisión de pantalla de ESTE cliente (DL-E41 ★ACOTACIÓN) y se deriva aquí, del
  //   HECHO que sí manda el KMS —la fase—, con el mismo derivador único que usa el resto. No
  //   es «re-implementar el check»: es dejar de tener DOS que pueden decir cosas distintas.
  var _reabierto = data.admission
    && derivarPantallaAdmision_(data.admission.state_code || null, null, null).editable;
  if (_reabierto && data.group && data.group.submitted_at) {
    Logger.log(redact_('hydrateSession_: fase editable (reapertura) — submitted_at anulado para el grupo ' + data.group.enrollment_group_id));
    data.group.submitted_at = null;
  }

  // `0º.tricies.vicies.octies` (2026-08-26) — el buzón de QUIEN ACCEDE, no el de quien
  // creó la solicitud. `effRecoveredEmail` ya se calculaba arriba (para pedirle al KMS
  // los datos de ESE tutor, DL-E49) pero nunca cruzaba de vuelta al navegador: el cliente
  // seguía sembrando la pantalla con `group.primary_email` (el email de creación, sea
  // quien sea el que entra) y por eso un tutor veía el correo del otro. Sin `n` ni
  // `recovered_email` del cliente, `effectiveRecoveredEmail_` cae al mismo
  // `group.primary_email` (fallback canónico "tutor 1") — cero cambio en ese caso.
  // TRAZAR_ARRANQUE — cierre del resumen. `hydrateSession_` es el punto donde termina de
  // verdad el arranque de una sesión (es su propia ejecución de GAS, dispatchada desde
  // `doPost`), así que aquí se cierra el acumulado de ESTA ejecución: cuántas llamadas al
  // KMS hizo, y cuánto de su tiempo total fue reloj de pared / manejador / salto.
  if (_trazarActivo_()) {
    _trazaApunte_('[TRAZA] resumen arranque — llamadas=' + TRAZA_ARRANQUE_.llamadas
      + ' sumaPared=' + TRAZA_ARRANQUE_.sumaPared + 'ms'
      + ' sumaKms=' + TRAZA_ARRANQUE_.sumaKms + 'ms'
      + ' sumaSalto=' + TRAZA_ARRANQUE_.sumaSalto + 'ms');
  }
  return Object.assign({}, data, { step_up_fresh: stepUpFresh, step_up_restante_s: stepUpRestanteS,
                                   step_up_cierre: stepUpCierre, recovered_email: effRecoveredEmail || null });
}

/**
 * DL-A.5 (Opción A §2) — Recibe el notify KMS→wizard de un cambio de estado/milestone y
 * bumpa la versión liveState del grupo (ScriptCache). NO es un endpoint de usuario: lo
 * llama SOLO el KMS (CALL_WEBHOOK_ASYNC). Gate por secreto compartido
 * `WIZARD_NOTIFY_SECRET` (Script Property); secreto inválido/ausente → no-op estructurado
 * `{ok:false}` (NUNCA 403, NUNCA revela si el grupo existe — patrón qb-public).
 *
 * @param {Object} p — { notify_secret, enrollment_group_id, reason? }
 * @returns {{ok:boolean, bumped?:boolean, version?:number, reason?:string}}
 */
/**
 * DL-S106 — Verifica un aviso FIRMADO del KMS: firma, ventana y no-repetición, EN ESE ORDEN
 * y ANTES de mirar nada del contenido. Espejo exacto de `notify_verifySignedRequest_` del
 * KMS (`kms-server/sys/notify-public.gs`), que es el que ya verifica lo que este wizard le
 * manda desde P214 — mismo algoritmo, mismo separador, misma anchura de ventana, misma
 * codificación hexadecimal, y reusando `_kmsNotifyHex_` (no hay un segundo byte→hex).
 *
 * El canónico tiene las MISMAS CINCO RANURAS que el probado, en el mismo orden:
 *   accion \n 'wizard' \n JSON.stringify(event) \n nonce \n timestamp
 * La ranura 2 lleva la constante `'wizard'` (en el probado dice a quién va; aquí el
 * destinatario es un solo sistema). Eso da SEPARACIÓN DE DOMINIO en los dos sentidos: un
 * mensaje wizard→KMS lleva un email en esa ranura, así que jamás vale aquí; y uno de aquí
 * jamás vale allí, porque su accion no está en la lista blanca de plantillas del KMS.
 *
 * RECHAZO EN SILENCIO: devuelve la MISMA forma sea cual sea el motivo. Distinguir «firma
 * mala» de «caducado» de «repetido» le diría al atacante qué está afinando. El registro
 * interno sí distingue, redactado (KAL-11).
 *
 * Dónde recuerda los sucesos ya aplicados: `CacheService.getScriptCache()`, con TTL IGUAL a
 * la ventana. El compromiso es deliberado y hay que decirlo: esa memoria es DESALOJABLE, y
 * por eso la ventana es estrecha — con ventana de 5 min y TTL de 5 min, la memoria solo
 * tiene que sobrevivir lo que dura la ventana.
 *
 * @param {Object} p            cuerpo recibido: { action, event, nonce, timestamp, signature }.
 * @param {string} expectedAction  accion que este receptor acepta (atada a la firma).
 * @returns {{ok:boolean, event?:Object}}
 */
const KMS_NOTICE_WINDOW_MS_ = 5 * 60 * 1000;   // ±5 min — misma anchura que el KMS
const KMS_NOTICE_NONCE_TTL_S_ = 300;           // = ventana: fuera de ella, el paso 2 ya rechaza

function verifySignedKmsNotice_(p, expectedAction) {
  const deny = function(motivo) {
    Logger.log('[verifySignedKmsNotice_] rechazado — ' + motivo);
    return { ok: false };
  };
  const secret = PropertiesService.getScriptProperties().getProperty('NOTIFY_HMAC_SECRET');
  if (!secret) return deny('NOTIFY_HMAC_SECRET no configurado (fallo cerrado)');

  const event = (p && p.event) || null;
  if (!event || typeof event !== 'object') return deny('sin objeto event');

  // 1 — FIRMA. Nada del contenido se mira antes de esto.
  const canonical = String(expectedAction) + '\n' + 'wizard' + '\n' +
                    JSON.stringify(event) + '\n' + String(p.nonce) + '\n' + String(p.timestamp);
  const computed = _kmsNotifyHex_(Utilities.computeHmacSha256Signature(canonical, secret));
  if (!p.signature || String(p.signature).trim().toLowerCase() !== computed) {
    return deny('firma invalida o ausente');
  }

  // 2 — VENTANA. La firma CUBRE el timestamp, así que no es reescribible.
  let ts = new Date(p.timestamp).getTime();
  if (isNaN(ts)) ts = Number(p.timestamp);
  if (isNaN(ts) || Math.abs(Date.now() - ts) > KMS_NOTICE_WINDOW_MS_) {
    return deny('fuera de ventana');
  }

  // 3 — NO-REPETICION. KAL-5: validar la forma del identificador antes de usarlo de clave.
  try { assertValidUuid_(p.nonce, 'nonce'); } catch (e) { return deny('nonce con forma invalida'); }
  const cache = CacheService.getScriptCache();
  const key = 'kmsnotice_nonce_' + p.nonce;
  if (cache.get(key)) return deny('repetido (nonce ya usado) ' + String(p.nonce).slice(0, 8));
  cache.put(key, '1', KMS_NOTICE_NONCE_TTL_S_);

  return { ok: true, event: event };
}

// ═══════════════════════════════════════════════════════════════════════════════════════
// EL CATÁLOGO DEL COLEGIO CAMBIÓ — y aquí se REHACE, no solo se tira (2026-09-23)
// ═══════════════════════════════════════════════════════════════════════════════════════
//
// Diego, 2026-09-23: *«Si alguien en el KMS modifica algún dato de esa solicitud, se le manda
// al backend del wizard.»* · *«⛔ Invalidar NO es actualizar: subir el número de versión marca
// la copia vieja y deja al tutor pagando el viaje entero. Rehacerla es MANDAR el contenido.»*
//
// El catálogo de preguntas es **configuración del COLEGIO**, no «la solicitud», y por eso se
// había quedado fuera de esas reglas: vivía de un temporizador hecho a mano. Ahora el KMS
// avisa (`enr_avisarCambioDeCatalogoDePreguntas_`) y esto lo rehace.
//
// ⛔ **QUIÉN REHACE, Y POR QUÉ ESTE LADO — el número que lo decidió** (medido contra el
// despliegue vivo, 2026-09-23): el asistente guarda un catálogo por **(programa × idioma ×
// contexto)**; hoy son **SEIS** combinaciones (2 programas × 2 idiomas, más la clave «sin
// programa» de la solicitud que aún no ha elegido) de **35.687–43.578 bytes** cada una ⇒ unos
// **240 KB**, al borde del techo de 250.000 por copia que el KMS ya tiene. Y **dos de las seis
// no son derivables desde el KMS**: la clave «sin programa» no sale de `enrPrograms`. Por eso
// el KMS manda el AVISO (~200 bytes) y el contenido lo rehace **el lado que sabe cuáles hay**,
// leyéndolas de su propio índice (`_combinacionesDelCatalogo_`).
//
// ⛔⛔ **NADIE SE QUEDA SIN CUESTIONARIO. ES LA BARANDILLA QUE MANDA SOBRE LA VELOCIDAD.**
// Aquí **NO se borra ni una copia**. Se pide la nueva y, solo si llega, `fetchQuestions_` la
// sustituye. Si el viaje falla —o si no da tiempo a todas— **lo guardado sigue en pie y el
// tutor sigue viendo su cuestionario**: un catálogo viejo es peor que uno nuevo, pero una
// pantalla en blanco es peor que los dos.
//
// ⛔ **PRESUPUESTO, porque al otro lado hay alguien esperando.** Esto corre dentro del POST que
// hace el trabajador de la cola del KMS, así que no puede durar lo que quiera: rehace las que
// quepan en `CATALOGO_AVISO_PRESUPUESTO_MS_`, **por orden de más reciente** (las que de verdad
// se están sirviendo), y a las que no le dio tiempo **les quita la marca del techo** para que
// el repaso de fondo —que vuelve cada 15 min— las rehaga él. Peor caso: 15 min, en vez de las
// 2 h 15 min de antes.
//
// ⛔ **Ningún plazo de seguridad se toca**: ni el código de un solo uso, ni KAL-4, ni la verja,
// ni el cupo público ②54 (quien viaja aquí es el propio servidor, no una familia).
var CATALOGO_AVISO_PRESUPUESTO_MS_ = 20 * 1000;

/**
 * Rehace el catálogo del colegio tras el aviso del KMS.
 * @returns {{combinaciones:number, rehechas:number, destechadas:number}}
 * @private
 */
function _catalogoCambioEnElColegio_(motivo) {
  var out = { combinaciones: 0, rehechas: 0, destechadas: 0 };
  var t0 = Date.now();
  try {
    var combis = _combinacionesDelCatalogo_();
    out.combinaciones = combis.length;
    if (!combis.length) return out;   // no consta ninguna ⇒ nada que rehacer; el plazo la cura

    // El rehacedor es el que YA existe (`_espejoCalentarElCuestionario_`), con `forzar`: es el
    // único que sabe no borrar antes de pedir. ⛔ No se escribe un segundo.
    var pendientes = {};
    for (var i = 0; i < combis.length; i++) {
      var c = combis[i];
      if (!c || c.c !== 'ENROLLMENT') continue;   // hoy solo hay este contexto
      pendientes[c.p + '|' + c.l] = { program_id: c.p, lang: c.l };
    }
    var r = _espejoCalentarElCuestionario_(pendientes, function () {
      return Date.now() - t0 > CATALOGO_AVISO_PRESUPUESTO_MS_;
    }, { forzar: true });
    out.rehechas = r.preparados || 0;

    // Lo que no dio tiempo: se le quita el techo, NO la copia. Sin techo, el repaso de fondo
    // vuelve a preguntar de verdad en su siguiente vuelta; con la copia intacta, mientras
    // tanto el tutor sigue viendo su cuestionario.
    if (r.omitidos) {
      var claves = Object.keys(pendientes);
      for (var j = claves.length - r.omitidos; j < claves.length; j++) {
        var q = pendientes[claves[j]];
        if (!q) continue;
        try {
          CacheService.getScriptCache().remove(
            _claveViajeDelCatalogo_('ENROLLMENT', q.lang, q.program_id));
          out.destechadas++;
        } catch (_eD) { /* best-effort */ }
      }
    }
  } catch (e) {
    try { Logger.log(redact_('[_catalogoCambioEnElColegio_] non-fatal — ' + ((e && e.message) || e))); } catch (_eL) {}
  }
  try {
    Logger.log('[_catalogoCambioEnElColegio_] motivo=' + String(motivo || '?') +
      ' combinaciones=' + out.combinaciones + ' rehechas=' + out.rehechas +
      ' destechadas=' + out.destechadas + ' ms=' + (Date.now() - t0));
  } catch (_eL2) {}
  return out;
}

function notifyLiveStateChange_(p) {
  p = p || {};
  // DL-S106 — VERIFICAR ANTES DE MIRAR. Ni un solo campo del contenido se toca hasta que la
  // firma, la ventana y la no-repetición hayan pasado. Antes bastaba con repetir el secreto
  // que venía en el propio cuerpo, y esta función es alcanzable desde internet sin
  // autenticación (está en el `switch(action)` del doPost `ANYONE_ANONYMOUS`).
  const v = verifySignedKmsNotice_(p, 'notifyLiveStateChange');
  if (!v.ok) return { ok: false, reason: 'UNAUTHORIZED' };

  // ★ 2026-09-23 — EL MISMO RECEPTOR ATIENDE LAS DOS COSAS QUE EL COLEGIO PUEDE CAMBIAR.
  // ⛔ **NO es un tercer receptor**: es éste, con la MISMA firma, la MISMA ventana y la MISMA
  // no-repetición, ya pasadas arriba. Lo único que cambia es que el aviso DECLARA su alcance.
  // Un aviso de CATÁLOGO no cuelga de ningún expediente (es configuración del colegio), así
  // que aquí no hay grupo que exigir — y por eso este trozo va ANTES de exigirlo.
  // ⛔ El alcance se lee EXPLÍCITO. Lo que no lo declare es un aviso de solicitud, igual que
  // ayer: byte-idéntico, sin una rama nueva en su camino.
  if (v.event.alcance === 'CATALOGO') {
    const rCat = _catalogoCambioEnElColegio_(v.event.reason);
    return { ok: true, catalogo: true, combinaciones: rCat.combinaciones,
             rehechas: rCat.rehechas, destechadas: rCat.destechadas };
  }

  const groupId = v.event.enrollment_group_id;
  try { assertValidUuid_(groupId, 'enrollment_group_id'); } catch (e) { return { ok: false, reason: 'BAD_REQUEST' }; }
  // `0º.quinquagies` B — el motivo YA VIAJABA y solo se registraba en el log. Ahora DECIDE
  // qué copias se tiran. Lo que no esté en el mapa las tira todas, igual que ayer.
  const clases = _wzClasesDelMotivo_(v.event.reason);
  const version = _bumpLiveStateVersion_(groupId, clases);

  // ★ 2026-09-16 — Y SI EL AVISO TRAE LA COPIA REHECHA, SE ARCHIVA (Diego: «⛔ Invalidar NO
  // es actualizar»). El bump de arriba marca la copia vieja; esto la SUSTITUYE, así que el
  // tutor no paga el viaje entero por un dato que el colegio acaba de escribir.
  //
  // ⛔ EL ORDEN ES ÉSTE Y NO EL CONTRARIO: se bumpa PRIMERO y se archiva DESPUÉS, porque
  // `_espejoGuardarCopia_` sella con la versión vigente — archivar antes del bump dejaría la
  // copia recién traída marcada como vieja al instante siguiente.
  //
  // Un aviso SIN copias se comporta exactamente como ayer (solo bump).
  const arch = _espejoArchivarCopiasDelKms_(v.event.copias, [groupId]);

  // ★ 2026-09-27 — Y SI EL AVISO VIENE PELADO, EL ASISTENTE REHACE LA COPIA ÉL.
  //
  // Hoy el KMS tiene que CALCULAR la copia entera para poder mandarla dentro del aviso.
  // Cuando eso deje de poder hacerse, el aviso llegará sin `copias` — y hasta hoy eso
  // significaba «solo bump»: el tutor pagaba el viaje entero al entrar. Ahora el asistente
  // mira SU índice de parejas calientes y se pide las que le constan (§"EL ASISTENTE REHACE
  // LA COPIA DE UNA SOLICITUD").
  //
  // ⛔ **CON `copias`, BYTE A BYTE COMO HOY**: ni se ejecuta, ni se añade un campo a la
  // respuesta. Esto es ADITIVO y degrada solo — sin índice, sin copia vieja o sin KMS que
  // conteste, se queda exactamente en el solo-bump de ayer.
  const traeCopias = Array.isArray(v.event.copias) && v.event.copias.length > 0;
  const reh = traeCopias ? null : _laSolicitudCambioEnElColegio_(groupId, v.event.reason);

  Logger.log(redact_('[notifyLiveStateChange_] bumped group=' + groupId + ' reason=' + (v.event.reason || '?') + ' clases=' + clases.join(',') + ' -> v' + version + ' copias=' + arch.archivadas + '/' + (arch.archivadas + arch.descartadas)));
  const salida = { ok: true, bumped: true, version: version, copias: arch.archivadas };
  if (reh) { salida.parejas = reh.parejas; salida.rehechas = reh.rehechas; salida.omitidas = reh.omitidas; }
  return salida;
}

/**
 * ①97 RUMBO CORREGIDO (Diego, 2026-09-12) — **EL ESCRITOR ÚNICO DE LA COPIA CALIENTE.**
 *
 * Archiva la hidratación de recuperación de UN (expediente × tutor) en la `ScriptCache` de
 * este proyecto, bajo la MISMA clave, el MISMO sobre `{v,data}` y el MISMO plazo que lee
 * `hydrateSession_`. Lo usan los DOS que archivan: el disparador del espejo
 * (`espejoRefrescarCopias`, que TIRA del KMS) y el write-through del camino vivo. ⛔ Dos
 * formas de archivar la misma copia es exactamente cómo acaban divergiendo (`CLAUDE.md`
 * §"Regla — refactors preservan el código probado").
 *
 * ⛔ **NUNCA BUMPA LA VERSIÓN DE CLASE — SOLO LA LEE.** La versión es POR GRUPO, no por
 * tutor (`_claseVersionKey_`): bumparla aquí invalidaría de golpe la copia de CUALQUIER
 * OTRO tutor del mismo expediente que ya estuviera caliente — justo lo contrario de lo que
 * esto viene a conseguir. Se archiva bajo la versión QUE HAYA AHORA MISMO: si alguien la
 * bumpó un instante antes, la entrada queda tildada vieja y el siguiente que la lea
 * recalcula en vivo — degradación segura, nunca un dato incorrecto servido.
 *
 * ⛔ **EL `n` QUE LLEGA ES `email_id` DE `enrEmails`, NUNCA el email en claro ni el
 * `resume_token`.** Se pasa TAL CUAL a `_wzN_` —que devuelve la rama `nTrim` sin
 * transformarlo— para que la clave coincida BYTE A BYTE con la que calcula
 * `hydrateSession_`/`warmEntryBundle_` cuando esa misma familia entra por su `?n=`.
 *
 * ⛔ **SOLO GUARDA.** Quién puede LEER esta copia lo sigue decidiendo su propia puerta —el
 * código de un solo uso (②27), KAL-4— exactamente igual: esto no adelanta ni un dato a
 * nadie que no fuera ya a recibirlo por el camino de siempre.
 *
 * @param {GoogleAppsScript.Cache.Cache} cache
 * @param {string} groupId
 * @param {?string} n  `email_id`; se ignora si el llamante pasa `opciones.claveYa`.
 * @param {Object} payload  lo que devolvió la hidratación para ESE tutor.
 * ⛔ **UNA COPIA MÁS VIEJA NO PISA A UNA MÁS NUEVA** (`calculadaEn`, 2026-09-16). Entre que
 * el KMS calcula una copia y este proceso la archiva pasa la cola (62-266 s medidos), así
 * que dos avisos que se crucen —o el repaso de fondo, que calcula con hasta 4 min de
 * antelación— podrían archivar la copia VIEJA la ÚLTIMA y dejarla sellada con la versión de
 * ahora: lo viejo servido como nuevo. Con la marca, la que llega tarde se descarta.
 * **Sin marca el comportamiento es el de siempre** (se archiva), así que un emisor que
 * todavía no la mande no se rompe.
 *
 * @param {{claveYa?:string, calculadaEn?:string}} [opciones]  clave ya calculada por el
 *        llamante (camino vivo) · instante en que el KMS calculó ESTA copia.
 * @returns {boolean} true si quedó archivada.
 * @private
 */
function _espejoGuardarCopia_(cache, groupId, n, payload, opciones) {
  try {
    if (!cache || !groupId || !payload || typeof payload !== 'object') return false;
    const key = (opciones && opciones.claveYa)
      ? opciones.claveYa
      : _wzCacheKey_('hyd', groupId + '_' + _wzN_(n, null));

    const calculadaEn = (opciones && opciones.calculadaEn) ? Date.parse(opciones.calculadaEn) : NaN;
    if (!isNaN(calculadaEn)) {
      try {
        const previo = _wzCacheGetChunked_(cache, key);
        if (previo) {
          const antes = JSON.parse(previo);
          const tAntes = antes && antes.t ? Date.parse(antes.t) : NaN;
          if (!isNaN(tAntes) && tAntes > calculadaEn) {
            Logger.log('[_espejoGuardarCopia_] descartada por vieja — grupo=' +
              String(groupId).slice(0, 8) + '…');
            return false;
          }
        }
      } catch (ePrev) { /* si no se puede comparar, se archiva: el comportamiento de siempre */ }
    }

    const version = _versionDeClase_(groupId, 'hyd');
    const sobre = { v: version, data: payload };
    if (!isNaN(calculadaEn)) sobre.t = new Date(calculadaEn).toISOString();
    const guardada = !!_wzCachePutChunked_(cache, key, JSON.stringify(sobre), ESPEJO_HYD_TTL_S_);
    // ★ 2026-09-27 — EL ÍNDICE DE PAREJAS se apunta AQUÍ, en el escritor ÚNICO, y solo si la
    // escritura salió bien: apuntar una pareja que no se llegó a guardar mandaría al rehacer
    // a por una copia que no existe. Best-effort — nunca cambia lo que devuelve esta función.
    // ★ 2026-10-01 — y el ÍNDICE GLOBAL de solicitudes calientes, en la MISMA línea y por lo
    // mismo: `CacheService` no sabe listar sus claves, y sin esa lista el repaso de fondo
    // tiene que PEDIRLE al KMS qué solicitudes hay —el viaje que deja de hacer falta para
    // re-calentar la puerta y la identidad—. Best-effort, igual que el otro.
    if (guardada) { _apuntarParejaDeCopia_(groupId, key); _apuntarSolicitudDeCopia_(groupId); }
    return guardada;
  } catch (e) {
    Logger.log('[_espejoGuardarCopia_] non-fatal — ' + (e && e.message));
    return false;
  }
}

/**
 * 2026-09-16 — ARCHIVA LAS COPIAS QUE VIENEN EN UN AVISO FIRMADO DEL KMS. Lo usan los DOS
 * receptores que ahora pueden traerlas (`sembrarRecuperacion_` al invitar y
 * `notifyLiveStateChange_` cuando el colegio escribe): **un solo sitio decide cómo se
 * validan y se archivan**, y por debajo llama al archivador ÚNICO `_espejoGuardarCopia_`.
 * ⛔ No se escribe un segundo archivador ni se abre un tercer canal (§"EL ASISTENTE NO
 * DECIDE NADA": el KMS calcula, el asistente guarda).
 *
 * ⛔ **CINTURÓN SOBRE LA FORMA, aunque la firma ya lo cubra**: el expediente y el `n` se
 * validan, y **el expediente tiene que estar en la lista permitida que declara el propio
 * aviso**. Una copia de OTRA familia archivada bajo esta clave sería servirle a un tutor la
 * solicitud de otro — lo único que esta pieza podría romper de verdad.
 *
 * ⛔ **NO BUMPA NADA.** Quien sube la versión es el receptor, ANTES de llamar aquí; este
 * archiva bajo la versión vigente. Y **NO cambia quién puede LEER** la copia: el código de
 * un solo uso (②27), KAL-4 y el recorte por tutor (DL-E49 §2) siguen exactamente igual.
 *
 * @param {*} copias  lo que llegó en el sobre (se tolera cualquier cosa: se valida aquí).
 * @param {string[]} gruposPermitidos  expedientes que el propio aviso declara.
 * @returns {{archivadas:number, descartadas:number}}
 * @private
 */
function _espejoArchivarCopiasDelKms_(copias, gruposPermitidos) {
  const res = { archivadas: 0, descartadas: 0 };
  if (!Array.isArray(copias) || !copias.length) return res;
  const permitidos = {};
  (gruposPermitidos || []).forEach(function (g) { if (g) permitidos[String(g)] = true; });

  const cache = CacheService.getScriptCache();
  for (let i = 0; i < copias.length; i++) {
    const c = copias[i];
    if (!c || typeof c !== 'object' || !c.payload || typeof c.payload !== 'object') {
      res.descartadas++; continue;
    }
    const gid = String(c.enrollment_group_id || '');
    try { assertValidUuid_(gid, 'enrollment_group_id'); } catch (e) { res.descartadas++; continue; }
    if (!permitidos[gid]) { res.descartadas++; continue; }
    const n = c.n ? String(c.n) : '';
    try { assertValidUuid_(n, 'n'); } catch (e) { res.descartadas++; continue; }

    if (_espejoGuardarCopia_(cache, gid, n, c.payload, { calculadaEn: c.calculada_en || null })) {
      res.archivadas++;
    } else {
      res.descartadas++;
    }
  }
  return res;
}

// ═══════════════════════════════════════════════════════════════════════════════════════
// EL ASISTENTE REHACE LA COPIA DE UNA SOLICITUD (2026-09-27)
// ═══════════════════════════════════════════════════════════════════════════════════════
//
// **QUÉ RESUELVE, en una frase:** hoy, cuando el colegio toca una solicitud, el KMS tiene que
// CALCULAR la copia caliente entera y mandársela dentro del aviso (`copias`). Eso va a dejar
// de poder hacerse, y entonces el aviso llegará **PELADO**. Esto es lo que hace que un aviso
// pelado siga sirviendo de algo: el asistente rehace la copia ÉL, pidiéndosela al KMS por el
// camino que ya usa el camino vivo.
//
// ⛔ **ES ADITIVO Y DEGRADA SOLO.** Mientras el aviso siga trayendo `copias`, no se toca nada:
// se archiva lo que llega, igual que ayer, y esto ni se ejecuta. Un aviso sin `copias` hoy ya
// funcionaba —quedaba en solo-bump—; lo que cambia es que ahora, además, se rehace.
//
// **EL MOLDE ES EL DEL CATÁLOGO DE PREGUNTAS** (`_combinacionesDelCatalogo_` +
// `_catalogoCambioEnElColegio_`, 2026-09-23), y por el MISMO motivo: `CacheService` no sabe
// listar sus claves, así que sin un ÍNDICE el aviso no tendría a qué copia aplicarse. La
// diferencia es que una copia de solicitud SÍ tiene clave natural de partición —el
// expediente—, así que el índice va **POR EXPEDIENTE** en vez de en una lista global: el
// aviso lee UNA entrada y no puede desalojar las parejas de otra familia.
//
// ⛔⛔ **NADIE SE QUEDA SIN SU COPIA: NO SE BORRA NI UNA.** Se pide la nueva y **solo si
// llega** sustituye a la vieja. Una copia vieja es peor que una nueva solo en velocidad;
// NINGUNA copia es peor siempre — el tutor paga el viaje entero al entrar. Esta barandilla
// manda sobre la velocidad y sobre todo lo demás de este bloque.
//
// ⛔ **CERO DATOS PERSONALES EN EL ÍNDICE.** Solo entra el `email_id` (identificador opaco de
// una fila de `enrEmails`). El correo **NO entra, ni resumido**: por eso las copias cuya clave
// se discriminó con la forma `e:<resumen del correo>` o con `-` (`_wzN_`) **no se apuntan**, y
// se quedan exactamente con el comportamiento de hoy.
//
// ⛔ **ESTO SOLO GUARDA.** Quién puede LEER una copia no cambia ni un ápice: el código de un
// solo uso (②27), KAL-4, el candado de datos personales y el recorte por tutor (DL-E49 §2)
// siguen igual. **Cero exposición nueva**: el enlace con el que se pide la copia nueva sale de
// la copia VIEJA, donde ya vivía.

var COPIAS_INDICE_TTL_S_        = 21600;   // 6 h — el techo de `CacheService`, el de la copia
var COPIAS_POR_EXPEDIENTE_TOPE_ = 8;       // tutores por expediente; acota sin poder estorbar
var COPIAS_AVISO_PRESUPUESTO_MS_ = 20 * 1000;   // el mismo que el aviso del catálogo

/** La clave del índice de parejas calientes de UN expediente. @private */
function _claveIndiceDeCopias_(groupId) {
  return 'wz_copias_' + String(groupId || '');
}

/**
 * Las parejas `(expediente × tutor)` que este proceso tiene calientes de ese expediente,
 * **más reciente primero**. `[]` si no consta — y «no consta» NO es «no hay»: el que
 * pregunta solo puede concluir que no tiene a qué aplicar el aviso.
 *
 * ⛔ **UN SOLO LECTOR.** @private
 */
function _parejasDeLasCopias_(groupId) {
  try {
    var crudo = CacheService.getScriptCache().get(_claveIndiceDeCopias_(groupId));
    if (!crudo) return [];
    var v = JSON.parse(crudo);
    if (!Array.isArray(v)) return [];
    return v.filter(function (x) { return !!x && typeof x === 'string'; });
  } catch (e) { return []; }   // índice ilegible ⇒ el comportamiento de hoy, nunca una avería
}

/**
 * Apunta esta pareja como la más reciente. Lo llama **el escritor ÚNICO de la copia**
 * (`_espejoGuardarCopia_`) y no hay un segundo sitio que lo toque.
 *
 * ⛔ **BEST-EFFORT ABSOLUTO**: si no se puede escribir, el aviso rehará una copia de menos y
 * todo sigue como hoy. Un índice que se cae no puede romper nada.
 *
 * ⛔ **EL `n` SE SACA DE LA CLAVE YA CALCULADA**, no del argumento del llamante: el camino
 * vivo archiva con `opciones.claveYa` y pasa `n = null`, así que leerlo del argumento dejaría
 * fuera justo las copias que más se escriben. Y solo se apunta si es un `email_id` con forma
 * de identificador — ver la cabecera de este bloque: el correo no entra ni resumido.
 *
 * @param {string} groupId
 * @param {string} clave  la clave bajo la que ACABA de quedar archivada la copia.
 * @returns {boolean}
 * @private
 */
function _apuntarParejaDeCopia_(groupId, clave) {
  try {
    var prefijo = _wzCacheKey_('hyd', String(groupId || '') + '_');
    var k = String(clave || '');
    if (!groupId || k.indexOf(prefijo) !== 0) return false;
    var n = k.slice(prefijo.length);
    if (!n) return false;
    try { assertValidUuid_(n, 'n'); } catch (eN) { return false; }   // `e:…` y `-` NO se apuntan

    var lista = _parejasDeLasCopias_(groupId).filter(function (x) { return x !== n; });
    lista.unshift(n);
    if (lista.length > COPIAS_POR_EXPEDIENTE_TOPE_) lista = lista.slice(0, COPIAS_POR_EXPEDIENTE_TOPE_);
    CacheService.getScriptCache().put(_claveIndiceDeCopias_(groupId), JSON.stringify(lista),
      COPIAS_INDICE_TTL_S_);
    return true;
  } catch (e) { return false; }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 2026-10-01 · EL ÍNDICE GLOBAL DE SOLICITUDES CALIENTES
// ═══════════════════════════════════════════════════════════════════════════════
//
// **POR QUÉ EXISTE:** `CacheService` **no sabe listar sus claves**, así que hasta hoy la
// lista de qué solicitudes tiene calientes este proceso **se la daba el viaje al KMS**
// (`enr.copiasDeLasSolicitudesVivas`) — y ése es el viaje que el repaso quiere dejar de
// pagar cada 15 min. El índice que ya existe (`wz_copias_<expediente>`, arriba) es **POR
// EXPEDIENTE**: para leerlo hay que saber ya de qué expediente, así que no sirve solo.
//
// ⛔ Es el MISMO molde que el índice de combinaciones del catálogo
// (`_apuntarCombinacionDelCatalogo_` / `_combinacionesDelCatalogo_`), copiado verbatim: un
// solo escritor, un solo lector, tope declarado, más reciente primero y `[]` cuando no
// consta. **No se inventa una forma nueva** (§"Regla — refactors preservan el código
// probado").
//
// ⛔ **CERO DATOS PERSONALES.** Entra SOLO el `enrollment_group_id`, y solo si tiene forma de
// identificador (`assertValidUuid_`). Nada más entra, ni resumido.
//
// ⛔ **«NO CONSTA» NO ES «NO HAY».** Índice ausente, vacío o ilegible ⇒ `[]`, y el llamante
// cae al comportamiento de HOY: viajar. Nunca es una avería.
//
// ⛔ **ESTO SOLO GUARDA**: quién puede LEER una copia no cambia ni un ápice — el código de un
// solo uso (②27), KAL-4, el candado de datos personales y el recorte por tutor (DL-E49 §2)
// siguen exactamente igual.

// Tope de solicitudes en el índice, más reciente primero. 200: el índice es una lista de
// identificadores (36 bytes + comillas y coma ≈ 39) ⇒ ~7,8 KB, muy por debajo de los 100 KB
// por entrada de `CacheService`, y muy por encima de las solicitudes vivas de un colegio
// (1 medida el 2026-10-01). Acota sin poder estorbar: lo que no cabe se queda con el
// comportamiento de hoy, que es pagar su viaje.
var ESPEJO_SOLICITUDES_TOPE_ = 200;

/** La clave del índice global de solicitudes calientes. Una sola. @private */
function _claveIndiceDeSolicitudes_() {
  return 'wz_solicitudes';
}

/**
 * Las solicitudes que este proceso tiene calientes, **más reciente primero**. `[]` si no
 * consta — y «no consta» NO es «no hay»: el que pregunta solo puede concluir que no tiene
 * una lista, y entonces viaja como hoy.
 *
 * ⛔ **UN SOLO LECTOR.** @private
 */
function _solicitudesDeLasCopias_() {
  try {
    var crudo = CacheService.getScriptCache().get(_claveIndiceDeSolicitudes_());
    if (!crudo) return [];
    var v = JSON.parse(crudo);
    if (!Array.isArray(v)) return [];
    return v.filter(function (x) { return !!x && typeof x === 'string'; });
  } catch (e) { return []; }   // índice ilegible ⇒ el comportamiento de hoy, nunca una avería
}

/**
 * Apunta esta solicitud como la más reciente. Lo llama **el escritor ÚNICO de la copia**
 * (`_espejoGuardarCopia_`), en la MISMA línea en la que ya apunta la pareja, y no hay un
 * segundo sitio que lo toque.
 *
 * ⛔ **BEST-EFFORT ABSOLUTO**: si no se puede escribir, el repaso viajará como hoy. Un índice
 * que se cae no puede romper nada.
 *
 * ⛔ **SOLO UN IDENTIFICADOR**: si el expediente no tiene forma de identificador, no se
 * apunta — ver la cabecera de este bloque.
 *
 * @param {string} groupId
 * @returns {boolean}
 * @private
 */
function _apuntarSolicitudDeCopia_(groupId) {
  try {
    var gid = String(groupId || '').trim();
    if (!gid) return false;
    try { assertValidUuid_(gid, 'enrollment_group_id'); } catch (eG) { return false; }

    var lista = _solicitudesDeLasCopias_().filter(function (x) { return x !== gid; });
    lista.unshift(gid);
    if (lista.length > ESPEJO_SOLICITUDES_TOPE_) lista = lista.slice(0, ESPEJO_SOLICITUDES_TOPE_);
    CacheService.getScriptCache().put(_claveIndiceDeSolicitudes_(), JSON.stringify(lista),
      COPIAS_INDICE_TTL_S_);
    return true;
  } catch (e) { return false; }
}

/**
 * Rehace la copia caliente de UN tutor de UN expediente. Devuelve el MOTIVO, siempre un
 * código —nunca un dato—: `'REHECHA'` cuando quedó archivada.
 *
 * ⛔ **LA COPIA VIEJA SE LEE, JAMÁS SE BORRA.** De ella salen las DOS cosas que hacen falta
 * para pedir la nueva: el ENLACE (que ya vivía ahí: `data.group.resume_token`, el mismo del
 * que tira `_espejoCalentarLaPuerta_`) y DE QUIÉN es esta copia. Si cualquier paso falla, se
 * sale **sin haber tocado nada** y el tutor sigue con su copia de antes.
 *
 * ⛔ **NO SE MIRA LA VERSIÓN DE LA COPIA VIEJA, Y ES A PROPÓSITO**: el receptor acaba de
 * bumparla —ése es su trabajo—, así que exigir que case aquí haría que esto no corriera
 * JAMÁS. De la copia vieja solo se toman el enlace y el tutor, y **las dos cosas se vuelven a
 * comprobar contra lo que conteste el KMS**.
 *
 * ⛔ **QUE LO QUE VUELVE SEA DE ESTE TUTOR.** La hidratación se recorta al tutor que mira
 * (DL-E49 §2): archivar bajo la clave de un tutor una copia recortada para OTRO sería
 * servirle a un tutor los datos del otro — lo único que esta pieza podría romper de verdad.
 * Por eso el tutor se resuelve con el criterio COMPARTIDO (`_tutorDeLaCopia_`) en la copia
 * vieja Y en la nueva, y tienen que casar los dos.
 *
 * ⛔ **NINGÚN PLAZO DE SEGURIDAD SE TOCA**: ni la ventana de diez minutos, ni la copia de la
 * puerta, ni el techo por copia. Esto SOLO GUARDA.
 *
 * @param {GoogleAppsScript.Cache.Cache} cache
 * @param {string} groupId
 * @param {string} n  el `email_id` que el índice apuntó.
 * @returns {string} el motivo.
 * @private
 */
function _rehacerLaCopiaDeUnTutor_(cache, groupId, n) {
  try {
    if (!cache || !groupId || !n) return 'SIN_PAREJA';
    var clave = _wzCacheKey_('hyd', groupId + '_' + n);

    var crudo = _wzCacheGetChunked_(cache, clave);
    if (!crudo) return 'SIN_COPIA_VIEJA';   // no hay nada que sustituir ⇒ nada que hacer
    var env = null;
    try { env = JSON.parse(crudo); } catch (eP) { return 'COPIA_ILEGIBLE'; }
    var vieja = env && env.data;
    var ficha = vieja && vieja.group;
    if (!ficha || typeof ficha !== 'object') return 'SIN_FICHA';

    var token = ficha['resume_token'] ? String(ficha['resume_token']).trim() : '';
    if (!token) return 'SIN_ENLACE';
    try { assertValidUuid_(token, 'resume_token'); } catch (eT) { return 'ENLACE_CON_FORMA_MALA'; }

    // KAL-4 en profundidad (molde de `_espejoCalentarLaPuerta_`): la ficha de la copia tiene
    // que decir ESTE expediente. El expediente jamás se elige por el sobre.
    if (String(ficha['enrollment_group_id'] || '') !== String(groupId)) return 'EXPEDIENTE_NO_CASA';

    // EL JUEZ ÚNICO de los tres rechazos. Un enlace que la puerta rechazaría no se usa para
    // pedir nada — y así no se gasta un viaje en algo que el KMS va a rechazar igual.
    if (_rechazosDelEnlace_(ficha)) return 'ENLACE_RECHAZADO';

    var quien = _tutorDeLaCopia_(vieja, n, '');
    if (!quien || !quien.correo) return 'TUTOR_NO_RESUELTO';

    var vAntes = _versionDeClase_(groupId, 'hyd');
    var pedidaEn = new Date().toISOString();

    // ⛔ NI UN CANAL NUEVO: la MISMA acción que usa el camino vivo cuando falla la copia.
    var data = kmsProxy_('enr.hydrateApplication', {
      resume_token:    token,
      n:               _esUuid_(n) ? n : undefined,   // el enlace propio de un tutor se reconoce por su `n`
      recovered_email: quien.correo,
      language:        null,
    });
    if (!data || typeof data !== 'object') return 'SIN_COPIA_NUEVA';
    if (data.group) data.group.resume_token = token;

    var quienVuelve = _tutorDeLaCopia_(data, n, '');
    if (!quienVuelve || quienVuelve.correo !== quien.correo || quienVuelve.tutor !== quien.tutor) {
      return 'TUTOR_NO_CASA';
    }
    if (String((data.group && data.group.enrollment_group_id) || '') !== String(groupId)) {
      return 'EXPEDIENTE_NUEVO_NO_CASA';
    }

    // Otra escritura se coló mientras pedíamos: lo que traemos ya no es lo último, y
    // `_espejoGuardarCopia_` lo sellaría con la versión de AHORA. Misma guarda que
    // `_wzCopiaAlDia_`.
    if (_versionDeClase_(groupId, 'hyd') !== vAntes) return 'OTRA_ESCRITURA_POR_MEDIO';

    if (!_espejoGuardarCopia_(cache, groupId, null, data,
          { claveYa: clave, calculadaEn: pedidaEn })) return 'NO_ARCHIVADA';
    return 'REHECHA';
  } catch (e) {
    try { Logger.log(redact_('[_rehacerLaCopiaDeUnTutor_] non-fatal — ' + ((e && e.message) || e))); } catch (_eL) {}
    return 'ERROR';
  }
}

/**
 * Rehace las copias calientes de ESE expediente tras un aviso PELADO del KMS.
 *
 * ⛔ **SOLO LAS PAREJAS DE ESE EXPEDIENTE Y NINGUNA MÁS**: el índice va por expediente, así
 * que no hay forma de alcanzar la copia de otra familia.
 *
 * ⛔ **PRESUPUESTO ACOTADO** (`COPIAS_AVISO_PRESUPUESTO_MS_`, el mismo que el aviso del
 * catálogo) y **MÁS RECIENTE PRIMERO**: esto corre dentro del POST que hace el KMS, así que no
 * puede durar lo que quiera. Lo que no quepa **se queda solo invalidado**, que es exactamente
 * el comportamiento de hoy — nunca se alarga el turno y nunca se borra una copia.
 *
 * ⛔ **NUNCA PROPAGA**: un fallo aquí no puede convertir en fallido el trabajo de la cola del
 * KMS. Todo dentro de `try`.
 *
 * @param {string} groupId
 * @param {string} motivo  el `reason` del aviso, solo para el registro.
 * @returns {{parejas:number, rehechas:number, omitidas:number, motivos:Object}}
 * @private
 */
function _laSolicitudCambioEnElColegio_(groupId, motivo) {
  var out = { parejas: 0, rehechas: 0, omitidas: 0, motivos: {} };
  var t0 = Date.now();
  try {
    var parejas = _parejasDeLasCopias_(groupId);
    out.parejas = parejas.length;
    if (!parejas.length) return out;   // no consta ninguna ⇒ solo bump, el comportamiento de hoy

    var cache = CacheService.getScriptCache();
    for (var i = 0; i < parejas.length; i++) {
      if (Date.now() - t0 > COPIAS_AVISO_PRESUPUESTO_MS_) { out.omitidas = parejas.length - i; break; }
      var m = _rehacerLaCopiaDeUnTutor_(cache, groupId, parejas[i]);
      out.motivos[m] = (out.motivos[m] || 0) + 1;
      if (m === 'REHECHA') out.rehechas++;
    }
  } catch (e) {
    try { Logger.log(redact_('[_laSolicitudCambioEnElColegio_] non-fatal — ' + ((e && e.message) || e))); } catch (_eL) {}
  }
  try {
    // KAL-11: solo recuentos y códigos — ni un correo, ni un enlace, ni un expediente entero.
    Logger.log('[_laSolicitudCambioEnElColegio_] grupo=' + String(groupId).slice(0, 8) + '…' +
      ' motivo=' + String(motivo || '?') + ' parejas=' + out.parejas +
      ' rehechas=' + out.rehechas + ' omitidas=' + out.omitidas +
      ' ' + JSON.stringify(out.motivos) + ' ms=' + (Date.now() - t0));
  } catch (_eL2) {}
  return out;
}

// ⛔ AQUÍ VIVÍA `pushWarmHydrate_`, EL RECEPTOR DEL EMPUJE DEL KMS, Y NO VUELVE (①97 rumbo
// corregido, Diego 2026-09-12): *«es el Wizard el que le va haciendo peticiones al KMS»*.
// El KMS retiró sus DOS emisores —el empuje por cada escritura `enr*` (`ENR_PUSH_MIRROR`) y
// el del repaso de 3 h (`enr_pushWarmHydrateCopyToWizard_`)— así que este receptor se quedó
// sin nadie que lo llamara; y era una acción MÁS en el `switch(action)` de un `doPost`
// `ANYONE_ANONYMOUS`, o sea superficie pública que ya no hace falta. Su `case` del
// despachador se retira con él.
//
// ⚠️ El canal firmado NO se toca: `verifySignedKmsNotice_` sigue vivo y con DOS receptores
// (`notifyLiveStateChange_` y `sembrarRecuperacion_`), que son otra cosa y siguen usándose.

/**
 * 2026-09-11 — recibe del KMS la respuesta de recuperación YA COMPUTADA de un correo y la
 * deja guardada, para que la primera vez que esa persona teclee su correo en la portada no
 * haya que ir a preguntarla (~15 s del salto). **NO es una acción de usuario: la llama SOLO
 * el KMS**, por el MISMO canal firmado y con el MISMO gate que `notifyLiveStateChange_`
 * (`verifySignedKmsNotice_`, DL-S106): firma → ventana → no-repetición, **antes de mirar
 * una sola cosa del contenido**, y rechazo en silencio con la misma forma sea cual sea el
 * motivo.
 *
 * ⛔ **SOLO GUARDA — no autoriza nada.** Esta copia no abre ninguna puerta: solo decide
 * **qué enlace se le manda AL BUZÓN QUE SE TECLEA**, y quien lo recibe es ese mismo buzón.
 * Todo lo demás —el código de un solo uso (⑧24), KAL-4, los tres rechazos del enlace— sigue
 * exactamente igual: la copia de la PUERTA (`_claveCopiaPuerta_`) es otra cosa y no se toca.
 *
 * ⛔ **SE VALIDA LA FORMA DE TODO LO QUE LLEGA** — el correo (`assertValidEmail_`), cada
 * expediente y cada token (`assertValidUuid_`). Si algo no cuadra, **no se guarda nada**: una
 * entrada que mezclara el expediente de otra familia con este buzón mandaría el enlace de esa
 * otra familia a este correo. La firma ya lo impide; la validación es el cinturón.
 *
 * ⛔ **NUNCA SE GUARDA UNA RESPUESTA VACÍA** (lo rechaza `_guardarRecuperacionEnCache_`): un
 * «no hay ninguno» guardado haría que `sendMagicLink_` le creara un expediente NUEVO a una
 * familia que ya tiene el suyo.
 *
 * ⚠️ **Lo que este sembrado NO arregla, y hay que decirlo:** la entrada vence en 6 h —el
 * techo de `CacheService`— y una familia invitada que pierde su correo suele volver días
 * después. Fuera de esa ventana, su primera recuperación vuelve a costar el viaje y es el
 * relleno perezoso el que la deja rápida a partir de la segunda.
 *
 * @param {Object} p — { action, event:{ email, recuperacion:{por_correo_principal, por_tutor,
 *                       identificador_de_correo} }, nonce, timestamp, signature }
 * @returns {{ok:boolean, stored?:boolean, reason?:string}}
 */
function sembrarRecuperacion_(p) {
  p = p || {};
  const v = verifySignedKmsNotice_(p, 'sembrarRecuperacion');
  if (!v.ok) return { ok: false, reason: 'UNAUTHORIZED' };

  const email = String((v.event && v.event.email) || '').toLowerCase().trim();
  try { assertValidEmail_(email, 'email'); } catch (e) { return { ok: false, reason: 'BAD_REQUEST' }; }

  const r = v.event && v.event.recuperacion;
  if (!r || typeof r !== 'object') return { ok: false, reason: 'BAD_REQUEST' };

  const listas = [r.por_correo_principal, r.por_tutor];
  for (let i = 0; i < listas.length; i++) {
    const lista = listas[i];
    if (lista !== undefined && !Array.isArray(lista)) return { ok: false, reason: 'BAD_REQUEST' };
    const filas = lista || [];
    for (let j = 0; j < filas.length; j++) {
      const g = filas[j];
      if (!g || typeof g !== 'object') return { ok: false, reason: 'BAD_REQUEST' };
      try {
        assertValidUuid_(g.enrollment_group_id, 'enrollment_group_id');
        assertValidUuid_(g.resume_token, 'resume_token');
      } catch (e) { return { ok: false, reason: 'BAD_REQUEST' }; }
    }
  }

  const guardada = _guardarRecuperacionEnCache_(email, {
    por_correo_principal:    r.por_correo_principal || [],
    por_tutor:               r.por_tutor            || [],
    identificador_de_correo: r.identificador_de_correo || {},
  });

  // ★ 2026-09-16 — Y LA COPIA CALIENTE ENTERA, si el KMS la manda (Diego: «se deben cargar …
  // en cuanto se invita a una persona existente desde el KMS»). Hasta hoy este sembrado
  // guardaba SOLO qué solicitud tiene ese correo, así que el tutor invitado entraba y pagaba
  // el viaje de la hidratación completa.
  //
  // ⛔ Los expedientes permitidos salen de la PROPIA recuperación que acaba de llegar
  // firmada: una copia de otro expediente se descarta. Un aviso SIN copias se comporta
  // exactamente como ayer.
  // `_gruposDeLaRecuperacion_` devuelve las FILAS: aquí hace falta la lista de identificadores.
  const arch = _espejoArchivarCopiasDelKms_(
    v.event.copias,
    _gruposDeLaRecuperacion_(r).map(function (g) { return g && g.enrollment_group_id; })
  );

  // KAL-11: ni el correo ni un solo token en el registro — solo el veredicto y los recuentos.
  Logger.log('[sembrarRecuperacion_] guardada=' + guardada +
             ' expedientes=' + _gruposDeLaRecuperacion_(r).length +
             ' copias=' + arch.archivadas + '/' + (arch.archivadas + arch.descartadas));
  return { ok: true, stored: !!guardada, copias: arch.archivadas };
}

/**
 * «El enlace entra sin esperar» (2026-09-14) — el KMS pide SÍNCRONAMENTE, justo después
 * de mandar el correo, que se acuñe aquí la gracia que salta el código de un solo uso
 * para el token que acaba de rotar (o el vivo, si el expediente ya estaba enviado). Mismo
 * gate firmado que `sembrarRecuperacion_`/`notifyLiveStateChange_` — verificar SIEMPRE
 * antes de mirar el contenido.
 *
 * ⛔ La gracia se acuña sobre el token que el KMS declara, NUNCA sobre uno que este
 * proceso deduzca — es exactamente la barandilla que `③18.bis.15` existía para proteger
 * (nunca minar la gracia sobre un token viejo/no rotado).
 *
 * Best-effort a propósito: el correo YA salió cuando el KMS hace esta llamada, así que
 * nada de aquí puede impedir que la familia reciba su enlace — un fallo se traga.
 *
 * @param {Object} p — { nonce, timestamp, signature, event: { resume_token,
 *   enrollment_group_id, lang } }
 * @returns {{ok:boolean, reason?:string}}
 */
function acunarGraciaDeEnlace_(p) {
  p = p || {};
  const v = verifySignedKmsNotice_(p, 'acunarGraciaDeEnlace');
  if (!v.ok) return { ok: false, reason: 'UNAUTHORIZED' };

  const resumeToken = v.event && v.event.resume_token;
  const groupId = v.event && v.event.enrollment_group_id;
  try {
    assertValidUuid_(resumeToken, 'resume_token');
    assertValidUuid_(groupId, 'enrollment_group_id');
  } catch (e) { return { ok: false, reason: 'BAD_REQUEST' }; }

  try {
    _mintMagicLinkNonce_(resumeToken, groupId, (v.event && v.event.correo_del_tutor) || null);
    _dejarElClicSinLlamadas_(resumeToken, v.event && v.event.lang,
      { correo: (v.event && v.event.correo_del_tutor) || null });
  } catch (e) {
    Logger.log(redact_('[acunarGraciaDeEnlace_] non-fatal — ' + ((e && e.message) || e)));
  }
  return { ok: true };
}

/**
 * ★ 2026-09-23 — LA VERSIÓN DEL CATÁLOGO, EN LA LLAMADA BARATA QUE YA LATE CADA 30 s.
 *
 * ⛔ **NI UN VIAJE MÁS** (mismo criterio que `step_up_restante_s`): se aprovecha la respuesta
 * que ya llega, y lo que cuesta calcularla es una lectura de la copia de ESTE servidor.
 *
 * Cerraba esto: el navegador guarda el catálogo hasta **30 días** y solo lo revalida cada 30
 * min **preguntando el catálogo entero** — una llamada que en este asistente cuesta 18-25 s y
 * a veces muere. Mientras muera, su copia puede mentir durante días sin que nada lo desmienta.
 * Ahora se entera **sin pedir el catálogo**.
 *
 * ⛔ **VIAJA EN `getLiveStateVersion` Y NO EN `getAdmissionState`, Y ESTO ES EL PUNTO ENTERO.**
 * El pulso tiene DOS etapas: la barata (ésta, cada ~30 s) y el detalle, que **solo se pide
 * cuando la versión de la SOLICITUD sube**. Un cambio de catálogo no mueve la versión de
 * ninguna solicitud ⇒ puesta en el detalle, esta versión no llegaría nunca cuando hace falta.
 * Se midió antes de moverla, y por eso está aquí.
 *
 * ⛔ **NO SE GUARDA EN NINGUNA COPIA**: se lee en fresco. Una versión cacheada diría «no ha
 * cambiado nada», que es exactamente el defecto que esto viene a cerrar.
 *
 * ⛔ **CERO exposición nueva**: el catálogo es contenido PÚBLICO del colegio (`fetchQuestions`
 * lo sirve sin token a cualquiera), así que su versión no dice nada que no se pudiera ya
 * pedir. Y esta acción ya contestaba sin token.
 *
 * ⛔ **`null` NO es «no cambió»**: es «aquí no consta». El navegador no concluye nada de un
 * `null` y se queda con lo que tenga — nunca se queda sin cuestionario por esto.
 *
 * ⛔ **Ni un dato personal**: entran un idioma y un identificador de programa (configuración
 * del centro), sale un número de ocho dígitos hexadecimales.
 * @private
 */
function _versionDelCatalogoParaElPulso_(p) {
  try {
    if (!p || !p.cat_lang) return null;
    var lang = String(p.cat_lang).trim();
    if (!/^[A-Za-z-]{2,16}$/.test(lang)) return null;          // KAL-5 capa 1: la FORMA
    var prog = '';
    if (p.cat_prog != null && p.cat_prog !== '') {
      var crudo = String(p.cat_prog).trim();
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(crudo)) return null;
      prog = crudo;
    }
    return _versionGuardadaDelCatalogo_('ENROLLMENT', lang, prog);
  } catch (e) { return null; }
}

/**
 * DL-A.5 (Opción A §2) — Cheap-poll: devuelve SOLO la versión liveState del grupo. Lee el
 * ScriptCache (efímero), SIN tocar AppSheet ni el KMS — diseñado para llamarse con alta
 * frecuencia (on-focus + intervalo). El frontend solo hace el fetch de detalle del
 * liveState (o re-hidrata) cuando la versión sube respecto a la que tiene en memoria.
 *
 * El `enrollment_group_id` lo aporta el frontend (lo obtuvo de la hidratación). El valor
 * es un entero no sensible (cuenta de cambios); el bump exige el secreto del KMS, así que
 * la lectura abierta no es un vector (no expone datos). assertValidUuid_ por higiene.
 *
 * ★ 2026-09-27 — TAMBIÉN el MODO DE CIERRE de la ventana de step-up
 * (`2026-09-22-el-modo-de-cierre-tarda-con-la-solicitud-quieta`). Con una solicitud QUIETA
 * (nadie escribe, la versión no sube) el detalle de `getAdmissionState` no se pedía nunca, y
 * `step_up_cierre` se quedaba con el valor de la última vez que sí se pidió — el cartel podía
 * seguir ofreciendo «sigo aquí» después de que el TECHO de 2 h ya lo hubiera vaciado de
 * sentido. **Es una lectura de ScriptCache más** (`_cierreDeLaMarcaBarato_`), de la MISMA
 * naturaleza que la que ya hace `_getLiveStateVersion_` dos líneas más abajo — NO toca
 * AppSheet ni el KMS, y NO resuelve identidad (0º.octies): por eso puede ir en la etapa
 * BARATA sin deshacerla. ⛔ **Lleva el discriminador del enlace (`p.n`)**: sin él se leería la
 * ranura genérica y podría enseñarle a un tutor el modo de cierre de la marca de OTRO tutor
 * del mismo expediente (②24) — la misma barandilla de siempre, aplicada aquí también.
 *
 * @param {Object} p — { enrollment_group_id, cat_lang?, cat_prog?, n? }
 * @returns {{version:number, catalogo_v:?string, step_up_cierre:?string}}
 */
function getLiveStateVersion_(p) {
  const groupId = p && p.enrollment_group_id;
  // ★ 2026-09-23 — la versión del CATÁLOGO viaja aunque el expediente no se pueda resolver:
  // son dos cosas distintas (una es del colegio, la otra de la solicitud) y una respuesta que
  // se calla la primera por un fallo de la segunda dejaría al navegador sin enterarse.
  var catalogoV = _versionDelCatalogoParaElPulso_(p);
  try { assertValidUuid_(groupId, 'enrollment_group_id'); } catch (e) { return { version: 0, catalogo_v: catalogoV, step_up_cierre: null }; }
  var cierre = _cierreDeLaMarcaBarato_(groupId, _discriminadorDeMarca_(p));
  return { version: _getLiveStateVersion_(groupId), catalogo_v: catalogoV, step_up_cierre: cierre };
}

// ─── Promotion logic ──────────────────────────────────────────────────────────
// promoteEnrollment_ removed 2026-05-30 (CLI 63 — KAL-3 closed). The canonical
// operation lives in the KMS as enr.promoteToCore (kis-app/kms-server/enr/
// promote.gs), invoked by staff with real auth (DOMAIN restricted, @kaleide.org).
// See CLAUDE.md §Security and docs/kms/design-logs/enr-module-design-log.md DL-E36.

// ─── Utility helpers ──────────────────────────────────────────────────────────

/**
 * Returns true if the address object contains at least one meaningful field.
 * @param {Object} addr
 * @returns {boolean}
 */
function hasAddressData_(addr) {
  return !!(addr && (addr.address_line_1 || addr.city || addr.country_id || addr.zip));
}

/**
 * Generates a UUID v4 string.
 * @returns {string}
 */

// EL ORDEN EN QUE LLEGAN LAS FECHAS DE AppSheet — y NO depende de la configuración
// regional de la hoja de cálculo.
//
// La API de AppSheet devuelve las columnas de fecha en formato AMERICANO, `M/D/YYYY`
// (mes primero). Eso está medido, y lo dicen también los dos lectores del KMS que leen
// exactamente lo mismo: `utils_appsheetDateToIso_` (`kis-app kms-server/_shared/utils.gs:65`,
// «AppSheet API v2 returns Date/DateTime-typed columns in US locale format») y
// `auth_parseWindowDateParts_` (`_shared/auth.gs`).
//
// ①31 (2026-08-09) — esto valía `'ES'`, y la nota de al lado ya decía que el formato es
// M/D/YYYY: la constante contradecía a su propio comentario. Consecuencia real: la rama
// ambigua de `normalizeDate_` (los dos primeros números ≤ 12) leía `'09/01/2026'` como
// el 9 de ENERO en vez del 1 de SEPTIEMBRE — la fecha de incorporación de una familia
// que empieza en septiembre se guardaba movida ocho meses, sin ningún aviso.
//
// Solo gobierna el caso AMBIGUO: `13/…` o `…/13` se resuelven por sí solos y no la miran.
// Esta constante NO es un ajuste de la hoja de cálculo: es el formato de la API.
var APPSHEET_DATE_LOCALE = 'US';

/**
 * Normalises any date string to ISO YYYY-MM-DD.
 *
 * Explicit format detection — does NOT rely on locale-dependent Date() parsing:
 *   1. YYYY-MM-DD       → already ISO, return as-is
 *   2. slash-separated  → detect D/M/YYYY vs M/D/YYYY:
 *      - first segment > 12  → must be a day  → D/M/YYYY
 *      - second segment > 12 → must be a day  → M/D/YYYY
 *      - both ≤ 12           → ambiguous, resolved by APPSHEET_DATE_LOCALE
 *
 * Returns null for falsy input.
 */
function normalizeDate_(dateStr) {
  if (!dateStr) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(dateStr)) return dateStr.slice(0, 10);
  var parts = dateStr.split('/');
  if (parts.length === 3) {
    var a = parseInt(parts[0], 10);
    var b = parseInt(parts[1], 10);
    var y = parts[2];
    var day, mon;
    if (a > 12)                            { day = a; mon = b; }   // unambiguously D/M
    else if (b > 12)                       { mon = a; day = b; }   // unambiguously M/D
    else if (APPSHEET_DATE_LOCALE === 'ES'){ day = a; mon = b; }   // ambiguous → ES
    else                                   { mon = a; day = b; }   // ambiguous → US
    return y + '-' + String(mon).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  }
  Logger.log('normalizeDate_: unrecognised format "' + dateStr + '"');
  return dateStr;
}

/**
 * Generates a v4 UUID using Apps Script's crypto-grade SecureRandom-backed generator.
 *
 * Replaces previous Math.random()-based implementation (KAL-1 audit 2026-05-29):
 * Math.random() is a non-cryptographic PRNG whose internal state can be inferred
 * from a few observed outputs in V8, allowing prediction of subsequent tokens.
 * Critical because the same helper generates resume_token (auth secret of the
 * magic-link). Predictable tokens → attacker forges magic links of arbitrary
 * families and reads/modifies their submission.
 *
 * Utilities.getUuid() delegates to Google's SecureRandom (Java backend) —
 * cryptographically secure, same UUID v4 format, no consumer changes needed.
 *
 * Future canonical cleanup (roadmap item P???, Vía B): omit PK from Add payloads
 * entirely and rely on AppSheet's UNIQUEID() Initial Value per Diego 2026-05-30
 * observation. UNIQUEID is honored only when payload PK is absent; this helper's
 * value is currently sent explicitly, overriding AppSheet's secure generator.
 */
function generateUuid_() {
  return Utilities.getUuid();
}

/**
 * Formats an ISO timestamp in Atlantic/Canary timezone.
 * @param {string} isoString
 * @returns {string}
 */
function formatTimestamp_(isoString) {
  try {
    return Utilities.formatDate(
      new Date(isoString),
      'Atlantic/Canary',
      'dd MMM yyyy HH:mm:ss z'
    );
  } catch (_) {
    return isoString;
  }
}

/**
 * One-shot maintenance: marks pre-existing orphan sessions as abandoned.
 *
 * Run MANUALLY from the Apps Script editor (Run → adminCleanupOrphanSessions)
 * once, after deploying the single-session policy (commit c8b4cc7). It
 * sweeps enrEnrollmentGroups for rows that:
 *
 *   - have no submitted_at  (never finished)
 *   - have no abandoned_at  (not yet marked)
 *   - are older than 30 days OR are duplicates of the same email
 *
 * and stamps abandoned_at = now on each. Future initEnrollmentSession_
 * calls then bypass them cleanly.
 *
 * Why 30 days (vs the 7-day resumeSession_ TTL):
 *   The TTL prevents new resumes but the rows still appear in
 *   sendMagicLink_'s by-email path until abandoned. A 30-day cutoff is
 *   conservative — old enough to be confidently dead, recent enough that
 *   genuine multi-week-old sessions aren't surprise-killed if a family
 *   reaches out to admisiones@.
 *
 * Why duplicates of same email:
 *   The new policy collapses to one open per email. Existing duplicates
 *   from before the policy must be reduced to one. Keeps the
 *   most-recently-updated non-abandoned row (proxy for "the one with
 *   actual work done on it"); marks the rest. NOTE: earlier draft of
 *   this script kept the OLDEST per email — that was wrong and was
 *   corrected 2026-05-19 after Diego's test produced the exact opposite
 *   of the intended outcome (the empty stale session won, the filled
 *   one was abandoned).
 *
 * Returns a summary { scanned, abandoned, kept } and logs each row id.
 * Safe to re-run — idempotent (skips already-abandoned rows).
 */
/**
 * Manually clears the magic-link block AND rate-limit counter for a given
 * email. Used to recover from a reportUnsolicited_ that locked the address
 * for ~6h, or from a rate-limit that the family triggered accidentally.
 *
 * Usage (manual, from Apps Script editor):
 *   1. Project Settings → Script Properties → set UNBLOCK_TARGET_EMAIL
 *      to the address to unblock (e.g. ground.contact@gmail.com)
 *   2. Editor → Run → adminUnblockEmail
 *   3. Look at the Execution log — confirms the cleared keys
 *   4. (Optional) Remove the Script Property afterwards
 *
 * Effects:
 *   - magic_blocked_<email>: removed (releases the 6h hard-block)
 *   - magic_count_<email>:   removed (resets rate-limit to 0/3)
 *
 * Does NOT undo:
 *   - abandoned_at on existing sessions (those stay abandoned — correct,
 *     they were reported as unsolicited; new init will create fresh)
 *   - the internal email already sent to staff (audit trail preserved)
 *
 * Idempotent: re-running with no cache entries is a no-op.
 *
 * @returns {{ ok: boolean, email?: string, reason?: string }}
 */
function adminUnblockEmail() {
  const props = PropertiesService.getScriptProperties();
  const email = (props.getProperty('UNBLOCK_TARGET_EMAIL') || '').toLowerCase().trim();
  if (!email) {
    Logger.log('adminUnblockEmail: Script Property UNBLOCK_TARGET_EMAIL is empty. ' +
               'Set it in Project Settings → Script Properties and re-run.');
    return { ok: false, reason: 'no_email_property' };
  }
  const cache = CacheService.getScriptCache();
  const blockKey = 'magic_blocked_' + Utilities.base64EncodeWebSafe(email);
  const countKey = 'magic_count_'   + Utilities.base64EncodeWebSafe(email);
  cache.remove(blockKey);
  cache.remove(countKey);
  // KAL-11: redact email — even admin tools shouldn't write plaintext PII to Stackdriver.
  Logger.log(redact_('adminUnblockEmail: cleared block + count for ' + email));
  return { ok: true, email: email };
}

/**
 * ⛔ DESACTIVADA el 2026-09-26 (`kis-app/docs/kms/loop-backlog.md`
 * `2026-09-23-la-limpieza-de-huerfanas-decide-con-la-base-vieja`). Decidía qué expediente
 * abandonar leyendo `appsheetRequest_` — AppSheet, que desde `KMS_DATOS_EN_POSTGRES=true` es
 * la base VIEJA y ya no recibe escrituras — mientras que ABANDONA de verdad contra PostgreSQL
 * (vía `kmsProxy_`). Una lista construida sobre una foto vieja puede marcar como «abierto» un
 * expediente que en PostgreSQL ya está ENVIADO o ya fue abandonado por su propia familia, y
 * `enr.abandonApplicationSession` mataría su enlace real sin que nadie se entere.
 *
 * MEDIDO antes de tocar nada (2026-09-26, `ScriptApp.getProjectTriggers()` vía
 * `manual_diagDisparadoresDelProyecto`): el único disparador instalado hoy es
 * `espejoRefrescarCopias` — CERO apunta a esta función, así que no hay una avería viva. Pero
 * sigue invocable a mano (editor, `clasp run`) y un disparador futuro puesto sin mirar este
 * fichero la reactivaría en silencio.
 *
 * ⇒ **ESTADO AL QUE HAY QUE LLEGAR, sin decidir todavía cuál** (la ficha lo deja como
 * DECISIÓN, no como código): o se ELIMINA (si de verdad no la usa nadie), o se reescribe para
 * leer del KMS por una ruta de API — nunca `appsheetRequest_` directo (P1-A/P1-B). Mientras
 * tanto, NO SE EJECUTA: se corta aquí, antes de leer ni escribir nada. El cuerpo original
 * —agrupar por correo, quedarse con el más avanzado, abandonar el resto vía `kmsProxy_`— vive
 * entero en `git log -p -- backend/Code.js` (búscalo por `adminCleanupOrphanSessions`); no se
 * reconstruye aquí para no dejar ~90 líneas inalcanzables junto al código vivo.
 *
 * @returns {{ ok: boolean, disabled: true, reason: string }}
 */
function adminCleanupOrphanSessions() {
  Logger.log('adminCleanupOrphanSessions: DESACTIVADA — decide con appsheetRequest_ (AppSheet, ' +
             'base vieja); no se ejecuta. Ver kis-app/docs/kms/loop-backlog.md ' +
             '2026-09-23-la-limpieza-de-huerfanas-decide-con-la-base-vieja.');
  return { ok: false, disabled: true, reason: 'STALE_DATA_SOURCE_APPSHEET' };
}

// === MANUAL TESTS ===
// Run these from the GAS editor after clasp push. They are not invoked by
// doPost — they are debug-only wrappers Diego can pick from the editor's
// function dropdown.

// ─── ⛔ LAS SONDAS `manual_*` YA NO VIVEN AQUÍ ────────────────────────────────────────
//
// Las 51 funciones `manual_*` de este fichero (2.497 líneas, el 17,1 %) se movieron a
// `backend/_manual.gs` el 2026-09-22 y ese fichero está en `.claspignore`: **NO viaja al
// proyecto**. Apps Script ANALIZA EL PROYECTO ENTERO en cada ejecución, así que ese 17 %
// se parseaba en las ~120 peticiones por hora del pulso y en todas las del camino vivo.
//
// ⛔ **ANTES DE ESCRIBIR UNA `manual_*` NUEVA, pregúntate quién la va a llamar.** Si es una
// SONDA DE DIAGNÓSTICO, va a `_manual.gs`. Si es TUBERÍA que algo del producto o del
// despliegue invoca por su NOMBRE —un disparador, un guion de publicación—, **tiene que
// viajar** y va en un fichero de módulo, aunque lleve el prefijo.
//
// Cómo se sube una sonda para medir y cómo se vuelve a bajar: el ciclo de TRES órdenes de
// la cabecera de `backend/_manual.gs`. ⛔ La tercera orden NO es opcional.
// ──────────────────────────────────────────────────────────────────────────────────────

/**
 * Builds a JSON TextOutput with CORS headers.
 * @param {Object} data
 * @param {number} [statusCode=200] - Unused in GAS (no real status codes), for documentation only
 * @returns {TextOutput}
 */
function jsonResponse_(data, statusCode) {
  const out = ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
  return setCorsHeaders_(out);
}

/**
 * Sets CORS headers on a TextOutput.
 * GAS does not support arbitrary response headers on Web Apps, but we add what we can.
 * The actual CORS enforcement must be configured in the deployment settings.
 * @param {TextOutput} output
 * @returns {TextOutput}
 */
function setCorsHeaders_(output) {
  // Note: GAS Web Apps do not support custom response headers directly.
  // CORS is handled by the GAS runtime. The CORS_ORIGIN constant documents
  // the intended allowed origin; enforce it in the deployment and via
  // origin-checking logic in doPost if needed.
  return output;
}

// ─── CLI 81 — Wizard signing_token URL clean + disclosure + TTL ──────────────
// Tests para S4 (frontend, verificable por grep) + S5 + S8 + S9. Ejecutar desde
// el GAS editor tras `clasp push --force`. Convención: sin trailing `_` para que
// aparezcan en el selector de funciones (CLAUDE.md §funciones manual_*).

// ─── CLI 82 — Wizard Drive privado + proxy bytes + MIME guard ────────────────
// Tests para S6 / KAL-NEW-5 (Anexo A Opción A). Ejecutar desde el GAS editor
// tras `clasp push --force`. Convención: sin trailing `_` para que aparezcan en
// el selector de funciones (CLAUDE.md §funciones manual_*).

// ②17 (noveno tramo, 2026-08-15) — aquí vivía `manual_testRecoveryPerGuardian`, y estaba
// ROTA desde el quinto tramo: su comprobación (b)/(c) llamaba a `resumeSession_`, que se
// RETIRÓ entero (0 definiciones en el proyecto) ⇒ ejecutarla lanzaba antes de decir nada.
// Sus otras dos comprobaciones —un correo de tutor resuelve, uno que no lo es devuelve
// nada— las cubren hoy `manual_testIdentityFromLink` y `manual_testIdentityReentry`, que
// además ejercitan el camino VIVO: el resolvedor ÚNICO del KMS por
// `enr.tutorQueRecupera`. Se retira en vez de reescribirse porque una prueba que
// nunca puede pasar es peor que ninguna (§"CITAR una prueba `manual_*` obliga a COMPROBAR
// QUE EXISTE").

// ②17 (decimocuarto tramo, 2026-08-16) — AQUÍ vivía `manual_testSigningStepsFromMilestones`.
// Se RETIRA con los dos ayudantes de hitos que ejercitaba (`isMilestoneCompleted_` /
// `isDurableSigningMilestoneCompleted_`): era su ÚNICO llamante que quedaba, y medía un
// camino que ya no existe. Además había caducado por dentro — buscaba GDPR/REVIEW bajo
// `SYS_SIGNING_SESSION_SIGNER`, que DL-E44 dejó como respaldo legado: los hitos vivos son
// DURABLES del grupo, con el tutor en la evidencia. Conservarlo dejaba un SEGUNDO lector
// del mismo dato, divergente y con el tipo de expediente escrito a mano (DL-E48).
// Hoy los cuatro indicadores los resuelve el KMS; para verlos, `resolveSigningToken_`.

/**
 * EL INTERRUPTOR DE LA TRAZA (D171) — lector ÚNICO del estado real del interruptor.
 *
 * Las dos funciones `manual_trazarArranque*` lo llaman DESPUÉS de escribir: lo que se
 * devuelve y se registra es lo que la propiedad dice AHORA, releído, nunca lo que se
 * pretendía escribir. Ése es justo el punto de D171 — la pantalla de propiedades del
 * editor de Apps Script a veces no guarda y no lo dice, así que el "ok" de la escritura
 * no acredita nada.
 *
 * Dos criterios en un solo sitio para que no puedan divergir entre el ON y el OFF:
 * qué valor hay guardado, y si `_trazarActivo_()` lo consideraría encendido (el mismo
 * `=== 'true'` que aplica el camino vivo).
 *
 * @param {string} accion 'ON' u 'OFF' — solo para la línea del registro.
 * @returns {{ ok: boolean, accion: string, valor: (string|null), encendida: boolean }}
 */
function _trazarArranqueEstadoReleido_(accion) {
  var valor = PropertiesService.getScriptProperties().getProperty('TRAZAR_ARRANQUE');
  var encendida = (valor === 'true');
  Logger.log('[TRAZA-INTERRUPTOR] ' + accion + ' → TRAZAR_ARRANQUE releída = ' +
             (valor === null ? '(sin valor)' : JSON.stringify(valor)) +
             ' · encendida = ' + encendida);
  return { ok: true, accion: accion, valor: valor, encendida: encendida };
}

// ═══════════════════════════════════════════════════════════════════════════════
// ①97 · EL ESPEJO PERMANENTE — EL ASISTENTE TIRA, Y LO HACE SU PROPIO DISPARADOR
// ═══════════════════════════════════════════════════════════════════════════════
//
// Diego, 2026-09-12, literal: *«Una copia permanentemente actualizada en el caché del
// backend del Wizard de los expedientes activos de la escuela (KiS). NI más ni menos.»* ·
// *«el sitio para instalarlo no es el KMS, es el Wizard (backend). Se instala una vez y
// listo, y es el Wizard el que le va haciendo peticiones al KMS.»* · *«Se debe guardar en
// el caché de GAS. No son tantos datos, son unas cuantas filas de varias tablas.»*
//
// **QUÉ HACE, en una frase:** cada `ESPEJO_CADA_MIN_` minutos, este proyecto le pide al KMS
// (`enr.copiasDeLasSolicitudesVivas`, UNA lectura) los datos de recuperación de todas las
// solicitudes vivas del colegio, y los archiva en SU `ScriptCache` bajo la MISMA clave que
// lee la recuperación — `wz_hydv2_<expediente>_<email_id>`, una por (expediente × tutor),
// porque la hidratación se recorta al tutor que mira (DL-E49 §2).
//
// ⛔ **NO HAY OTRO ALMACÉN.** Ni Drive, ni hojas de cálculo, ni tabla ninguna: la
// `ScriptCache` del proyecto y nada más (§"LA COPIA VIVE EN LA ScriptCache, Y PUNTO").
//
// ⛔ **NO ADELANTA NI UN DATO A NADIE.** Esto SOLO GUARDA. Quién puede leer esa copia lo
// siguen decidiendo las puertas de siempre —el código de un solo uso (②27), KAL-4, el
// candado `pii_gated`—, que no se tocan. Una copia caliente que nadie acredita no se sirve.
//
// ⛔ **EL DISPARADOR SE INSTALA UNA VEZ Y NO SE DUPLICA.** Y la diferencia con el defecto
// que esto viene a corregir es MEDIBLE, no una promesa: el KMS es
// `executeAs: USER_ACCESSING`, así que su autoinstalación corría bajo la identidad de CADA
// persona que entraba y los disparadores son POR IDENTIDAD ⇒ uno por persona. **Este
// proyecto es `executeAs: USER_DEPLOYING`**: TODA ejecución —`doPost` público incluido—
// corre bajo UNA sola identidad, la de quien publicó, así que
// `ScriptApp.getProjectTriggers()` siempre devuelve los mismos y el «si ya hay uno, no
// crees otro» funciona de verdad.
//
// **Coste**: `ScriptApp.getProjectTriggers()` NO se llama en cada petición. Se llama cuando
// la marca de caché no está — como mucho una vez cada `ESPEJO_GUARDA_S_`. El resto de
// peticiones pagan un `cache.get`.

var ESPEJO_DISPARADOR_FN_ = 'espejoRefrescarCopias';
// 15, no 30: la copia de la PUERTA vive `COPIA_PUERTA_TTL_S_` (30 min) y con el repaso a 30
// min el plazo era EXACTAMENTE igual al intervalo, MARGEN CERO ⇒ un disparador retrasado o
// saltado, o una visita en los últimos segundos de la ventana, caía en FRÍO y pagaba el viaje
// al KMS (lento). A 15 min la copia se re-calienta a mitad de su vida: quedan 15 min de margen
// aunque una vuelta se salte. ⛔ NO se sube `COPIA_PUERTA_TTL_S_`: hacerlo alargaría el lag de
// revocación por encima de los 30 min que Diego llamó razonables —esa sería una decisión
// suya—; refrescar cada 15 min conserva ese lag de 30 min intacto y solo cierra el hueco en
// frío. ScriptApp solo admite 1/5/10/15/30 minutos.
var ESPEJO_CADA_MIN_      = 15;
var ESPEJO_GUARDA_KEY_    = 'espejo_disparador_ok';
var ESPEJO_GUARDA_S_      = 21600;   // 6 h — el techo de ScriptCache
var ESPEJO_GRUPOS_POR_VUELTA_ = 25;  // páginas que pide al KMS por vuelta
var ESPEJO_CURSOR_KEY_        = 'espejo_cursor';   // por dónde iba la vuelta anterior
var ESPEJO_PRESUPUESTO_MS_    = 4 * 60 * 1000;  // margen bajo el techo de 6 min

/**
 * ①97 — asegura (idempotente) que existe EL disparador del espejo, y solo uno.
 *
 * ⛔ **NUNCA PROPAGA.** Se llama desde `doPost`, que sirve a familias reales: un fallo aquí
 * (cuota de disparadores, permiso) no puede tumbar la petición de nadie. Todo en `try`.
 *
 * ⛔ **DETRÁS DE UNA MARCA DE CACHÉ.** Sin ella, cada petición pública pagaría un
 * `ScriptApp.getProjectTriggers()`. Con ella, lo paga una de cada muchas.
 * @private
 */
function _asegurarDisparadorDelEspejo_() {
  try {
    var cache = CacheService.getScriptCache();
    if (cache.get(ESPEJO_GUARDA_KEY_)) return;          // ya comprobado en esta ventana
    var mios = ScriptApp.getProjectTriggers().filter(function(t) {
      return t.getHandlerFunction() === ESPEJO_DISPARADOR_FN_;
    });
    if (mios.length >= 1) {
      // Deja EXACTAMENTE uno — si alguna vez se colaran dos, se corrige aquí.
      for (var i = 1; i < mios.length; i++) { try { ScriptApp.deleteTrigger(mios[i]); } catch (_e) {} }
    } else {
      ScriptApp.newTrigger(ESPEJO_DISPARADOR_FN_).timeBased().everyMinutes(ESPEJO_CADA_MIN_).create();
      Logger.log('[espejo] disparador instalado cada ' + ESPEJO_CADA_MIN_ + ' min');
    }
    cache.put(ESPEJO_GUARDA_KEY_, '1', ESPEJO_GUARDA_S_);
  } catch (e) {
    try { Logger.log('[_asegurarDisparadorDelEspejo_] swallowed — ' + (e && e.message)); } catch (_eL) {}
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 2026-09-22 — EL ESPEJO CALIENTA TAMBIÉN LA PUERTA, LA IDENTIDAD Y EL CUESTIONARIO
// ═══════════════════════════════════════════════════════════════════════════════
//
// ⛔ EL PROBLEMA, MEDIDO Y CON LAS DOS SITUACIONES SEPARADAS (Diego, 2026-09-22: *«cuando
//    abro el enlace generado inmediatamente tras pedir el magic link, entra en un plazo de
//    tiempo razonable. Pero si pasa el tiempo … entonces es cuando tarda una barbaridad»*):
//
//      · CLIC INMEDIATO — `_dejarElClicSinLlamadas_` corre DENTRO del propio envío y deja
//        listas la PUERTA, la IDENTIDAD y el CUESTIONARIO ⇒ **0 llamadas al KMS**.
//      · A LOS 30 MINUTOS — esas tres vencen (`COPIA_PUERTA_TTL_S_`, `IDENTIDAD_MEMO_TTL_S_`,
//        `CATALOGO_PREGUNTAS_TTL_S_`) y **NADIE LAS REHACÍA**: el repaso del espejo archivaba
//        **solo la hidratación** (`wz_hydv2_`, 6 h). ⇒ el clic las pagaba TODAS a la vez, y
//        cada una es un viaje con **suelo medido de 9,3-13,2 s** que no es la consulta
//        (PostgreSQL contesta en 3-124 ms) ni la red.
//
// ⇒ **LA PALANCA ES NO HACER LA LLAMADA**, y el repaso YA CORRE cada 15 min y YA RECIBE todo
//    lo necesario: `enr_wizardHydrate` devuelve `group: s.group` y `enr_resolveWizardSession_`
//    devuelve **la fila ENTERA de `enrEnrollmentGroups`, sin proyección ninguna** ⇒ cada copia
//    que el espejo ya archiva lleva dentro `resume_token`, `abandoned_at`, `created_at`,
//    `submitted_at` y `program_id` — justo lo que necesitan el juez de los tres rechazos, la
//    clave de la copia de la puerta y el catálogo de preguntas.
//
// ⛔ **CERO EXPOSICIÓN NUEVA**: el `resume_token` YA ESTÁ dentro de esa copia. Lo que se
//    escribe aquí es una PROYECCIÓN de ocho campos —la MISMA que devuelve
//    `enr.expedienteDelToken`—, nunca la fila cruda con `magic_link_token`.
// ⛔ **CERO PLAZO DE SEGURIDAD TOCADO**: ni `COPIA_PUERTA_TTL_S_`, ni la gracia de 10 min, ni
//    la ventana de step-up. Lo que cambia es que la copia **se rehace cada 15 min**, no que
//    dure más.

/**
 * 2026-09-22 — deja preparadas LA PUERTA y LA IDENTIDAD para el clic de UN (expediente ×
 * tutor), a partir de la copia que el espejo acaba de archivar.
 *
 * ⛔ **LAS CUATRO BARANDILLAS, y ninguna es negociable:**
 *
 * 1. **CONSERVA un «sí», JAMÁS lo CREA.** La copia que llega del KMS **es** una sesión que el
 *    KMS acaba de resolver EN VIVO (`enr_wizardGate_` aplica los tres rechazos y **lanza** si
 *    fallan), así que archivarla conserva. **Pero se vuelven a aplicar aquí igualmente**, con
 *    el juez ÚNICO `_rechazosDelEnlace_` sobre la ficha que llega: si rechaza, **no se archiva
 *    NADA** — ni la puerta ni la identidad. ⛔ PROHIBIDO escribir un segundo juez y prohibido
 *    archivar sin pasar por él.
 * 2. **La MISMA clave y la MISMA forma que el camino vivo**: `_claveCopiaPuerta_(token)` y el
 *    sobre `{gid, fila, exp}` que escribe `requireResumeToken_`, con su `exp` ABSOLUTO. Una
 *    clave distinta no la lee nadie; una forma distinta la lee mal `_cabeceraDeLaCopia_`.
 * 3. **El techo NO se alarga**: `COPIA_PUERTA_TTL_S_` tal cual, y el `exp` se calcula igual
 *    que en el camino vivo (ahora + el techo), sobre una ficha que el KMS acaba de resolver.
 * 4. **Best-effort absoluto**: un fallo aquí no puede romper la vuelta del espejo ni tocar su
 *    cursor. Todo va en `try`, nunca propaga.
 *
 * ⛔ **LA IDENTIDAD NO SE INVENTA NI SE RESUELVE AQUÍ.** Quien la resuelve es
 * `_identidadDesdeElEspejo_`, el ayudante que YA EXISTE y que ya es el primer intento de
 * `_tutorQueRecupera_`: se le pregunta por la copia RECIÉN archivada (así su comprobación de
 * versión acierta por construcción) y solo se archiva lo que él contesta con certeza. Si
 * devuelve `null` —sin fila que case, sin `person_id`, versión vieja— **no se archiva
 * identidad** y el clic la resolverá por su camino de siempre.
 *
 * ⛔ **SOLO `idlinkd_` (la identidad DECLARADA), NUNCA `idlinkr_`** (②24.bis): lo que trae la
 * copia es el `email_id` del enlace, que es identidad declarada; el respaldo «tutor 1» es otra
 * cosa y no se siembra jamás — atribuirlo por adelantado sería justo lo que ②24.bis separó.
 *
 * ⚠️ **QUÉ VENTANA ABRE LA IDENTIDAD, DICHO SIN ADORNAR:** se archiva con
 * `IDENTIDAD_MEMO_TTL_S_`, **el MISMO plazo con el que la escribe el camino vivo**, y esa
 * memoria nunca ha mirado la versión del expediente (su cabecera lo declara: caduca sola y se
 * invalida al rotar el enlace). ⇒ esto es exactamente equivalente a que el tutor hubiera hecho
 * una llamada en el instante en que corrió el repaso. **NO alarga la tolerancia a 6 h**, que es
 * otra cosa y es decisión de Diego (propuesta 2 de la ficha).
 *
 * @param {GoogleAppsScript.Cache.Cache} cache
 * @param {{enrollment_group_id:string, n:string, payload:Object}} copia  la que acaba de
 *        archivar `_espejoGuardarCopia_` (y que por tanto ya está en la caché).
 * @returns {{puerta:boolean, identidad:boolean, motivo:?string}}
 * @private
 */
function _espejoCalentarLaPuerta_(cache, copia) {
  var res = { puerta: false, identidad: false, motivo: null };
  try {
    var g = copia && copia.payload && copia.payload.group;
    if (!g || typeof g !== 'object') { res.motivo = 'SIN_FICHA'; return res; }

    var token = g['resume_token'] ? String(g['resume_token']).trim() : '';
    if (!token) { res.motivo = 'SIN_ENLACE'; return res; }
    try { assertValidUuid_(token, 'resume_token'); }
    catch (eT) { res.motivo = 'ENLACE_CON_FORMA_MALA'; return res; }

    // KAL-4 en profundidad: el expediente de la ficha tiene que ser el MISMO bajo el que se
    // archivó la copia. Si no casan, no se archiva nada — nunca se elige por el sobre.
    var gid = String((copia && copia.enrollment_group_id) || '');
    if (!gid || gid !== String(g['enrollment_group_id'] || '')) {
      res.motivo = 'EXPEDIENTE_NO_CASA'; return res;
    }

    // La MISMA proyección de OCHO campos que devuelve `enr.expedienteDelToken` — ni uno más.
    // La fila cruda lleva `magic_link_token` y no tiene por qué cruzar a esta copia.
    var fila = {
      enrollment_group_id: gid,
      resume_token:        g['resume_token']        || null,
      primary_email:       g['primary_email']       || null,
      requester_person_id: g['requester_person_id'] || null,
      submitted_at:        g['submitted_at']        || null,
      abandoned_at:        g['abandoned_at']        || null,
      created_at:          g['created_at']          || null,
      program_id:          g['program_id']          || null,
    };

    // BARANDILLA 1 — EL JUEZ ÚNICO. Si rechaza, NO se archiva nada.
    var rechazo = _rechazosDelEnlace_(fila);
    if (rechazo) { res.motivo = 'RECHAZADO:' + (rechazo.code || '?'); return res; }

    // BARANDILLAS 2 y 3 — misma clave, misma forma, mismo techo que `requireResumeToken_`.
    cache.put(
      _claveCopiaPuerta_(token),
      JSON.stringify({ gid: gid, fila: fila, exp: Date.now() + (COPIA_PUERTA_TTL_S_ * 1000) }),
      COPIA_PUERTA_TTL_S_);
    res.puerta = true;

    // LA IDENTIDAD — por el ayudante que YA existe, sobre la copia recién archivada.
    var n = copia.n ? String(copia.n).trim() : '';
    if (!n) { res.motivo = 'SIN_N'; return res; }
    var ident = _identidadDesdeElEspejo_(gid, n, '');
    if (!ident || !ident.correo) { res.motivo = 'IDENTIDAD_NO_RESUELTA'; return res; }
    // ⛔ La clave la calcula EL MISMO sitio que la lee (`_claveIdLinkMemo_`). Y `recovered_email`
    // va VACÍO a propósito: el clic que llega por el enlace manda `{resume_token, n}` y todavía
    // no conoce su correo (lo recibe EN la hidratación), así que ésa es la clave que se lee.
    cache.put(_claveIdLinkMemo_('idlinkd_', token, n, '', gid), ident.correo,
      IDENTIDAD_MEMO_TTL_S_);
    res.identidad = true;
  } catch (e) {
    res.motivo = 'ERROR';
    try { Logger.log(redact_('[_espejoCalentarLaPuerta_] non-fatal — ' + ((e && e.message) || e))); } catch (_eL) {}
  }
  return res;
}

// Tope de combinaciones (programa × idioma) por vuelta: un colegio con muchos programas no
// puede comerse el presupuesto de la vuelta con el catálogo. Lo que sobre se prepara en la
// siguiente — el repaso vuelve cada `ESPEJO_CADA_MIN_` (15 min).
var ESPEJO_CUESTIONARIOS_POR_VUELTA_ = 8;

/**
 * 2026-09-22 — deja preparado EL CATÁLOGO DE PREGUNTAS de las combinaciones que la vuelta del
 * espejo ha visto.
 *
 * ⚠️ **UNA PREMISA DEL ENCARGO ERA FALSA Y SE CORRIGE AQUÍ: el catálogo YA NO es
 * tenant-estático.** Desde **D181 (2026-09-16)** depende del **PROGRAMA** de la solicitud
 * (Diego: *«No es lo mismo la renovación que la nueva inscripción. Las preguntas son
 * diferentes.»*), y la clave lo lleva dentro (`_claveCatalogoPreguntas_`, `v2`). ⇒ **no es
 * "una vez por idioma": es una vez por (PROGRAMA × idioma)**, deduplicada por vuelta. Preparar
 * el catálogo SIN programa sería peor que no preparar: dejaría escrita la copia de una clave
 * que el clic no va a leer.
 *
 * ⛔ **NI UN VIAJE SI YA ESTÁ CALIENTE — PERO CON TECHO** (2026-09-23). Si la copia existe **y
 * le queda techo** (`CATALOGO_PREGUNTAS_TECHO_S_`, 2 h), se RE-ESCRIBE tal cual para refrescar
 * su plazo (`_guardarCatalogoDePreguntas_`), sin llamar al KMS y **sin consumir el cupo
 * público** (②54, COMPARTIDO por todas las familias del colegio: un repaso de fondo no puede
 * gastárselo). **Cuando el techo se acaba se pregunta de verdad**, saltándose la copia
 * (`fetchQuestions_(…, {sinCopia:true})`) — sin eso, lo que se guardó una vez se quedaba PARA
 * SIEMPRE, que es justo lo que `@297` rompió sin querer. Y cuando NO hay copia, como siempre:
 * se pide por el camino vivo, que ya la guarda él.
 *
 * ⛔ **La copia NO se borra antes de pedir**: si el viaje falla, lo guardado sigue en pie.
 *
 * ⛔ **UN CATÁLOGO IMPOSIBLE NO SE GUARDA** — el criterio NO se reinventa: lo aplican
 * `_catalogoDePreguntasDeLaCopia_` (que devuelve `null`) y `_guardarCatalogoDePreguntas_` (que
 * se niega a escribirlo), copiados a su vez de `qb_core_catalogoImposible_` del KMS.
 *
 * ⛔ **Best-effort y con presupuesto**: nunca propaga, respeta el reloj de la vuelta y tiene un
 * tope de combinaciones para que un colegio con muchos programas no se coma la vuelta entera.
 *
 * @param {Object} pendientes  mapa `clave → {program_id, lang}` acumulado en la vuelta.
 * @param {function():boolean} seAcaboElTiempo
 * @returns {{preparados:number, refrescados:number, pedidos:number, omitidos:number}}
 * @private
 */
function _espejoCalentarElCuestionario_(pendientes, seAcaboElTiempo, opciones) {
  var res = { preparados: 0, refrescados: 0, pedidos: 0, por_techo: 0, omitidos: 0 };
  // ★ 2026-09-23 — `forzar`: el KMS acaba de decir que el colegio tocó una pregunta, así que
  // el refresco SIN VIAJE (que solo renueva el plazo de lo guardado) sería exactamente lo
  // contrario de lo que hace falta. Con `forzar` se pregunta de verdad, saltándose la copia.
  // ⛔ **No es un segundo rehacedor**: es ÉSTE, que es el que ya sabe no borrar antes de pedir.
  var forzar = !!(opciones && opciones.forzar);
  var claves = Object.keys(pendientes || {});
  for (var i = 0; i < claves.length; i++) {
    if (i >= ESPEJO_CUESTIONARIOS_POR_VUELTA_ || seAcaboElTiempo()) {
      res.omitidos += (claves.length - i); break;
    }
    var c = pendientes[claves[i]];
    try {
      var yaEsta = _catalogoDePreguntasDeLaCopia_('ENROLLMENT', c.lang, c.program_id);
      if (!forzar && yaEsta && _quedaTechoDelCatalogo_('ENROLLMENT', c.lang, c.program_id)) {
        // Está caliente Y le queda techo: se refresca SU PLAZO sin viaje y sin tocar el cupo
        // público. Sin esto, el catálogo (30 min) y el repaso (30 min) derivan y el clic lo
        // paga igual.
        if (_guardarCatalogoDePreguntas_('ENROLLMENT', c.lang, c.program_id, yaEsta)) {
          res.refrescados++; res.preparados++;
        }
        continue;
      }
      // Sin copia, o con la copia pero SIN TECHO: se pregunta de verdad. Con techo agotado se
      // pide saltándose la copia a propósito (`sinCopia`) — si no, `fetchQuestions_` devolvería
      // la copia vieja y el techo no serviría de nada. ⛔ La copia NO se borra antes: si el
      // viaje falla, lo guardado sigue en pie y la familia no se queda sin cuestionario.
      // Con `forzar` esto NO es «se acabó el techo»: es «el colegio lo cambió». Se cuentan
      // aparte para que el registro no mienta sobre por qué se viajó.
      if (yaEsta) { if (forzar) res.forzados = (res.forzados || 0) + 1; else res.por_techo++; }
      fetchQuestions_(
        { context_code: 'ENROLLMENT', language: c.lang, program_id: c.program_id },
        yaEsta ? { sinCopia: true } : null);
      res.pedidos++; res.preparados++;
    } catch (e) {
      try { Logger.log(redact_('[_espejoCalentarElCuestionario_] non-fatal — ' + ((e && e.message) || e))); } catch (_eL) {}
    }
  }
  return res;
}

// ═══════════════════════════════════════════════════════════════════════════════
// 2026-10-01 · LA VUELTA RE-CALIENTA DESDE SU PROPIA MEMORIA, SIN VIAJAR
// ═══════════════════════════════════════════════════════════════════════════════
//
// **LA ASIMETRÍA QUE ESTO CORRIGE, medida el 2026-10-01:** lo que el viaje al KMS trae es la
// HIDRATACIÓN, que dura **6 h** (`ESPEJO_HYD_TTL_S_`). Lo que de verdad caduca cada **30 min**
// es la PUERTA (`COPIA_PUERTA_TTL_S_`), la IDENTIDAD (`IDENTIDAD_MEMO_TTL_S_`) y el
// CUESTIONARIO (`CATALOGO_PREGUNTAS_TTL_S_`) — **y las tres se construyen ENTERAS con
// `payload.group`, que ya está guardado**. ⇒ 96 veces al día el repaso se traía de fuera algo
// que ya tenía, para reescribir tres cosas que salen gratis.
//
// **Qué cuesta ese viaje:** el salto asistente→KMS tiene suelo medido de **9,3-13,2 s** (el
// trabajo del KMS son ≈2,5 s), y el repaso corre cada 15 min bajo la cuenta del DESARROLLADOR
// (`executeAs: USER_DEPLOYING`) ⇒ 96 vueltas al día contra una cuota de 6 h.
//
// ⛔ **NINGÚN PLAZO DE SEGURIDAD SE TOCA**: ni `COPIA_PUERTA_TTL_S_`, ni
// `IDENTIDAD_MEMO_TTL_S_`, ni `ESPEJO_CADA_MIN_`, ni la gracia de 10 min, ni la ventana de
// step-up. El disparador sigue a 15 min: lo que cambia es QUÉ HACE cada vuelta.
//
// ⛔⛔ **Y LA BARANDILLA QUE CONSERVA EL PLAZO DE REVOCACIÓN DE 30 MIN: SE EXIGE QUE LA
// VERSIÓN CASE.** Cuando el colegio toca algo, su aviso bumpa la versión de clase, y entonces
// esa copia **deja de re-calentarse sola** y espera al viaje. Sin esa comprobación, un enlace
// que el colegio mató seguiría abriendo.

/**
 * 2026-10-01 — re-calienta LA PUERTA y LA IDENTIDAD de todas las parejas que este proceso ya
 * tiene en memoria, **sin una sola llamada de red**.
 *
 * CÓMO: lee el índice GLOBAL de solicitudes (`_solicitudesDeLasCopias_`), de cada una sus
 * parejas con el lector que YA existe (`_parejasDeLasCopias_`), y de cada pareja la copia
 * guardada **exactamente igual que `_identidadDesdeElEspejo_`** (`_wzCacheGetChunked_` sobre
 * `_wzCacheKey_('hyd', gid + '_' + n)`).
 *
 * ⛔ **NO SE COPIA NI UNA LÍNEA DE LÓGICA NI SE ESCRIBE UN SEGUNDO JUEZ.** Quien decide qué
 * se archiva sigue siendo `_espejoCalentarLaPuerta_` TAL CUAL —con `_rechazosDelEnlace_`
 * dentro y sus cuatro barandillas—; aquí solo se le arma el `{enrollment_group_id, n, payload}`
 * con la forma EXACTA con la que hoy le llega del KMS.
 *
 * ⛔ **LA VERSIÓN TIENE QUE CASAR** (`env.v === _versionDeClase_(gid, 'hyd')`): una copia
 * tildada vieja NO se re-calienta. Es lo que conserva el plazo de revocación de 30 min, y es
 * la MISMA comprobación que hace `_identidadDesdeElEspejo_` antes de contestar.
 *
 * ⛔ **BEST-EFFORT POR PAREJA**: un fallo salta a la siguiente, nunca propaga y **no toca el
 * cursor** de la vuelta.
 *
 * @param {GoogleAppsScript.Cache.Cache} cache
 * @param {function():boolean} [seAcaboElTiempo]  el reloj de la vuelta. Sin él se usa el de
 *        siempre (`ESPEJO_PRESUPUESTO_MS_`) contado desde esta llamada.
 * @returns {{solicitudes:number, parejas:number, recalentadas:number, puertas:number,
 *            identidades:number, viejas:number, omitidas:number, motivos:Object}}
 * @private
 */
function _espejoRecalentarDesdeLaMemoria_(cache, seAcaboElTiempo) {
  var out = { solicitudes: 0, parejas: 0, recalentadas: 0, puertas: 0, identidades: 0,
              viejas: 0, omitidas: 0, motivos: {} };
  var t0 = Date.now();
  var fuera = (typeof seAcaboElTiempo === 'function')
    ? seAcaboElTiempo
    : function () { return Date.now() - t0 > ESPEJO_PRESUPUESTO_MS_; };
  try {
    if (!cache) return out;
    var gids = _solicitudesDeLasCopias_();
    out.solicitudes = gids.length;
    for (var i = 0; i < gids.length; i++) {
      if (fuera()) { out.omitidas += (gids.length - i); break; }
      var gid = gids[i];
      var parejas = [];
      try { parejas = _parejasDeLasCopias_(gid); } catch (_eI) { parejas = []; }
      out.parejas += parejas.length;
      var vigente = _versionDeClase_(gid, 'hyd');
      for (var j = 0; j < parejas.length; j++) {
        if (fuera()) { out.omitidas++; continue; }
        try {
          var n = parejas[j];
          var crudo = _wzCacheGetChunked_(cache, _wzCacheKey_('hyd', gid + '_' + n));
          if (!crudo) { out.motivos.SIN_COPIA = (out.motivos.SIN_COPIA || 0) + 1; continue; }
          var env = null;
          try { env = JSON.parse(crudo); } catch (eP) {
            out.motivos.COPIA_ILEGIBLE = (out.motivos.COPIA_ILEGIBLE || 0) + 1; continue;
          }
          // ⛔⛔ LA BARANDILLA: versión vieja ⇒ NO se re-calienta. La misma comprobación de
          // `_identidadDesdeElEspejo_`, y lo que conserva el plazo de revocación de 30 min.
          if (!env || env.v !== vigente) { out.viejas++; continue; }
          if (!env.data || typeof env.data !== 'object') {
            out.motivos.SIN_PAYLOAD = (out.motivos.SIN_PAYLOAD || 0) + 1; continue;
          }
          // EL JUEZ Y LAS CUATRO BARANDILLAS VIVEN AHÍ DENTRO, donde están.
          var cal = _espejoCalentarLaPuerta_(cache, {
            enrollment_group_id: gid, n: n, payload: env.data,
          });
          if (cal.puerta) { out.puertas++; out.recalentadas++; }
          if (cal.identidad) out.identidades++;
          if (!cal.puerta && cal.motivo) {
            out.motivos[cal.motivo] = (out.motivos[cal.motivo] || 0) + 1;
          }
        } catch (ePar) { out.motivos.ERROR = (out.motivos.ERROR || 0) + 1; }
      }
    }
  } catch (e) {
    try { Logger.log(redact_('[_espejoRecalentarDesdeLaMemoria_] non-fatal — ' + ((e && e.message) || e))); } catch (_eL) {}
  }
  return out;
}

/**
 * 2026-10-01 — las combinaciones (programa × idioma) de las copias que este proceso tiene en
 * memoria, deduplicadas, **sin viajar a ningún sitio**.
 *
 * ⛔ **ES EL MISMO CÁLCULO QUE HACE EL BUCLE DEL VIAJE, sobre la misma forma de copia** —
 * `group.program_id` y `group.preferred_language || 'es'`, el idioma derivado EXACTAMENTE como
 * en `sendMagicLink_`—: si aquí se derivara de otra forma se prepararía una clave que el clic
 * no lee. Lo único que cambia es de dónde sale la copia: de la caché en vez del KMS.
 *
 * **POR QUÉ HACE FALTA, medido el 2026-10-01:** la copia del catálogo vive
 * `CATALOGO_PREGUNTAS_TTL_S_` = **30 min**, y es su REFRESCO SIN VIAJE
 * (`_espejoCalentarElCuestionario_`, que la re-escribe mientras le quede techo de 2 h) el que
 * la mantiene viva. Si la vuelta solo compusiera esa lista cuando viaja —una vez por hora—, la
 * copia moriría a los 30 min y el clic de la familia pagaría ese viaje. ⛔ Por eso esto NO toca
 * `_espejoCalentarElCuestionario_`: le pasa la MISMA lista que ya recibe.
 *
 * @param {GoogleAppsScript.Cache.Cache} cache
 * @returns {Object} mapa `clave → {program_id, lang}`, el mismo que arma el bucle del viaje.
 * @private
 */
function _espejoCuestionariosDeLaMemoria_(cache) {
  var pendientes = {};
  try {
    if (!cache) return pendientes;
    var gids = _solicitudesDeLasCopias_();
    for (var i = 0; i < gids.length; i++) {
      try {
        var gid = gids[i];
        var parejas = _parejasDeLasCopias_(gid);
        for (var j = 0; j < parejas.length; j++) {
          var crudo = _wzCacheGetChunked_(cache, _wzCacheKey_('hyd', gid + '_' + parejas[j]));
          if (!crudo) continue;
          var env = null;
          try { env = JSON.parse(crudo); } catch (eP) { continue; }
          var g = env && env.data && env.data.group;
          var prog = (g && g['program_id']) ? String(g['program_id']) : '';
          if (!prog) continue;   // sin programa no se prepara nada: sería una clave que nadie lee
          var lang = (g && g['preferred_language']) ? String(g['preferred_language']) : 'es';
          pendientes[prog + '|' + lang] = { program_id: prog, lang: lang };
          break;   // el catálogo es por (PROGRAMA × idioma), no por tutor: una copia basta
        }
      } catch (_eG) { /* best-effort por solicitud */ }
    }
  } catch (e) { /* best-effort: sin lista, el cuestionario se queda como hoy */ }
  return pendientes;
}

// ═══════════════════════════════════════════════════════════════════════════════
// 2026-10-01 · AL COLEGIO SE LE PREGUNTA UNA VEZ POR HORA, NO CUATRO
// ═══════════════════════════════════════════════════════════════════════════════
//
// **El viaje ya NO hace falta para re-calentar** —eso lo hace `_espejoRecalentarDesdeLaMemoria_`
// con lo que ya está guardado—. Sigue haciendo falta para TRES cosas, y ninguna es cada 15 min:
//
//   1. **refrescar la hidratación**, que dura 6 h (`ESPEJO_HYD_TTL_S_`) ⇒ cuatro visitas por
//      hora son 24 por vida de la copia; con una por hora siguen siendo 6, margen de sobra;
//   2. **descubrir una solicitud que el asistente todavía no tiene** (una familia a la que el
//      colegio acaba de invitar, o un expediente nuevo) — el índice no la puede nombrar porque
//      nunca se archivó su copia;
//   3. **de red, por si un aviso del colegio se perdió**: el aviso firmado es best-effort, así
//      que una visita periódica es lo que garantiza que la copia converge igualmente.
//
// 15 min × 4 = 1 h. ⛔ El disparador NO se toca (`ESPEJO_CADA_MIN_` sigue en 15): lo que cambia
// es que tres de cada cuatro vueltas se resuelven en memoria.
var ESPEJO_PREGUNTA_CADA_VUELTAS_ = 4;
var ESPEJO_VUELTAS_KEY_ = 'espejo_vueltas_sin_preguntar';   // al lado del cursor

/**
 * ①97 — **EL DISPARADOR**. Pide al KMS las copias de recuperación de todas las solicitudes
 * vivas del colegio y las archiva en la `ScriptCache` de este proyecto.
 *
 * No es una acción del despachador: **no está en el `switch(action)` de `doPost`** y no se
 * puede invocar desde internet. La lanza el disparador por tiempo, o `manual_*` a mano.
 *
 * **Paginado**: el KMS pagina por grupo y devuelve `siguiente_desde`; aquí se recorre hasta
 * que sea `null`, con presupuesto de tiempo propio para no topar con los 6 minutos de Apps
 * Script. Si se corta, la vuelta siguiente empieza por donde iba (`ESPEJO_CURSOR_KEY_`).
 *
 * ⛔ **BEST-EFFORT DE PUNTA A PUNTA.** Un fallo del KMS, del transporte o de una copia suelta
 * se registra y se sigue: lo peor que pasa es que esa copia se quede como estaba y la
 * familia pague su viaje al entrar — que es el camino de siempre.
 *
 * ⛔ **NI UN DATO PERSONAL EN EL LOG** (KAL-11): solo conteos y el expediente truncado.
 *
 * ★ 2026-09-22 — **Y NO SOLO LA HIDRATACIÓN.** Con cada copia archivada se dejan también
 * preparadas **la PUERTA y la IDENTIDAD** de ese (expediente × tutor)
 * (`_espejoCalentarLaPuerta_`), y al cerrar la vuelta **el CUESTIONARIO** de cada (programa ×
 * idioma) que se haya visto (`_espejoCalentarElCuestionario_`). Son las tres cosas que venían
 * caducando a los 30 min sin que nadie las rehiciera, y cada una era un viaje al KMS con suelo
 * medido de 9,3-13,2 s en el clic de la familia. Ver el bloque de arriba.
 *
 * ★ 2026-10-01 — **Y HAY DOS CLASES DE VUELTA, porque el viaje ya no hace falta para
 * re-calentar.** Lo que el viaje trae es la HIDRATACIÓN (6 h); lo que caduca cada 30 min son la
 * puerta, la identidad y el cuestionario, **y las tres se construyen con `payload.group`, que
 * ya está guardado**:
 *
 *   · **LA VUELTA QUE NO VIAJA** (tres de cada cuatro) — `_espejoRecalentarDesdeLaMemoria_`
 *     recorre el índice global de solicitudes y re-calienta puerta e identidad **con cero
 *     llamadas de red**, exigiendo que la versión de cada copia CASE (ésa es la barandilla que
 *     conserva el plazo de revocación de 30 min). El cuestionario sigue por su propia función,
 *     con la lista compuesta de la memoria.
 *   · **LA VUELTA QUE VIAJA** (una por hora, `ESPEJO_PREGUNTA_CADA_VUELTAS_`) — el bucle de
 *     siempre, sin tocar ni una línea: refresca la hidratación, descubre las solicitudes que el
 *     índice no puede nombrar y hace de red por si un aviso del colegio se perdió.
 *
 * ⛔ **SIN ÍNDICE —vacío o ilegible— O CON PÁGINAS SIN VER, SE VIAJA**: el comportamiento es
 * byte a byte el de hoy. ⛔ Y **ningún plazo de seguridad cambia**: el disparador sigue a
 * `ESPEJO_CADA_MIN_` (15 min).
 *
 * @returns {{vueltas:number, copias:number, archivadas:number, grupos_totales:number,
 *            puertas:number, identidades:number, cuestionarios:number, viajo:boolean,
 *            indice_solicitudes:number, recalentadas_sin_viaje:number,
 *            desde:number, siguiente_desde:?number, corte_por_tiempo:boolean, error:?string}}
 */
function espejoRefrescarCopias() {
  var out = { vueltas: 0, copias: 0, archivadas: 0, grupos_totales: 0,
              puertas: 0, identidades: 0, cuestionarios: 0,
              viajo: false, indice_solicitudes: 0, recalentadas_sin_viaje: 0,
              desde: 0, siguiente_desde: null, corte_por_tiempo: false, error: null };
  var t0 = Date.now();
  var cache = CacheService.getScriptCache();

  // Retoma por donde se cortó la vuelta anterior; si no hay marca, empieza por el principio.
  var desde = 0;
  try { desde = Math.max(0, Number(cache.get(ESPEJO_CURSOR_KEY_)) || 0); } catch (_eC) { desde = 0; }
  out.desde = desde;
  // ★ 2026-09-22 — (programa × idioma) vistos en esta vuelta, deduplicados (D181).
  var cuestionariosPendientes = {};

  // ★ 2026-10-01 — ¿SE LE PREGUNTA AL COLEGIO EN ESTA VUELTA?
  // El índice global dice qué solicitudes tiene este proceso calientes; con él, la puerta y la
  // identidad se re-calientan desde la memoria y el viaje no hace falta para eso.
  // ⛔ **SIN ÍNDICE, EL COMPORTAMIENTO ES BYTE A BYTE EL DE HOY**: se viaja.
  var indice = [];
  try { indice = _solicitudesDeLasCopias_(); } catch (_eIx) { indice = []; }
  out.indice_solicitudes = indice.length;
  var vueltasSinPreguntar = 0;
  try { vueltasSinPreguntar = Math.max(0, Number(cache.get(ESPEJO_VUELTAS_KEY_)) || 0); } catch (_eV) { vueltasSinPreguntar = 0; }
  // `desde > 0` ES el `corte_por_tiempo` de la vuelta anterior, ya persistido: una vuelta
  // completa deja el cursor en 0 y solo un corte por tiempo lo deja en una página. Si quedaron
  // páginas sin ver, se viaja para no dejarlas colgando.
  out.viajo = (vueltasSinPreguntar >= (ESPEJO_PREGUNTA_CADA_VUELTAS_ - 1)) ||
              indice.length === 0 || desde > 0;

  // ⛔ LA VUELTA QUE NO VIAJA: re-calienta con lo que ya tiene y no toca la red.
  if (!out.viajo) {
    try {
      var rc = _espejoRecalentarDesdeLaMemoria_(cache, function () {
        return Date.now() - t0 > ESPEJO_PRESUPUESTO_MS_;
      });
      out.recalentadas_sin_viaje = rc.recalentadas;
      out.puertas = rc.puertas;
      out.identidades = rc.identidades;
      out.recalentar = rc;
      // El CUESTIONARIO sigue gobernado por `_espejoCalentarElCuestionario_`, que no se toca:
      // se le pasa la MISMA lista, compuesta de la memoria en vez de del viaje. Sin esto su
      // copia (30 min) moriría entre vuelta y vuelta de las que SÍ viajan (1 h).
      cuestionariosPendientes = _espejoCuestionariosDeLaMemoria_(cache);
    } catch (eRC) {
      out.error = String((eRC && eRC.message) || eRC).slice(0, 200);
      Logger.log('[espejoRefrescarCopias] recalentar non-fatal — ' + redact_(out.error));
    }
  }

  try {
    while (out.viajo) {
      if (Date.now() - t0 > ESPEJO_PRESUPUESTO_MS_) { out.corte_por_tiempo = true; break; }
      // ★ 2026-10-01 — UN SOLO INTENTO, y es el ÚNICO sitio que lo pide. Acreditado en
      // producción: tres intentos ilegibles seguidos se comieron 147 s de la cuota del
      // DESARROLLADOR para no refrescar nada. Aquí no hay nadie esperando y la copia se queda
      // como estaba hasta la vuelta siguiente — lo que este mecanismo ya declara tolerar.
      // ⛔ El defecto de `kmsProxy_` sigue siendo 3: el camino vivo de las familias no se toca.
      var r = kmsProxy_('enr.copiasDeLasSolicitudesVivas', {
        desde: desde, cuantas: ESPEJO_GRUPOS_POR_VUELTA_,
      }, { intentos: 1 }) || {};
      out.vueltas++;
      out.grupos_totales = r.grupos_totales || 0;
      var copias = r.copias || [];
      out.copias += copias.length;
      for (var i = 0; i < copias.length; i++) {
        var c = copias[i];
        if (!c || !c.enrollment_group_id || !c.n || !c.payload) continue;
        if (_espejoGuardarCopia_(cache, String(c.enrollment_group_id), String(c.n), c.payload)) {
          out.archivadas++;
          // ★ 2026-09-22 — LA PUERTA Y LA IDENTIDAD, sobre la copia que ACABA de archivarse
          // (por eso va aquí dentro y no antes: `_identidadDesdeElEspejo_` la lee de vuelta).
          // Best-effort absoluto: no puede romper la vuelta ni tocar el cursor.
          var cal = _espejoCalentarLaPuerta_(cache, c);
          if (cal.puerta) out.puertas++;
          if (cal.identidad) out.identidades++;
          // El cuestionario se deja para el final de la vuelta: es por (PROGRAMA × idioma),
          // no por familia (D181), así que se deduplica en vez de pedirse una vez por copia.
          try {
            var gP = c.payload && c.payload.group;
            var progP = (gP && gP['program_id']) ? String(gP['program_id']) : '';
            if (progP) {
              // El idioma se deriva EXACTAMENTE como en el camino vivo del envío
              // (`sendMagicLink_`: `grp.preferred_language || 'es'`) — si aquí se derivara de
              // otra forma, se prepararía una clave que el clic no lee.
              var langP = (gP && gP['preferred_language']) ? String(gP['preferred_language']) : 'es';
              cuestionariosPendientes[progP + '|' + langP] = { program_id: progP, lang: langP };
            }
          } catch (_eQ) { /* best-effort */ }
        }
      }
      var sig = (r.siguiente_desde === 0 || r.siguiente_desde) ? Number(r.siguiente_desde) : null;
      if (sig === null || sig <= desde) { desde = 0; break; }   // vuelta completa
      desde = sig;
    }
  } catch (e) {
    out.error = String((e && e.message) || e).slice(0, 200);
    Logger.log('[espejoRefrescarCopias] non-fatal — ' + redact_(out.error));
  }

  out.siguiente_desde = desde || null;
  try { cache.put(ESPEJO_CURSOR_KEY_, String(desde || 0), ESPEJO_GUARDA_S_); } catch (_eP) {}
  // ★ 2026-10-01 — el contador de vueltas sin preguntar, al lado del cursor. Se pone a cero en
  // la vuelta que viaja y sube en las que no. Best-effort: si no se puede escribir, la vuelta
  // siguiente lo lee como 0 y lo peor que pasa es que se tarde una vuelta más en preguntar.
  try {
    cache.put(ESPEJO_VUELTAS_KEY_, String(out.viajo ? 0 : (vueltasSinPreguntar + 1)),
      ESPEJO_GUARDA_S_);
  } catch (_eVP) {}

  // ★ 2026-09-22 — EL CUESTIONARIO, UNA VEZ POR (PROGRAMA × IDIOMA) Y NO POR FAMILIA.
  // Va FUERA del bucle a propósito — es por programa, no por familia (D181) — y **después de
  // dejar el cursor escrito**: es best-effort y no puede cambiar por dónde sigue la vuelta
  // siguiente ni impedir que el cursor se guarde.
  try {
    var rQ = _espejoCalentarElCuestionario_(cuestionariosPendientes, function() {
      return Date.now() - t0 > ESPEJO_PRESUPUESTO_MS_;
    });
    out.cuestionarios = rQ.preparados;
  } catch (_eQ2) { /* best-effort: nunca toca la vuelta */ }
  Logger.log('[espejoRefrescarCopias] ' + JSON.stringify(out));
  return out;
}

// ★★ CLI 470 (2026-11-16) — AQUÍ VIVÍA LA SONDA DEL UMBRAL DE BYTES, y se fue a
// `backend/_manual.gs`, que NO VIAJA al proyecto (`backend/.claspignore`).
// Era lo ÚLTIMO que usaba `DriveApp` en este fichero: `searchFiles`, `createFile` y
// `getFileById` (más dos llamadas REST a `drive/v3`), todo para medir cuánto tarda subir y
// leer un fichero real. Nada de eso lo invoca ninguna familia, y mientras estuviera en el
// proyecto el manifiesto habría seguido necesitando el permiso `drive`, que es RESTRINGIDO.
// Medido antes de moverla: sus seis piezas (`SONDA_UMBRAL_PREFIJO_`,
// `sondaUmbralConstruirBlob_`, `sondaUmbralBorrarFisico_`, `sondaUmbralVerificarBorrado_`,
// `sondaUmbralBarrerEntrada_`, `sondaUmbralMedirTalla_`) las nombra UN solo sitio —
// `manual_medirUmbralDeBytesConFicheroReal`, que ya vivía en `_manual.gs` — y CERO
// disparadores y CERO guiones las invocan por su nombre.
// ⇒ para medir otra vez, el ciclo de TRES órdenes de la cabecera de `.claspignore`.
