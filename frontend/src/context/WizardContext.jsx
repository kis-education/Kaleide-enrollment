import { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import * as log from '../logger';
import { preparePersonsForUI } from '../pages/steps/personShape';
import { formaDeDocumentosDelPaso_ } from '../pages/steps/documentShape';  // 0º.tricies.quindecies: el baseline de documentos con la MISMA forma que produce el paso 6
import i18n from '../i18n';                                   // DL-C-B (g): locale UI para sembrar el catálogo de preguntas del hydrate
import { crearGuardadosFallidos } from '../lib/guardadosFallidos';
import { alVolverLaConexion } from '../lib/sinConexion';
import { purgeQuestionsCache, primeLookups, primeQuestions, getDocumentBytes, purgeDocumentBytesCache, alConfirmarEscritura, estadoDelGuardado, refrescarVentana } from '../api';  // 18.bis.84: preguntar cómo acabaron los guardados que el KMS dejó apuntados; WIZARD-PERF-CACHE-SKELETON: purgar cache de preguntas al limpiar sesión; DL-B: sembrar lookups del hydrate consolidado; DL-C-B: sembrar questions del hydrate; STEP10-VIEWER: bytes del paquete contractual → cache de object URLs del contexto
import { delServidor } from '../lib/consentimientosGuardados';
import { laSaludNoCargo } from '../lib/cargaDegradada';       // `2026-09-16-la-salud-no-se-recupera`: el aviso de salud solo salta si cayó una tabla de SALUD/NEAE (o el lote entero)
import { seReintentaTrasFallo, codigoDelDescarte } from '../lib/rechazos';       // 18.bis.85: el ÚNICO sitio que decide si un rechazo se vuelve a intentar (lo consulta también el aviso) · 18.bis.84: y el que traduce lo que el trabajo apuntado descartó
import { hermanosConSituacion } from '../lib/hermanos';                           // ★ CLI 403: los hijos admitidos con su estado por hijo
import { primerSubpasoPendiente } from '../lib/pantallaDeFirma';                  // ★ CLI 403: aterrizar en la primera pantalla con algún hijo pendiente
import { MARCA_DE_GRUPO, REGISTRADA, claveDeLectura, ponerMarca, paraGuardar, hayConfirmada, retirarLasQueSePerdieron } from '../lib/lecturaConfirmada'; // qué lectura del paso 10 consta y cuál solo se ha intentado
import { fundirSesionDeFirma } from '../lib/sesionDeFirma';                       // drenaje :08 v1017: el memo del paso 11 recuerda de qué hijo es

// P89 — Normalize AppSheet Y/N boolean strings to native booleans.
// Step2's preparePersonForUI and Step3's buildInitialRelations apply parseBool()
// to convert these, so the savedBaseline must be pre-normalized to the same shape
// or the dirty comparator sees false !== "Y" and fires spurious saves.
function normYN(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const l = v.toLowerCase();
    return l === 'true' || l === 'y' || v === '1';
  }
  return Boolean(v);
}

// WIZ-FINAL-GATE (2026-06-11) — normaliza el bloque `admission` que el backend
// devuelve (hydrate pesado, re-hydrate post-OTP, y pulse ligero) a la forma que
// consumen el gate del botón (canAdvanceToSigning) y los banners de WizardPage.
//
// CAUSA RAÍZ del bloqueo (verificado contra kis-app-perf/kms-server/enr/
// wizard-datalayer.gs:351-357): el `admission` de enr_wizardHydrate devuelve
// SOLO { state_code, state_label, signing_available, signing_context, editable } —
// NUNCA incluye `signing_status` NI `signing_ready`. La normalización previa
// (WIZARD-GATES BUG 2) derivaba signing_ready = (signing_status !== 'NOT_INITIATED'),
// pero con signing_status ausente eso colapsa a undefined → falsy → banner amarillo
// "se está preparando" SIEMPRE visible + canAdvanceToSigning false → botón
// deshabilitado, AUNQUE signing_context venga POBLADO (la firma SÍ está lista).
//
// Ground truth canónico (Code.js:1931+1947+1987): el backend solo resuelve
// signing_context cuando existe un signer per-guardian con signing_token (sesión
// de firma viva). Por tanto `signing_context` POBLADO ⟺ la firma está lista para
// ese guardian. Esa es la fuente de verdad — más fiable que un signing_status que
// el hydrate ni siquiera emite. Regla de derivación, en orden de prioridad:
//   1. signing_ready explícito del backend (si lo manda) MANDA.
//   2. si no, y hay signing_context con signing_token → READY (true).
//   3. si no, derivar de signing_status (!== NOT_INITIATED) cuando exista.
//   4. en último caso, signing_available && estado AD (la firma existe a nivel grupo).
// Análogamente sintetiza signing_status='READY' cuando no llega pero la firma está
// lista, para que canAdvanceToSigning (status !== 'COMPLETED') siga coherente.
function normalizeAdmission_(admRaw) {
  if (!admRaw) return null;
  const hasCtxToken = !!(admRaw.signing_context && admRaw.signing_context.signing_token);
  const statusKnown = admRaw.signing_status != null;
  // ready requiere una SEÑAL REAL: flag explícito, contexto con token, o status
  // conocido. Si el backend omite las tres (signing_available solo NO basta — puede
  // ser AD sin sesión de firma todavía), NO marcamos ready a la ligera → el banner
  // rojo/amarillo guía y el botón queda bloqueado hasta que haya señal de verdad.
  const ready =
    admRaw.signing_ready != null            ? !!admRaw.signing_ready
    : hasCtxToken                           ? true
    : statusKnown                           ? (admRaw.signing_status !== 'NOT_INITIATED')
    : false;
  // signing_status sintético solo si el backend no lo emite: si la firma está lista
  // y no completada → 'READY'; si no, 'NOT_INITIATED'. NUNCA pisa un status real
  // (incluido 'COMPLETED', que el banner/landing usan para el estado terminal).
  const status = statusKnown
    ? admRaw.signing_status
    : (ready ? 'READY' : 'NOT_INITIATED');
  return { ...admRaw, signing_ready: ready, signing_status: status };
}

const WizardContext = createContext(null);

// DL-E39 (PII-primero) — step-up re-auth + inactivity window.
// La PII sensible de menores (salud Art.9 RGPD, DNI, DOB, dirección) se muestra
// ENMASCARADA por defecto y se revela en claro solo tras un step-up (código
// fresco al buzón). El step-up "fresco" caduca a los 10 min de INACTIVIDAD.
export const STEPUP_WINDOW_MS = 10 * 60 * 1000; // 10 minutos

// 2026-08-20 — FRENO del «sigo aquí»: como mucho una llamada por minuto, por muchas
// pulsaciones que haya. Sin esto habría una petición por clic y por tecla. Un minuto es
// holgadísimo frente a los diez de la ventana.
export const REFRESCO_MINIMO_MS = 60 * 1000;

// Y el «sigo aquí» NI SIQUIERA SE PLANTEA mientras sobra ventana: solo a partir de la
// MITAD gastada. Con la ventana entera por delante no hay nada que reiniciar, así que
// llamar sería gasto puro — y, medido el 2026-08-20 en la batería, ruido de verdad: la
// petición se quedaba en vuelo al cambiar de pantalla, el navegador la abortaba y la
// familia veía un «network/fetch error» que no era suyo (tumbó `fecha-a-mitad-de-curso`).
// Con este umbral, quien está activo refresca UNA vez cada ~5 minutos en lugar de cada
// minuto, y la garantía es la misma: mientras haya actividad, el tiempo restante nunca
// llega a bajar de la mitad.
export const REFRESCO_UMBRAL_S = Math.round(STEPUP_WINDOW_MS / 2 / 1000);

// Cuánto antes de que caduque la ventana se le avisa a la familia. Diego, 2026-08-20:
// «No me parece mal un aviso dos minutos antes que el usuario tenga que aceptar, pero
// solo si no ha estado haciendo clic». Lo segundo sale SOLO: si ha estado clicando, el
// contador ya se reinició y nunca se baja de este umbral.
export const AVISO_ANTES_S = 120;

// 2026-09-15/21 (`sigo-aqui-llega-tarde`) — EL BOTÓN NECESITA SU PROPIO PLAZO, más corto
// que la ventana de aviso a la que sirve. `gasCall` no corta hasta los 240.000 ms, y un
// viaje real medido llegó a tardar 60.919 ms muriendo en transporte: sin plazo propio el
// botón se queda en «Comprobando…» mientras el reloj de `AVISO_ANTES_S` (120 s) sigue
// bajando hacia cero, perdiendo la carrera contra la ventana que intenta salvar. 30 s deja
// margen sobre el viaje típico (~15 s de salto GAS→KMS) sin fingir que fue seguro y sin
// consumir la mitad del aviso.
export const REFRESCO_SIGO_AQUI_TOPE_MS = 30 * 1000;

// Wizard canónico — 11 steps per roadmap (docs/kms/plan/wizard-admissions-roadmap.md
// líneas 17-27 + DL-E24 §3 + DL-E27 + DL-E28). NO inventar pasos extra.
// #11 (catálogo único de nombres de pasos): la lista STEPS que vivía aquí duplicaba
// el catálogo declarativo de pages/steps/catalog.js y ambas fuentes divergían
// ("Resumen" vs "Revisar y enviar"). ELIMINADA — el catálogo (STEP_CATALOG +
// stepLabelKey) es la ÚNICA fuente de ids y nombres de pasos; WizardProgress y los
// componentes de paso leen de él.

const initialStepData = {
  email:     { primary_email: '', verified: false },
  persons:   [],
  relations: [],
  health:    [],
  neae:      [],
  questions: [],
  documents: [],
};

const SESSION_KEY = 'kis_wizard_session';

function loadSession() {
  try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null') || {}; } catch { return {}; }
}
function saveSession(patch) {
  try {
    const current = loadSession();
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ ...current, ...patch }));
  } catch { /* ignore */ }
}

// ★ CLI 467 — la marca de «he leído la carta y el contrato» de ESTA sesión, por expediente.
// `'*'` (`MARCA_DE_GRUPO`) = la marca DE GRUPO: la que escribía el booleano de antes, y la que se
// sigue escribiendo cuando la sesión de firma no dice de qué hijo es (`signing_context.entity_id`).

/**
 * ⛔ QUÉ SE HACE CON EL VALOR VIEJO, DECLARADO (encargo CLI 467): hasta este cambio en
 * `sessionStorage` vivía `reviewConfirmedLocal: true`, un BOOLEANO sin hijo dentro. Un tutor a
 * media sesión cuando se publique esto NO puede perder su marca ni ganarla para otro hijo, así
 * que el booleano viejo se lee como la marca DE GRUPO (`'*'`), que es justo lo que significaba:
 *   · camino SIN estado por hijo (un solo hijo admitido, o servidor sin publicar) → la marca
 *     sigue cerrando los pasos 8-10 exactamente igual que ayer;
 *   · camino POR HIJO → `hijoResueltoEnPantalla` NO mira este conjunto (mira `resueltosLocales`
 *     de `WizardPage` y los `pasos` del servidor), así que la marca vieja no puede cerrarle el
 *     paso a NINGÚN hermano. No se intenta adivinar de qué hijo era: adivinarlo es el defecto.
 * La verdad DURABLE de qué hijo tiene la lectura confirmada la sigue mandando el servidor en
 * `por_alumno[].pasos.review_completed`; esto es solo el eco inmediato de esta sesión.
 */
function marcasDeLecturaIniciales_(session) {
  const guardado = session && session.reviewConfirmadosLocales;
  if (guardado && typeof guardado === 'object') return { ...guardado };
  return (session && session.reviewConfirmedLocal) ? { [MARCA_DE_GRUPO]: true } : {};
}

export function WizardProvider({ children }) {
  const session = loadSession();
  // Post-DL-E15: identity is `enrollmentGroupId` (cabecera enrEnrollmentGroups).
  // Backward-compat: fall back to legacy `session.applicationId` so in-flight
  // sessions from before this refactor keep working until they expire.
  const [enrollmentGroupId, setEnrollmentGroupIdRaw] = useState(
    session.enrollmentGroupId || session.applicationId || null
  );
  const [resumeToken,   setResumeTokenRaw]   = useState(session.resumeToken   || null);
  const [currentStep,   setCurrentStepRaw]   = useState(session.currentStep   || 0);
  const [stepData,      setStepData]         = useState(initialStepData);
  // Snapshot of step data AS LAST SAVED to the backend. Used by isStepDirty()
  // to skip redundant saveStep round-trips when the user clicks Next without
  // actually modifying anything. Updated by markStepSaved() after a successful
  // save, and seeded by hydrateFromResume() to reflect the just-loaded state.
  // Stored as a plain object (not Set/Map) so JSON.stringify works for diffing.
  // 2026-05-19 perf: Diego measured ~1-2s wasted per Next click when nothing
  // had changed; this baseline+diff pattern brings unchanged-step transitions
  // to ~50ms (UI only).
  const [savedBaseline, setSavedBaseline] = useState(initialStepData);
  // ── Data-layer pieza 2/3 — COLA DE ESCRITURA FIFO (autosave estilo Google Docs) ──
  // Antes: un único slot de promesa + handleNext BLOQUEABA el avance esperando el
  // save de N-1. Ahora: cola FIFO encadenada que corre los saves EN ORDEN en
  // background (preserva la dependencia persons→relations: el personIdMap del save
  // de personas se estampa antes de que arranque el save de relaciones), mientras la
  // navegación avanza al INSTANTE (no espera). El submit final SÍ espera el drenaje.
  //   - saveTailRef: cola del último save encolado (cada nuevo save .then() del tail).
  //   - pendingCountRef: saves en vuelo/pendientes (>0 ⇒ "Guardando…").
  //   - saveState: 'idle' (todo guardado) | 'saving' | 'error' (reintentando/falló).
  const saveTailRef     = useRef(Promise.resolve());
  const pendingCountRef = useRef(0);
  const [saveState, setSaveState] = useState('idle');
  const hasPendingSave = saveState === 'saving';
  // 0º.quindecies (segunda pieza) — la cola de arriba SOLO sabe de los guardados de paso;
  // una subida de documento (Step6Documents) es OTRO canal, directo por gasCall, que nunca
  // pasa por `enqueueSave`. El pulso (WizardPage) comprobaba `hasPendingSave` creyendo que
  // eso cubría «hay algo en vuelo», y no cubría subir un archivo — así se midió el choque
  // real: mientras un documento de 90 KB tardaba 96 s en subir, el pulso siguiente disparaba
  // igual `getAdmissionState` y pagaba su propia pregunta a la puerta del expediente en
  // paralelo. Este contador es SOLO para que el pulso se aparte — no toca el guardado de
  // pasos ni ninguna puerta de seguridad.
  const uploadsInFlightRef = useRef(0);
  const beginUpload = useCallback(() => { uploadsInFlightRef.current += 1; }, []);
  const endUpload = useCallback(() => { uploadsInFlightRef.current = Math.max(0, uploadsInFlightRef.current - 1); }, []);
  const hasUploadInFlight = useCallback(() => uploadsInFlightRef.current > 0, []);

  // ⭐ `0º.tricies.quinquies` (Diego, 2026-08-22) — LA SUBIDA DEJA DE SER PROPIEDAD DEL PANEL.
  // Cita literal: *«Elijo un documento… Se queda subiendo. Si en ese momento avanzo al paso 7
  // y vuelvo al 6, el documento ha desaparecido. No sé si se sigue subiendo o se ha cancelado
  // la subida.»* **Se sigue subiendo** —nada la aborta— pero su rastro vivía en el estado
  // local del panel y moría al desmontarlo, así que al volver no quedaba ni la fila.
  //
  // Aquí viven las DOS cosas que tienen que sobrevivir al desmontaje:
  //   · `subidasEnVuelo` — lo que hace falta para volver a pintar la fila con su «subiendo…».
  //   · `registrarDocumentoSubido` — el aterrizaje del documento cuando la subida acaba,
  //     ESTÉ O NO montado el paso 6.
  //
  // ⛔ Una fila EN VUELO **no entra en `stepData.documents`**: eso es lo que se persiste, y
  // una fila sin `file_id` no puede colarse ahí (ni al guardar el paso ni al enviar). Por eso
  // son dos sitios distintos y no uno.
  const [subidasEnVuelo, setSubidasEnVuelo] = useState([]);
  const iniciarSubida = useCallback((info) => {
    if (!info || !info.token) return;
    uploadsInFlightRef.current += 1;
    setSubidasEnVuelo(prev => prev.some(x => x.token === info.token) ? prev : [...prev, info]);
  }, []);
  const terminarSubida = useCallback((token) => {
    uploadsInFlightRef.current = Math.max(0, uploadsInFlightRef.current - 1);
    setSubidasEnVuelo(prev => prev.filter(x => x.token !== token));
  }, []);
  // El documento ya subido aterriza en `stepData.documents` SIEMPRE — con la actualización
  // funcional, así que no depende de que ningún componente montado tenga la foto al día.
  const registrarDocumentoSubido = useCallback((doc) => {
    if (!doc || !doc.file_id) return;
    setStepData(prev => {
      const previos = Array.isArray(prev.documents) ? prev.documents : [];
      if (previos.some(d => d && d.file_id === doc.file_id)) return prev;
      return { ...prev, documents: [...previos, doc] };
    });
  }, []);
  // ── El estado del aviso se cambia POR UN SOLO SITIO (cola 18.bis — la barra roja) ─────
  // `saveErrorSeq` cuenta los EPISODIOS de fallo: sube en cada entrada en 'error'. Sirve
  // para dos cosas que necesitan distinguir «sigue el mismo fallo» de «ha fallado otra
  // vez»: la X del aviso (cerrar el episodio actual, no cerrar los futuros) y el espejo
  // en pantalla. `saveErrorQue` es el NOMBRE de lo que no se pudo guardar, para que el
  // texto diga QUÉ pasó en vez de «Error al guardar» a secas.
  //
  // ②24.sexies — `saveErrorCodigo` viaja al lado del nombre por la MISMA razón por la que
  // `SubmitErrorBanner` mira el código del rechazo: hay motivos que «Reintentar» no arregla
  // (el servidor va a rechazar exactamente igual), y ofrecerlo es un callejón sin salida.
  // El aviso lo usa para explicar los que sabemos explicar; el resto se comporta como
  // siempre, byte-idéntico.
  const saveStateRef = useRef('idle');
  const [saveErrorSeq, setSaveErrorSeq] = useState(0);
  const [saveErrorQue, setSaveErrorQue] = useState('');
  const [saveErrorCodigo, setSaveErrorCodigo] = useState('');
  // ⭐ DL-E49 §8 (2026-08-24) — «Has cambiado datos: vuelve a enviar».
  //
  // Diego: *«se le puede dar un aviso por pantalla recordándole que al haber hecho un cambio es
  // preciso que vuelva a enviar la solicitud»*. Va por el carril de guardado que YA existe
  // (`SaveIndicator`), no por un aviso nuevo ni un modal, y **no bloquea nada**.
  //
  // La señal sale de `estadoDeLasPartes`, que es la ÚNICA fuente de «¿este tutor ya envió?» —
  // la misma que consume la pantalla de confirmación. No se inventa una segunda.
  //
  // **No cuesta ni una petición nueva**: lo anuncia el propio trabajo de guardado, por el canal
  // que ya contestaba «qué hizo este guardado» (`estadoDelGuardado` → `descartes`). Preguntarlo
  // aparte sería una consulta que se aborta al cambiar de pantalla y deja en la consola de la
  // familia un `network/fetch error` que no es suyo — medido: la batería lo cazó (`0º.septies`).
  const [debeReenviar, setDebeReenviar] = useState(false);
  // ⭐ DL-E63 (2026-08-24) — «el colegio ha actualizado algunos datos de tu solicitud».
  // Lo enciende el latido de `WizardPage` cuando la versión del expediente sube Y el refresco
  // trae datos nuevos. `colision` distingue el caso que DL-E63 §3 pide cazar: que el cambio del
  // colegio llegue mientras la familia tiene algo suyo sin guardar. No bloquea nada.
  const [avisoDelColegio, setAvisoDelColegio] = useState(null);   // null | {colision:boolean}
  // ★ 2026-09-23 — LA REVISIÓN DEL CATÁLOGO: un contador que sube cuando el latido descubre
  // que el colegio cambió una pregunta. El paso 5 lo lleva en las dependencias de su carga,
  // así que **vuelve a pedir el cuestionario aunque la pantalla ya esté montada** — sin esto,
  // un tutor que está MIRANDO el paso 5 no se entera hasta que navega fuera y vuelve, que es
  // justo lo que le pasa a Diego cuando edita una pregunta y se queda mirando.
  // ⛔ No guarda el catálogo ni decide nada: es una señal. Quién puede leer qué no cambia.
  const [catalogoRevision, setCatalogoRevision] = useState(0);
  // ⭐ DL-E63 — cuántas veces se ha hidratado esta sesión. Sube en CADA `hydrateFromResume`.
  // Sirve de `key` del paso montado: los pasos siembran su estado local UNA vez (`seedRows`),
  // así que refrescar `stepData` **no bastaba** para que la familia viera el cambio del colegio
  // — lo cazó la afirmación (3) del recorrido `cambio-del-colegio-se-dice`, en ROJO.
  // ⛔ Remontar es seguro AQUÍ y solo aquí: el latido no refresca con un campo enfocado ni con
  // un guardado o una subida en vuelo, así que no puede tirar lo que alguien está escribiendo.
  const [hidratacionSeq, setHidratacionSeq] = useState(0);
  //
  // 18.bis.85 — `opts.mismoEpisodio` REPONE un aviso que sigue siendo cierto sin contarlo
  // como noticia nueva. Lo necesita el rechazo definitivo (abajo): mientras esté en pie hay
  // que volver a decirlo tras cada guardado que sí entra, y hacerlo subiendo el episodio
  // resucitaría un cartel que la familia ya cerró — el susto repetido que esto viene a quitar.
  const marcarEstadoDeGuardado_ = useCallback((siguiente, que, codigo, opts) => {
    saveStateRef.current = siguiente;
    setSaveState(siguiente);
    if (siguiente === 'error') { setSaveErrorQue(que || ''); setSaveErrorCodigo(codigo || ''); if (!(opts && opts.mismoEpisodio)) setSaveErrorSeq(n => n + 1); }
    else if (siguiente === 'idle') { setSaveErrorQue(''); setSaveErrorCodigo(''); }
  }, []);
  // UX-1 — aviso de validación GLOBAL: los steps lo setean (en vez de su banner local al
  // pie) y WizardPage lo pinta en la zona sticky superior. Se limpia al navegar/corregir.
  const [validationError, setValidationError] = useState('');
  // UX-3 — fallo del envío optimista del Step 7 (submit en background). Cuando el submit
  // de fondo falla, el rollback revierte isSubmitted y este flag dispara el aviso global
  // (toast visible en cualquier ruta, incl. /confirmation). Se limpia al reintentar OK.
  const [submitError, setSubmitError] = useState(false);
  // Los guardados que no han entrado, TODOS y en su orden (`lib/guardadosFallidos.js`): los reenvía
  // «Reintentar», el siguiente guardado que salga y cualquier escritura que el servidor acepte.
  // La factory tiene que relanzar la operación entera: una promesa ya resuelta no se puede reenviar.
  const guardadosFallidosRef = useRef(null);
  if (!guardadosFallidosRef.current) guardadosFallidosRef.current = crearGuardadosFallidos();
  // ── 18.bis.85 · UN RECHAZO DEFINITIVO SIGUE EN PIE AUNQUE OTRA COSA SÍ SE GUARDE ─────
  // `{que, codigo}` del último rechazo que el servidor repetiría idéntico, o `null`.
  // Los fallos NORMALES se quedan en `guardadosFallidosRef` hasta que entran. Un rechazo definitivo NO se
  // reintenta —ése es el arreglo— y entonces el final feliz del SIGUIENTE guardado
  // (`pendingCount<=0 ⇒ 'idle'`) borraba el aviso y dejaba en pantalla «Todos los cambios
  // guardados» con el cuestionario de la familia tirado a la basura. MEDIDO: la batería lo
  // cazó a la primera. Mientras esto tenga valor, la cola nunca cae a 'idle': repone el
  // aviso tal cual (mismo episodio, así que un cartel cerrado sigue cerrado). Se va con la
  // pestaña; nada dentro de la sesión puede volver cierto lo que el servidor ya descartó.
  const rechazoDefinitivoRef = useRef(null);
  // ── 18.bis.84 · «APUNTADO» NO ES «GUARDADO»: HAY QUE VOLVER A PREGUNTAR ──────────────
  // El KMS no escribe los pasos en el acto: los APUNTA y los hace después. Por eso una
  // llamada de guardado que vuelve bien solo acredita que el servidor la aceptó, y la
  // familia leía «Todos los cambios guardados» aunque el trabajo acabara fallando — o
  // descartando a propósito lo que había escrito (el KMS no deja que un tutor toque la
  // ficha de otro, DL-E49 §2, ni guarda las respuestas de quien ya envió su parte, §6).
  //
  // Aquí se recuerdan los trabajos apuntados con la MISMA etiqueta en llano que ya usa el
  // aviso (`que`), y —cuando lo hay— la factory para poder reintentarlos: sin ella el
  // botón «Reintentar» sería un botón que no hace nada, que es peor que no tenerlo.
  //
  // Tope de 10: es lo que acepta el KMS de una vez, y sin tope una sesión larga acabaría
  // arrastrando una lista que crece sola. Se pierde con la pestaña, como todo lo demás.
  const trabajosApuntadosRef = useRef([]);   // [{ job_id, envio }]
  const preguntandoPorTrabajosRef = useRef(false);
  // Guardados INDEPENDIENTES en vuelo (no van en el eslabón, pero el envío final SÍ tiene
  // que esperarlos). Se limpian al settle para que la lista no crezca durante la sesión.
  const sueltosRef = useRef([]);
  // WPERF-1 criterio 4 (auto-avance guard): se pone a true en CUALQUIER navegación
  // MANUAL (botón atrás/adelante, avance de firma). El JUMP async de enterSigning lo
  // resetea al hacer click y lo comprueba antes de saltar: si el usuario navegó a mano
  // tras el click, aborta el salto (no le pisa la pantalla ~19s después).
  const userTookControlRef = useRef(false);
  const markUserTookControl  = useCallback(() => { userTookControlRef.current = true;  }, []);
  const resetUserTookControl = useCallback(() => { userTookControlRef.current = false; }, []);

  /**
   * 18.bis.84 — RECUERDA un trabajo que el servidor dejó APUNTADO, para poder preguntar
   * después cómo acabó. Sin identificador no hay nada que apuntar (el paso no encoló nada)
   * y esto es no-op: ni ruido ni llamadas de más.
   *
   * Lo llama SOLO la cola (abajo), por donde pasa todo guardado de un paso.
   *
   * @param {string} jobId identificador opaco que devuelve el servidor (sin datos personales).
   * @param {Object} envio el guardado que lo dejó apuntado (nombre, clave y cómo reenviarlo).
   */
  const apuntarTrabajo = useCallback((jobId, envio) => {
    if (!jobId || typeof jobId !== 'string') return;
    const ya = trabajosApuntadosRef.current;
    if (ya.some(t => t.job_id === jobId)) return;      // idempotente: nunca dos veces el mismo
    ya.push({ job_id: jobId, envio });
    // Tope de 10 (lo que acepta el KMS de una vez). Se descarta lo MÁS VIEJO: un trabajo de
    // hace rato que sigue sin resolverse ya no se puede atribuir a nada que la familia
    // recuerde, y lo recién guardado es lo que de verdad importa contarle.
    if (ya.length > 10) ya.splice(0, ya.length - 10);
  }, []);

  /**
   * Encola una factory de save (función que devuelve la promesa del save). Se
   * ENCADENA tras el save anterior (orden FIFO garantizado) pero NO bloquea al
   * caller: la navegación llama enqueueSave y avanza de inmediato. Reintenta
   * errores TRANSITORIOS (red) hasta 2 veces con backoff; los errores de negocio
   * (STEPUP_REQUIRED, INVALID_PHONE, NOT_EDITABLE) NO se reintegran a ciegas —
   * los propaga la propia factory (que ya muestra su UI) y marca 'error'.
   * @param {() => Promise<any>} saveFn
   * @returns {Promise<any>} la promesa del save (para que el caller la awaite si quiere)
   */
  // ── UNA COLA ÚNICA MATA A QUIEN NO DEPENDE DE NADIE (medido 2026-08-04) ──────────────
  // La cola encadena TODO guardado detrás del anterior. Eso es correcto para lo que sí tiene
  // orden (personas → vínculos: el vínculo necesita el `person_id` que estampa el de
  // personas), y es MORTAL para lo que no: si una llamada anterior no vuelve, el eslabón
  // nunca avanza y **todo lo que venga detrás se queda dentro del navegador para siempre,
  // sin error y sin aviso**. Y no vuelve fácil: `gasCall` no lleva temporizador, y el doble
  // salto de GAS falla en su segundo tramo de forma reproducible.
  //
  // MEDIDO con el bundle real en navegador (reproducción con el servidor colgando UNA
  // respuesta): la 1.ª llamada sale y no vuelve; la familia corrige una respuesta y pulsa
  // Continuar, y la 2.ª **no sale en 30 s** — ni saldrá. En campo, el paso 5 mandó 48
  // respuestas al estado y **ninguna llamada salió en 60 s**.
  //
  // `independiente: true` saca de la cadena a los guardados que NO dependen de ningún otro
  // (las respuestas del cuestionario: van contra el expediente, que existe desde el paso 1).
  // Siguen contando para el indicador y siguen siendo reintentables — lo único que se les
  // quita es tener que esperar a algo con lo que no tienen nada que ver.
  // ── `0º.tricies.quindecies` (Diego, 2026-08-22) — LA SIMULACIÓN DEL PASO 7 SOBREVIVE
  // AL DESMONTAJE. Cita literal: *«Las cuotas se siguen recalculando aunque no cambie
  // absolutamente nada. Si navego hacia atrás desde el paso 7, vuelven a calcularse
  // innecesariamente»*.
  //
  // MEDIDO antes de construir nada (batería, camino `simulador-no-recalcula-al-navegar`):
  // el paso 7 se DESMONTA al pulsar «Atrás» (`WizardPage` pinta UN solo paso), así que su
  // `useState` se pierde y su efecto vuelve a pedir `simularCuotas` al regresar — **2
  // llamadas en un 7→6→7 sin tocar nada**. El servidor sí sabe no recalcular (su caché de
  // dos niveles acierta: medido aparte, 1 viaje al motor y 1 de huella en ese mismo
  // recorrido), pero la familia paga igual el viaje entero de ida y vuelta a Apps Script
  // —decenas de segundos— y ve el recuadro volver a «cargando». Eso es lo que él describe.
  //
  // ⛔ NO es una caché con plazo: es una MEMORIA DE SESIÓN en `useRef` que se OLVIDA en
  // cuanto algo puede haber cambiado. No alarga ningún plazo (prohibido por la ficha) y no
  // toca ni la matemática ni el motor: guarda tal cual lo que devolvió el servidor.
  //
  // ⛔ Y SOLO SE MEMORIZA LO QUE EL SERVIDOR TAMBIÉN CACHEARÍA: la respuesta que trae
  // `huella`. Es el MISMO criterio que aplica `_wzComputeYCachearSimulacion_`/`simularCuotas_`
  // en `backend/Code.js` (medido: sin huella, su caché no se puede usar) — una segunda lista
  // de códigos aquí divergiría de la del servidor. Un fallo (`NO_SE_PUDO_SIMULAR`, o el
  // `catch` del transporte) NO trae huella ⇒ no se memoriza y el regreso reintenta, que es
  // lo que la familia necesita.
  const simulacionMemoRef = useRef(null);   // { token, datos } — nunca a sessionStorage
  const leerSimulacionMemo = useCallback((token) => {
    const m = simulacionMemoRef.current;
    return (m && token && m.token === token) ? m.datos : null;
  }, []);
  const guardarSimulacionMemo = useCallback((token, datos) => {
    // Sin huella no se memoriza: mismo criterio que la caché del servidor.
    if (!token || !datos || !datos.huella) return;
    simulacionMemoRef.current = { token: token, datos: datos };
  }, []);
  const olvidarSimulacionMemo = useCallback(() => { simulacionMemoRef.current = null; }, []);

  /**
   * `0º.tricies.quintricies` — EL BORRADOR DEL PASO QUE ESTÁ ABIERTO, para poder MANDARLO
   * antes de que la página muera.
   *
   * ⛔ EL PROBLEMA QUE RESUELVE, y por qué hace falta un registro: lo que el tutor teclea vive
   * en el ESTADO LOCAL del paso (`Step2Persons`: `const [persons, setPersons]`) y **no llega al
   * contexto hasta que se pulsa Continuar**. Un oyente en `WizardPage` no puede verlo. Así que
   * el paso publica **cómo preguntarle** —una función que devuelve lo tecleado AHORA— y el
   * único oyente la llama cuando hace falta.
   *
   * ⛔⛔ **KAL-7 INTACTA: esto vive en un `ref`, en MEMORIA, y nada más.** No se persiste en
   * `sessionStorage` ni en `localStorage`: lo pendiente SON los datos personales de la familia,
   * y persistirlos aquí es exactamente lo que esa decisión cierra. La salida no es GUARDAR en
   * el navegador, es MANDARLOS al servidor, que es donde tienen que estar.
   *
   * ⛔ **UN SOLO PASO a la vez** (el asistente pinta uno solo, `STEP_COMPONENTS[currentStep]`):
   * registrar sustituye al anterior, y al desmontarse se limpia solo. Sin eso, un paso que ya
   * no está en pantalla podría mandar su borrador viejo encima del que sí lo está.
   *
   * **Añadir otro paso cuesta UNA línea** en ese paso — no se toca ni el contexto ni el oyente.
   */
  const borradorDelPasoRef = useRef(null);
  const registrarBorradorDelPaso = useCallback((leer) => {
    borradorDelPasoRef.current = (typeof leer === 'function') ? leer : null;
    return () => {
      if (borradorDelPasoRef.current === leer) borradorDelPasoRef.current = null;
    };
  }, []);
  /** Lo tecleado AHORA en el paso abierto, o `null` si ese paso no publica borrador. */
  const leerBorradorDelPaso = useCallback(() => {
    const leer = borradorDelPasoRef.current;
    if (!leer) return null;
    try { return leer() || null; } catch { return null; }
  }, []);

  const colasPropiasRef = useRef({});   // el último envío independiente de cada clave
  const encolarUno = useCallback((guardado) => {
    const envio = guardadosFallidosRef.current.sale(guardado);
    const { fn: saveFn, independiente } = envio;
    pendingCountRef.current += 1;
    marcarEstadoDeGuardado_('saving');
    const _t0 = Date.now();                          // DBG-SESSION timing
    log.info('[DBG savequeue] enqueue', { pending: pendingCountRef.current, independiente });
    // Un independiente no espera a los demás pasos, pero SÍ al anterior de lo mismo: dos envíos del
    // cuestionario a la vez podrían llegar cruzados y quedarse con el viejo.
    const run = independiente
      ? (colasPropiasRef.current[envio.clave] || Promise.resolve()).then(() => saveFn())
      : saveTailRef.current
        .catch(() => {})               // un fallo previo no debe abortar la cola
        .then(() => saveFn());         // ejecuta EN ORDEN tras el anterior
    // El tail avanza pase lo que pase; el conteo decrece al settle. Un guardado
    // independiente NO entra en el tail: si entrara, volvería a poder bloquear a los que
    // sí van en orden, que es justo lo que se está corrigiendo.
    const seguimiento = run.then(
      (res) => {
        // 18.bis.84 — «apuntado» no es «guardado»: se anota el trabajo para preguntar cómo acabó.
        apuntarTrabajo(res && res.job_id, envio);
        pendingCountRef.current = Math.max(0, pendingCountRef.current - 1);
        log.info('[DBG savequeue] done OK', { ms: Date.now() - _t0, pending: pendingCountRef.current });
        if (pendingCountRef.current > 0) return;
        // La cola está vacía, y aun así puede quedar algo sin guardar: entonces NO se dice que está todo.
        const enPie = rechazoDefinitivoRef.current;
        const fallidos = guardadosFallidosRef.current;
        if (enPie) marcarEstadoDeGuardado_('error', enPie.que, enPie.codigo, { mismoEpisodio: true });
        else if (fallidos.hay()) marcarEstadoDeGuardado_('error', fallidos.nombres(), '', { mismoEpisodio: true });
        else marcarEstadoDeGuardado_('idle');
      },
      (e) => {
        // 18.bis.85 — lo que el servidor rechazaría idéntico no se recuerda para reenviarlo: sería un viaje
        // condenado a fallar que le repite el susto a la familia. El criterio, en `lib/rechazos.js`.
        pendingCountRef.current = Math.max(0, pendingCountRef.current - 1);
        const codigoFallo = e && e.code;
        const reintentable = seReintentaTrasFallo(codigoFallo);
        log.warn('[DBG savequeue] done ERR', { ms: Date.now() - _t0, pending: pendingCountRef.current, code: codigoFallo, reintentable, message: e && e.message });
        if (reintentable) guardadosFallidosRef.current.falla(envio);
        else rechazoDefinitivoRef.current = { que: envio.que, codigo: codigoFallo };
        marcarEstadoDeGuardado_('error', reintentable ? guardadosFallidosRef.current.nombres() : envio.que, codigoFallo);
      }
    );
    if (!independiente) saveTailRef.current = seguimiento;
    else {
      colasPropiasRef.current[envio.clave] = seguimiento;   // `seguimiento` nunca rechaza
      sueltosRef.current.push(seguimiento);
      seguimiento.then(() => { sueltosRef.current = sueltosRef.current.filter(p => p !== seguimiento); });
    }
    return run;
  }, [marcarEstadoDeGuardado_, apuntarTrabajo]);

  /** Vuelve a mandar lo que no entró, en su orden. Devuelve cuántos ha reenviado. */
  const reenviarFallidos = useCallback((conActos) => {
    const quedaban = guardadosFallidosRef.current.saca({ conActos });
    if (quedaban.length) log.info('[DBG savequeue] se reenvía lo que no había entrado', { n: quedaban.length });
    // Cada fallo ya lo cuenta el carril de guardado: aquí nadie espera la promesa.
    quedaban.forEach(g => { encolarUno(g).catch(() => {}); });
    return quedaban.length;
  }, [encolarUno]);

  /**
   * @param {() => Promise<any>} saveFn factory que relanza la operación entera cada vez.
   * @param {Object} [opts]
   * @param {string} [opts.que]   nombre en llano; sin él el aviso es genérico, nunca inventado.
   * @param {string} [opts.clave] qué se guarda: uno nuevo sustituye al fallido de la misma clave (por
   *        defecto, `que`). Dos guardados distintos con el mismo nombre necesitan claves distintas.
   * @param {boolean} [opts.independiente] no espera a la cadena.
   * @param {boolean} [opts.acto] solo lo repite una persona (enviar la solicitud).
   */
  const enqueueSave = useCallback((saveFn, opts) => {
    const { que, clave, independiente, acto } = opts || {};
    // `0º.tricies.quindecies` — CUALQUIER escritura del grupo olvida la simulación
    // memorizada, y se olvida AL ENCOLAR (no al aterrizar): entre que sale el guardado y
    // vuelve, el paso 7 podría remontarse y servirse una foto de ANTES del cambio.
    olvidarSimulacionMemo();
    const nuevo = { fn: saveFn, que, clave: clave || que, independiente, acto };
    // Lo que no entró sale ANTES: un vínculo o un apoyo educativo no sirven sin la persona a la que
    // apuntan. Lo viejo de esta misma clave no: lo sustituye lo que se manda ahora.
    guardadosFallidosRef.current.olvida(nuevo.clave);
    reenviarFallidos(false);
    return encolarUno(nuevo);
  }, [encolarUno, reenviarFallidos, olvidarSimulacionMemo]);

  /** El botón «Reintentar»: todo lo que no entró, también el envío de la solicitud si fue lo que falló. */
  const retryLastSave = useCallback(() => { reenviarFallidos(true); }, [reenviarFallidos]);

  /**
   * 18.bis.84 · PREGUNTA CÓMO ACABARON LOS GUARDADOS QUE EL SERVIDOR DEJÓ APUNTADOS.
   *
   * ── Por qué hace falta preguntar ─────────────────────────────────────────────────────
   * El KMS no escribe los pasos en el acto: los apunta y los hace después. Que la llamada
   * volviera bien solo acredita que la aceptó. Lo que pase luego —que el trabajo falle, o
   * que descarte a propósito lo que la familia escribió— **no llega por ningún sitio** si
   * nadie vuelve a preguntar. Hasta hoy no preguntaba nadie, y la pantalla se quedaba
   * diciendo «Todos los cambios guardados».
   *
   * ── Qué se hace con cada respuesta ───────────────────────────────────────────────────
   *   · `hecho` sin descartes → se olvida, en silencio. Era verdad y no hay nada que decir.
   *   · `hecho` CON descartes → rechazo DEFINITIVO: el servidor lo volvería a descartar,
   *     así que se dice con su motivo y NO se ofrece «Reintentar» (`lib/rechazos.js`).
   *   · `fallido` → se dice, y SÍ es reintentable: vuelve a los que no han entrado, salvo que
   *     después saliera otro guardado de lo mismo, que es el que cuenta.
   *   · `pendiente` / `desconocido` → **no se toca nada**. «Desconocido» es «no se sabe»
   *     (también es lo que contesta el KMS para un trabajo que no es de este expediente,
   *     para no delatar que exista): tratarlo como fallo sería asustar a la familia con un
   *     problema inventado.
   *
   * ── No puede romper nada ─────────────────────────────────────────────────────────────
   * Nadie la espera y su fallo se registra y se sigue: si la consulta no se puede hacer, el
   * asistente se comporta exactamente como antes de existir esto.
   */
  const preguntarPorLosGuardados = useCallback(() => {
    const lote = trabajosApuntadosRef.current.slice(0, 10);
    if (!lote.length) return;
    if (preguntandoPorTrabajosRef.current) return;   // no solapar: una pregunta cada vez
    if (!resumeToken) return;                        // sin bearer no hay nada que preguntar
    preguntandoPorTrabajosRef.current = true;
    estadoDelGuardado(resumeToken, lote.map(x => x.job_id))
      .then((res) => {
        const trabajos = (res && Array.isArray(res.trabajos)) ? res.trabajos : [];
        const resueltos = new Set();
        trabajos.forEach((t, i) => {
          // El servidor contesta EN EL MISMO ORDEN en que se preguntó; aun así se casa por
          // identificador cuando viene, que es más barato que confiar y equivocarse de paso.
          const apuntado = (t && t.job_id && lote.find(x => x.job_id === t.job_id)) || lote[i];
          if (!apuntado) return;
          const codigo = codigoDelDescarte(t && t.descartes);
          if (codigo) {
            // Definitivo: queda EN PIE aunque otros guardados entren después (si no, el
            // siguiente final feliz drena la cola y repone «Todos los cambios guardados»
            // con lo de la familia tirado a la basura — 18.bis.85).
            log.warn('[DBG savequeue] el trabajo apuntado DESCARTÓ contenido', { codigo });
            rechazoDefinitivoRef.current = { que: apuntado.envio.que, codigo };
            marcarEstadoDeGuardado_('error', apuntado.envio.que, codigo);
            resueltos.add(apuntado.job_id);
          } else if (t && t.estado === 'fallido') {
            log.warn('[DBG savequeue] el trabajo apuntado FALLÓ', { motivo: t.motivo || '' });
            // Un guardado que dejó algo dado por hecho en pantalla (la lectura del paso 10) lo retira.
            if (apuntado.envio.fn.alFallar) apuntado.envio.fn.alFallar();
            if (guardadosFallidosRef.current.falla(apuntado.envio)) {
              marcarEstadoDeGuardado_('error', guardadosFallidosRef.current.nombres());
            }
            resueltos.add(apuntado.job_id);
          } else if (t && t.estado === 'hecho') {
            // ⭐ DL-E49 §8 (2026-08-24) — el trabajo cuenta de sí mismo si INVALIDÓ el envío de
            // este tutor (porque editó después de enviar). Sale del MISMO canal que ya
            // contestaba «qué hizo este guardado», así que no cuesta ni una petición nueva —
            // una consulta aparte se aborta al cambiar de pantalla y deja en la consola de la
            // familia un `network/fetch error` que no es suyo (`0º.septies`).
            if (t.descartes && t.descartes.parte_invalidada === true) setDebeReenviar(true);
            resueltos.add(apuntado.job_id);          // entró entero: nada más que decir
          }
          // 'pendiente' / 'desconocido' → se queda apuntado y se vuelve a preguntar.
        });
        if (resueltos.size) {
          trabajosApuntadosRef.current = trabajosApuntadosRef.current.filter(x => !resueltos.has(x.job_id));
        }
      })
      .catch(err => log.warn('WizardContext: no se pudo preguntar por los guardados apuntados', { message: err && err.message }))
      .finally(() => { preguntandoPorTrabajosRef.current = false; });
  }, [resumeToken, marcarEstadoDeGuardado_]);

  // ── EL AVISO ROJO SE APAGA CUANDO DEJA DE SER CIERTO, NO CUANDO MOLESTA ──────────────
  // Diego, 2026-08-09: «si al final guarda por otro lado (como me ha pasado) la barra se
  // queda». La causa medida: el aviso solo se apagaba desde el final feliz de ESTA cola,
  // y hay guardados que persisten de verdad sin pasar por ella (subir un documento,
  // quitar a alguien del expediente). El dato quedaba a salvo y el
  // aviso seguía diciendo lo contrario.
  //
  // Lo que se hace NO es apagarlo: es COMPROBARLO. Cuando el servidor acepta cualquier
  // escritura, el canal demostrablemente funciona ⇒ se REINTENTA aquí el guardado que
  // había fallado, y es la cola —el único sitio que gobierna el aviso— la que vuelve a
  // decidir: verde si ahora sí entra, rojo si sigue sin entrar. Así el aviso nunca miente
  // en ninguna de las dos direcciones, y NO hay ni un `setSaveState('idle')` repartido
  // por las pantallas.
  //
  // Sin bucles: solo una escritura CON ÉXITO dispara esto, el reintento pone el estado en
  // 'saving' (así que su propia confirmación no vuelve a entrar), y si el reintento falla
  // no llega ninguna confirmación nueva que lo repita. Lo rechazado para siempre no se
  // recuerda (18.bis.85), así que tampoco se reintenta aquí.
  useEffect(() => alConfirmarEscritura(() => {
    if (saveStateRef.current === 'error') reenviarFallidos(true);
  }), [reenviarFallidos]);

  /**
   * Devuelve una promesa que resuelve cuando la cola de saves está DRENADA
   * (todos los saves encolados han settleado). El submit final la awaita antes
   * de enviar. Safe incluso sin saves en vuelo (tail ya resuelto).
   */
  const awaitPendingSave = useCallback(() => {
    const _t0 = Date.now();                          // DBG-SESSION timing
    log.info('[DBG savequeue] await start');
    // Los guardados INDEPENDIENTES no van en el eslabón (por eso no los bloquea nadie),
    // así que esperar solo al eslabón dejaría de esperarlos — y el envío final saldría con
    // el cuestionario todavía en vuelo. Se espera a AMBAS cosas: la cadena ordenada y los
    // sueltos. Sin esto, el arreglo del bloqueo habría cambiado una pérdida silenciosa por
    // otra.
    return Promise.all([saveTailRef.current, ...sueltosRef.current]).then(
      () => log.info('[DBG savequeue] await resolved', { ms: Date.now() - _t0 }),
      () => log.warn('[DBG savequeue] await rejected', { ms: Date.now() - _t0 })
    ).catch(() => {});
  }, []);

  /**
   * Antes de un acto que cierra la edición (enviar): se espera a la cola y, si algo no entró, se manda
   * otra vez. Devuelve los nombres de lo que sigue sin guardarse, o '' si no queda nada.
   */
  const drenarGuardados = useCallback(async () => {
    // Un guardado que entra puede reenviar otro (`alConfirmarEscritura`): se espera a que no quede ninguno.
    const asentar = async () => { for (let i = 0; i < 5; i++) { await awaitPendingSave(); if (pendingCountRef.current <= 0) return; } };
    await asentar();
    if (reenviarFallidos(false)) await asentar();
    const f = guardadosFallidosRef.current;
    return f.hay() ? (f.nombres() || '…') : '';
  }, [awaitPendingSave, reenviarFallidos]);

  // Al volver la red sale solo lo que no entró. Se espera antes a lo que estuviera en vuelo: lo que la red
  // se llevó a medias puede fallar DESPUÉS de haber vuelto. Una vez por vuelta, sin temporizador ni bucle.
  // Enviar la solicitud no se repite solo (`acto`): eso lo pulsa una persona.
  useEffect(() => alVolverLaConexion(() => {
    awaitPendingSave().then(() => { if (saveStateRef.current === 'error') reenviarFallidos(false); });
  }), [awaitPendingSave, reenviarFallidos]);
  // Alumnos cuyo apoyo educativo se vació y el servidor aún no lo ha aceptado: el siguiente envío lo
  // vuelve a declarar aunque el paso 4 se haya desmontado por medio.
  const neaeSinAceptarRef = useRef(new Set());
  // Steps the user has already passed. Initially empty; populated either by
  // forward navigation (WizardPage.handleNext → addCompletedStep) or by
  // hydration from a resumed session (hydrateFromResume infers from data).
  // Lifted into context (was WizardPage local state) so hydrate can seed it.
  const [completedSteps, setCompletedStepsRaw] = useState(new Set(session.completedSteps || []));

  const addCompletedStep = useCallback((idx) => {
    setCompletedStepsRaw(prev => {
      const next = new Set(prev); next.add(idx);
      saveSession({ completedSteps: [...next] });
      return next;
    });
  }, []);
  const removeCompletedStep = useCallback((idx) => {
    setCompletedStepsRaw(prev => {
      const next = new Set(prev); next.delete(idx);
      saveSession({ completedSteps: [...next] });
      return next;
    });
  }, []);
  // True once hydrateFromResume detects submitted_at IS NOT NULL, OR
  // Step7Review's handleSubmit succeeds.
  //
  // Drives read-only wizard mode: fields locked, no Edit button in
  // LockedBanner, no abandon. Conceptually this is the negation of
  // `isApplicationEditable_()` server-side — see backend Code.js for the
  // canonical editable-states list.
  //
  // Editability semantics — CLI 26 (2026-06-01):
  //   - Application is EDITABLE when `current_state_code ∈ EDITABLE_STATES`.
  //   - EDITABLE_STATES = ['DRAFT', 'NEEDS_MORE_INFO'] (frontend hardcoded;
  //     TODO mover a catálogo dinámico vía sysStateTransitions_T).
  //   - The wizard maps `current_state_code` to `submitted_at` boolean:
  //       submitted_at IS NULL  → DRAFT (editable)
  //       submitted_at IS NOT NULL → RQ/IN/etc (not editable)
  //     The KMS-driven "reopen to NEEDS_MORE_INFO" path is handled server-side
  //     in resumeSession_ (it overrides submitted_at to null when all
  //     enrollments are back in IN), so `isSubmitted=false` already covers it.
  const [isSubmitted, setIsSubmittedRaw] = useState(session.isSubmitted || false);
  const setIsSubmitted = useCallback((val) => {
    setIsSubmittedRaw(val);
    saveSession({ isSubmitted: val });
  }, []);

  // ── DL-E38 / P216 — admission state + per-guardian signing context ──────────
  // `admissionState` (P215 `admission` block) + `signingContext` are re-fetched
  // by resumeSession_ on every resume, so they live in React state only (NOT
  // persisted — avoids stashing the signing_token bearer secret in sessionStorage;
  // prompt §2.5 "solo el email"). `recoveredEmail` IS persisted: it's the a1
  // discriminator the frontend re-sends so the backend re-resolves the guardian
  // server-side on each call. Only the email is stored; never the token.
  const [admissionState, setAdmissionState] = useState(null);
  // ★ CLI 403 — EL HIJO SELECCIONADO en el tramo 8-11. El selector lo mueve; el pulso y la
  // hidratación lo mandan al servidor como `selected_enrollment_id` para que `signingContext`
  // sea el del hijo elegido (no el del primer `.find()`). `null` ⇒ el servidor elige el primero
  // (comportamiento de siempre). NO es un secreto ni identidad: es un id del grupo del token.
  const [selectedEnrollmentId, setSelectedEnrollmentId] = useState(null);
  // 0º.tricies.octies (B) — los pasos cuyo ULTIMO guardado murio en la cola del KMS.
  // `enr.wizardSaveStep` y sus hermanas NO escriben: APUNTAN el trabajo y contestan que si,
  // asi que la pantalla dice «guardada y bloqueada» y la familia avanza. Si el trabajo muere
  // despues, el rechazo llega cuando la respuesta ya se dio y NO hay a quien decirselo ahi.
  // El pulso lo trae; esto lo guarda para que la pantalla pueda decirlo.
  const [guardadosSinAterrizar, setGuardadosSinAterrizar] = useState([]);
  // Decisión Diego 2026-06-12 (lock EN VIVO): los flags de hitos del hydrate son de
  // la ENTRADA — si el usuario confirma la lectura en ESTA sesión, el bloqueo debe
  // engancharse al instante, sin esperar al re-hydrate ni al drenado del job.
  //
  // ★ CLI 467 — Y ESA MARCA ES DE UN HIJO, NO DE LA SOLICITUD. Era un BOOLEANO de grupo:
  // confirmada la lectura del PRIMER hermano, los pasos 8-10 del SEGUNDO quedaban en solo
  // lectura (`catalog.js` los declara `closedBy:['REVIEW_CONFIRMED']`), avanzaban SIN escribir
  // y su `REVIEW_CONFIRMED` no se escribía jamás ⇒ la regla anclada a `REVIEW_CONFIRMED_AT`
  // nunca le mandaba el sobre al segundo hijo. Ahora es un CONJUNTO por expediente.
  // ⛔ El criterio por hijo NO vive aquí: lo decide `lib/pantallaDeFirma.js`
  // (`hijoResueltoEnPantalla`), el lector ÚNICO del estado 8/9/10 por hijo. Esto solo GUARDA
  // lo que el tutor acaba de confirmar en ESTA sesión.
  const [reviewConfirmadosLocales, setReviewConfirmadosLocalesRaw] =
    useState(() => marcasDeLecturaIniciales_(session));
  /**
   * Marca la lectura confirmada EN ESTA SESIÓN. `enrollmentId` = el hijo cuya documentación
   * se acaba de confirmar; sin él (sesión de firma legada, anclada al grupo) se guarda la
   * marca DE GRUPO, que es exactamente lo que hacía el booleano de antes.
   *
   * `estado` dice si CONSTA (por defecto), si va de camino o si no llegó (`lib/lecturaConfirmada.js`):
   * solo lo que consta sobrevive a F5.
   */
  const marcarLecturaConfirmada = useCallback((enrollmentId, estado = REGISTRADA) => {
    setReviewConfirmadosLocalesRaw((prev) => {
      const next = ponerMarca(prev, claveDeLectura(enrollmentId), estado);
      if (next === prev) return prev;
      saveSession({ reviewConfirmadosLocales: paraGuardar(next) }); // sobrevive a F5 / navegación
      return next;
    });
  }, []);
  // Compat de LECTURA para el camino SIN estado por hijo (un solo hijo admitido, o servidor que
  // todavía no manda `por_alumno[].pasos`): «¿se confirmó ALGO en esta sesión?», que es lo que
  // el booleano de antes significaba. El camino POR HIJO no lo mira.
  const reviewConfirmedLocal = hayConfirmada(reviewConfirmadosLocales);
  const [signingContext, setSigningContext] = useState(null);

  // ── STEP10-VIEWER (Diego 2026-06-11) — cache EN MEMORIA del paquete contractual ──
  // Queja literal: "si avanzo de los documentos a la firma y vuelvo a documentos, me
  // vuelve a cargar los documentos, no los almacena en memoria." Los object URLs (+
  // sha256/filename/mimeType — DOC-BYTES) viven AQUÍ keyed por file_id, NO en useState
  // local de SignReview → navegar 10→11→10 NO refetchea ni re-crea blobs. La lista de
  // members del paquete (`signingMembers`, metadata sin bytes) también se cachea para
  // que la re-entrada al Step 10 pinte al instante (se refresca en background).
  // Revocación de object URLs SOLO al limpiar sesión / desmontar el wizard (clearSession
  // + cleanup del provider), NUNCA al salir del step. KAL-7: nada de esto toca la URL ni
  // sessionStorage (los blobs son documentos contractuales — viven solo en memoria).
  const [docCache, setDocCache] = useState({});   // { [file_id]: { url, sha256, filename, mimeType } }
  const docCacheRef = useRef({});                 // espejo síncrono (race guard + revocación)
  const [signingMembers, setSigningMembersRaw] = useState(null); // null = nunca cargados
  // ★ CLI 468 — Y RECUERDA DE QUÉ HIJO ES. Este memo sobrevive al remontaje del paso (es del
  // CONTEXTO), así que al cambiar de hermano el paso 10 se sembraba con la lista del ANTERIOR: la
  // carta y el contrato del otro, pintados mientras llega la respuesta — y, si esa respuesta
  // llegaba vacía de forma transitoria, se QUEDABAN (el paso conserva a propósito los members ya
  // sembrados para que un refresco fallido no le vacíe la pantalla a nadie).
  // ⛔ Sin hijo elegido (un solo hermano admitido, o servidor sin publicar) esto es `null` a los
  // dos lados ⇒ byte a byte el comportamiento de hoy.
  const [signingMembersDe, setSigningMembersDe] = useState(null); // enrollment_id dueño de la lista
  const setSigningMembers = useCallback((members, enrollmentId) => {
    const hay = Array.isArray(members) && members.length;
    setSigningMembersRaw(hay ? members : null);
    setSigningMembersDe(hay ? (enrollmentId || null) : null);
  }, []);

  // ── WIZARD-UX TASK-1 (Diego 2026-06-13) — memo EN MEMORIA del ESTADO de la sesión ──
  // de firma (Step 11). Queja literal: al volver atrás y re-avanzar al paso final, el
  // UI "parece que reenvía los documentos para la firma" porque cada re-entrada al Step
  // 11 disparaba un initiateSigningSession create_only (READ ~12s) + re-warm de docs.
  // El despacho real es SERVER-SIDE (kis-rule-0018) — esto NO reenvía nada — pero la
  // re-lectura cara + el spinner "Guardando…" lo PARECEN. Cacheamos aquí { state,
  // signerUrls } por sesión de navegación, igual que signingMembers: la re-entrada pinta
  // el ESTADO al instante desde memoria y solo refresca en background. Una transición
  // hacia un estado iniciado (INITIATED/IN_PROGRESS/COMPLETED) NUNCA retrocede a DRAFT.
  // NO se persiste (KAL-7: vive solo en memoria; un F5 re-lee del servidor, que es la
  // verdad). Se purga en clearSession (junto al resto del estado de firma).
  // ★ drenaje :08 v1017 — Y RECUERDA DE QUÉ HIJO ES (`lib/sesionDeFirma.js`), igual que
  // `signingMembersDe`: una sesión de firma es de UN hijo, y este memo sobrevive al remontaje del
  // paso ⇒ sin dueño, el segundo hermano se sembraba con el estado del primero. Monotonía y dueño
  // los decide `fundirSesionDeFirma`; sin hijo elegido, byte a byte lo de siempre.
  const [signingSessionMemo, setSigningSessionMemo] = useState({ sesion: null, de: null }); // null = nunca leído
  const signingSession = signingSessionMemo.sesion;
  const signingSessionDe = signingSessionMemo.de;
  const setSigningSession = useCallback((next, enrollmentId) => {
    setSigningSessionMemo(prev => fundirSesionDeFirma(prev, next, enrollmentId));
  }, []);

  /**
   * Resuelve un documento del paquete a su entrada de cache { url, sha256, filename,
   * mimeType }. Pasa SIEMPRE por getDocumentBytes (api.js — única capa de fetch +
   * de-dupe, compartida con el warm prefetchDocuments) y crea el object URL UNA sola
   * vez por file_id. Idempotente y race-safe: si otro caller ya creó la entrada
   * mientras llegaban los bytes, se reutiliza la suya (sin fugar el blob duplicado).
   * @param {{file_id:string, resume_token?:string, signing_token?:string, n?:string, recovered_email?:string}} params
   * @returns {Promise<{url:string, sha256:string|null, filename:string|null, mimeType:string|null}>}
   */
  const loadDocument = useCallback(async (params) => {
    const fid = params && params.file_id;
    if (!fid) throw new Error('loadDocument: file_id required');
    if (docCacheRef.current[fid]) return docCacheRef.current[fid];
    const res = await getDocumentBytes(params);
    if (docCacheRef.current[fid]) return docCacheRef.current[fid]; // carrera: ya creada
    const bytes = Uint8Array.from(atob(res.base64), c => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: res.mimeType || 'application/pdf' }));
    const entry = {
      url,
      // WEBKIT-COMPAT (log real de Diego, iPhone 20:32): pdf.js con `url:` hace fetch
      // del blob: y WebKit devuelve status 0 → "Unexpected server response (0)". El
      // visor recibe los BYTES directamente (entry.bytes); el url queda para "Abrir
      // documento". OJO: pdf.js TRANSFIERE el buffer al worker (lo desconecta) — el
      // visor debe pasarle SIEMPRE una COPIA (new Uint8Array(bytes)), nunca este.
      bytes,
      sha256:   res.sha256 || null,   // DOC-BYTES: tolera ausente hasta que aterrice server-side
      filename: res.filename || null,
      mimeType: res.mimeType || null,
    };
    docCacheRef.current = { ...docCacheRef.current, [fid]: entry };
    setDocCache(docCacheRef.current);
    log.info('[doc cache] object URL creado', { file8: log.sid(fid), has_sha256: !!entry.sha256 });
    return entry;
  }, []);

  /** Revoca TODOS los object URLs y vacía el cache (+ la capa de bytes de api.js).
   *  SOLO se llama al limpiar sesión o al desmontar el provider del wizard —
   *  nunca al salir de un step (STEP10-VIEWER). */
  const revokeDocumentCache = useCallback(() => {
    Object.values(docCacheRef.current).forEach(e => {
      try { URL.revokeObjectURL(e.url); } catch { /* ignore */ }
    });
    docCacheRef.current = {};
    setDocCache({});
    setSigningMembersRaw(null);
    setSigningMembersDe(null);  // ★ CLI 468: el dueño muere con su lista
    setSigningSessionMemo({ sesion: null, de: null }); // WIZARD-UX TASK-1: el memo de estado de firma muere con la sesión (y su dueño)
    purgeDocumentBytesCache();
  }, []);

  // Desmontar el wizard entero (cierre de la SPA) → liberar los blobs.
  useEffect(() => () => {
    Object.values(docCacheRef.current).forEach(e => {
      try { URL.revokeObjectURL(e.url); } catch { /* ignore */ }
    });
  }, []);

  // ── DL-B §1/§2 — capa de datos consolidada (hydrateSession) ──────────────────
  // `billingSplits`: el reparto YA GUARDADO viene EN la hidratación consolidada
  // (DL-A enr.wizardHydrate → billing_splits) → el Step 8 ya no hace una lectura
  // getSavedBillingSplits por-entrada (spec §1). `liveVersion`: la versión liveState
  // del grupo (cheap-poll Opción A §2); el poll ultra-ligero la compara y SOLO cuando
  // sube hace el fetch de detalle. Ambos NO persistidos (se rehidratan en cada entrada).
  const [billingSplits, setBillingSplits] = useState(null);
  const [liveVersion, setLiveVersion]     = useState(0);


  // Cualquier subida de la versión del grupo (otro tutor editó, o un trabajo del KMS
  // aterrizó) OLVIDA la simulación memorizada. Es la MISMA señal que el servidor usa como
  // nivel 1 de su caché — no una segunda idea de «esto ha cambiado».
  const liveVersionVistaRef = useRef(0);
  useEffect(() => {
    if (Number(liveVersion) > liveVersionVistaRef.current) {
      liveVersionVistaRef.current = Number(liveVersion);
      olvidarSimulacionMemo();
    }
  }, [liveVersion, olvidarSimulacionMemo]);

  // ── REBUILD-8-11 (Diego 2026-06-11) — formularios de los pasos de firma 8-10 ──
  // El input del usuario de los pasos de firma (reparto del 8, consentimientos del 9,
  // aceptaciones por documento del 10) vive AQUÍ, en memoria, igual que stepData para
  // los pasos 1-7: la siembra desde servidor solo aplica si el usuario NO tocó nada
  // (slice ausente); una vez editado, su valor MANDA toda la sesión (el server no lo
  // pisa) y sobrevive a navegar 8↔9↔10↔11 (los componentes desmontan, el contexto no).
  // Tras un save OK, el paso estampa su `baseline` en el slice (espejo de markStepSaved).
  // KAL-7: NADA de esto se persiste en sessionStorage (cero secretos/PII fuera de
  // memoria); un F5 re-siembra desde servidor, que ya tiene lo guardado.
  //   { billing: {payers, perChild, childSplits, baseline?},
  //     gdpr:    {gen, img, v, delServidor?, completo?, tocados?} — lib/consentimientosGuardados.js
  //     review:  {accepted} }
  const [signingForms, setSigningFormsRaw] = useState({});
  const updateSigningForm = useCallback((key, valueOrFn) => {
    setSigningFormsRaw(prev => ({
      ...prev,
      [key]: typeof valueOrFn === 'function' ? valueOrFn(prev[key]) : valueOrFn,
    }));
  }, []);

  // ── DL-E39 — step-up re-auth state (NO persistido) ───────────────────────────
  // `stepUpVerifiedUntil`: timestamp (ms) hasta el que el step-up se considera
  // fresco. `lastActivityAt`: última interacción del usuario; tras 10 min sin
  // actividad el step-up vuelve a expirar aunque la ventana absoluta no haya
  // pasado. Ambos viven SOLO en memoria — un reload exige re-verificar (más
  // seguro: nunca se persiste evidencia de "puedo ver PII" en sessionStorage).
  const [stepUpVerifiedUntil, setStepUpVerifiedUntil] = useState(0);
  // ★ 2026-08-20 — CUÁL de los dos límites va a cerrar la sesión: 'INACTIVIDAD' (se puede
  // reiniciar quedándose) o 'TECHO' (las 2 h desde que se tecleó el código; no se puede
  // reiniciar con nada). Lo dice el SERVIDOR, resuelto — aquí no se deduce restando números:
  // el cliente no echa cuentas sobre la ventana, por lo mismo que `step_up_restante_s`.
  const [stepUpCierre, setStepUpCierre] = useState('INACTIVIDAD');
  const [lastActivityAt, setLastActivityAt] = useState(() => Date.now());

  // DL-E39 ENMIENDA (gate de ENTRADA, Diego 2026-06-06): el step-up deja de ser
  // per-campo (verificar-para-ver) y pasa a ser un GATE DE ACCESO al wizard. Una
  // sesión RECUPERADA por magic-link (resume_token → expediente con PII existente)
  // exige superar el gate OTP antes de mostrar NINGÚN paso. `recoveredViaMagicLink`
  // marca exactamente esas sesiones; un arranque nuevo (/apply sin PII todavía, la
  // familia teclea+verifica su email en sesión) NO se gatea con OTP de datos.
  // Se persiste para que un reload de una sesión recuperada siga exigiendo el gate
  // (el flag NO es PII ni secreto — solo dice "esta sesión cargó datos existentes").
  const [recoveredViaMagicLink, setRecoveredViaMagicLinkRaw] = useState(
    !!session.recoveredViaMagicLink
  );
  const setRecoveredViaMagicLink = useCallback((v) => {
    setRecoveredViaMagicLinkRaw(!!v);
    saveSession({ recoveredViaMagicLink: !!v });
  }, []);

  // OTP-TRIGGER (Diego 2026-06-07): marca "ya auto-enviamos el OTP de entrada UNA
  // vez para esta sesión recuperada". Persiste en sessionStorage → solo la PRIMERA
  // recuperación auto-envía el código (req. b); un reload de la sesión recuperada o
  // una re-expiración de frescura NO re-auto-envían (req. c — el usuario pulsa "enviar
  // código"). NO es PII ni secreto. Se resetea en clearSession (logout/clear/expiry).
  const [otpAutoSentForRecovery, setOtpAutoSentForRecoveryRaw] = useState(
    !!session.otpAutoSentForRecovery
  );
  const markOtpAutoSentForRecovery = useCallback(() => {
    setOtpAutoSentForRecoveryRaw(true);
    saveSession({ otpAutoSentForRecovery: true });
  }, []);

  // ── `0º.tricies.nonies` (2026-08-22) — QUE EL CÓDIGO YA SALIÓ SOBREVIVE AL REMONTAJE ──
  // La verja (`StepUpGate`) se MONTA, auto-envía el código… y se DESMONTA un instante después,
  // porque `WizardPage` arranca su rehidratación (`needsHydration`) y `rehydrating` la tapa con
  // el loader neutro. Al volver, la segunda instancia nacía con su estado local a cero: «pulsa
  // para recibir tu código», casilla DESHABILITADA y botón «Enviar» LIBRE — con un código ya
  // volando al buzón de la familia. Tenía que pulsar para poder teclear, y ese segundo envío
  // PISA al primero en la caché del servidor (`cache.put(codeKey, …)`), así que el código que
  // ya había recibido dejaba de valer. Ése es el «da error» que describió Diego.
  //
  // El hecho «se pidió un código a las HH:MM» vive AQUÍ, fuera de la verja, para que sobreviva
  // al remontaje. Es estado de REACT, NUNCA sessionStorage, y la distinción es deliberada:
  // una RECARGA debe volver a la pantalla de «pulsa para enviar» (req. c de 2026-06-07 y la
  // fase A de `ventana-por-inactividad`), y eso solo se cumple si esto se pierde al recargar.
  // `otpAutoSentForRecovery` (arriba) responde a OTRA pregunta —«¿ya auto-enviamos una vez en
  // esta sesión recuperada?»— y por eso SÍ persiste; no se fusionan.
  const [otpEnvioEntrada, setOtpEnvioEntrada] = useState({ at: null, error: null, errorAt: null });
  const marcarOtpEntradaPedido = useCallback(() => {
    setOtpEnvioEntrada({ at: Date.now(), error: null, errorAt: null });
  }, []);
  // El fallo también tiene que sobrevivir: quien lo provoca es la instancia que se desmonta, y
  // su `setErr` local moría con ella ⇒ la familia se quedaba sin enterarse de que su código no
  // salió. Al fallar se BORRA la marca de «pedido» para que el botón se libere en el acto.
  const marcarOtpEntradaFallido = useCallback((mensaje) => {
    setOtpEnvioEntrada({ at: null, error: mensaje || '', errorAt: Date.now() });
  }, []);

  // Tick reactivo: fuerza re-render periódico para que el gate de entrada vuelva
  // a aparecer cuando expira la frescura por inactividad (isStepUpFresh() es una
  // función pura que lee Date.now(), pero sin un cambio de estado React no se
  // re-evalúa). El ticker corre cada 30s; barato y suficiente (la ventana es 10min).
  const [, setFreshnessTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setFreshnessTick(n => n + 1), 30 * 1000);
    return () => clearInterval(id);
  }, []);

  // ── LA ACTIVIDAD REAL REINICIA EL CONTADOR (Diego, 2026-08-20) ─────────────────
  // «Cada acción del usuario debe reiniciar el contador de 10 minutos». Un clic, una
  // tecla o un cambio de paso pasan por aquí.
  //
  // Y lo hace PIDIÉNDOSELO AL SERVIDOR, no estirando el espejo local: quien manda sigue
  // siendo la marca server-side, y el cliente solo refleja lo que le contestan. Estirar
  // el espejo por su cuenta es justo lo que producía el candado stale de #30 (la UI
  // desbloqueada más allá de lo que el backend honra).
  //
  // ⛔ NO LO LLAMA NINGÚN TEMPORIZADOR. Ni el pulso de admisión, ni el ticker de
  // frescura, ni un `setInterval`: eso sería SEC-STEPUP (#55) otra vez —una pestaña
  // abandonada sin nadie delante quedándose viva—. Solo eventos de una persona.
  //
  // FRENO de un minuto: sin él habría una llamada por pulsación. Un minuto es
  // holgadísimo frente a los 10 de la ventana (quien está activo la reinicia ocho veces
  // antes de que el aviso llegue a salir).
  //
  // ⛔ CON LA EXCEPCIÓN QUE LO HACE ÚTIL: dentro de la zona de aviso (los últimos dos
  // minutos) NO se frena nada. Es justo cuando la familia está diciendo «sigo aquí», y
  // tragarse ESA pulsación por un freno la echaría de su solicitud teniendo la mano en la
  // pantalla. Fuera de esa zona, el freno vale y no se nota; dentro, cada gesto cuenta —
  // y son a lo sumo un par de llamadas, porque la primera devuelve la ventana entera.
  const ultimoRefresco = useRef(0);
  const refrescandoVentana = useRef(false);
  // Espejos síncronos de lo que necesita el refresco. Se usan refs (y no las variables de
  // estado) para que `touchActivity` sea ESTABLE: se lo pasan por props unas cuantas
  // pantallas, y re-crearlo en cada cambio de estado remontaría sus manejadores.
  const resumeTokenRef = useRef(null);
  const stepUpVerifiedUntilRef = useRef(0);
  const recoveryNonceRef = useRef(null);
  const recoveredEmailRef = useRef(null);
  // 0º.tricies.quater (Diego, 2026-08-22) — «Sigo aquí» pulsado no hacía nada VISIBLE
  // cuando el techo estaba cerca: el refresco SÍ viajaba y SÍ extendía, pero por un margen
  // que a simple vista es imperceptible (el contador sigue bajando igual, 1 s por 1 s), y
  // hasta que ESE clic no vuelve con respuesta, `stepUpCierre` sigue con el valor de la
  // verificación original — así que el botón se ofrece como si fuera a servir de algo
  // aunque el techo ya lo haya vaciado de sentido. Estos DOS estados son el «acuse de
  // recibo» que le faltaba al botón: `refrescoEnVuelo` (para que se vea que el clic se
  // registró, aunque el número apenas se mueva) y `refrescoUltimoFallo` (para el caso — ya
  // tolerado por diseño — en que el fallo NO es STEPUP_REQUIRED y hoy se traga en silencio;
  // aquí solo se INFORMA, nunca se cierra el asistente por ello).
  const [refrescoEnVuelo, setRefrescoEnVuelo] = useState(false);
  const [refrescoUltimoFallo, setRefrescoUltimoFallo] = useState(false);
  // Secuencia de la pulsación EN VUELO. No se aborta el viaje real (podría seguir
  // extendiendo la ventana de verdad, y perderlo sin necesidad sería peor que esperar de
  // más): lo que hace el plazo propio es dejar de BLOQUEAR el botón por él. Una pulsación
  // posterior sube la secuencia, y la respuesta tardía de la anterior ya no toca el
  // acuse de recibo (`refrescoEnVuelo`/`refrescandoVentana`) de la nueva — solo aplica su
  // resultado sobre la ventana, que es siempre válido aunque llegue tarde.
  const refrescoSeqRef = useRef(0);
  const touchActivity = useCallback(() => {
    const ahora = Date.now();
    setLastActivityAt(ahora);
    if (!resumeTokenRef.current) return;
    // Sin ventana viva no hay nada que reiniciar: la puerta ya está cerrada y quien
    // manda es el código. Pedir un refresco aquí solo sería una llamada a un rechazo.
    if (!(stepUpVerifiedUntilRef.current && ahora < stepUpVerifiedUntilRef.current)) return;
    if (refrescandoVentana.current) return;
    const restanteS = Math.round((stepUpVerifiedUntilRef.current - ahora) / 1000);
    if (restanteS > REFRESCO_UMBRAL_S) return;      // sobra ventana: no hay nada que reiniciar
    const enZonaDeAviso = restanteS <= AVISO_ANTES_S;
    if (!enZonaDeAviso && ahora - ultimoRefresco.current < REFRESCO_MINIMO_MS) return;
    ultimoRefresco.current = ahora;
    refrescandoVentana.current = true;
    setRefrescoEnVuelo(true);
    setRefrescoUltimoFallo(false);
    const miSeq = ++refrescoSeqRef.current;
    const esLaVigente = () => refrescoSeqRef.current === miSeq;
    const propioPlazo = setTimeout(() => {
      // Sigue sin contestar pasado el plazo propio: se suelta el botón y se DICE que no
      // se pudo comprobar a tiempo — nunca se da la ventana por perdida (eso solo lo
      // decide STEPUP_REQUIRED) ni se inventa un «sí» que el servidor no ha dado.
      if (!esLaVigente()) return;
      refrescandoVentana.current = false;
      setRefrescoEnVuelo(false);
      setRefrescoUltimoFallo(true);
      log.warn(`step-up: sin respuesta a los ${REFRESCO_SIGO_AQUI_TOPE_MS} ms propios — se libera el botón`);
    }, REFRESCO_SIGO_AQUI_TOPE_MS);
    refrescarVentana(resumeTokenRef.current, {
      n: recoveryNonceRef.current, recoveredEmail: recoveredEmailRef.current,
    })
      .then((r) => {
        clearTimeout(propioPlazo);
        const s = Number(r && r.step_up_restante_s) || 0;
        setStepUpVerifiedUntil(Date.now() + (s > 0 ? s * 1000 : STEPUP_WINDOW_MS));
        if (r && r.step_up_cierre) setStepUpCierre(r.step_up_cierre);
        // Llegó tarde (después del plazo propio) pero SÍ cuadró: si nadie ha vuelto a
        // pulsar desde entonces, se retira el aviso de «no se pudo» que el plazo dejó.
        if (esLaVigente()) setRefrescoUltimoFallo(false);
      })
      .catch((e) => {
        clearTimeout(propioPlazo);
        // El servidor dice que ya no hay ventana que estirar → se re-sincroniza el
        // espejo a «caducado» y el gate de entrada se cierra para TODA la UI, en vez de
        // dejar una pantalla abierta que el siguiente guardado va a rechazar igual.
        if (/STEPUP_REQUIRED/.test(String((e && (e.code || e.message)) || ''))) {
          setStepUpVerifiedUntil(0);
          log.warn('step-up: la ventana ya no se puede reiniciar — hace falta el código');
          return;
        }
        // Cualquier otro fallo (red, servidor caído) NO toca el espejo: un corte de red
        // no es motivo para echar a nadie de su solicitud. Pero SÍ se informa — antes se
        // tragaba en silencio y el clic parecía no haber hecho nada.
        if (esLaVigente()) setRefrescoUltimoFallo(true);
      })
      .finally(() => {
        // Si ya hay una pulsación MÁS NUEVA en vuelo, su propio acuse de recibo manda:
        // tocarlo aquí desbloquearía el botón por un viaje que no es el suyo.
        if (!esLaVigente()) return;
        refrescandoVentana.current = false;
        setRefrescoEnVuelo(false);
      });
  }, []);

  // Tras un verifyEmail({stepup:true}) OK → step-up fresco durante 10 min.
  //
  // 2026-08-20 — EL TIEMPO QUE QUEDA LO MANDA QUIEN LO SABE. Si el servidor reporta
  // `step_up_restante_s`, se usa ESE; los 10 min locales son solo el respaldo para una
  // respuesta que aún no lo traiga. Antes el cliente echaba su propia cuenta y divergía
  // de la del servidor (es el defecto que #30 documentó: tras un F5 a mitad de ventana
  // el espejo local sobrevivía más que la marca real). Y el aviso de los dos minutos se
  // pinta sobre este número, así que tiene que ser el de verdad, no una estimación.
  const markStepUpFresh = useCallback((restanteS, cierre) => {
    const now = Date.now();
    const ms = (Number(restanteS) > 0) ? Number(restanteS) * 1000 : STEPUP_WINDOW_MS;
    setStepUpVerifiedUntil(now + ms);
    setStepUpCierre(cierre || 'INACTIVIDAD');
    setLastActivityAt(now);
    log.success(`step-up: verificación fresca registrada (${Math.round(ms / 1000)} s)`);
  }, []);

  // #30 (lock proactivo, post-#55): revoca el espejo LOCAL de frescura. El servidor es
  // la verdad de la ventana DURA; el cliente solo conoce el booleano `step_up_fresh`
  // (sin remaining_s), así que tras un F5 a mitad de ventana el espejo local puede
  // sobrevivir más que la marca server-side. Cuando el servidor rechaza con
  // STEPUP_REQUIRED, esto re-sincroniza el espejo a "expirado" → el ticker de 30s
  // re-renderiza y el gate de entrada (mustPassEntryGate) se cierra para TODA la UI
  // PII, no solo para el save que falló. NUNCA extiende — solo revoca (anti-sliding).
  const revokeStepUpFresh = useCallback(() => {
    setStepUpVerifiedUntil(prev => {
      if (!prev) return prev;              // ya revocada: ni re-render ni registro de más
      log.warn('step-up: frescura revocada (el servidor la rechazó, o se agotó la cuenta atrás)');
      return 0;
    });
  }, []);

  // ★ 2026-09-22 — SINCRONIZAR el espejo con lo que el servidor YA está diciendo en una
  // lectura que de todas formas iba a llegar (`getAdmissionState`, desde el pulso).
  //
  // El defecto que cierra: `step_up_restante_s` y `step_up_cierre` viajan en esa respuesta
  // y el pulso los TIRABA. `stepUpCierre` solo se actualizaba en `markStepUpFresh`
  // (hidratación / verificación del código) y en el `.then` del refresco ⇒ si ningún «sigo
  // aquí» volvía, el cartel seguía ofreciendo el botón aunque el techo de 2 h ya lo hubiera
  // vaciado de sentido: prometiendo algo que no puede dar, que es justo lo que el modo
  // TECHO existe para evitar.
  //
  // ⛔ NO ES DESLIZAR LA VENTANA (SEC-STEPUP #55), y por eso SOLO PUEDE ACORTAR:
  //   · el tope que se aplica es `ahora + restante_s`, medido cuando la respuesta LLEGA;
  //   · se toma el MÍNIMO con lo que el espejo ya creía, así que esta función jamás puede
  //     hacer que el espejo afirme más tiempo del que afirmaba antes — ni más del que el
  //     servidor acaba de decir. Sin ese mínimo, una respuesta que tardase en volver
  //     movería el vencimiento hacia adelante por el mero hecho de haber viajado.
  //   · con el espejo ya a cero NO se resucita nada: se sale sin tocarlo.
  // Quien EXTIENDE sigue siendo `refrescarVentana` («sigo aquí»), y quien lo autoriza sigue
  // siendo el servidor; `getAdmissionState_` LEE la marca y jamás llama a
  // `_extenderVentanaStepUp_` — lo vigila `comprobar-verja-publica.mjs`.
  //
  // ⛔ Y NO SE FUERZA NINGUNA LLAMADA NUEVA: se aprovecha la respuesta que ya llega. El
  // pulso es de dos etapas a propósito (`getLiveStateVersion` barato; el detalle solo
  // cuando la versión sube), y pedir el detalle por el reloj reabriría lo que `0º.octies`
  // cerró.
  //
  // ⚠️ LÍMITE HONESTO: como el detalle solo se pide cuando SUBE la versión del expediente,
  // con una solicitud quieta el modo de cierre puede seguir tardando en corregirse. Traerlo
  // por la llamada barata (`getLiveStateVersion`) tocaría el servidor y NO es de este
  // cambio.
  const sincronizarVentanaStepUp = useCallback((restanteS, cierre) => {
    if (cierre) setStepUpCierre(cierre);
    const s = Number(restanteS);
    if (!Number.isFinite(s)) return;              // el servidor no lo dijo → no se inventa
    const tope = Date.now() + Math.max(0, s) * 1000;
    setStepUpVerifiedUntil(prev => {
      if (!prev) return prev;                     // sin espejo vivo no se resucita nada
      return Math.min(prev, tope);                // SOLO acorta — nunca estira
    });
  }, []);

  // True si el step-up sigue fresco. ★ SEC-STEPUP: ventana DURA (no deslizante):
  // `stepUpVerifiedUntil` se fija una sola vez en markStepUpFresh (OTP/gracia) y
  // caduca a los 10 min sin extensión por uso — espejo EXACTO del servidor. Función
  // pura (lee Date.now()). El gate de entrada (WizardPage) deriva su candado de esto,
  // que a su vez se siembra SOLO del `step_up_fresh` que el servidor reporta.
  const isStepUpFresh = useCallback(() => {
    const now = Date.now();
    return !!stepUpVerifiedUntil && now < stepUpVerifiedUntil;
  }, [stepUpVerifiedUntil]);

  const [recoveredEmail, setRecoveredEmailRaw] = useState(session.recoveredEmail || null);
  const setRecoveredEmail = useCallback((e) => {
    const v = e ? String(e).toLowerCase().trim() : null;
    setRecoveredEmailRaw(v);
    saveSession({ recoveredEmail: v });
  }, []);

  // IDENTITY-FROM-LINK (2026-06-11): `recoveryNonce` = el `n` del magic link (email_id del
  // guardian, opaco). Es la VÍA CANÓNICA de identidad: la identidad viaja en el enlace, no
  // en el cliente. Se persiste en sessionStorage para SOBREVIVIR a F5/incógnito (tras la
  // limpieza KAL-7 de la URL, `n` ya no está en la barra → debe vivir en sessionStorage).
  // NO es un secreto bearer (no autoriza nada por sí solo; el backend lo valida contra el
  // grupo del resume_token, KAL-4/5). El frontend lo reenvía en hydrate + actos de firma.
  const [recoveryNonce, setRecoveryNonceRaw] = useState(session.recoveryNonce || null);
  const setRecoveryNonce = useCallback((n) => {
    const v = n ? String(n).trim() : null;
    setRecoveryNonceRaw(v);
    saveSession({ recoveryNonce: v });
  }, []);

  // ⭐ 0º.vicies.sexies (Diego, 2026-08-21) — LA FORMA DE PAGO MARCADA EN EL PASO 7 VIVE
  // SOLO EN EL NAVEGADOR. Cita literal: *«Se supone que la presentación de pagos es
  // meramente informativa. Ni siquiera va a ir en la hoja de resumen… Se puede guardar en
  // la memoria del navegador, pero ya está.»* Las tarjetas de «¿Cómo quedarían las cuotas?»
  // son un VISOR para comparar, no un formulario que deje constancia: la elección EN FIRME
  // es la del paso 8 (`enr.wizardApplyModality`, sobre la suscripción borrador), que es la
  // que se aplica y se firma — y ésa NO se toca.
  //
  // Es `{ [template_id]: modality_id }`: un solicitante puede tener varios planes a la vez
  // (cuota + comedor + permanencia) y cada uno lleva la suya.
  //
  // Se persiste con el MISMO mecanismo de sesión que el resto del estado del asistente
  // (`saveSession`, molde verbatim de `recoveryNonce` justo arriba) para que un F5 no borre
  // la marca. ⚠️ Degrada sin romper: si el navegador no deja escribir (modo privado,
  // almacenamiento bloqueado), `saveSession` se lo traga y la marca simplemente no
  // sobrevive al F5 — NUNCA un error delante de la familia. No hay ni un viaje al servidor.
  const [formaDePagoMarcada, setFormaDePagoMarcadaRaw] = useState(session.formaDePagoMarcada || {});
  const setFormaDePagoMarcada = useCallback((templateId, modalityId) => {
    if (!templateId || !modalityId) return;
    setFormaDePagoMarcadaRaw(prev => {
      const next = { ...(prev || {}), [templateId]: modalityId };
      saveSession({ formaDePagoMarcada: next });
      return next;
    });
  }, []);

  // Espejos síncronos para `touchActivity` (ver su declaración): un solo sitio los pone
  // al día, para que no puedan divergir de las variables de estado que reflejan.
  useEffect(() => { resumeTokenRef.current = resumeToken; }, [resumeToken]);
  useEffect(() => { stepUpVerifiedUntilRef.current = stepUpVerifiedUntil; }, [stepUpVerifiedUntil]);
  useEffect(() => { recoveryNonceRef.current = recoveryNonce; }, [recoveryNonce]);
  useEffect(() => { recoveredEmailRef.current = recoveredEmail; }, [recoveredEmail]);

  // ── LA ACTIVIDAD, ESCUCHADA DE UNA VEZ Y EN TODA LA APLICACIÓN ─────────────────
  // Diego: «clic, pasando de pantallas, etc.». Antes solo contaba el clic DENTRO del
  // contenido de algunos pasos (`StepShell`, Step2, Step4, Step6), así que teclear en un
  // campo, pulsar «Siguiente» o moverse por la cabecera no reiniciaba nada. Se escucha en
  // el documento, en fase de captura, y de forma pasiva: no interfiere con ningún gesto.
  //
  // ⛔ Los eventos son de una PERSONA a propósito (clic, tecla, gesto táctil). Nada de
  // temporizadores, `visibilitychange` ni `focus`: una pestaña que vuelve al primer plano
  // sola no es actividad, y contarla sería SEC-STEPUP (#55) por la puerta de atrás.
  useEffect(() => {
    const eventos = ['pointerdown', 'keydown'];
    const oyente = () => touchActivity();
    eventos.forEach(e => document.addEventListener(e, oyente, { capture: true, passive: true }));
    return () => eventos.forEach(e => document.removeEventListener(e, oyente, { capture: true }));
  }, [touchActivity]);

  const setEnrollmentGroupId = useCallback((id) => {
    setEnrollmentGroupIdRaw(id);
    saveSession({ enrollmentGroupId: id });
  }, []);
  const setResumeToken = useCallback((tok) => {
    setResumeTokenRaw(tok);
    saveSession({ resumeToken: tok });
  }, []);
  const setCurrentStep = useCallback((step) => {
    log.info('[DBG nav] setCurrentStep', { step });   // DBG-SESSION: rastro de TODA navegación/salto
    setCurrentStepRaw(step);
    saveSession({ currentStep: step });
  }, []);

  // Clear session when enrollment group is submitted
  const clearSession = useCallback(() => {
    try { sessionStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
    setEnrollmentGroupIdRaw(null);
    setResumeTokenRaw(null);
    setCurrentStepRaw(0);
    setStepData(initialStepData);
    setRecognitionRaw({ matched: false, persons: [] });
    setCompletedStepsRaw(new Set());
    setSavedBaseline(initialStepData);
    setIsSubmittedRaw(false);
    setAdmissionState(null);
    setSigningContext(null);
    setRecoveredEmailRaw(null);
    setRecoveryNonceRaw(null);
    setStepUpVerifiedUntil(0);
    setLastActivityAt(Date.now());
    setRecoveredViaMagicLinkRaw(false);
    setOtpAutoSentForRecoveryRaw(false);
    setOtpEnvioEntrada({ at: null, error: null, errorAt: null });
    guardadosFallidosRef.current.vaciar(); // eran de ESA solicitud: reenviarlos sería con un enlace cerrado
    neaeSinAceptarRef.current.clear();
    setSigningFormsRaw({}); // REBUILD-8-11: el input de firma muere con la sesión
    setReviewConfirmadosLocalesRaw({}); // y las lecturas confirmadas: son de ESA solicitud
    // WIZARD-PERF-CACHE-SKELETON: el catálogo cacheado de preguntas NUNCA debe
    // sobrevivir al ciclo de auth — purgar al limpiar sesión (logout/clear/expiry).
    purgeQuestionsCache();
    // STEP10-VIEWER: revocar los object URLs del paquete contractual + purgar la capa
    // de bytes. Es el ÚNICO punto (junto con el unmount del provider) donde se revoca.
    revokeDocumentCache();
  }, [revokeDocumentCache]);

  /**
   * True if the step's current data differs from what was last saved to the
   * backend (or last hydrated from a resume). Used by WizardPage.handleNext
   * to skip redundant saveStep round-trips when the user clicks Next without
   * changing anything.
   *
   * Implementation: deep equality via JSON.stringify. Sufficient for the
   * step data shapes (plain objects, arrays of plain objects, primitives —
   * no Dates / functions / Symbols). On parse-equal-but-encode-different
   * edge cases (e.g. property reordering during normalisation) the dirty
   * check returns TRUE, which is a false positive — benign, we just do
   * an unnecessary save. Worst case is the current behaviour.
   */
  // `data` is optional: if provided, compare it directly against the baseline
  // (avoids the React batching problem where updateStep() and onNext() are called
  // in the same tick — the state update hasn't committed yet, so stepData[stepKey]
  // would still be stale). Callers that have the fresh data should always pass it.
  const isStepDirty = useCallback((stepKey, data) => {
    try {
      const cur  = data !== undefined ? data : stepData[stepKey];
      const base = savedBaseline[stepKey];
      const curStr  = JSON.stringify(cur);
      const baseStr = JSON.stringify(base);
      if (curStr !== baseStr) {
        // ── Debug: find and log ALL field differences ──────────────────────────
        if (Array.isArray(cur) && Array.isArray(base)) {
          const diffs = [];
          for (let i = 0; i < Math.max(cur.length, base.length); i++) {
            const a = cur[i], b = base[i];
            if (JSON.stringify(a) !== JSON.stringify(b)) {
              const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
              for (const k of keys) {
                if (JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k])) {
                  diffs.push({ idx: i, key: k, cur: a?.[k], base: b?.[k] });
                }
              }
            }
          }
          log.warn(`[dirty] step=${stepKey} (array, ${diffs.length} diff(s))`, {
            diffs,
            cur_length: cur.length,
            base_length: base.length,
            cur_full: cur,
            base_full: base,
          });
        } else if (cur && base && typeof cur === 'object' && !Array.isArray(cur) && typeof base === 'object' && !Array.isArray(base)) {
          const keys = new Set([...Object.keys(cur), ...Object.keys(base)]);
          const diffs = {};
          for (const k of keys) {
            if (JSON.stringify(cur[k]) !== JSON.stringify(base[k])) {
              diffs[k] = { cur: cur[k], base: base[k] };
            }
          }
          log.warn(`[dirty] step=${stepKey} (object, ${Object.keys(diffs).length} diff(s))`, {
            diffs,
            cur_full: cur,
            base_full: base,
          });
        } else {
          log.warn(`[dirty] step=${stepKey} type/value mismatch`, {
            cur_type: typeof cur, cur_isArray: Array.isArray(cur), cur_full: cur,
            base_type: typeof base, base_isArray: Array.isArray(base), base_full: base,
          });
        }
        return true;
      }
      log.debug(`[clean] step=${stepKey} — not dirty, skip save`);
      return false;
    } catch (e) {
      log.error(`isStepDirty: exception for step=${stepKey}`, { message: e.message });
      return true; // err on the side of saving
    }
  }, [stepData, savedBaseline]);

  /**
   * Stamps `savedData` into the saved-baseline for `stepKey` so the next
   * isStepDirty() call returns false. Call this AFTER a successful saveStep
   * round-trip, passing the exact data that was sent to the backend.
   *
   * Do NOT read from stepData[stepKey] here — the save is async and
   * markStepSaved is captured in a closure at save-launch time. By the time
   * the await resolves, stepData may have advanced via updateStep() batching,
   * so stepData[stepKey] would be stale relative to what was actually saved.
   */
  const markStepSaved = useCallback((stepKey, savedData) => {
    log.success(`markStepSaved: ${stepKey}`, savedData);
    setSavedBaseline(prev => ({ ...prev, [stepKey]: savedData }));
  }, []);

  const updateStep = useCallback((stepKey, data) => {
    const esFuncion = typeof data === 'function';   // recibe lo que hay ahora y devuelve lo nuevo
    log.debug(`updateStep: ${stepKey}`, esFuncion ? undefined : data);
    setStepData(prev => ({ ...prev, [stepKey]: esFuncion ? data(prev[stepKey]) : data }));
  }, []);

  const hydrateFromResume = useCallback((data, opts) => {
    setHidratacionSeq(n => n + 1);   // DL-E63 — remonta el paso para que el cambio SE VEA
    // ⭐ DL-E63 — `conservarNavegacion` es lo ÚNICO que distingue el refresco de mitad de
    // sesión de la hidratación de ENTRADA. Esta función decide, al final, EN QUÉ PASO
    // aterriza la familia — correcto al entrar, y **destructivo a media sesión**: medido con
    // el recorrido `cambio-del-colegio-se-dice`, el refresco saltaba a la familia al último
    // paso verificado y la pantalla quedaba sin un solo campo (`valores: []`). Con la bandera
    // se aplica **todo el dato** y **no se toca la navegación**.
    // ⛔ NO es un segundo lector ni un segundo aplicador: es LA MISMA función, con la única
    // decisión que no vale a media sesión desactivada.
    // Post-DL-E15 shape: { group, enrollments[], persons[], relations[], ... }
    // Legacy shape (transitional): { application, persons[], relations[], ... }
    const group = data.group || data.application;
    setEnrollmentGroupId(group.enrollment_group_id || group.application_id);
    setResumeToken(group.resume_token);
    // DL-E39 gate de entrada: esta sesión cargó PII existente (recuperación por
    // magic-link, o rehidratación tras reload de una sesión ya recuperada). Marca
    // que el wizard debe quedar tras el gate OTP hasta que se verifique un código
    // fresco. NO marcamos step-up fresco aquí — el gate se muestra precisamente
    // porque isStepUpFresh() es false al recuperar.
    setRecoveredViaMagicLink(true);
    // Magic-link grace (UX): si el backend consumió un nonce single-use válido (<10
    // min del envío), devuelve step_up_fresh=true → el inbox ya está probado por ESE
    // envío, así que NO exigimos OTP: marcamos step-up fresco (pasa el gate de
    // entrada) y marcamos el auto-send como ya hecho (no dispares el OTP proactivo).
    // Si step_up_fresh es false (link >10 min, reusado, sin nonce, o filtrado/KAL-7),
    // NO tocamos nada → el gate OTP normal se aplica.
    // WIZARD-GATE-ORDER (diagnóstico, 2026-06-09): registra SIEMPRE el valor recibido
    // de step_up_fresh (incluido false) para verificar en el DevLogger si la frescura
    // (B) vuelve true dentro de los 10 min. Solo log, no cambia ninguna rama de lógica.
    log.info('hydrateFromResume: step_up_fresh recibido', { step_up_fresh: !!data.step_up_fresh });
    if (data.step_up_fresh) {
      markStepUpFresh(data.step_up_restante_s, data.step_up_cierre);
      markOtpAutoSentForRecovery();
      log.info('hydrateFromResume: magic-link grace activa (nonce válido <10min) — sin OTP');
    }

    // WIZARD-GATES BUG 1 — aterrizaje con esqueleto PII-gated.
    // Cuando el backend devuelve pii_gated:true + step_up_fresh:false, los datos de
    // personas/relaciones/admission vienen VACÍOS (skeleton). Si procesáramos el landing
    // aquí, computaríamos submitted=false + target=1 con datos fantasma, aterrizando en
    // el Step 1 con el wizard vacío ANTES del gate OTP. El estado mínimo ya está listo
    // (enrollmentGroupId + resumeToken + recoveredViaMagicLink=true) para que el
    // StepUpGate de WizardPage funcione. El aterrizaje REAL ocurre en el re-hydrate
    // post-OTP donde los datos son completos. Salir aquí sin tomar ninguna decisión
    // de landing ni de stepData.
    if (data.pii_gated && !data.step_up_fresh) {
      log.info('hydrateFromResume: pii_gated=true — skip landing, esperando OTP', { pii_gated: true });
      return;
    }
    // The magic link token itself proves email ownership — treat as verified regardless
    // of the email_confirmed DB flag (which may lag or not have been written yet).
    const persons   = data.persons   || [];
    // ⚠️ AQUÍ DECÍA «the backend always inserts 2 rows per relation pair (forward +
    // inverse)» y eso es FALSO desde DL-S45 (2026-08-21): el KMS escribe UNA fila por
    // vínculo y el sentido se invierte AL PINTAR. Desde `0º.septvicies` (2026-08-22) el
    // asistente tampoco manda la invertida.
    //
    // ⛔ Pero el plegado se QUEDA, y no es inercia: hay pares REALES ya guardados en dos
    // filas (medido el 2026-08-22 con `manual_diagParejasDeVinculos`: 216 parejas con su
    // espejo vivo). Esas filas no se tocan —son datos del colegio— así que una familia que
    // vuelve a su solicitud sigue recibiendo DOS filas del mismo par, y sin plegarlas el
    // `savedBaseline` tendría más entradas que lo que `Step3Relations` produce ⇒
    // dirty-check positivo permanente y un guardado espurio en cada navegación.
    //
    // `pair_id` YA NO SE ESCRIBE (DL-S45) ⇒ para todo lo creado desde entonces manda el
    // respaldo: la clave canónica de los dos extremos ORDENADOS, que colapsa igual el
    // sentido directo y el inverso. Se conserva el `pair_id` por delante solo para las
    // filas viejas que sí lo llevan.
    const guardianIds = new Set(persons.filter(p => p.person_type_id === 'guardian').map(p => p.person_id));
    const relationsRaw = data.relations || [];
    const relByPair = {};
    relationsRaw.forEach(r => {
      const key = r.pair_id || [r.from_person_id, r.to_person_id].sort().join('__');
      if (!relByPair[key]) {
        relByPair[key] = r;
      } else {
        // Prefer the row whose from_person_id is a guardian
        if (guardianIds.has(r.from_person_id) && !guardianIds.has(relByPair[key].from_person_id)) {
          relByPair[key] = r;
        }
      }
    });
    // Strip AppSheet system column _RowNumber (changes between API calls, has no
    // semantic meaning for the enrollment data). Without stripping, the dirty check
    // always returns true for relations because _RowNumber in the baseline (set at
    // resume time) can differ from the row reference Step3 finds in existing data.
    // Sort by relation_id so the baseline order is deterministic regardless of the
    // AppSheet API response order, which may differ from Step3's buildInitialRelations
    // output order (guardians × applicants from persons array).
    // Also filter to only relations where BOTH persons exist in the current persons
    // list — ghost persons from previous sessions (deleted/replaced) inflate the
    // baseline count vs what buildInitialRelations produces, causing a permanent
    // false-positive dirty check on every resume.
    const personIds = new Set(persons.map(p => p.person_id).filter(Boolean));
    // eslint-disable-next-line no-unused-vars
    const relations = Object.values(relByPair)
      .filter(r => {
        const fromId = r.from_person_id || r.guardian_person_id;
        const toId   = r.to_person_id   || r.applicant_person_id;
        return personIds.has(fromId) && personIds.has(toId);
      })
      .map(({ _RowNumber, ...r }) => r)
      .sort((a, b) => (a.relation_id || '').localeCompare(b.relation_id || ''));
    // Backend returns qbResponses as `responses`; recFiles as `documents`.
    const responsesRaw = data.responses || [];
    // Step5Questions tracks responses as a dict { "${question_id}__${respondent_id}": responseText }
    // while the backend stores/returns them as an array. Normalize here so savedBaseline.questions
    // matches the shape Step5 sends via onNext — preventing a permanent false-positive dirty check.
    const responsesDict = {};
    responsesRaw.forEach(r => {
      if (r.question_id) responsesDict[`${r.question_id}__${r.respondent_id || ''}`] = r.response_text || '';
    });
    const documents = data.documents || [];
    const hydrated = {
      email: {
        // `0º.tricies.vicies.octies` (2026-08-26, Diego) — «Debe ser siempre el email de la
        // persona que accede, no el email desde el que se inicia la primera solicitud».
        // `data.recovered_email` es la identidad YA RESUELTA server-side del propio enlace
        // (`n`), calculada en `hydrateSession_` (backend/Code.js) — nunca del cliente. Sin
        // discriminador (recarga sin `n`, o el propio tutor 1) el servidor la hace caer al
        // MISMO `group.primary_email`, así que el `||` de abajo es el único fallback real.
        primary_email:      data.recovered_email     || group.primary_email      || '',
        verified:           true,
        // group.desired_start_date is ISO (normalizeDate_ applied in resumeSession_).
        // Seeding here lets Step7Review display the date correctly on resume, and
        // ensures startType detection in Step1Email ('YYYY-09-01'.slice(5,10)==='09-01')
        // works without requiring the family to re-enter the date.
        desired_start_date: group.desired_start_date || '',
        // program_id is NOT stored here — Step1Email initialises selectedProgramId
        // via useState('') and the useEffect auto-selects the single program from
        // fetchLookups(). savedBaseline.application.program_id (seeded below) is
        // what isStepDirty compares against, and that is already correct.
      },
      application: {
        // desired_start_date is staged to enrEnrollmentGroups at saveStep time
        // (backend normalizeDate_ → ISO). resumeSession_ also returns it as ISO
        // via group.desired_start_date. fetchLookups now returns period_starts_on
        // in ISO too, so effectiveDate from Step1Email will always be ISO → match.
        desired_start_date: group.desired_start_date || '',
        program_id:         group.program_id         || '',
      },
      // P89 — normalize Y/N booleans to native booleans so savedBaseline matches
      // the shape that preparePersonForUI (Step2) and buildInitialRelations (Step3)
      // produce. Without this, isStepDirty sees false !== "Y" on every navigation
      // and fires spurious saveStep calls even when nothing changed.
      // Fix saves espurios (Diego 2026-06-12): sembrar con la MISMA forma que el
      // Step 2 produce (preparePersonForUI — flats de nationality/id, _record_ids,
      // alias email/phone, booleanos) → stepData y baseline idénticos → el
      // dirty-check solo dispara con EDICIONES reales. Subsume el normYN parcial
      // previo (que arreglaba esta misma clase solo para booleanos).
      persons: preparePersonsForUI(persons),
      // ⭐ D121 (2026-08-27) — el NOMBRE del otro tutor, SOLO para el reparto de pagos.
      // ⛔ Viaja en SU PROPIA clave, FUERA de `persons`, y con DOS campos: `person_id` y
      // `display_name`. Ni correo, ni teléfono, ni documento, ni fecha de nacimiento, ni
      // dirección — el tope lo fija D121 y lo aplica el KMS (`enr_wizardOtrosPagadores_`).
      // ⛔ Está separado A PROPÓSITO: mezclarlo en `persons` haría que el otro tutor
      // apareciera en el paso 2, en los vínculos y en la salud. Fuera del reparto de pagos,
      // el otro tutor SIGUE SIN EXISTIR (DL-E49 §2, que no se afloja).
      otrosPagadores: Array.isArray(data.otros_pagadores) ? data.otros_pagadores : [],
      // ── LOS DOS EXTREMOS, TAMBIÉN EN LO YA GUARDADO (`0º.duodetricies`) ────────────
      // El ÚNICO escritor descarta EN SILENCIO todo vínculo que no traiga `person_id_a`
      // y `person_id_b` (`enr_persistRelations_`, `kis-app kms-server/enr/wizard-gateway.gs`:
      // `if (!r || !r.person_id_a || !r.person_id_b) return;`). La hidratación del KMS NO
      // los manda: proyecta `guardian_person_id`/`applicant_person_id` ENCIMA de
      // `from_person_id`/`to_person_id` (`enr/wizard-datalayer.gs`), y ninguno de esos
      // cuatro nombres es el que el escritor mira.
      //
      // Resultado medido el 2026-08-22: un vínculo que viene de la hidratación se
      // reenviaba sin los dos identificadores, así que **editar el tipo o la custodia de
      // un vínculo YA GUARDADO no llegaba a escribirse nunca** — la familia corregía
      // «madre» por «tutora legal», le daba a continuar, la pantalla no protestaba y el
      // cambio se perdía. Los vínculos NUEVOS sí se guardaban, porque
      // `buildInitialRelations` (`steps/Step3Relations.jsx`) sí se los pone a ésos.
      //
      // ⛔ SE REPONE AQUÍ Y EN UN SOLO SITIO, y este sitio no es casual: es el que ya
      // existe para sembrar la hidratación **con la misma forma que produce el paso 3**
      // (ver el comentario de `persons`, justo arriba). Reponerlos al enviar dejaría el
      // `savedBaseline` con dos campos MENOS que el envío ⇒ dirty-check positivo
      // permanente y un guardado espurio por sesión, que es la clase de defecto que ese
      // comentario documenta. Y reponerlos en los dos lados serían dos criterios sobre el
      // mismo dato, que es lo que la regla del código-de-oro prohíbe.
      //
      // ⛔ EL ORDEN ES PARTE DEL DATO Y SE CONSERVA VERBATIM: `a` = `from`, `b` = `to`.
      // El escritor identifica la fila por la terna `(expediente, a, b)`
      // (`enr_upsertRelation_`), así que invertir los extremos no actualizaría la fila:
      // **crearía una NUEVA**, que es justo el duplicado que DL-S45 vino a cerrar. Por eso
      // se derivan de la PROPIA fila y nunca de las personas del bucle que la encontró.
      //
      // Sin ningún extremo reconocible no se inventa nada: la fila sale como entró y el
      // escritor la descarta igual que hoy — su guarda es legítima (KAL-4 / pertenencia:
      // una fila sin sujetos no se escribe) y NO se toca.
      relations: relations.map(r => ({
        ...r,
        person_id_a:             r.person_id_a || r.from_person_id || r.guardian_person_id  || undefined,
        person_id_b:             r.person_id_b || r.to_person_id   || r.applicant_person_id || undefined,
        is_custodial:            normYN(r.is_custodial),
        is_pick_up_authorized:   normYN(r.is_pick_up_authorized),
        is_school_rep:           r.is_school_rep           !== undefined ? normYN(r.is_school_rep)           : r.is_school_rep,
        is_emergency_contact:    r.is_emergency_contact    !== undefined ? normYN(r.is_emergency_contact)    : r.is_emergency_contact,
      })),
      health: persons.filter(p => p.person_type_id === 'applicant').map(p => ({
        person_id: p.person_id,
        allergies: p.allergies || [],
        dietary:   p.dietary   || [],
        medical:   p.medical   || [],
      })),
      // NEAE staging (Paso 4 "Salud y apoyo"). Espejo de la hidratación de salud:
      // el backend adjunta `neae` (condiciones) + `neae_support` (apoyos) a cada
      // applicant. Degrada a [] si las tablas staging aún no existen.
      neae: persons.filter(p => p.person_type_id === 'applicant').map(p => ({
        person_id:  p.person_id,
        conditions: p.neae         || [],
        supports:   p.neae_support || [],
      })),
      // `2026-09-16-la-salud-no-se-recupera` — EL LOTE `person_subreads` (KMS
      // `enr_wizardHydrateCompute_`, kis-app kms-server/enr/wizard-datalayer.gs:418)
      // TRAE LAS TRES TABLAS DE SALUD Y LAS DOS DE NEAE EN UNA SOLA LECTURA: si esa
      // lectura falla, `health`/`neae` de arriba llegan VACÍOS — indistinguibles de
      // «esta familia no ha declarado nada». `degraded_sections` es la señal que el
      // KMS ya manda (commit 675e5c3cb) para decir «no se pudo preguntar», y aquí es
      // donde se lee — en NINGÚN otro sitio, para que no haya dos criterios sobre el
      // mismo dato. Step4Health la usa para (a) avisar y (b) no dejar que un guardado
      // sobre una categoría vacía-y-no-tocada borre lo que el colegio sí tiene.
      healthLoadFailed: laSaludNoCargo(data.degraded_sections),
      questions: responsesDict,
      // ⭐ `0º.tricies.quindecies` (Diego, 2026-08-22) — LA FORMA DE LOS DOCUMENTOS SE
      // NORMALIZA AQUÍ, en el MISMO sitio y por el MISMO motivo que `persons`, `relations`,
      // `questions` y los booleanos de P89 justo arriba: `savedBaseline` tiene que quedar con
      // la MISMA forma que produce el paso, o el dirty-check da positivo en cada navegación.
      //
      // MEDIDO el 2026-08-22, y es la causa de fondo de lo que Diego describió («las cuotas
      // se recalculan aunque no cambie absolutamente nada»): el KMS hidrata CADA documento
      // con SEIS campos (`file_id`, `rec_type_code`, `file_name`, `description`, `created_at`,
      // `owner_person_ids` — `enr_wizardHydrateCompute_`) y `uploadedDocs()` de
      // `Step6Documents` produce TRES ⇒ el paso 6 salía SUCIO en cada pasada y encolaba un
      // `saveStep` espurio. Y ese guardado NO ES GRATIS aunque el servidor no escriba nada
      // (`saveStep_` case 'documents' es un no-op declarado): **bumpa la versión del grupo**
      // (`_wzCacheInvalidate_`) ⇒ tira de golpe las cachés de hidratación, admisión, miembros
      // y **la de la simulación**, así que el paso 7 se cae al nivel 2 y vuelve a pagar. Y de
      // paso pasa por `assertStepUpFresh_`, así que puede saltarle a la familia con
      // `STEPUP_REQUIRED` un guardado que ella no pidió.
      //
      // ⛔ SE PROYECTA SOLO EL BASELINE, NUNCA `stepData`: `seedRows()` (`Step6Documents`)
      // LEE `rec_type_code` y `owner_person_ids` de `stepData.documents` para poder enseñar
      // de vuelta qué es cada archivo y de quién es (`0º.sexdecies`). Recortarlos de los dos
      // lados apagaría esas dos líneas de la pantalla.
      documents,
      // DL-E49 §2/§3 — `persons` ya viene recortado por el servidor a "yo + los
      // menores" (nunca el otro tutor). Este número es la ÚNICA señal que sale del
      // recorte: cuántos tutores tiene REALMENTE el expediente — para que la
      // pantalla de "tutor único" (§3) no confunda "solo veo 1" con "solo hay 1".
      guardians_total_count: data.guardians_total_count,
    };
    log.info('hydrateFromResume: seeding stepData + savedBaseline', {
      enrollmentGroupId: group.enrollment_group_id || group.application_id,
      persons_count: persons.length,
      relations_count: relations.length,
      health_count: hydrated.health?.length,
      questions_count: Object.keys(hydrated.questions || {}).length,
      documents_count: hydrated.documents?.length,
      application: hydrated.application,
      persons_ids: persons.map(p => ({ person_id: p.person_id, type: p.person_type_id })),
      relations_full: relations,
      persons_full: persons,
    });
    // `0º.tricies.quindecies` — UNA HIDRATACIÓN NUEVA OLVIDA LA SIMULACIÓN MEMORIZADA.
    // Aquí el servidor acaba de reponer los once pasos: lo que hubiera memorizado el paso 7
    // es de ANTES de esa foto y no puede seguir sirviéndose. Lo cazó la batería (fase del
    // simulador CAÍDO de `simulador-paso7`: sin esta línea, la segunda entrada por el enlace
    // seguía pintando las formas de pago de la entrada anterior).
    olvidarSimulacionMemo();
    setStepData(prev => ({ ...prev, ...hydrated }));
    // Seed the saved baseline with the freshly-loaded data so isStepDirty()
    // correctly reports false for steps the user hasn't touched after resume.
    // Without this seed, every Next click after a resume would re-save even
    // when nothing changed.
    // `0º.tricies.quindecies` — `documents` va con la forma QUE EL PASO PRODUCE (ver el
    // comentario de `documents` arriba); todo lo demás, tal cual llegó.
    setSavedBaseline(prev => ({ ...prev, ...hydrated, documents: formaDeDocumentosDelPaso_(documents) }));

    // ── Step-completion inference ───────────────────────────────────────────
    // Marks every step the family has visibly passed through, then jumps to
    // the deepest one with data so they land where they left off (with prior
    // steps locked for the LockedBanner unlock-to-edit pattern). Submitted
    // sessions always go straight to Review (step 6).
    //
    // URGENT-PASS3 BUG A (2026-06-11): "enviada" deriva del ESTADO REAL, NO de
    // submitted_at. Diego promovió el expediente borrador→RQ→PS→RS→AD desde el KMS,
    // pero submitted_at quedó vacío (las transiciones staff nunca lo reponen) → el
    // wizard creía DRAFT y pedía RE-ENVIAR en pleno AD. El backend ya resuelve la
    // editabilidad real del estado en `admission.editable` (state ∈ {DRAFT,IN,
    // NEEDS_MORE_INFO} ⟺ editable; resto ⟺ enviada/locked). Cuando hay estado real,
    // GOBIERNA `admission.editable`; sin estado (pre-submit puro), fallback al
    // submitted_at histórico. POST-W2: el avance/edición los gobierna el estado.
    const admRaw = data.admission || null;
    // WIZARD-GATES BUG 2 + WIZ-FINAL-GATE — normalización de signing_ready.
    const adm = normalizeAdmission_(admRaw);
    // WIZ-FINAL-GATE: el guardian que el backend resolvió server-side para esta
    // recuperación (enr_wizardHydrate.recovered_guardian_person_id, top-level). Lo
    // estampamos en el bloque admission para que el banner rojo "confirma tu email"
    // SOLO aparezca cuando NO hay identidad de guardian (ni contexto ni guardian
    // resuelto), nunca cuando el guardian sí se resolvió. NO es PII sensible (un id).
    if (adm && data.recovered_guardian_person_id != null) {
      adm.recovered_guardian_person_id = data.recovered_guardian_person_id;
    }
    const hasRealState = !!(adm && adm.state_code);
    const submitted = hasRealState
      ? (adm.editable === false)        // estado real: locked ⟺ no editable
      : !!group.submitted_at;           // pre-submit puro: fallback histórico
    setIsSubmitted(submitted);

    // P216: store the real admission state + per-guardian signing context the
    // backend resolved (additive block). Re-fetched on every resume → React
    // state only. The Step 7 banner reads admissionState.state_label; the
    // "continue to sign" advance reads signingContext (Phase 3).
    setAdmissionState(adm);
    setSigningContext(adm && adm.signing_context ? adm.signing_context : null);

    // ── DL-B §1/§2 — extras de la hidratación consolidada (hydrateSession) ──────
    // Catálogos: sembrar la caché de api.js → Step3/Step4/Step7 resuelven lookups
    // desde memoria sin fetch por-entrada. Billing splits: guardar para que el Step 8
    // rehidrate el reparto sin una lectura getSavedBillingSplits aparte. live_version:
    // baseline del cheap-poll (Opción A): el poll ligero solo refresca cuando sube.
    // 2026-08-19 — con el IDIOMA, mismo molde que `primeQuestions` dos líneas más abajo:
    // parte de estos catálogos ya depende del idioma (los tipos de documento del paso 6). El
    // sello que manda es el que trae la propia respuesta (`recTypesLocale`); esto es solo el
    // respaldo, y es el MISMO idioma con el que se pidió la hidratación (`language:
    // i18n.language`, `WizardPage.jsx` / `ResumePage.jsx`).
    if (data.lookups) primeLookups(data.lookups, i18n.language);
    // DL-C-B (g): el catálogo de preguntas viene plegado en el hydrate (DL-C-A) →
    // sembramos la cache (mismo patrón que primeLookups) bajo el locale UI actual.
    // Step5/Step7 lo resuelven de cache sin la llamada fetchQuestions suelta (~42s).
    // ⛔ D181: se siembra CON EL PROGRAMA de la propia hidratación (`group.program_id`),
    // NO con `programaDeLaSolicitud` — ése se deriva al pintar y aquí `stepData` todavía
    // no se ha asentado, así que sembraría bajo la clave del programa ANTERIOR. Sin
    // programa declarado (solicitud nueva) la clave lleva `_`, que es la misma que
    // leerán el paso 5 y el paso 7 hasta que el tutor elija.
    if (data.questions) primeQuestions(i18n.language, data.questions, group.program_id || '');
    if (data.billing_splits) setBillingSplits(data.billing_splits);
    // GDPR-REHYDRATE (Diego 2026-06-11: "recupera el usuario pero no carga lo que había
    // guardado en los consentimientos"): el hydrate trae el set guardado del firmante
    // (sysConsentsLog → {gen, img, v}). Siembra SOLO si el usuario no tocó el slice en
    // esta sesión (sus ediciones mandan — regla REBUILD-8-11). Step9 valida v contra
    // SIGNING_CONSENT_TEXT_VERSION (texto legal nuevo → re-consentir, intencional).
    if (data.gdpr_consents && data.gdpr_consents.v) {
      setSigningFormsRaw(prev => (prev && prev.gdpr) ? prev : { ...(prev || {}), gdpr: delServidor(data.gdpr_consents) });
    }
    // Lock por hito durable (Diego 2026-06-12): si el server reporta REVIEW_CONFIRMED,
    // sincroniza el flag local (y su copia en sessionStorage) — el candado no depende
    // de la vida del componente ni de la navegación 7↔8.
    // ★ CLI 467 — y la marca que llega del servidor es DEL HIJO de ESA sesión de firma
    // (`signing_context.entity_id` = el `enrollment_id`, DL-S105 §10), nunca de todos. Sin
    // `entity_id` (sesión legada anclada al grupo) se guarda la marca de grupo, como ayer.
    //
    // ⚠️ MEDIDO, Y SE DICE EN VEZ DE CALLARLO: esta línea HOY NO CAMBIA NINGÚN COMPORTAMIENTO
    // OBSERVABLE, y romperla a propósito (volver a encender la marca de grupo) deja el recorrido
    // `los-dos-hermanos-firman` en VERDE. El motivo es que el camino POR HIJO no lee este conjunto
    // —lo decide `hijoResueltoEnPantalla` sobre `resueltosLocales` y los `pasos` del servidor— y el
    // camino SIN estado por hijo quiere exactamente la marca de grupo. Se cambia igual porque un
    // conjunto cuyas claves MIENTEN sobre de qué hijo es cada marca es una trampa para el siguiente
    // que lo lea por hijo; pero NO se le atribuye una red que no tiene.
    try {
      const scRD = data.admission && data.admission.signing_context;
      const stRD = scRD && scRD.steps;
      if (stRD && stRD.review_completed) marcarLecturaConfirmada((scRD && scRD.entity_id) || null);
    } catch (eRD) { /* best-effort */ }
    // DL-E44 §2: las aceptaciones por documento del Step 10 rehidratan desde la
    // evidencia DURABLE del hito REVIEW_CONFIRMED (per-guardian, accepted[] del
    // hydrate) — nunca se re-piden. Mismo patrón que gdpr: siembra solo si el
    // usuario no tocó el slice review en esta sesión.
    if (Array.isArray(data.review_acceptances) && data.review_acceptances.length) {
      const acceptedMap = {};
      data.review_acceptances.forEach(a => { if (a && a.file_id) acceptedMap[a.file_id] = true; });
      setSigningFormsRaw(prev => (prev && prev.review) ? prev : { ...(prev || {}), review: { accepted: acceptedMap } });
    }
    if (data.live_version != null) setLiveVersion(Number(data.live_version) || 0);

    const hasGuardians     = persons.some(p => p.person_type_id === 'guardian');
    const hasApplicants    = persons.some(p => p.person_type_id === 'applicant');
    // desired_start_date lives on enrEnrollments (not the group row), so check
    // the first enrollment's date; fall back to group field for legacy sessions.
    const hasStartDate     = !!(data.enrollments?.[0]?.desired_start_date) || !!group.desired_start_date;
    const hasRelations     = relations.length > 0;
    // Step 3 (health), 4 (questions), 5 (documents) are visited even if the
    // family had nothing to declare. Best proxies we have without an explicit
    // current_step pointer on the group: persons exist → step 3 visited;
    // explicit response/document rows for higher steps.
    const visitedHealth    = hasGuardians && hasApplicants && hasRelations;
    const visitedQuestions = responsesRaw.length > 0;
    const visitedDocuments = documents.length > 0;

    const completed = new Set();
    if (hasStartDate)                       completed.add(0);
    if (hasGuardians && hasApplicants)      completed.add(1);
    if (hasRelations)                       completed.add(2);
    if (visitedHealth)                      completed.add(3);
    if (visitedQuestions)                   completed.add(4);
    if (visitedDocuments)                   completed.add(5);
    if (submitted) [0,1,2,3,4,5,6].forEach(i => completed.add(i));
    setCompletedStepsRaw(completed);
    saveSession({ completedSteps: [...completed] });

    // ── DBG-SESSION: resumen compacto de hidratación (prefijos 8 chars, sin PII) ──
    log.info('[DBG hydrate]', {
      submitted,
      completed: [...completed],
      applicants: persons.filter(p => p.person_type_id === 'applicant').length,
      guardians:  persons.filter(p => p.person_type_id === 'guardian').length,
      relations:  relations.length,
      responses_n: Object.keys(responsesDict).length,
      response_keys: Object.keys(responsesDict).map(k => k.split('__').map(x => log.sid(x)).join('__')),
      documents: documents.length,
      admission: adm ? {
        state_code:      adm.state_code,
        signing_ready:   adm.signing_ready,
        signing_status:  adm.signing_status,
        has_signing_ctx: !!adm.signing_context,
        steps:           adm.signing_context && adm.signing_context.steps,
      } : null,
    });

    // Land on the first incomplete step, or Review if everything's filled.
    // Submitted sessions land on Step 7 Review (index 6) — read-only view of what
    // was sent. The post-AD steps 8-11 (indices 7-10) stay locked until admisión
    // decisión flips them open (future feature; backend not implemented yet — CLI 59).
    if (submitted) {
      // WPERF-1 criterio 5: no hardcodear Review. Si el expediente está Aprobado (AD)
      // y la firma está EN CURSO (sesión lista para este guardian, no completada, con
      // sub-pasos), aterriza en el primer sub-paso de firma INCOMPLETO (Steps 8-11 =
      // índices 7-10) — derivado de admission.signing_context.steps — en vez de dejar a
      // la familia en Review sin pista de que debe firmar. En cualquier otro caso, Review (6).
      const STEP_FIRST_SIGNING = 7;
      const st = adm && adm.signing_context && adm.signing_context.steps;
      // DL-E44 (2026-06-12, log real de Diego 14:12Z): el avance lo gobiernan SOLO
      // el ESTADO y los HITOS — el signing_token NO es bearer de entrada (★ CANONICA)
      // y el hydrate puede traer el contexto SIN token (se resuelve server-side en
      // cada acto via resume_token+n). Exigirlo aqui re-aterrizaba en el paso 7 con
      // gdpr/review ya completados. Basta contexto presente + estado + hitos.
      // 2026-08-27: la MISMA puerta que el avance (el hito «admisión resuelta»). drenaje :08 v1045:
      // sin el respaldo `'AD'` de la ventana de publicación — ausente es «no» (falla cerrado).
      const _puerta = !!adm && adm.firma_desbloqueada === true;
      const signingInProgress =
        _puerta && adm.signing_ready
        && adm.signing_status !== 'COMPLETED'
        && adm.signing_context;
      if (signingInProgress && st) {
        // primer sub-paso incompleto: billing(0)→gdpr(1)→review(2)→sign(3).
        let sub = 3;
        if      (!st.billing_confirmed) sub = 0;
        else if (!st.gdpr_completed)    sub = 1;
        else if (!st.review_completed)  sub = 2;
        else if (!st.signed)            sub = 3;
        // ★ CLI 403 — con VARIOS hijos admitidos, se aterriza en la primera PANTALLA con ALGÚN
        // hijo pendiente (no en el sub-paso del único contexto resuelto), para que el avance por
        // pantalla empiece donde toca. Sin estado por hijo (p.ej. un solo hijo, o KMS viejo) la
        // función devuelve `null` y se conserva el aterrizaje de siempre.
        const subMulti = primerSubpasoPendiente(
          hermanosConSituacion(adm.por_alumno, persons, (k) => k).filter((h) => h.admitido), {});
        if (subMulti !== null) sub = subMulti;
        const target = STEP_FIRST_SIGNING + sub;
        for (let i = 0; i < target; i++) completed.add(i); // pasos previos completados → stepper coherente
        setCompletedStepsRaw(new Set(completed));
        saveSession({ completedSteps: [...completed] });
        log.info('[DBG hydrate] landing', { submitted: true, signing: true, sub, target });
        if (!(opts && opts.conservarNavegacion)) setCurrentStep(target);
        return;
      }
      log.info('[DBG hydrate] landing', { submitted: true, target: 6 });
      if (!(opts && opts.conservarNavegacion)) setCurrentStep(6);
      return;
    }
    const STEP_COUNT = 7; // only wizard steps 0-6 considered for non-submitted resume
    let target = STEP_COUNT - 1; // default to Review
    for (let i = 0; i < STEP_COUNT; i++) {
      if (!completed.has(i)) { target = i; break; }
    }
    log.info('[DBG hydrate] landing', { submitted: false, target });
    if (!(opts && opts.conservarNavegacion)) setCurrentStep(target);
  }, [olvidarSimulacionMemo]);

  // ── Flag DERIVADO para el mapeo central (catalog.stepEditMode — decisión Diego
  //    2026-06-12, pasos 1-11 uniformes): la lectura está confirmada si lo dice el
  //    HITO DURABLE del server o la confirmación local de esta sesión (persistida).
  const reviewConfirmed = reviewConfirmedLocal
    || !!(admissionState && admissionState.signing_context
          && admissionState.signing_context.steps
          && admissionState.signing_context.steps.review_completed);


  // ── Admission-state PULSE (realtime bug, Diego 2026-06-07) ───────────────────
  // Refresca SOLO el sub-bloque de admisión (admissionState/signingContext/
  // isSubmitted) desde una respuesta de resumeSession, SIN tocar stepData /
  // savedBaseline / completedSteps / currentStep. Lo llama el poll de WizardPage
  // (~30s + focus) para que un cambio de estado en el KMS (admisión, reopen) se
  // refleje con el wizard abierto sin recargar — y SIN pisar la edición en curso
  // (no es hydrateFromResume; no reseed). Mismo cálculo de submitted_at que la
  // hidratación (línea ~542): importante para el caso reopen (KMS→IN deja
  // submitted_at=null) y para el caso admitida.
  const refreshAdmissionState = useCallback((data) => {
    if (!data) return;
    // Dos shapes posibles:
    //  (a) PESADO — resumeSession_: { group/application, admission:{...} }. Trae
    //      submitted_at → actualiza isSubmitted (incluye el override de reopen).
    //  (b) LIGERO — getAdmissionState_ (PERF, el pulse): plano { ok, state_code,
    //      state_label, signing_* }. NO trae submitted_at → no tocamos isSubmitted
    //      (el pulse solo refresca el bloque de admisión + signing context).
    if (data.group || data.application || data.admission) {
      const group = data.group || data.application || {};
      const admRaw = data.admission || null;
      // WIZARD-GATES BUG 2 + WIZ-FINAL-GATE: misma normalización que hydrateFromResume.
      const adm = normalizeAdmission_(admRaw);
      // URGENT-PASS3 BUG A: misma derivación state-driven que hydrateFromResume.
      // Un cambio de estado en el KMS (p.ej. AD, o reopen→IN) se refleja en el pulse
      // sin recargar: estado real → admission.editable gobierna; sin estado → submitted_at.
      const hasRealState = !!(adm && adm.state_code);
      setIsSubmitted(hasRealState ? (adm.editable === false) : !!group.submitted_at);
      setAdmissionState(adm);
      setSigningContext(adm && adm.signing_context ? adm.signing_context : null);
      return;
    }
    // WIZARD-GATES BUG 2 + WIZ-FINAL-GATE: misma normalización en el path ligero.
    const adm = normalizeAdmission_({
      state_code:        data.state_code,
      state_label:       data.state_label,
      signing_available: data.signing_available,
      signing_ready:     data.signing_ready,
      signing_status:    data.signing_status,
      signing_context:   data.signing_context,
      editable:          data.editable,
      // ⭐ 2026-08-27 — LOS HECHOS POR HIJO y la puerta por hito. Esta lista blanca era la
      // QUINTA proyección que tiraba `por_alumno` (las otras cuatro están en `backend/Code.js`).
      // ⚠️ `normalizeAdmission_` NO recorta: hace `{ ...admRaw, … }` — el que recortaba era este
      // objeto literal.
      // ⛔ Una lista ausente o vacía es «todavía no se sabe», NUNCA «todos resueltos».
      por_alumno:        Array.isArray(data.por_alumno) ? data.por_alumno : [],
      firma_desbloqueada: data.firma_desbloqueada === true,
    });
    setAdmissionState(adm);
    // 0º.tricies.octies (B): solo se toca cuando el servidor PUDO mirar. Con `no_consultables`
    // se conserva lo que ya se sabia — apagar el aviso porque la consulta fallo seria volver a
    // decirle a la familia que todo esta guardado sin saberlo, que es justo el defecto.
    if (data.guardados_no_consultables !== true && Array.isArray(data.guardados_sin_aterrizar)) {
      setGuardadosSinAterrizar(data.guardados_sin_aterrizar);
      if (data.guardados_sin_aterrizar.includes('LECTURA')) {
        setReviewConfirmadosLocalesRaw((prev) => {
          const next = retirarLasQueSePerdieron(prev, data.por_alumno);
          if (next !== prev) saveSession({ reviewConfirmadosLocales: paraGuardar(next) });
          return next;
        });
      }
    }
    // URGENT-PASS3 BUG A: el pulse ligero ahora trae `editable` (getAdmissionState_) →
    // refleja AD/reopen sin recargar. Si hay estado real, GOBIERNA editable; si no, no
    // tocamos isSubmitted (el pulse ligero no trae submitted_at — el caso pre-submit lo
    // cubrió ya la hidratación pesada).
    if (data.state_code) setIsSubmitted(data.editable === false);
    // El pulso ligero (getAdmissionState) puede NO traer signing_context aunque la
    // firma siga lista → NO borrar el token ya resuelto (vive en React state, KAL-7).
    // Solo actualizar si el pulso aporta uno nuevo; si no, preservar el existente.
    setSigningContext(prev => data.signing_context || prev);
  }, []);

  // ⛔ D181 — QUÉ PROGRAMA ES ESTA SOLICITUD, DECIDIDO EN UN SOLO SITIO.
  // Las preguntas del cuestionario van por programa («no es lo mismo la renovación que
  // la nueva inscripción»), así que tres pantallas necesitan el mismo dato: el paso 5,
  // el repaso del paso 7 y el precalentado. Si cada una lo derivara por su cuenta
  // acabarían discrepando — y una clave de caché distinta por pantalla es exactamente
  // lo que le serviría a una familia el cuestionario de otra.
  //
  // ⛔ EL ORDEN ES `email` → `application`, Y NO ES ARBITRARIO — está MEDIDO, y al revés
  // NO funciona: la hidratación siembra el programa SOLO en `application` (ver arriba:
  // *«program_id is NOT stored here»* en la rama `email`), y el paso 1, cuando el tutor
  // CAMBIA de programa, lo escribe SOLO en `email` (`Step1Email.jsx` →
  // `updateStep('email', {…, program_id: selectedProgramId})`; su `onNext('application', …)`
  // ENCOLA el guardado pero **no toca `stepData.application`** — comprobado en
  // `encolarGuardadoDelPaso`). Con `application` delante, un cambio de programa dejaba la
  // clave clavada en el programa hidratado ⇒ a la solicitud se le seguía sirviendo, de una
  // copia, el cuestionario del programa ANTERIOR. Lo cazó en ROJO el recorrido
  // `preguntas-por-programa` de la batería, y por eso existe.
  //
  // Vacío ⇒ todavía no se ha elegido programa: la clave lleva `_` y el KMS resuelve el
  // catálogo sin dimensión de programa, que es lo correcto (DEJA PASAR las preguntas
  // que no filtran por programa; §"la dimensión ausente NO es aplicable").
  const programaDeLaSolicitud =
    (stepData.email && stepData.email.program_id) ||
    (stepData.application && stepData.application.program_id) ||
    '';

  return (
    <WizardContext.Provider value={{
      programaDeLaSolicitud,           // D181 — el programa de ESTA solicitud, en un solo sitio
      debeReenviar, setDebeReenviar,   // DL-E49 §8 — «has cambiado datos: vuelve a enviar»
      avisoDelColegio, setAvisoDelColegio,   // DL-E63 — «el colegio ha actualizado datos»
      catalogoRevision, setCatalogoRevision,   // 2026-09-23 — el colegio cambió una pregunta
      hidratacionSeq,                        // DL-E63 — key del paso montado
      enrollmentGroupId, setEnrollmentGroupId,
      resumeToken,   setResumeToken,
      currentStep,   setCurrentStep,
      stepData,      updateStep,
      completedSteps, addCompletedStep, removeCompletedStep,
      isStepDirty, markStepSaved,
      registrarBorradorDelPaso, leerBorradorDelPaso,   // 0º.tricies.quintricies — lo tecleado y aún sin guardar
      enqueueSave, drenarGuardados, neaeSinAceptarRef, hasPendingSave, saveState,
      beginUpload, endUpload, hasUploadInFlight,      // 0º.quindecies — el pulso se aparta mientras sube un documento
      subidasEnVuelo, iniciarSubida, terminarSubida, registrarDocumentoSubido,  // 0º.tricies.quinquies — la subida sobrevive al desmontaje
      retryLastSave,                                              // WPERF-1 criterio 3
      preguntarPorLosGuardados,                   // 18.bis.84 — «apuntado» no es «guardado»: hay que volver a preguntar
      saveErrorSeq, saveErrorQue, saveErrorCodigo,                // cola 18.bis — aviso de guardado (episodio + qué falló + por qué, ②24.sexies)
      validationError, setValidationError,                        // UX-1 aviso sticky
      submitError, setSubmitError,                                // UX-3 fallo envío optimista
      markUserTookControl, resetUserTookControl, userTookControlRef, // WPERF-1 criterio 4
      hydrateFromResume, refreshAdmissionState, clearSession,
      isSubmitted, setIsSubmitted,
      admissionState, signingContext,           // P216 (DL-E38)
      selectedEnrollmentId, setSelectedEnrollmentId, // ★ CLI 403: el hijo elegido en el tramo 8-11
      guardadosSinAterrizar,                    // 0º.tricies.octies (B) — guardados que no llegaron
      // ★ CLI 467 — `marcarLecturaConfirmada(enrollmentId)` sustituye al viejo
      // `setReviewConfirmedLocal(true)`: la marca es DE UN HIJO. `reviewConfirmadosLocales` es el
      // conjunto por expediente; `reviewConfirmedLocal` el booleano DERIVADO de compat.
      reviewConfirmedLocal, reviewConfirmadosLocales, marcarLecturaConfirmada, // lock en vivo post-confirm (Diego 2026-06-12)
      reviewConfirmed,                            // input del mapeo central (catalog.stepEditMode)
      docCache, loadDocument, signingMembers, signingMembersDe, setSigningMembers, // STEP10-VIEWER: cache en memoria del paquete contractual (★ CLI 468: con el hijo del que es)
      signingSession, signingSessionDe, setSigningSession, // WIZARD-UX TASK-1 (+ v1017: de qué hijo es): memo en memoria del estado de la sesión de firma (Step 11 idempotente)
      billingSplits, liveVersion, setLiveVersion, // DL-B §1/§2 (hydrate consolidado + cheap-poll)
      signingForms, updateSigningForm,            // REBUILD-8-11: formularios de firma en memoria
      recoveredEmail, setRecoveredEmail,         // a1 discriminator (DL-E38)
      recoveryNonce, setRecoveryNonce,           // IDENTITY-FROM-LINK: `n` = email_id del enlace
      formaDePagoMarcada, setFormaDePagoMarcada, // 0º.vicies.sexies: la marca del paso 7, solo en el navegador
      leerSimulacionMemo, guardarSimulacionMemo, olvidarSimulacionMemo, // 0º.tricies.quindecies: la simulación del paso 7 sobrevive al desmontaje
      isStepUpFresh, markStepUpFresh, revokeStepUpFresh, touchActivity, // DL-E39 step-up PII-primero + #30 espejo revocable
      sincronizarVentanaStepUp,                         // 2026-09-22: el pulso deja de tirar lo que el servidor ya dice (SOLO acorta)
      stepUpVerifiedUntil,                              // 2026-08-20: hasta cuándo, para el aviso de los dos minutos
      stepUpCierre,                                     // 2026-08-20: QUÉ lo cierra — 'INACTIVIDAD' | 'TECHO'
      refrescoEnVuelo, refrescoUltimoFallo,             // 0º.tricies.quater: el «sigo aquí» acusa recibo
      recoveredViaMagicLink, setRecoveredViaMagicLink, // DL-E39 gate de entrada
      otpAutoSentForRecovery, markOtpAutoSentForRecovery, // OTP-TRIGGER: auto-send solo 1ª recuperación
      // `0º.tricies.nonies`: que el código ya salió (o falló) sobrevive al remontaje de la verja
      otpEnvioEntrada, marcarOtpEntradaPedido, marcarOtpEntradaFallido,
      needsHydration: !!(enrollmentGroupId && !stepData.email.verified),
    }}>
      {children}
    </WizardContext.Provider>
  );
}

export function useWizard() {
  const ctx = useContext(WizardContext);
  if (!ctx) throw new Error('useWizard must be used inside WizardProvider');
  return ctx;
}
