import { useState, useEffect, useRef, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useWizard } from '../context/WizardContext';
import * as log from '../logger';
import { gasCall, prefetchLookups, prefetchQuestions, prefetchDocuments, identidadDelEnlace,
         elCatalogoCambioEnElColegio } from '../api';
import LangToggle from '../components/LangToggle';
import SaveIndicator from '../components/SaveIndicator';
import LoadingSpinner from '../components/LoadingSpinner';
import StepSkeleton from '../components/StepSkeleton';  // DL-C-B (b): render progresivo durante la rehidratación
import LegalFooter from '../components/LegalFooter';
import WizardProgress from '../components/WizardProgress';
import StepUpReverify from '../components/StepUpReverify';
import StepUpGate from '../components/StepUpGate';
import AvisoDeVentana from '../components/AvisoDeVentana';
import AvisoGuardadosQueNoLlegaron from '../components/AvisoGuardadosQueNoLlegaron';
import { Toast, useToast } from '../components/Toast';
import { vigilarLoQueNoCabe } from '../lib/loQueNoCabe';
import { pedirConfirmacion, cancelarLaPregunta } from '../components/ConfirmDialog';
import { cerrarLaPolitica } from '../components/PrivacyPolicyModal';
import { hayMasDeUnTutor } from '../lib/tutoresDeLaSolicitud';

// STEP-FRAMEWORK (Diego 2026-06-11) — el wizard consume el CATÁLOGO DECLARATIVO de
// pasos (steps/catalog.js). Los 11 pasos canónicos del programa ADMISIONES KIS son la
// primera instancia; otro programa (campamentos, etc.) declararía otro catálogo sin
// tocar este chasis. STEP_COMPONENTS deriva del catálogo (compat con el viejo array).
// FIRST_SIGNING_INDEX (primer paso savePolicy:'act') sustituye el 7 hardcodeado.
import { STEP_CATALOG, STEP_COMPONENTS, FIRST_SIGNING_INDEX, stepEditMode } from './steps/catalog';
import { hermanosConSituacion as hermanosConSituacionPura } from '../lib/hermanos';
// ★ CLI 22 — UN SOLO SITIO decide de qué CLASE es un fallo de entrada. Este fichero NO
// escribe un segundo criterio y NO adivina por el texto del mensaje: pide el veredicto.
import { clasificarFalloDeEntrada } from '../lib/fallosDeEntrada';
import SigningChildrenSelector from '../components/SigningChildrenSelector';
// ★ CLI 403 — el estado de las pantallas 8/9/10 POR HIJO (lector único del tramo final).
import { hijosPendientesEnPantalla, hayEstadoPorHijo, primerPendienteEnPantalla, hijoResueltoEnPantalla } from '../lib/pantallaDeFirma';
import { lecturasFallidas, sinLecturasFallidas } from '../lib/lecturaConfirmada';
import { atenderElAtras, laVueltaDelPaso } from '../lib/atrasDelNavegador';

const LOGO = 'https://raw.githubusercontent.com/kaleideschool/public/main/favicon.png';

/** La huella de un guardado: para no mandar dos veces seguidas exactamente lo mismo. */
const huellaDelPaso_ = (stepKey, data) => stepKey + '\u0000' + JSON.stringify(data ?? null);

export default function WizardPage() {
  const { t, i18n }                     = useTranslation();
  const navigate                        = useNavigate();
  const {
    enrollmentGroupId, resumeToken,
    currentStep, setCurrentStep,
    stepData, updateStep,
    hydrateFromResume, refreshAdmissionState, needsHydration, setAvisoDelColegio, hidratacionSeq,
    clearSession,
    completedSteps, addCompletedStep, removeCompletedStep,
    isStepDirty, markStepSaved,
    enqueueSave, hasPendingSave, saveState,
    leerBorradorDelPaso,                     // 0º.tricies.quintricies — lo tecleado y aún sin guardar
    hasUploadInFlight,                                             // 0º.quindecies — el pulso se aparta mientras sube un documento
    validationError, setValidationError,                          // UX-1 aviso sticky
    markUserTookControl, resetUserTookControl, userTookControlRef, // WPERF-1 criterio 4
    isSubmitted,
    admissionState, signingContext,
    selectedEnrollmentId, setSelectedEnrollmentId, // ★ CLI 403: el hijo elegido en el tramo 8-11
    loadDocument,                               // STEP10-VIEWER: cache de docs del contexto
    billingSplits, liveVersion, setLiveVersion, // DL-B §1/§2
    markStepUpFresh, revokeStepUpFresh, // #30: espejo local revocable (lock proactivo)
    sincronizarVentanaStepUp,           // 2026-09-22: el pulso aplica el reloj y el modo de cierre que el servidor ya manda
    isStepUpFresh, recoveredViaMagicLink,
    otpAutoSentForRecovery, markOtpAutoSentForRecovery, // OTP-TRIGGER
    // `0º.tricies.nonies`: el hecho «ya se pidió el código» vive en el contexto porque la
    // verja se remonta (rehidratación) y perdía su estado local.
    otpEnvioEntrada, marcarOtpEntradaPedido, marcarOtpEntradaFallido,
    recoveredEmail, setRecoveredEmail,
    recoveryNonce, // IDENTITY-FROM-LINK: `n` = email_id del enlace (identidad canónica)
    reviewConfirmadosLocales, // qué lecturas del paso 10 constan, van de camino o no llegaron
    reviewConfirmed, // input del mapeo central (catalog.stepEditMode)
    preguntarPorLosGuardados, // 18.bis.84 — «apuntado» no es «guardado»: se vuelve a preguntar
    programaDeLaSolicitud, // D181 — las preguntas van por programa: el precalentado usa su clave
    setCatalogoRevision,   // 2026-09-23 — el colegio cambió una pregunta: el paso 5 vuelve a pedir
  } = useWizard();
  const { message: toastMsg, showToast } = useToast();
  // Lo que se pega en una casilla con tope y no cabe se dice, en cualquier paso.
  useEffect(() => vigilarLoQueNoCabe(window, (count, tope) => showToast(t('wizard.no_cabe', { count, tope }), 12000)), [t]);
  const [saving,            setSaving]            = useState(false);
  const [sendingMagicLink,  setSendingMagicLink]  = useState(false);
  const [rehydrating,       setRehydrating]       = useState(false);
  // ★ CLI 22 (2026-09-27) — el fallo de la rehidratación de DESPUÉS del código. Vive en
  // estado LOCAL a propósito: muere con la pantalla y no toca nada del contexto (ni la
  // ventana de los diez minutos, ni la marca de frescura, que el tutor ACABA de ganarse).
  const [falloPostCodigo,   setFalloPostCodigo]   = useState(null);

  // ⛔⛔ `0º.tricies.vicies.quater` (2026-08-26) — ¿VA A SALIR LA VERJA DE DATOS PERSONALES?
  //
  // Se calcula AQUÍ ARRIBA, en UN SOLO SITIO, porque lo necesitan TRES sitios: los dos
  // efectos de montaje (de abajo) y el render (`mustPassEntryGate`, más abajo, que se
  // deriva de éste). Escribir la condición tres veces es cómo divergen las cosas.
  //
  // Es EXACTAMENTE `mustPassEntryGate` **sin** `rehydrating`, y la ausencia es deliberada:
  // uno de sus consumidores es justo el efecto que PONE `rehydrating` a true, así que
  // incluirlo lo haría circular. Al montar, `rehydrating` vale `false` (su estado inicial),
  // de modo que en ese instante las dos condiciones valen LO MISMO — que es el único
  // instante en el que los efectos de montaje la miran.
  //
  // Lo que significa: la familia llegó por su enlace y la ventana del código NO está viva
  // ⇒ lo siguiente que va a ver es la casilla del código, no su solicitud.
  const laVerjaVaASalir = recoveredViaMagicLink && !!resumeToken && !isStepUpFresh();
  const [abandoning,        setAbandoning]        = useState(false);
  // DL-E39: si saveStep (PII) devuelve STEPUP_REQUIRED, guardamos la acción
  // pendiente (re-lanzar handleNext con los mismos args) para reintentar tras
  // verificar. null | { stepKey, data }.
  const [stepUpPending,     setStepUpPending]     = useState(null);
  // DL-E38 merge (flujo continuo 1→11): contexto del firmante (steps
  // billing_confirmed/gdpr_completed/review_completed/signed) resuelto vía
  // resolveSigningToken cuando la familia entra a los Steps 8-11 inline. Permite
  // (a) aterrizar en el sub-paso correcto al reanudar a mitad de firma y (b) que
  // SignSign detecte el estado terminal. NO persistido (vive en React state; el
  // signing_token bearer no se guarda en sessionStorage — KAL-7).
  const [signerCtx,         setSignerCtx]         = useState(null);
  // ★ CLI 403 — lo que el tutor ACABA de resolver en ESTA sesión, por pantalla y por hijo:
  // `{ s_billing: { <enrollment_id>: true }, ... }`. El servidor escribe el hito en diferido, así
  // que su `pasos` tarda en reflejar lo recién hecho; esto evita que el candado del avance
  // «olvide» lo que el tutor acaba de completar entre pulso y pulso. Vive en React state (muere con
  // la pestaña): no es un dato que deba persistir — el servidor es la fuente durable.
  const [resueltosEnSesion, setResueltosEnSesion] = useState({});
  // Una confirmación de lectura que NO llegó deja de contar: ese hijo vuelve a estar pendiente.
  const resueltosLocales = useMemo(
    () => sinLecturasFallidas(resueltosEnSesion, reviewConfirmadosLocales),
    [resueltosEnSesion, reviewConfirmadosLocales]);
  // Y el paso 10 deja de estar dado por hecho: con él marcado se abre en solo lectura, y volver a
  // confirmar avanzaría sin mandar nada.
  const lecturasSinLlegar = lecturasFallidas(reviewConfirmadosLocales).join('|');
  useEffect(() => {
    if (lecturasSinLlegar) removeCompletedStep(STEP_CATALOG.findIndex(s => s.id === 's_review'));
  }, [lecturasSinLlegar, removeCompletedStep]);
  // P215 opción (b) ELIMINADA (CLI AD-SPLIT): el selector in-app de firmante
  // ('selectSigner' + signing_candidates) queda descartado por razón legal — la
  // identidad de firma se deriva SOLO server-side (recovery link per-guardian,
  // Vía 1; o resolución determinista, Vía 2). CERO auto-declaración de identidad.

  // Kick off lookup prefetch immediately so Step3/Step4 get cached lookups.
  // SPEC-WIZ-LAZY (cold-load spec §3): además, calienta el CATÁLOGO pesado de
  // preguntas en BACKGROUND desde el montaje del wizard para que esté listo al
  // llegar al Step 5, SIN bloquear el primer render — Steps 1-4 solo necesitan
  // `programs`/lookups, nunca el catálogo. `prefetchQuestions` es idempotente y
  // fire-and-forget (comparte el dedup `_questionsFlight` con el `fetchQuestions`
  // del Step 5 → colapsa a UNA sola llamada de red) y traga errores (best-effort:
  // si no llegó a tiempo, el Step 5 hace su propio fetch con su loader). NO altera
  // el invariante del Step 5 (set completo o loader, nunca parcial). Esto desacopla
  // el catálogo del primer paint (parte frontend de SPEC-WIZ-LAZY; la opción (a) de
  // quitar el plegado del hydrate es backend y queda fuera de este carril FE).
  //
  // ⛔⛔ `0º.tricies.vicies.quater` (2026-08-26) — PERO NO MIENTRAS LA VERJA ESTÉ CERRADA.
  //
  // MEDIDO el mismo día (`un-viaje-al-abrir`): éstos eran el CUARTO y el QUINTO de los ocho
  // viajes de la entrada, y se pagaban **detrás de la verja del código** — o sea, para llenar
  // los desplegables de unos pasos (vínculos, salud, preguntas) que la familia **todavía no
  // puede ver**. Con ~60 s por viaje (el reparto medido: 15 s de trabajo, 73 s vistos), eran
  // dos minutos de cola por delante de la pantalla que sí importa.
  //
  // ⛔ Y NO SE PIERDE NADA: los catálogos **vienen dentro de la hidratación** —
  // `hydrateSession` devuelve `lookups` y `questions`, y `hydrateFromResume` los siembra con
  // `primeLookups`/`primeQuestions` — así que al abrir la verja ya están en memoria sin
  // pedirlos. Lo afirma el propio recorrido, aparte del recuento: *«los catálogos llegan CON
  // esa hidratación, sin pedirlos aparte»*.
  //
  // ⛔ EL RESPALDO SE QUEDA, y por eso esto es un APLAZAMIENTO y no una retirada: si algún
  // día la hidratación no los trajera, la familia se quedaría con los desplegables vacíos.
  // Se disparan en cuanto el asistente pinta sus pasos de verdad —o sea, con la verja ya
  // abierta Y la hidratación resuelta—, momento en el que las dos funciones encuentran su
  // caché sembrada y **no salen a la red**. Se pagan solo si de verdad faltaban.
  //
  // ⛔ El orden importa y por eso se espera TAMBIÉN a `rehydrating`: `mustPassEntryGate` se
  // vuelve falso en cuanto la familia teclea el código (`markStepUpFresh()`), pero la
  // hidratación que trae los catálogos tarda todavía en volver. Disparar en ese hueco sería
  // volver a pagar los dos viajes, esta vez compitiendo con la llamada que sí importa.
  useEffect(() => {
    if (laVerjaVaASalir || rehydrating) return;
    prefetchLookups(i18n.language);
    // D181: se precalienta bajo la MISMA clave que leerán el paso 5 y el paso 7 —
    // idioma Y programa. Con otra clave, el precalentado no ahorraría ni un viaje y
    // además dejaría en el navegador una copia que nadie va a leer.
    prefetchQuestions(i18n.language, programaDeLaSolicitud);
  }, [laVerjaVaASalir, rehydrating, i18n.language, programaDeLaSolicitud]); // eslint-disable-line

  // WPERF-1 criterio "eager docs": si el expediente está Aprobado (AD) y la firma está
  // lista para este guardian (no completada), calienta el paquete contractual (members
  // + bytes getDocument ~40s) para que S-REVIEW pinte sin esperar. Best-effort: si el
  // step-up aún no está fresco, getDocument falla silenciosamente y la caché se purga
  // (re-fetch normal al llegar a Review). Se dispara solo para firmantes reales (no en
  // cada /apply) para no malgastar cuota GAS. KAL-7: el token vive en React state.
  // STEP10-VIEWER: el warm escribe en EL cache del CONTEXTO (loadDocument → object URLs
  // + sha256 keyed por file_id en WizardContext) — un solo cache, no dos paralelos.
  // Identidad de SESIÓN preferente (resume_token + `n`).
  const warmDocuments = () => {
    prefetchDocuments(
      {
        resumeToken,
        n: recoveryNonce,
        recoveredEmail,
      },
      loadDocument
    );
  };
  useEffect(() => {
    // 2026-08-27: la misma puerta que el avance (el hito), no una comparación aparte — con dos
    // criterios, el precalentado y el puente se desincronizarían.
    // drenaje :08 v1045: sin el respaldo `'AD'` de la ventana de publicación — el servidor del
    // asistente manda `firma_desbloqueada` SIEMPRE como booleano (`@312`), y ausente es «no».
    if (admissionState?.firma_desbloqueada === true
        && admissionState?.signing_ready
        && admissionState?.signing_status !== 'COMPLETED'
        && resumeToken) {
      warmDocuments();
    }
  }, [admissionState?.state_code, admissionState?.signing_ready, admissionState?.signing_status, resumeToken, signingContext?.signing_token]); // eslint-disable-line

  // `0º.tricies.novemtricies` (b), 2026-09-08 — `signerCtx` NO solo se alimenta al pulsar
  // "Continuar" en el Step 7 (`enterSigning`): una familia que RECUPERA su enlace estando
  // YA a mitad de firma aterriza DIRECTO en el sub-paso de firma que toque (la rama
  // `signingInProgress` de `WizardContext.hydrateFromResume`), sin pasar nunca por ese
  // clic. Sin este efecto, `signerCtx` se quedaba `null` en ese camino — y con él
  // `Step9Gdpr` no podía saber de qué hijo es la sesión (`entity_id`) ni quién es el
  // propio tutor (`guardian_person_id`). Mismo dato que `enterSigning` ya copiaba a mano;
  // aquí se mantiene sincronizado SIEMPRE que `signingContext` esté presente.
  useEffect(() => {
    if (signingContext) setSignerCtx(signingContext);
  }, [signingContext]); // eslint-disable-line

  // STEP-FRAMEWORK preload del catálogo: al ENTRAR a un paso cuyo catálogo declara
  // `preload: ['documents']` (Step 10 s_review), dispara el MISMO warm (mismo cache del
  // contexto). Best-effort: con el cache caliente es no-op (loadDocument es idempotente
  // y getDocumentBytes de-dupea los vuelos).
  useEffect(() => {
    const entry = STEP_CATALOG[currentStep];
    if (entry && Array.isArray(entry.preload) && entry.preload.includes('documents')) {
      warmDocuments();
    }
  }, [currentStep]); // eslint-disable-line

  // ── Admission-state PULSE (realtime bug, Diego 2026-06-07) ───────────────────
  // El estado de admisión (admissionState/signingContext/isSubmitted) solo se
  // poblaba vía hydrateFromResume, que corre únicamente tras reload (needsHydration).
  // Con el wizard abierto, un cambio en el KMS (admisión, reopen) nunca se reflejaba.
  // Pulso: cada ~30s + al recuperar foco la ventana, re-llamamos resumeSession y
  // actualizamos SOLO el bloque de admisión (refreshAdmissionState NO toca stepData/
  // savedBaseline/completedSteps/currentStep → no pisa la edición en curso).
  // Guardas: requiere resumeToken; SALTA si hay un save en vuelo (no competir) o si
  // la pestaña está oculta (ahorra cuota GAS). Las últimas guardas/valores se leen
  // por ref para que el interval (effect []) no se recree en cada toggle de save.
  // KAL-7/KAL-11: el resume_token viaja en el body POST (no en URL), y los logs solo
  // emiten err.message — nunca el token.
  // DL-E38 a1 / P215: discriminador de guardian. Precedencia: el email tecleado
  // en la recuperación per-guardian (`recoveredEmail`) MANDA; si no existe (p.ej.
  // sesión normal sin recovery link), caemos al email VERIFICADO de la sesión
  // (`stepData.email.primary_email`, una vez `verified`). Así Path 1 del backend
  // (resolveGuardianForRecovery_) resuelve DETERMINISTAMENTE el guardian que está
  // ACCEDIENDO — desambiguando grupos multi-guardian por el email que la familia
  // realmente usa. KAL-4 intacta: el backend re-resuelve el guardian server-side
  // contra enrEmails del grupo; este email es solo un discriminador, nunca un claim
  // de autorización.
  const verifiedSessionEmail =
    (stepData?.email?.verified && stepData.email.primary_email) ? stepData.email.primary_email : null;
  const effectiveRecoveredEmail = recoveredEmail || verifiedSessionEmail || undefined;

  /**
   * ★ CLI 22 (2026-09-27) — LA REHIDRATACIÓN DE DESPUÉS DEL CÓDIGO, EN UN SOLO SITIO.
   *
   * ── El defecto que cierra ────────────────────────────────────────────────────────────
   * El tutor tecleaba su código de un solo uso, la rehidratación que trae sus datos moría,
   * y el `.catch` SOLO LO REGISTRABA: no navegaba, no pintaba aviso, no dejaba reintentar.
   * El `finally` ponía `rehydrating=false` y el formulario se dibujaba con `stepData`
   * VACÍO. Eso era el «cuestionario en blanco» que el tutor se encontraba, sin una sola
   * palabra que le dijera qué había pasado ni qué podía hacer.
   *
   * ── La asimetría que esto termina ────────────────────────────────────────────────────
   * El MISMO fallo en la hidratación de RECARGA sí actúa, y en la entrada por ENLACE sí se
   * clasifica (`ResumePage`). Este tercer camino era el único que se lo tragaba.
   *
   * ⛔ LA CLASE NO SE DECIDE AQUÍ: se le PIDE a `lib/fallosDeEntrada.js`, que es el único
   * sitio donde vive ese criterio. Un segundo clasificador divergiría del primero — en este
   * repositorio ya ha pasado cuatro veces — y adivinar por el TEXTO del mensaje es peor
   * todavía: un mensaje se traduce y se reescribe; un código no.
   *
   * ⛔ LA VENTANA DE LOS DIEZ MINUTOS NO SE TOCA. El tutor acaba de acreditar su buzón: un
   * fallo de CARGA no puede costarle teclear el código otra vez. Aquí no se llama a
   * `revokeStepUpFresh` ni se borra ninguna marca de frescura.
   *
   * ⛔ Y NO SE AÑADE UN SEGUNDO REINTENTO AUTOMÁTICO: `hydrateSession` ya está en
   * `LECTURAS_REINTENTABLES_AL_VOLVER` (`api.js`), así que `gasCall` reintenta UNA vez por
   * su cuenta al volver al primer plano. Lo que falta aquí es DECÍRSELO a la familia y
   * dejarla reintentar cuando quiera, con el MISMO enlace.
   *
   * ⚠️ ESTO NO ARREGLA POR QUÉ MUERE ESA LLAMADA. El porqué sigue abierto en su ficha y
   * necesita una entrada tardía real para medirse. Lo que se cierra aquí es que la pantalla
   * MIENTA mientras tanto.
   */
  const hidratarTrasElCodigo = () => {
    setFalloPostCodigo(null);
    // CLI IMPL-E: marcar rehydrating=true/false como el hydrate de reload (efecto
    // needsHydration) para que el loader neutro de WIZARD-GATE-ORDER cubra TAMBIÉN este
    // tramo. Sin esto, entre markStepUpFresh() (mustPassEntryGate→false) y la resolución
    // del hydrate (~17-44s) se renderizaba el formulario con stepData VACÍO.
    setRehydrating(true);
    gasCall('hydrateSession', { resume_token: resumeToken, recovered_email: effectiveRecoveredEmail, n: recoveryNonce || undefined, language: i18n.language })
      .then(data => { hydrateFromResume(data); log.success('WizardPage: rehydrate post step-up OK'); })
      .catch(err => {
        const clase = clasificarFalloDeEntrada(err);
        log.error('WizardPage: rehydrate post step-up failed', { message: err.message, code: err.code || null, clase });
        if (clase === 'ENLACE_NO_VALE') {
          // La ÚNICA clase en la que pedir otro enlace es la salida correcta: el que el
          // tutor tiene no lo va a llevar a ninguna parte. Es el camino que YA existe para
          // esta clase (`ResumePage`), con el mismo destino y la misma carga.
          //
          // ⛔ Viaja el CÓDIGO DE MÁQUINA y NADA MÁS: ni `err.message`, ni el token, ni el
          // correo (KAL-7 · KAL-11). La portada lo casa contra su LISTA BLANCA
          // (`lib/cartelDelEnlace.js`) y jamás lo pinta.
          const codigo = (err && err.code) ? String(err.code) : '';
          navigate(
            codigo ? `/?resume_error=1&resume_code=${encodeURIComponent(codigo)}` : '/?resume_error=1',
            { replace: true },
          );
          return;
        }
        // Las otras dos se quedan AQUÍ, con el enlace vivo y la ventana intacta, y ofrecen
        // reintentar. ⛔ NO se manda a la portada: echarlo de ahí es el daño que esto corrige
        // (pedir otro enlace ROTA el que tiene en la mano, y lleva a chocar con lo mismo).
        setFalloPostCodigo({ clase, mensaje: (err && err.message) || '' });
      })
      .finally(() => setRehydrating(false));
  };

  // DL-B §2 — liveState desacoplado, cheap-poll de DOS ETAPAS (Opción A). El poll de
  // DETECCIÓN-DE-CAMBIO (getLiveStateVersion) es ULTRA-LIGERO: solo lee un contador del
  // ScriptCache del wizard (que el KMS bumpa por doPost al cambiar estado/milestone) —
  // NO toca AppSheet ni el KMS. SOLO cuando la versión SUBE respecto a la que tenemos en
  // memoria hacemos el fetch de DETALLE (getAdmissionState) → refreshAdmissionState (que
  // actualiza SOLO el slice de admisión/firma; NUNCA stepData/currentStep/landing). Antes:
  // getAdmissionState directo cada 30s (lectura AppSheet en cada tick). Ahora: lectura
  // pesada solo cuando algo cambió de verdad.
  // 18.bis.84 — `preguntar` viaja en la MISMA referencia porque el efecto de abajo se monta
  // una sola vez (deps `[]`) y, sin esto, se quedaría con la primera versión de la función.
  const pulseRef = useRef({ resumeToken: null, enrollmentGroupId: null, effectiveRecoveredEmail: undefined, recoveryNonce: undefined, hasPendingSave: false, liveVersion: 0, preguntar: null, hidratar: null, avisar: null, idioma: undefined });
  // DL-E63 — `hidratar`/`avisar`/`idioma` viajan por la MISMA referencia y por el MISMO motivo
  // que `preguntar` (18.bis.84): el efecto de abajo se monta UNA sola vez (deps `[]`), así que
  // cualquier función capturada en el cierre se quedaría con la versión del primer render y
  // escribiría sobre un estado viejo.
  pulseRef.current = { resumeToken, enrollmentGroupId, effectiveRecoveredEmail, recoveryNonce, hasPendingSave, liveVersion, preguntar: preguntarPorLosGuardados, hidratar: hydrateFromResume, avisar: setAvisoDelColegio, idioma: i18n.language, programa: programaDeLaSolicitud, revisarCatalogo: setCatalogoRevision, selectedEnrollmentId };
  const pulseInFlightRef = useRef(false);
  useEffect(() => {
    const tick = () => {
      const { resumeToken: rt, enrollmentGroupId: gid, effectiveRecoveredEmail: re, recoveryNonce: rn, hasPendingSave: pending, liveVersion: knownVer, preguntar, hidratar, avisar, idioma, programa, revisarCatalogo, selectedEnrollmentId: selEnr } = pulseRef.current;
      if (!rt || !gid) return;                            // sin sesión → nada que sincronizar
      if (pending) return;                                // save en vuelo → saltar este tick
      // 0º.quindecies (segunda pieza, 2026-08-21) — subir un documento es OTRO canal (directo
      // por gasCall, nunca pasa por `enqueueSave`), así que `hasPendingSave` no lo veía: medido
      // en el registro real de Diego, mientras un documento de 90 KB tardaba 96 s en subir el
      // pulso siguiente disparaba igual `getAdmissionState` y pagaba su propia pregunta a la
      // puerta del expediente EN PARALELO con la que ya estaba pagando la subida. Se salta este
      // tick igual que con un guardado en vuelo — la próxima vuelta (30 s, o el `focus`) lo
      // recupera; no toca ninguna puerta de seguridad, solo evita la pregunta redundante.
      if (typeof hasUploadInFlight === 'function' && hasUploadInFlight()) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return; // pestaña oculta → saltar
      // ── 18.bis.84 · ¿CÓMO ACABARON LOS GUARDADOS QUE EL SERVIDOR DEJÓ APUNTADOS? ────────
      // Va AQUÍ, en el latido que ya existe, para que no le cueste espera a ninguna familia:
      // no se encadena con nada, no bloquea al pulso (que sigue debajo con su propio
      // guardarraíl) y no se le espera. Un fallo suyo se registra dentro y no puede romper la
      // pantalla — por eso además queda envuelto: ni una excepción síncrona puede impedir que
      // el pulso de admisión corra después.
      try { if (preguntar) preguntar(); } catch (e) { log.warn('WizardPage: la pregunta por los guardados apuntados reventó', { message: e && e.message }); }
      if (pulseInFlightRef.current) return;               // ya hay un pulse en vuelo → no solapar
      pulseInFlightRef.current = true;
      // ── Etapa 1 — detección de cambio ULTRA-LIGERA (solo la versión, sin AppSheet/KMS).
      // ★ 2026-09-23 — LA COMBINACIÓN DEL CATÁLOGO VIAJA EN LA LLAMADA QUE YA VA.
      // ★ 2026-09-27 — Y TAMBIÉN EL MODO DE CIERRE DE LA VENTANA DE STEP-UP (`n` incluido,
      // ②24: sin discriminador se leería la ranura de OTRO tutor). Son TRES campos en el
      // cuerpo de la etapa BARATA, la que ya late cada ~30 s — el servidor los lee todos de
      // ScriptCache, sin tocar AppSheet ni el KMS.
      // ⛔ NI UN VIAJE MÁS.
      gasCall('getLiveStateVersion', { enrollment_group_id: gid, cat_lang: idioma, cat_prog: programa || undefined, n: rn || undefined })
        .then(verRes => {
          // ── EL COLEGIO CAMBIÓ UNA PREGUNTA ──────────────────────────────────────────
          // ⛔ **NO BORRA NADA Y NO PUEDE DEJAR EL PASO 5 EN BLANCO**: solo saca del plazo de
          // frescura lo guardado, para que la próxima vez que el paso se monte revalide. Lo
          // viejo se sigue pintando hasta que llegue lo nuevo. Va ANTES del corte por versión
          // de abajo a propósito: un cambio de CATÁLOGO no mueve la versión de ninguna
          // SOLICITUD, así que si esto colgara de ese `if` no se enteraría nunca.
          try {
            if (verRes && verRes.catalogo_v &&
                elCatalogoCambioEnElColegio(idioma, programa, verRes.catalogo_v) && revisarCatalogo) {
              // ⛔ Y SE LE DICE AL PASO 5, que puede estar montado AHORA MISMO. Marcar la copia
              // para revalidar no basta: `fetchQuestions` solo decide cuando el paso se monta,
              // así que un tutor MIRANDO el cuestionario no se enteraría hasta navegar fuera y
              // volver — que es exactamente lo que le pasa a Diego al editar una pregunta.
              // Esto NO pinta nada por su cuenta: sube un contador y el paso vuelve a pedir.
              revisarCatalogo(n => n + 1);
            }
          } catch (e) { log.warn('WizardPage: la versión del catálogo no se pudo aplicar', { message: e && e.message }); }
          // ── EL MODO DE CIERRE, aunque la solicitud esté QUIETA ──────────────────────
          // ⛔ Va ANTES del corte por versión de abajo, por el MISMO motivo que el catálogo:
          // un cambio de modo (INACTIVIDAD → TECHO) no mueve la versión del expediente —lo
          // decide el reloj de la marca, no una escritura—, así que si colgara de ese `if`
          // no llegaría nunca mientras nadie toque la solicitud. `sincronizarVentanaStepUp`
          // SOLO puede acortar el espejo local y solo actúa si `cierre` viene con valor
          // (`null` cuando no hay marca ⇒ no toca nada) — no se manda `restanteS` aquí: ese
          // sigue viniendo SOLO de `getAdmissionState`, para no inventar un segundero.
          try {
            if (verRes && verRes.step_up_cierre) sincronizarVentanaStepUp(undefined, verRes.step_up_cierre);
          } catch (e) { log.warn('WizardPage: el modo de cierre barato no se pudo aplicar', { message: e && e.message }); }
          const v = (verRes && Number(verRes.version)) || 0;
          if (v <= (Number(knownVer) || 0)) return; // sin cambios → NO leer detalle
          // ── Etapa 2 — la versión subió → fetch de DETALLE del liveState.
          log.info('[DBG cheap-poll] version subió', { from: knownVer, to: v });
          // ★ CLI 403: el hijo elegido en el selector viaja para que `signing_context` sea el SUYO
          // (no el del primer `.find()`). Sin selección, el servidor elige el primero (como siempre).
          return gasCall('getAdmissionState', { resume_token: rt, recovered_email: re || undefined, n: rn || undefined, selected_enrollment_id: selEnr || undefined })
            .then(data => {
              log.info('[DBG pulse] getAdmissionState', { state_code: data && data.state_code, signing_ready: data && data.signing_ready, signing_status: data && data.signing_status, has_ctx: !!(data && data.signing_context) });
              refreshAdmissionState(data);     // SOLO slice admisión/firma — nunca datos/nav
              // ★ 2026-09-22 — y el RELOJ de la ventana, que hasta hoy se TIRABA.
              // `getAdmissionState` ya devuelve `step_up_restante_s` y `step_up_cierre`
              // resueltos por el servidor, y aquí solo se aplicaba `refreshAdmissionState`
              // ⇒ `stepUpCierre` únicamente se movía en la hidratación, al teclear el
              // código o cuando volvía un «sigo aquí»: si ninguno volvía, el cartel seguía
              // ofreciendo el botón aunque el techo de 2 h ya lo hubiera vaciado de
              // sentido. Con esto, el modo TECHO llega en cuanto haya cualquier lectura de
              // admisión.
              // ⛔ NI UN VIAJE MÁS: se aprovecha la respuesta que YA llega. El pulso sigue
              // siendo de dos etapas (`getLiveStateVersion` barato; el detalle solo cuando
              // la versión sube), que es lo que `0º.octies` cerró.
              // ⛔ NO desliza la ventana: el sincronizador SOLO puede ACORTAR el espejo
              // local (ver `sincronizarVentanaStepUp` en WizardContext). Leer no extiende.
              sincronizarVentanaStepUp(data && data.step_up_restante_s, data && data.step_up_cierre);
              setLiveVersion(v);               // avanza la baseline (no re-disparar el mismo cambio)
              // ── DL-E63 · y AHORA los DATOS, no solo el bloque de admisión ──────────────
              // Hasta hoy el latido era mudo y solo refrescaba admisión/firma (su propio
              // comentario de arriba lo dice). Con DL-E63, cuando la versión sube hay que
              // traer también lo que el colegio haya cambiado, y DECÍRSELO a la familia.
              //
              // ⛔ **SE REUSA LA HIDRATACIÓN QUE YA EXISTE** (`hydrateFromResume` →
              // `enr.hydrateApplication`). PROHIBIDO escribir un segundo lector de los datos
              // de la solicitud: es el anti-patrón que este proyecto ya pagó (regresión DL-C).
              //
              // ⛔ **NO SE PISA LO QUE LA FAMILIA ESTÁ ESCRIBIENDO.** El tick ya se salta con
              // un guardado o una subida en vuelo, y **eso NO basta**: un campo con el foco
              // puesto y a medio teclear no puede quedar sustituido por el valor del servidor.
              // Por eso, si hay un control de edición enfocado, **se aplaza el refresco de
              // datos** (el de admisión SÍ se hace: no toca nada que se pueda teclear) y se
              // deja la versión SIN avanzar en `datosRefrescadosRef`, para que el siguiente
              // tick vuelva a intentarlo en cuanto suelte el campo. Nunca se descarta.
              //
              // ⭐ **DL-E63 §3 — contra qué se compara «el último», y por qué.** Se compara
              // contra **la VERSIÓN del expediente contra la que se compuso el dato**, no
              // contra el orden de llegada ni contra un reloj. El reloj del navegador es el
              // del dispositivo de la familia y **no es de fiar**; el orden de llegada es
              // justo lo que produce el defecto (un guardado encolado lleva dentro el valor
              // de cuando se tecleó y puede aterrizar DESPUÉS de la corrección del colegio).
              // ⛔ Y esto **NO es un candado**: el guardado de la familia sigue aterrizando y
              // sigue ganando —la regla de Diego es «gana el último»—. Lo único que se hace
              // es **detectar** que la versión subió con algo suyo a medias y **avisar**, que
              // es exactamente lo que DL-E63 §3 pide que el aviso deje de ser decorativo.
              const hayAlgoSinGuardar = pending || (typeof hasUploadInFlight === 'function' && hasUploadInFlight());
              const el = typeof document !== 'undefined' ? document.activeElement : null;
              const tecleando = !!(el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || ''));
              if (tecleando) {
                log.info('[DL-E63] el colegio cambió algo, pero hay un campo con el foco: se aplaza el refresco de datos');
                if (avisar) avisar({ colision: true });
                return;
              }
              // La MISMA llamada que usa la entrada (`hydrateSession` → `enr.hydrateApplication`)
              // y el MISMO consumidor (`hydrateFromResume`). Ni una lectura nueva.
              return gasCall('hydrateSession', { resume_token: rt, recovered_email: re || undefined,
                                                 n: rn || undefined, language: idioma })
                .then(fresco => {
                  if (!fresco) return;
                  if (hidratar) hidratar(fresco, { conservarNavegacion: true });
                  if (avisar) avisar({ colision: !!hayAlgoSinGuardar });
                })
                .catch(errH => log.warn('[DL-E63] no se pudo refrescar los datos', { message: errH && errH.message }));
            });
        })
        .catch(err => log.warn('WizardPage: liveState cheap-poll failed', { message: err.message }))
        .finally(() => { pulseInFlightRef.current = false; });
    };
    const id = setInterval(tick, 30 * 1000);
    const onFocus = () => tick();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(id); window.removeEventListener('focus', onFocus); };
  }, []); // eslint-disable-line

  // On page reload, enrollmentGroupId is restored from sessionStorage but stepData is empty.
  // Auto-resume from the server to restore full wizard state.
  useEffect(() => {
    // ⛔⛔ `0º.tricies.vicies.quater` — CON LA VERJA CERRADA, ESTA LLAMADA ES UN VIAJE REGALADO.
    //
    // MEDIDO el 2026-08-26 (recorrido `un-viaje-al-abrir`): abrir el asistente costaba OCHO
    // peticiones, y ÉSTA era la sexta —`hydrateSession` por SEGUNDA vez—. Sin ventana de
    // código viva, el servidor devuelve la rama cerrada de `hydrateSession_`
    // (`pii_gated:true`, `persons:[]`, `lookups:{}`) — o sea **EL MISMO esqueleto vacío que
    // la llamada de `ResumePage` acaba de traer**. Se pagaban ~60 s de viaje (medido en el
    // registro real de Diego) para recibir lo que ya se tenía.
    //
    // ⛔ Y NO SE PIERDE NADA, porque la hidratación de verdad YA EXISTE en el sitio correcto:
    // el `onVerified` de la verja (más abajo, en el render) hidrata en cuanto la familia
    // teclea su código — que es el único momento en que el servidor puede mandar sus datos.
    // Este efecto no la sustituye ni la adelanta: solo dejaba de aportar.
    //
    // ⭐ Y de paso se cae un SÉPTIMO viaje: al poner `rehydrating=true`, este efecto
    // DESMONTABA la verja y la volvía a montar (el remontaje que documenta
    // `0º.tricies.nonies`), y la instancia nueva disparaba OTRO `warmSession` — que el
    // servidor rechaza con `RATE_LIMITED` (`warmSession_`: 120 s por token Y por
    // expediente). Sin remontaje, no hay segundo precalentado que rechazar.
    //
    // ⛔ NO SE TOCA NINGUNA PUERTA DE SEGURIDAD: no se adelanta ni un dato de familia (la
    // respuesta que se deja de pedir venía VACÍA a propósito), la verja se sigue mostrando
    // igual, y el expediente sigue saliendo del token (KAL-4). Lo único que cambia es que no
    // se pide dos veces lo mismo.
    if (needsHydration && resumeToken && laVerjaVaASalir) {
      log.info('WizardPage: verja cerrada — la rehidratación espera al código (0º.tricies.vicies.quater)');
    } else if (needsHydration && resumeToken) {
      setRehydrating(true);
      log.info('WizardPage: rehydrating session after reload', { enrollmentGroupId });
      // DL-E38 a1 / P215: re-send the email the family typed (persisted in
      // WizardContext as `recoveredEmail`) so the backend re-resolves WHICH
      // guardian recovered (server-side, KAL-4) and can unlock the per-guardian
      // signing context. Without it, every wizard rehydration was group-scoped
      // and `admission.signing_available` stayed false for multi-guardian
      // families even though a signing_token existed — Step 7 → /sign bridge
      // never unlocked. Mirrors ResumePage:59. Absent (cross-device) → falls
      // back to the deterministic session-anchored resolution / signer selector.
      // DL-B §1 — hidratación CONSOLIDADA: UNA llamada (hydrateSession → KMS
      // enr.wizardHydrate) trae datos 11 pasos + lookups + qbResponses + admission
      // + signing_context + billing_splits + live_version. Sustituye la cascada
      // resumeSession + fetchLookups + getSavedBillingSplits + resolveSigningToken.
      gasCall('hydrateSession', { resume_token: resumeToken, recovered_email: effectiveRecoveredEmail, n: recoveryNonce || undefined, language: i18n.language })
        .then(data => {
          // hydrateFromResume now seeds completedSteps in context based on
          // which steps have data — no need to override here.
          hydrateFromResume(data);
          log.success('WizardPage: rehydration complete');
        })
        .catch(err => {
          log.error('WizardPage: rehydration failed', { message: err.message });
          navigate('/consent', { replace: true });
        })
        .finally(() => setRehydrating(false));
    } else if (!enrollmentGroupId) {
      log.warn('WizardPage: no enrollmentGroupId — redirecting to /consent');
      navigate('/consent', { replace: true });
    }
  }, []); // eslint-disable-line

  /**
   * `0º.tricies.quintricies` — ENCOLAR EL GUARDADO DE UN PASO. **UN SOLO SITIO.**
   *
   * Sale VERBATIM del cuerpo de `handleNext` (era su único sitio) para que el disparo al
   * ocultarse la pantalla use EXACTAMENTE el mismo camino: mismo `enqueueSave`, misma cola FIFO
   * —que es la que preserva personas→vínculos—, mismo manejo de rechazos, mismo indicador.
   * ⛔ **PROHIBIDO escribir un segundo guardado**: dos caminos del mismo dato divergen, y aquí la
   * divergencia se pagaría con el paso de personas de una familia.
   *
   * @param {string} stepKey
   * @param {*} data
   * @param {Object|null} extra
   * @param {number} pasoParaLaEtiqueta — de qué paso es el nombre que se le enseña a la familia
   *        si falla. Al ocultarse la pantalla es el paso ABIERTO, que es el mismo que avanza.
   * @returns {boolean} si de verdad se encoló algo.
   */
  const encolarGuardadoDelPaso = (stepKey, data, extra, pasoParaLaEtiqueta) => {
    const needsSave = !!(enrollmentGroupId && stepKey && isStepDirty(stepKey, data));
    if (!needsSave && enrollmentGroupId && stepKey) {
      log.info(`WizardPage: step "${stepKey}" clean — skipping save`);
    }
    if (needsSave) {
      ultimaDescargaRef.current = huellaDelPaso_(stepKey, data);
      log.info(`WizardPage: step "${stepKey}" dirty — encolando save en background`, { data });
      // Data-layer pieza 2: encolar una FACTORY (no una promesa ya iniciada) para que
      // la cola FIFO ejecute este save EN ORDEN tras el anterior (preserva la
      // dependencia persons→relations) sin bloquear la navegación.
      // `que`: el nombre del paso TAL COMO SE LEE en la pantalla, para que el aviso de
      // fallo diga QUÉ no se pudo guardar en vez de «Error al guardar» a secas. Sale del
      // catálogo (labelKey del paso actual), no de un mapeo escrito a mano.
      const queSeGuarda = t(STEP_CATALOG[pasoParaLaEtiqueta]?.labelKey || '', '');
      enqueueSave(async () => {
        try {
          // Send both new and legacy keys so backend keeps working during the
          // parallel refactor — server-side will prefer enrollment_group_id.
          const saveResult = await gasCall('saveStep', {
            resume_token:        resumeToken, // KAL-4: required for IDOR defense
            enrollment_group_id: enrollmentGroupId,
            application_id:      enrollmentGroupId, // legacy alias
            step:                stepKey,
            payload:             data,
            // ②24 — quién está operando. Sin esto el servidor atiende el guardado como si
            // fuera el tutor 1: el código de un solo uso le llegaría al otro y el KMS
            // atribuiría la escritura a quien no la hizo (DL-E49 §2).
            ...identidadDelEnlace({ n: recoveryNonce, recoveredEmail: effectiveRecoveredEmail }),
            ...(extra || {}),   // CLI 8: campos extra del paso (p.ej. sole_guardian_attestation)
          });
          log.success(`WizardPage: saveStep "${stepKey}" OK (background)`, saveResult?._debug || {});

          // Stamp real person_ids returned from backend so Step3Relations
          // can reference them. With optimistic advance the user may already
          // be on Step 3 when this resolves — Step 3 will re-render once
          // updateStep fires, picking up the real ids.
          if (stepKey === 'persons' && saveResult?._debug?.personIdMap?.length) {
            const map = {};
            saveResult._debug.personIdMap.forEach(({ _uid, person_id }) => { if (_uid) map[_uid] = person_id; });
            log.debug('WizardPage: stamping personIdMap into stepData.persons', { map });
            // Sobre lo que hay AHORA, no sobre lo que se mandó: si mientras volaba se ha escrito algo
            // más, reponer lo enviado lo desharía en pantalla.
            updateStep('persons', (ahora) => (ahora?.length ? ahora : data).map(p => ({
              ...p, person_id: p.person_id || (p._uid && map[p._uid]) || undefined,
            })));
          }
          log.debug(`WizardPage: calling markStepSaved("${stepKey}") with saved data`, data);
          markStepSaved(stepKey, data);
        } catch (err) {
          // DL-E39: el backend exige step-up fresco para guardar PII →
          // mostrar StepUpReverify y reintentar este mismo paso tras verificar.
          if (err?.code === 'STEPUP_REQUIRED' || /STEPUP_REQUIRED/.test(err?.message || '')) {
            log.warn(`WizardPage: saveStep "${stepKey}" requires step-up`);
            // #30: el servidor dice que la ventana DURA expiró → revocar el espejo
            // local para que el gate de entrada se cierre en TODA la UI PII (no solo
            // el modal de reintento). Cubre el F5 a mitad de ventana, donde el espejo
            // local (sembrado a 10 min completos en hydrate) sobrevivía al servidor.
            revokeStepUpFresh();
            setStepUpPending({ stepKey, data, extra, paso: pasoParaLaEtiqueta });
            throw err;
          }
          // CLI PHONE-E164: rechazo estructurado de formato de teléfono (defensa
          // backend). El gate primario es el frontend (Step2 handleNext); esto cubre
          // el caso de que el formato inválido llegue igualmente al backend.
          if (err?.code === 'INVALID_PHONE') {
            log.warn(`WizardPage: saveStep "${stepKey}" rejected — INVALID_PHONE`);
            showToast(t('step2.phone.invalid'));
            throw err;
          }
          log.warn(`WizardPage: saveStep "${stepKey}" failed (background)`, { message: err.message });
          showToast(t('wizard.save_failed'));
          throw err; // surface al drenaje de la cola — submit lo maneja con gracia
        }
      }, { que: queSeGuarda, clave: stepKey });
    } else {
      log.warn('WizardPage: skipping saveStep', { enrollmentGroupId, stepKey, dirty: needsSave });
    }
    return needsSave;
  };

  /**
   * `0º.tricies.quintricies` — EL ÚNICO OYENTE: al OCULTARSE la pantalla, lo tecleado SALE.
   *
   * **El defecto, medido contra `origin/main`:** el asistente solo encolaba un guardado al pulsar
   * Continuar. No hay guardado por campo ni por tiempo ⇒ lo tecleado vivía SOLO en la memoria del
   * navegador, y **iOS descarta la página** al irse a otra app: al volver se recarga desde cero y
   * se había perdido, sin un solo aviso. Rellenar el paso de personas cinco minutos y cambiar de
   * app podía costar los cinco minutos.
   *
   * ⛔ **`visibilitychange`→`hidden` y `pagehide`, NUNCA `beforeunload`/`unload`**: en iOS esos dos
   * no son fiables y usarlos como única red es no tener red.
   *
   * ⛔ **`navigator.sendBeacon` NO sirve, y va escrito para que nadie lo proponga:** no espera
   * respuesta, así que **un rechazo se perdería** — y el guardado necesita LEER la respuesta (el
   * identificador del trabajo, los rechazos). Un dato «enviado» que el servidor descartó en
   * silencio es el mismo defecto con otra cara. Se manda por el camino normal.
   *
   * ⛔ **Entra POR LA COLA** (`encolarGuardadoDelPaso` → `enqueueSave`), no la salta: el orden
   * personas→vínculos es FIFO a propósito, porque el vínculo necesita el identificador que estampa
   * el de personas.
   *
   * ⛔ **NO toca la ventana de inactividad**: ocultar la pantalla NO es actividad y no la extiende
   * (eso lo vigila `comprobar-verja-publica.mjs`). Aquí solo se manda un guardado, que pasa por su
   * comprobación como cualquier otro.
   *
   * ⚠️ **Y no puede volverse una tormenta**: ocultar y volver varias veces NO dispara N guardados.
   * Lo impide la huella de lo último mandado — y, en cuanto ese guardado aterriza, `isStepDirty`
   * ya lo ve limpio por sí solo.
   */
  const ultimaDescargaRef = useRef('');
  /**
   * Manda lo tecleado en el paso abierto y aún sin guardar. Lo piden las DOS formas de dejar un paso
   * sin pulsar «Continuar»: irse de la página y volver al paso anterior.
   */
  const mandarLoTecleado = () => {
    const borrador = enrollmentGroupId ? leerBorradorDelPaso() : null;
    if (!borrador) return;
    // Lo que un paso guarda por otra puerta (el apoyo educativo, las respuestas): cada uno sabe si
    // tiene algo nuevo que mandar.
    if (borrador.ademas) borrador.ademas();
    if (!borrador.stepKey || !isStepDirty(borrador.stepKey, borrador.data)) return;
    // Anti-tormenta: la MISMA huella no se manda dos veces seguidas. No sustituye a
    // `isStepDirty` —que es quien decide de verdad—: cubre la ventana en que el guardado
    // ya salió pero todavía no ha aterrizado.
    if (huellaDelPaso_(borrador.stepKey, borrador.data) === ultimaDescargaRef.current) return;
    log.info('WizardPage: se deja el paso sin «Continuar» — mandando lo tecleado', { stepKey: borrador.stepKey });
    encolarGuardadoDelPaso(borrador.stepKey, borrador.data, borrador.extra || null, currentStep);
  };
  useEffect(() => {
    const mandarLoPendiente = () => {
      if (document.visibilityState === 'hidden') mandarLoTecleado();
    };
    document.addEventListener('visibilitychange', mandarLoPendiente);
    window.addEventListener('pagehide', mandarLoPendiente);
    return () => {
      document.removeEventListener('visibilitychange', mandarLoPendiente);
      window.removeEventListener('pagehide', mandarLoPendiente);
    };
  });   // sin lista de dependencias A PROPÓSITO: el oyente tiene que ver el paso y los datos de AHORA

const handleNext = async (stepKey, data, extra = null) => {
    log.info(`WizardPage: handleNext step=${currentStep} stepKey=${stepKey}`);
    setValidationError('');  // UX-1: limpia el aviso sticky al avanzar de paso
    markUserTookControl(); // WPERF-1 criterio 4: nav manual → invalida un JUMP de enterSigning pendiente

    // Data-layer pieza 2: el avance YA NO bloquea esperando el save de N-1. El save
    // se ENCOLA (enqueueSave) y corre en background EN ORDEN FIFO (la cola preserva
    // persons→relations: el save de relaciones se ejecuta tras el de personas, que
    // ya estampó el personIdMap). La navegación avanza al instante; el indicador
    // "Guardando…/Todo guardado/Error" (saveState) cubre el estado. El submit final
    // (Step7Review) sí espera el drenaje de la cola (drenarGuardados).

    encolarGuardadoDelPaso(stepKey, data, extra, currentStep);
    // Note: setSaving / "Guardando..." indicator is now driven by hasPendingSave
    // from context, not by this local saving flag. Local flag retained but unused
    // (TODO cleanup: remove the local saving state once we confirm no callers).
    addCompletedStep(currentStep);
    const nextStep = Math.min(currentStep + 1, STEP_COMPONENTS.length - 1);
    log.info(`WizardPage: advancing to step ${nextStep}`);
    setCurrentStep(nextStep);
    window.scrollTo(0, 0);
  };

  // DL-E39: reintenta el saveStep que disparó STEPUP_REQUIRED, ahora que el
  // step-up está fresco server-side. NO re-avanza la UI (handleNext ya avanzó
  // optimistamente); sale por el MISMO guardado de siempre, que también reenvía lo que
  // otros pasos no hubieran podido guardar mientras faltaba el código.
  const retryStepUpSave = () => {
    if (!stepUpPending) return;
    const { stepKey, data, extra, paso } = stepUpPending;
    setStepUpPending(null);
    encolarGuardadoDelPaso(stepKey, data, extra, paso);
  };

  const handleBack = () => {
    setValidationError('');  // UX-1: limpia el aviso sticky al retroceder
    markUserTookControl(); // WPERF-1 criterio 4
    addCompletedStep(currentStep);
    const prevStep = Math.max(currentStep - 1, 0);
    log.info(`WizardPage: going back to step ${prevStep}`);
    mandarLoTecleado();   // antes de soltar el paso: después ya no hay a quién preguntarle
    setCurrentStep(prevStep);
    window.scrollTo(0, 0);
  };

  // El «atrás» del móvil o del navegador vuelve UN paso (lib/atrasDelNavegador.js). Con una pregunta
  // abierta la cancela, como `Esc`. Sin ningún paso en pantalla (la verja, una carga) no se toca.
  const hayPasoEnPantalla = !falloPostCodigo
    && !(recoveredViaMagicLink && resumeToken && (rehydrating || !isStepUpFresh()));
  const alGestoDeAtras = () => {
    if (cancelarLaPregunta() || cerrarLaPolitica()) return;
    if (stepUpPending) { setStepUpPending(null); return; }
    (laVueltaDelPaso() || handleBack)();
  };
  const pasoAhoraRef = useRef(null);
  pasoAhoraRef.current = hayPasoEnPantalla ? { paso: currentStep, volver: alGestoDeAtras } : null;
  const atrasRef = useRef(null);
  useEffect(() => {
    atrasRef.current = atenderElAtras(window, () => pasoAhoraRef.current);
    return atrasRef.current.soltar;
  }, []);
  useEffect(() => { atrasRef.current.igualar(); }, [currentStep, hayPasoEnPantalla]);

  // DL-E38 merge — STEP_FIRST_SIGNING = índice 0-based del primer paso de firma
  // (Step 8 = índice 7). Los Steps 8-11 (índices 7-10) NO usan saveStep (PII /apply);
  // cada uno persiste vía su propio endpoint de firma (saveBillingInfo / submitGdpr
  // Consents / confirmReview / initiateSigningSession) con el signing_token. Su
  // "Siguiente" es el submit del componente funcional, que al completar llama a
  // advanceSigningStep para mover currentStep — SIN pasar por handleNext (que
  // dispararía un saveStep erróneo contra los endpoints /apply).
  // STEP-FRAMEWORK: derivado del catálogo (primer paso savePolicy:'act'), no 7 mágico.
  const STEP_FIRST_SIGNING = FIRST_SIGNING_INDEX;

  /**
   * @param {{sinEscribir?:boolean}=} opts  `sinEscribir` lo manda el atajo de SOLO LECTURA de los
   *   pasos 8/9/10 (`if (locked) { onAdvance({sinEscribir:true}); return; }`): esa pasada NO
   *   persiste nada, así que NO puede contar como «este hijo ya está resuelto» (★ CLI 467).
   */
  const advanceSigningStep = (opts) => {
    markUserTookControl(); // WPERF-1 criterio 4: avanzar la firma a mano invalida un JUMP pendiente
    // ★ CLI 403 — AVANCE POR PANTALLA, no por hijo: no se pasa a la pantalla siguiente hasta que la
    // actual esté RESUELTA para TODOS los hijos admitidos. Al completar la actual para el hijo
    // elegido, se salta al siguiente hijo pendiente de ESTA pantalla; solo cuando no queda ninguno
    // se avanza a la siguiente. El candado jamás queda imposible: un hijo «nada que hacer» o sin
    // datos por hijo cuenta como resuelto (`lib/pantallaDeFirma.js`), y con un solo hijo o sin
    // estado por hijo (`candadoPorHijo` falso) se avanza como siempre.
    if (candadoPorHijo && screenIdActual) {
      const enr = selectedEnrollmentId;
      // ★ CLI 467 — UNA PASADA EN SOLO LECTURA YA NO RESUELVE A NADIE. El atajo
      // `if (locked) { onAdvance({sinEscribir:true}); return; }` de los pasos 8/9/10 avanza SIN
      // persistir: marcar al hijo ahí satisfacía el candado en vacío y su `REVIEW_CONFIRMED` no se
      // escribía jamás. Solo se le marca si de verdad escribió, o si YA estaba resuelto —y
      // «su lectura está confirmada» cuenta como resuelto en las tres pantallas, porque entonces su
      // documentación entera salió a firma y no queda nada que escribirle (así el tutor tampoco se
      // queda atascado ante un paso cerrado sin nada que hacer).
      const hijoQueAvanza = enr ? (hijosFirma.find((h) => h.enrollment_id === enr) || null) : null;
      const resuelve = (opts && opts.sinEscribir === true)
        ? (hijoResueltoEnPantalla(hijoQueAvanza, screenIdActual, resueltosLocales)
           || hijoResueltoEnPantalla(hijoQueAvanza, 's_review', resueltosLocales))
        : true;
      if (opts && opts.sinEscribir === true && !resuelve) {
        log.info(`WizardPage: pantalla ${screenIdActual} — pasada en solo lectura; el hijo elegido NO se marca resuelto`);
      }
      const nuevos = {
        ...resueltosLocales,
        [screenIdActual]: { ...(resueltosLocales[screenIdActual] || {}), ...((enr && resuelve) ? { [enr]: true } : {}) },
      };
      // Se apunta sobre lo de la sesión, no sobre lo ya filtrado: si el reintento de otro hijo entra,
      // el suyo sigue contando.
      if (enr && resuelve) {
        setResueltosEnSesion(prev => ({ ...prev, [screenIdActual]: { ...(prev[screenIdActual] || {}), [enr]: true } }));
      }
      const pendientes = hijosPendientesEnPantalla(hijosFirma, screenIdActual, nuevos);
      if (pendientes.length) {
        // Quedan hijos por resolver en ESTA pantalla → al siguiente pendiente, SIN avanzar.
        log.info(`WizardPage: pantalla ${screenIdActual} — quedan ${pendientes.length} hijo(s); salto al siguiente`);
        setSelectedEnrollmentId(pendientes[0].enrollment_id);
        window.scrollTo(0, 0);
        return;
      }
      // Todos resueltos en esta pantalla → avanzar, y preparar el primer pendiente de la siguiente.
      addCompletedStep(currentStep);
      const nextStep = Math.min(currentStep + 1, STEP_COMPONENTS.length - 1);
      const nextScreenId = STEP_CATALOG[nextStep]?.id || null;
      const primeroSiguiente = (nextStep >= FIRST_SIGNING_INDEX && nextScreenId)
        ? primerPendienteEnPantalla(hijosFirma, nextScreenId, nuevos) : null;
      setSelectedEnrollmentId(primeroSiguiente ? primeroSiguiente.enrollment_id
        : (hijosFirma[0] ? hijosFirma[0].enrollment_id : null));
      log.info(`WizardPage: pantalla ${screenIdActual} resuelta para todos → avanza ${currentStep} → ${nextStep}`);
      setCurrentStep(nextStep);
      window.scrollTo(0, 0);
      return;
    }
    addCompletedStep(currentStep);
    const nextStep = Math.min(currentStep + 1, STEP_COMPONENTS.length - 1);
    log.info(`WizardPage: advancing signing step ${currentStep} → ${nextStep}`);
    setCurrentStep(nextStep);
    window.scrollTo(0, 0);
  };

  // DL-E38 merge — puente Step 7 → firma INLINE (antes navigate('/sign')).
  // Resuelve el signing_context per-guardian (signing_token ya server-side, KAL-4),
  // llama resolveSigningToken para obtener `steps` (billing/gdpr/review/signed) y
  // aterriza en el sub-paso correcto: una familia que ya hizo billing entra en GDPR,
  // etc. (resume mid-signing). Marca completados los pasos previos al de aterrizaje
  // para que el top-nav resalte coherente. Si el token aún no se resolvió (caso raro
  // multi-guardian ambiguo), muestra el toast recuperable — NUNCA entra a firmar sin
  // identidad (los consentimientos GDPR son per-guardian). KAL-7: el token NUNCA va
  // en la URL — vive en signingContext (React state) + se pasa por props a los steps.
  const enterSigning = () => {
    // WIZ-NAV-CANON (Diego 2026-06-11) — "NO HAY DIFERENCIA entre pasar del 4 al 5 o
    // del 7 al 8. Esto lo controlan única y exclusivamente el estado de la máquina de
    // estados y los hitos." La navegación 7→8 es una transición de paso NORMAL gobernada
    // SOLO por el estado (canAdvance: AD + signing_ready + no COMPLETED). NUNCA pide al
    // CLIENTE un signing_token/contexto como precondición de NAVEGAR: el firmante lo
    // resuelve el BACKEND en el momento del ACTO (saveBillingInfo/submitGdprConsents/
    // confirmReview/initiateSigningSession derivan la identidad del resume_token de
    // sesión vía requireSignerContext_ + binding server-side, @157). Si en el acto no
    // se puede identificar al firmante, el ERROR DEL ACTO lo dice ahí — jamás bloquea
    // esta navegación previa. KAL-4 intacta (identidad siempre server-side del token).
    // El contexto del firmante (sub-pasos billing/gdpr/review/signed) viene en la
    // hidratación consolidada (signingContext.steps) cuando existe — informativo, no gate.
    log.info('[DBG enterSigning] click (state-driven, sin gate de ctx)', {
      has_ctx: !!(signingContext && signingContext.signing_token),
      admission_steps: signingContext && signingContext.steps,
    });
    markUserTookControl();
    if (signingContext) setSignerCtx(signingContext); // alimenta members/estado de los Steps 8-11 (best-effort)
    addCompletedStep(6);
    setCurrentStep(STEP_FIRST_SIGNING);
    window.scrollTo(0, 0);
  };

  // DL-E70 — con DOS o más tutores, el reparto de pagos que ya consta lo eligió uno de ellos, y
  // cambiarlo avisa al otro: desbloquearlo es un acto CONSCIENTE (se pregunta antes de abrir el
  // campo), no un botón que se pulsa sin querer. Con un solo tutor no cambia nada. El criterio
  // sale de lo ya hidratado, nunca de una marca nueva en el navegador.
  // ⛔ Y CUÁNTOS TUTORES HAY NO SE CUENTA AQUÍ: `stepData.persons` viene recortado a «yo + los
  // menores» (DL-E49 §2), así que contar los tutores ahí da 1 SIEMPRE y esta pregunta no saldría
  // jamás. La señal que sobrevive al recorte vive en `lib/tutoresDeLaSolicitud.js`.
  const handleUnlock = async () => {
    const dosOMasTutores = hayMasDeUnTutor(stepData, (stepData && stepData.persons) || []);
    if (STEP_CATALOG[currentStep] && STEP_CATALOG[currentStep].id === 's_billing' && dosOMasTutores) {
      const confirmado = await pedirConfirmacion({
        mensaje:        t('signing.billing.unlock_confirm'),
        textoConfirmar: t('signing.billing.unlock_confirm_boton'),
      });
      if (!confirmado) return;
    }
    removeCompletedStep(currentStep);
  };

  const handleStartOver = async () => {
    if (!resumeToken) return;
    // Se pregunta con el cuadro del asistente (antes era el del navegador). La promesa no
    // se resuelve hasta que la familia contesta: nada de lo de abajo — descartar la
    // solicitud — puede ocurrir antes de esa respuesta.
    const confirmado = await pedirConfirmacion({
      mensaje:        t('wizard.abandon_confirm'),
      textoConfirmar: t('wizard.abandon_confirm_boton'),
    });
    if (!confirmado) return;
    log.info('WizardPage: abandoning session', { enrollmentGroupId });
    setAbandoning(true);
    try {
      await gasCall('abandonSession', { resume_token: resumeToken });
      log.success('WizardPage: session abandoned');
      clearSession();
      navigate('/consent');
    } catch (err) {
      log.error('WizardPage: abandonSession failed', { message: err.message });
      // Even on backend failure, clear local state — the user wanted out.
      // The backend session becomes a 7-day-expiring orphan instead of an
      // abandoned-marked row; acceptable degradation.
      clearSession();
      navigate('/consent');
    } finally {
      setAbandoning(false);
    }
  };

  const handleSaveLater = async () => {
    // ②26: la llave de esta acción es el resume_token, igual que en `saveStep` /
    // `abandonSession`. El servidor DERIVA de él el expediente (KAL-4) y ya no
    // acepta que el identificador venga en la petición — mandarlo abría la puerta
    // a que cualquiera pidiera el enlace de una familia ajena.
    if (!resumeToken) {
      log.warn('WizardPage: Save Later clicked but no resumeToken in context');
      return;
    }
    log.info('WizardPage: sending magic link for Save & Continue Later', { enrollmentGroupId });
    setSendingMagicLink(true);
    try {
      const sent = await gasCall('sendMagicLink', {
        resume_token: resumeToken, // KAL-4: el grupo lo deriva el servidor del token
      });
      // SPEC-WIZ-WARMUP-V2: kick fire-and-forget del precalentado (ticket opaco;
      // el token rotado solo viaja por email — ver LandingPage para el racional).
      if (sent && sent.warm_ticket) gasCall('warmBundle', { ticket: sent.warm_ticket }).catch(() => {});
      log.success('WizardPage: magic link sent');
      showToast(t('wizard.save_later_sent'));
    } catch (err) {
      log.error('WizardPage: sendMagicLink failed', { message: err.message });
      showToast(t('wizard.save_later_error'));
    } finally {
      setSendingMagicLink(false);
    }
  };

  const StepComponent = STEP_COMPONENTS[currentStep];

  // RESPONSIVE-UI (2026-06-11): el paso de REVISIÓN DE DOCUMENTOS (s_review, Step 10)
  // ensancha el contenedor del wizard para que el visor PDF aproveche el ancho del
  // monitor. Derivado del CATÁLOGO (id), no de un índice mágico. El resto de pasos
  // mantiene el ancho de lectura cómodo (.wizard-body). Solo layout — cero lógica.
  const isWideStep = STEP_CATALOG[currentStep]?.id === 's_review';

  // ── WIZ-NAV-CANON (Diego 2026-06-11) — fuente de verdad ÚNICA del gate 7→8 + banners ──
  // "NO HAY DIFERENCIA entre pasar del 4 al 5 o del 7 al 8. Esto lo controlan única y
  // exclusivamente el estado de la máquina de estados y los hitos." La navegación 7→8 la
  // gobierna SOLO el estado: AD + signing_ready + no COMPLETED. CERO dependencia del
  // signing_context del CLIENTE para NAVEGAR (eliminado el segundo sistema de gating). El
  // firmante lo resuelve el BACKEND en el ACTO (requireSignerContext_ del resume_token,
  // @157) — si falla, el error vive EN el acto, no aquí.
  const _gateState   = admissionState?.state_code || null;
  const _gateReady   = !!admissionState?.signing_ready;
  const _gateStatus  = admissionState?.signing_status || null;
  const _hasCtx      = !!(signingContext && signingContext.signing_token); // SOLO informativo
  const _hasGuardian = !!admissionState?.recovered_guardian_person_id;      // SOLO informativo
  // ⭐ 2026-08-27 — LA PUERTA SALE DE UN HITO, no de comparar situaciones. `_gateState` era el
  // Estado del hijo MENOS avanzado, así que **rechazar a un hermano DESBLOQUEABA la firma y
  // ponerlo en lista de espera la BLOQUEABA** — nadie decidió eso: salía de ordenar por
  // `display_order`. Hoy el servidor dice si el hito «admisión resuelta» está completo, y quién
  // lo completa es CONFIGURACIÓN (efecto + guard en la arista), no código.
  //
  // ⛔ El SEGURO DE PUBLICACIÓN que caía a `state_code === 'AD'` con el campo ausente se RETIRÓ
  // (drenaje :08 v1045): el servidor del asistente lo manda SIEMPRE como booleano desde hace meses
  // (`@312`), así que ausente ya solo puede ser un fallo, y un hito que no consta no abre (falla cerrado).
  // ⭐ 2026-08-27 — de quién habla cada situación. UN SOLO SITIO lo compone, porque lo miran el
  // rótulo del paso 7 y el banner de la firma (`SigningChildrenBanner`).
  // ⛔ NO decide de quién es nada: casa el identificador que manda el servidor con las personas
  // que el navegador ya tiene. Sin nombre resuelto, etiqueta genérica.
  // `0º.tricies.novemtricies` §UX (2026-09-06): la lógica se extrajo a `lib/hermanos.js`
  // (función PURA) para que este componente y `SigningChildrenBanner` NO diverjan — dos lectores
  // del mismo dato divergen (CLAUDE.md §"Regla — refactors preservan el código probado").
  const hermanosConSituacion = useMemo(
    () => hermanosConSituacionPura(admissionState?.por_alumno, stepData?.persons, t),
    [admissionState, stepData, t]
  );

  // ★ CLI 403 — EL TRAMO FINAL POR PANTALLA. `screenIdActual` = la pantalla de firma en curso
  // (s_billing/s_gdpr/s_review/s_sign) o null fuera del tramo. `hijosFirma` = los hijos admitidos
  // (con su estado por hijo). `candadoPorHijo` = hay varios hijos admitidos CON estado del servidor
  // ⇒ el avance se gobierna por pantalla; si no, degrada al comportamiento de siempre.
  const screenIdActual = useMemo(
    () => (currentStep >= FIRST_SIGNING_INDEX ? (STEP_CATALOG[currentStep]?.id || null) : null),
    [currentStep]
  );
  const hijosFirma = useMemo(
    () => hermanosConSituacion.filter((h) => h.admitido),
    [hermanosConSituacion]
  );
  const candadoPorHijo = hijosFirma.length > 1 && hayEstadoPorHijo(hijosFirma);

  // ★ CLI 467 — LA LECTURA CONFIRMADA QUE CIERRA LOS PASOS 8/9/10 ES LA DEL HIJO EN PANTALLA.
  // Los tres pasos de firma declaran `closedBy:['REVIEW_CONFIRMED']` (`steps/catalog.js`), y esa
  // condición era UN SOLO BOOLEANO DE GRUPO (`WizardContext.reviewConfirmed`): confirmada la
  // lectura del PRIMER hermano, los pasos del SEGUNDO quedaban `LOCKED`, avanzaban sin escribir y
  // su `REVIEW_CONFIRMED` no se escribía nunca ⇒ la regla anclada a `REVIEW_CONFIRMED_AT` no le
  // mandaba el sobre jamás, y sobrevivía a recargar (la marca se persiste en `sessionStorage`).
  //
  // ⛔ EL CRITERIO NO SE INVENTA: es el lector ÚNICO `hijoResueltoEnPantalla`
  // (`lib/pantallaDeFirma.js`), el mismo que gobiernan el selector y el candado del avance. Dos
  // lectores del mismo criterio divergen.
  // ⛔ SOLO EN EL TRAMO DE FIRMA (`screenIdActual` no nulo). Los pasos 1-7 también declaran
  // `REVIEW_CONFIRMED` entre sus `closedBy`, y ahí la pregunta no es por hijo: se quedan con el
  // booleano de grupo, byte a byte como hoy.
  // ⛔ Y SIN CANDADO POR HIJO (un solo hijo admitido, o servidor que todavía no manda
  // `por_alumno[].pasos`), tampoco cambia nada: `reviewConfirmed` tal cual.
  const hijoEnPantalla = (candadoPorHijo && selectedEnrollmentId)
    ? (hijosFirma.find((h) => h.enrollment_id === selectedEnrollmentId) || null) : null;
  const reviewConfirmedDelPaso = (candadoPorHijo && screenIdActual && hijoEnPantalla)
    ? hijoResueltoEnPantalla(hijoEnPantalla, 's_review', resueltosLocales)
    : reviewConfirmed;

  // ★ CLI 403 — DEFECTO de selección al entrar al tramo (o al cambiar de pantalla): el primer hijo
  // pendiente de la pantalla actual. Fuera del tramo se limpia, para que el pulso no fije un hijo
  // viejo. Si el hijo elegido sigue siendo válido, no se toca.
  useEffect(() => {
    if (!candadoPorHijo || !screenIdActual) {
      if (currentStep < FIRST_SIGNING_INDEX && selectedEnrollmentId) setSelectedEnrollmentId(null);
      return;
    }
    if (selectedEnrollmentId && hijosFirma.some((h) => h.enrollment_id === selectedEnrollmentId)) return;
    const primero = primerPendienteEnPantalla(hijosFirma, screenIdActual, resueltosLocales) || hijosFirma[0];
    if (primero && primero.enrollment_id) setSelectedEnrollmentId(primero.enrollment_id);
  }, [candadoPorHijo, screenIdActual, hijosFirma, selectedEnrollmentId, currentStep]); // eslint-disable-line

  // ★ CLI 403 — al ELEGIR un hijo, se trae SU contexto (signing_token + pasos) por el MISMO camino
  // del pulso (`getAdmissionState` con `selected_enrollment_id`). Es una acción del tutor (no el
  // pulso automático): un viaje, solo en el tramo. `refreshAdmissionState` deja `signingContext`
  // apuntando al hijo elegido, y de ahí sale el `signing_token` que alimenta los pasos 8-11.
  useEffect(() => {
    if (!candadoPorHijo || !selectedEnrollmentId || !resumeToken || currentStep < FIRST_SIGNING_INDEX) return;
    gasCall('getAdmissionState', {
      resume_token: resumeToken,
      recovered_email: recoveredEmail || undefined,
      n: recoveryNonce || undefined,
      selected_enrollment_id: selectedEnrollmentId,
    }).then((data) => {
      refreshAdmissionState(data);
      sincronizarVentanaStepUp(data && data.step_up_restante_s, data && data.step_up_cierre);
    }).catch((e) => log.warn('WizardPage: no se pudo traer el contexto del hijo elegido', { message: e && e.message }));
  }, [selectedEnrollmentId]); // eslint-disable-line

  // drenaje :08 v1045: la puerta es el HITO y nada más — el respaldo `'AD'` de la ventana de
  // publicación se retiró con el servidor del asistente vivo (`@312`): ausente es «no» (falla cerrado).
  const _puertaAbierta = admissionState?.firma_desbloqueada === true;
  const canAdvance =
    currentStep === 6
    && _puertaAbierta
    && _gateReady
    && _gateStatus !== 'COMPLETED';
  // Banner amarillo: ÚNICO aviso de navegación restante — expediente Aprobado pero la
  // firma TODAVÍA NO está iniciada server-side (signing_ready:false real) y no completada.
  // Es la única razón legítima por la que el avance permanece bloqueado (la sesión de firma
  // del grupo aún no existe, P200/P201). NO depende del contexto del cliente.
  const showYellowBanner =
    currentStep === 6
    && _puertaAbierta
    && !_gateReady
    && _gateStatus !== 'COMPLETED';
  // Banner rojo "confirma tu email": ELIMINADO como BLOQUEADOR de navegación (WIZ-NAV-CANON).
  // La identidad del firmante NO es una precondición de navegar — el aviso de "no pudimos
  // identificarte, entra desde tu enlace" solo puede aparecer EN el acto que falle (Steps
  // 8-10), nunca como puerta del Step 7. Ya no existe la variable showRedBanner.
  const _bannerLabel = canAdvance ? 'none' : (showYellowBanner ? 'yellow' : 'none');
  // Instrumentación: una línea por evaluación del gate. has_ctx/has_guardian quedan SOLO
  // como informativos — NO participan en el veredicto de navegación (canAdvance/banner).
  log.info('[DBG gate]', {
    state: _gateState, signing_ready: _gateReady, status: _gateStatus,
    canAdvance, banner: _bannerLabel,
    _info_has_ctx: _hasCtx, _info_has_guardian: _hasGuardian,
  });

  // WIZARD-GATE-ORDER (Diego 2026-06-09) — Mientras una sesión RECUPERADA por
  // magic-link se está rehidratando (resume_token presente + rehydrating===true),
  // mostrar un LOADER NEUTRO en vez del shell del wizard con StepSkeleton. Sin esto,
  // como `mustPassEntryGate` exige `!rehydrating`, durante la rehidratación se caía al
  // return del shell (header + stepper + esqueletos) → flash de "pantalla desbloqueada
  // con datos fantasma" ANTES del OTP. Este early-return va ANTES del cálculo de
  // `mustPassEntryGate`: al terminar la rehidratación (!rehydrating) el flujo sigue
  // intacto y el gate decide wizard (si fresco, B) u OTP (si no). NO aplica a un
  // arranque NUEVO (sin recoveredViaMagicLink/resumeToken) → ese sigue al wizard normal.
  // Reutiliza LoadingSpinner (neutro, sin header/stepper/StepSkeleton) — patrón ResumePage.
  // CLI IMPL-E (2026-06-09): este loader cubre AHORA AMBOS hydrates de una sesión
  // recuperada — (1) el hydrate de reload pre-OTP (efecto needsHydration, descubre
  // el gate) y (2) el hydrate POST-OTP (onVerified del StepUpGate, trae la PII). El
  // segundo también marca rehydrating=true/false, así que el formulario nunca se
  // renderiza con stepData vacío durante esa rehidratación (~17-44s). La condición
  // NO cambia — sigue (recoveredViaMagicLink && resumeToken && rehydrating).
  if (recoveredViaMagicLink && resumeToken && rehydrating) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <LoadingSpinner messages={['resume.loading', 'loading.rotating.2', 'loading.rotating.3']} />
      </div>
    );
  }

  // DL-E39 ENMIENDA — GATE DE ENTRADA (Diego 2026-06-06). Una sesión recuperada
  // por magic-link (resume_token → expediente con PII existente) NO muestra NINGÚN
  // paso ni dato hasta superar el OTP de entrada. El gate reaparece tras 10 min de
  // inactividad (isStepUpFresh() pasa a false; el ticker de WizardContext fuerza
  // el re-render). NO aplica a un arranque nuevo (/apply sin PII, la familia
  // verifica su email en sesión): esos no son recoveredViaMagicLink. El gate
  // espera a que termine la rehidratación (necesita el resumeToken del expediente).
  const mustPassEntryGate = recoveredViaMagicLink && !rehydrating && resumeToken && !isStepUpFresh();
  if (mustPassEntryGate) {
    return (
      <StepUpGate
        /* OTP-WARM: el warm pre-OTP lleva LA MISMA identidad que usará el hydrate
           post-OTP (abajo) — n + recovered_email + language entran en la clave de
           la cache warm del KMS; sin ellos el warm no haría hit. Sin PII: warmSession
           devuelve solo {ok,warmed}. sendVerificationCode ignora los extras. */
        tokenPayload={{ resume_token: resumeToken, recovered_email: effectiveRecoveredEmail, n: recoveryNonce || undefined, language: i18n.language }}
        onVerified={(restanteS, cierre) => {
          // Los dos argumentos SOLO llegan cuando la respuesta de `verifyEmail` murió en el
          // transporte y la verja preguntó a `getAdmissionState` si la ventana ya estaba abierta
          // (el servidor había acertado). En el camino normal llegan `undefined` ⇒
          // `markStepUpFresh(undefined, undefined)` es byte-idéntico a `markStepUpFresh()`:
          // los 10 min locales de respaldo. Con ellos se usa el tiempo REAL que reporta el
          // servidor, que es lo que pinta el aviso de los dos minutos.
          markStepUpFresh(restanteS, cierre);
          // P-PII-GATE: la resumeSession previa al OTP llegó gateada (sin PII,
          // pre-step-up). Tras el OTP el backend marcó el grupo fresco (verifyEmail
          // stepup:true) → re-hidratamos para cargar la PII del expediente ahora
          // permitida. Sin esto el stepData quedaría vacío tras pasar el gate.
          //
          // ★ CLI 22 — el viaje y lo que se hace con su fallo viven en UN SOLO SITIO,
          // `hidratarTrasElCodigo` (arriba), que es el mismo que usa el botón de
          // «volver a intentarlo». Dos copias de este `catch` divergirían, y la que se
          // quedara atrás volvería a dejar el cuestionario en blanco sin decir nada.
          hidratarTrasElCodigo();
        }}
        /* ⛔ 2026-09-13 (Diego, FIRME) — el código NO se auto-envía al entrar por el enlace.
           La verja muestra el botón «Enviar código» y la familia lo pulsa una vez. Motivo:
           con auto-envío, quien no lee pulsa igual, le llega un SEGUNDO código que invalida
           al auto-enviado, teclea el viejo → error → bucle. `otpAutoSentForRecovery` queda
           sin uso funcional (se conserva su cableado por si se revierte). */
        shouldAutoSend={false}
        onAutoSent={markOtpAutoSentForRecovery}
        /* `0º.tricies.nonies`: la verja se DESMONTA en cuanto arranca la rehidratación y
           vuelve a montarse al terminar. Sin esto, la segunda instancia olvidaba que el
           código ya iba de camino y le pedía a la familia que enviara otro — que invalida
           al primero. El hecho vive en el contexto, no en el componente. */
        envioPrevio={otpEnvioEntrada}
        onEnvioPedido={marcarOtpEntradaPedido}
        onEnvioFallido={marcarOtpEntradaFallido}
      />
    );
  }

  /**
   * ★ CLI 22 (2026-09-27) — LA PANTALLA DEL FALLO DE DESPUÉS DEL CÓDIGO.
   *
   * Antes de esto el formulario se pintaba VACÍO y en silencio. Lo que se enseña aquí es lo
   * mismo que ya enseña `ResumePage` para las dos clases que se quedan en la página, con SUS
   * MISMOS textos (`resume.fail.*`): dicen exactamente lo que hay que decir —«tu enlace
   * sigue siendo válido: no hace falta que pidas otro»— y ya están en los dos idiomas.
   *
   * ⛔ AQUÍ NO SE OFRECE PEDIR OTRO ENLACE, y no es un olvido: pedirlo ROTA el token y deja
   * muerto el que el tutor tiene. La única clase en la que pedir otro es la salida correcta
   * —el enlace muerto de verdad— ni siquiera llega hasta aquí: se fue a la portada.
   *
   * ⛔ VA DESPUÉS de `mustPassEntryGate` a propósito: si mientras el tutor mira este aviso
   * se le agota la ventana de los diez minutos, manda la verja, no esta pantalla.
   */
  if (falloPostCodigo) {
    const esNombrado = falloPostCodigo.clase === 'ERROR_NOMBRADO';
    return (
      <div style={{ textAlign: 'center', padding: '80px 24px 0' }} data-testid="poscodigo-fallo">
        <div className="kis-card" style={{ maxWidth: 520, margin: '0 auto', textAlign: 'left' }}>
          <h2 style={{ fontSize: '1.15rem', marginBottom: 12 }}>
            <i className="bi bi-exclamation-triangle-fill" style={{ color: '#f37021', marginRight: 8 }} />
            {t(esNombrado ? 'resume.fail.named_title' : 'resume.fail.retry_title')}
          </h2>
          <p style={{ color: 'var(--muted)' }} data-testid="poscodigo-fallo-cuerpo">
            {t(esNombrado ? 'resume.fail.named_body' : 'resume.fail.retry_body')}
          </p>
          {esNombrado && falloPostCodigo.mensaje && (
            <p style={{ color: 'var(--muted)', fontSize: '0.9rem' }} data-testid="poscodigo-fallo-motivo">{falloPostCodigo.mensaje}</p>
          )}
          <button
            type="button"
            className="btn-kis"
            data-testid="poscodigo-reintentar"
            onClick={hidratarTrasElCodigo}
          >{t('resume.fail.retry_btn')}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="wizard-layout">
      {/* UX-1: zona superior STICKY — header + stepper + SaveIndicator + resumen de
          validación. z-index por debajo de los overlays (9999/10000); fondo opaco para
          que el contenido no se transparente al hacer scroll. Los overlays internos son
          position:fixed → no los afecta el sticky. */}
      <div className="wizard-sticky-top" style={{ position: 'sticky', top: 0, zIndex: 500, background: 'var(--bg, #f8f9fa)' }}>
      {/* Header */}
      <header className="kis-header">
        <div className="brand">
          <img src={LOGO} alt="KIS" />
          <div>
            <div className="brand-name">Kaleide International School</div>
            <div className="brand-sub">{t('landing.header_sub')}</div>
          </div>
        </div>
        <LangToggle />
      </header>

      {/* DL-C-B (b): el overlay opaco full-page de rehidratación se sustituyó por un
          StepSkeleton en el área de contenido (más abajo) → render progresivo: el shell
          (header + progress) es visible desde el primer frame, no una pantalla tapada. */}

      {/* Saving overlay. WIZARD-UX: rotating reassuring copy (context-specific first). */}
      {(saving || sendingMagicLink) && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 9999,
          background: 'rgba(248,249,250,0.88)',
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          backdropFilter: 'blur(3px)',
        }}>
          <LoadingSpinner messages={
            sendingMagicLink
              ? ['wizard.sending_magic_link', 'loading.rotating.2', 'loading.rotating.3']
              : ['wizard.saving', 'loading.rotating.2', 'loading.rotating.4']
          } />
        </div>
      )}

      {/* DL-E39: step-up requerido al guardar PII (saveStep → STEPUP_REQUIRED).
          Modal de re-verificación; al verificar, markStepUpFresh + reintento. */}
      {stepUpPending && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 10000,
          background: 'rgba(20,30,30,0.55)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
          backdropFilter: 'blur(2px)',
        }}>
          <div style={{ maxWidth: 460, width: '100%' }}>
            <StepUpReverify
              // ②24 — el código va al buzón del tutor que opera, no siempre al del tutor 1.
              tokenPayload={{ resume_token: resumeToken,
                              ...identidadDelEnlace({ n: recoveryNonce, recoveredEmail: effectiveRecoveredEmail }) }}
              prompt={t('stepup.save_prompt')}
              onVerified={() => { markStepUpFresh(); retryStepUpSave(); }}
            />
            <div style={{ textAlign: 'center', marginTop: 10 }}>
              <button
                type="button"
                className="btn btn-link btn-sm"
                style={{ color: '#fff' }}
                onClick={() => setStepUpPending(null)}
              >
                {t('stepup.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2026-08-20 — «¿sigues ahí?»: el aviso de los dos minutos. Solo se pinta cuando la
          ventana está a punto de caducar, que —al reiniciarla la actividad— significa que
          nadie ha tocado la pantalla en ocho minutos. Ver `AvisoDeVentana`. */}
      <AvisoDeVentana />
      {/* 0º.tricies.octies (B) — un guardado que el KMS acabo rechazando deja de ser mudo.
          Va aqui arriba, fuera del paso, porque el fallo llega minutos DESPUES de que la
          familia haya avanzado: un aviso dentro del paso moriria con el paso desmontado. */}
      <AvisoGuardadosQueNoLlegaron />

      {/* Progress */}
      <WizardProgress currentStep={currentStep} />

      {/* Submitted notice — replaces Save-later bar when session is read-only.
          CLI 26 (2026-06-01): expanded copy to point families to admissions email
          when they need changes — the wizard cannot reopen a submitted
          application; only KMS staff can transition it back to NEEDS_MORE_INFO. */}
      {isSubmitted ? (
        <>
        <div style={{
          background: '#e8f5e9', borderBottom: '2px solid #43a047',
          padding: '12px 20px', display: 'flex', alignItems: 'flex-start', gap: 12,
          color: '#1b5e20', fontSize: '0.9rem',
        }}>
          <i className="bi bi-check-circle-fill" style={{ fontSize: '1.2rem', marginTop: 2 }} />
          <div>
            <div style={{ fontWeight: 700, marginBottom: 2 }}>
              {/* P216: real admission state (sysStates_T designation), not the
                  binary "enviada". Falls back to the legacy title pre-resume. */}
              {admissionState?.state_label
                ? t('submitted.real_state', { state: admissionState.state_label })
                : t('submitted.locked.title')}
            </div>
            {/* ⭐ 2026-08-27 — LA LISTA DE HERMANOS. El rótulo de arriba dice la situación del hijo
                MENOS avanzado (resumen conservador, `Code.js`), y hasta hoy **nada decía que hubiera
                otro hijo**: una familia con Jara admitida y Pepito en lista de espera leía «En lista
                de espera» y no sabía de quién.
                ⛔ Con UN solo hijo NO se pinta — no hay nada que comparar y sería ruido. Con varios
                se pinta SIEMPRE, coincidan o no (Diego, 2026-08-27: «Claro, siempre se debe avisar»).
                El nombre sale de las personas que el asistente YA tiene; si no lo hubiera, la
                etiqueta genérica — **nunca un identificador en crudo delante de la familia**. */}
            {hermanosConSituacion.length > 1 && (
              <div data-testid="paso7-hermanos" style={{ fontWeight: 400, marginTop: 8 }}>
                <div style={{ fontWeight: 600, marginBottom: 2 }}>{t('submitted.por_hijo.title')}</div>
                {hermanosConSituacion.map((h, i) => (
                  <div key={h.enrollment_id || i} data-testid="paso7-hermano"
                       style={{ display: 'flex', gap: 6 }}>
                    <span style={{ fontWeight: 600 }}>{h.nombre}</span>
                    <span>·</span>
                    <span>{h.situacion}</span>
                  </div>
                ))}
              </div>
            )}
            <div style={{ fontWeight: 400 }}>
              {/* P-BANNER: cuerpo state-aware (AD→sigue con la firma, IN→falta info,
                  resto→genérico "en revisión"). Fallback i18n al body genérico para
                  cualquier state_code sin copy dedicado. El título ya es state-aware (P216). */}
              {admissionState?.state_code
                ? t('submitted.body_by_state.' + admissionState.state_code, t('submitted.locked.body'))
                : t('submitted.locked.body')}
            </div>
            {/* WIZ-NAV-CANON (Diego 2026-06-11): el banner rojo "confirma tu email" se
                ELIMINÓ como BLOQUEADOR de navegación. La identidad del firmante NO es una
                precondición de navegar — "si no me identifica bien en el paso 7 no debería
                dejarme pasar del 1 al 2 tampoco". El aviso de "no pudimos identificarte,
                entra desde tu enlace" solo puede surgir EN el acto que falle (Steps 8-10),
                resuelto server-side del resume_token (requireSignerContext_, @157). Aquí
                showRedBanner es constante false. */}

            {/* DL-E38 merge (flujo continuo 1→11, Diego 2026-06-07): el avance a la
                firma deja de ser un salto a /sign con un botón verde especial. Ahora
                es el "Siguiente" estándar del wizard que avanza currentStep 7→8 INLINE
                (Steps 8-11 renderizan los componentes funcionales de firma dentro del
                propio wizard — ver Step8Billing..Step11Sign). La PUERTA al Step 8 sigue
                siendo state-driven: estado AD + sesión de firma del grupo existe
                (`signing_ready`) + no COMPLETED. El CLICK resuelve el signing_token
                per-guardian (signingContext, server-side, KAL-4) y entra a la firma;
                si no está resuelto (raro multi-guardian ambiguo) muestra el toast
                recuperable — NUNCA entra a firmar sin identidad (GDPR es per-guardian).
                KAL-7: el token NUNCA va en la URL — vive en React state + props. La
                identidad legalmente vinculante sigue en el ACTO de firma
                (requireSigningToken_, P222) — sin cambios. */}
            {/* WIZARD — nav arriba/abajo (Diego 2026-06-07): el botón de avance a
                la firma ya NO vive en este banner. Ahora lo renderiza el panel del
                Step 7 (Step7Review) ARRIBA y ABAJO, en las mismas ubicaciones que
                los StepNav de los pasos 1-6 (via onAdvanceToSigning + canAdvance
                ToSigning, gobernado por estado AD + signing_ready). Evita el botón
                suelto descolocado en el banner. */}

            {/* P215 opción (b) ELIMINADA (CLI AD-SPLIT): el selector in-app
                "¿quién eres?" queda descartado por razón legal (auto-declaración de
                identidad antes del acto de firma). Familias con ≥2 guardians se
                resuelven por el recovery link per-guardian (cada guardian recupera
                con SU email → Vía 1 deriva su signing_token, sin selector). */}

            {/* WIZARD-STEP7-COMPLETED (2026-06-07): expediente Admitido (AD) y la
                firma YA COMPLETADA (todos los guardians firmaron / sesión terminal
                COMPLETED). Antes este caso caía al banner "firma en preparación"
                para siempre, porque los resolvers del puente de entrada filtran
                signers !signed_at → 0 elegibles y la sesión terminal por el filtro
                non-terminal → signing_available=false + sin candidatos. El backend
                ahora expone admission.signing_status='COMPLETED' (aditivo) y aquí
                mostramos un estado terminal de ÉXITO en lugar del banner mudo. NO
                toca el modelo de autorización (KAL-4). */}
            {currentStep === 6
              && admissionState?.firma_desbloqueada === true
              && admissionState?.signing_status === 'COMPLETED' && (
              <div
                style={{
                  marginTop: 12, display: 'flex', alignItems: 'flex-start', gap: 8,
                  background: '#e8f5e9', border: '1px solid #a5d6a7', borderRadius: 8,
                  padding: '10px 12px', color: '#1b5e20', fontSize: '0.88rem',
                }}
              >
                <i className="bi bi-check-circle-fill" style={{ marginTop: 2, color: '#2e7d32' }} />
                <div>
                  <div style={{ fontWeight: 700 }}>{t('wizard.signing_completed_title')}</div>
                  <div style={{ marginTop: 2 }}>{t('wizard.signing_completed_body')}</div>
                </div>
              </div>
            )}

            {/* WIZARD — AD unlocks step 8 (Option A, 2026-06-07): expediente Admitido
                (AD) pero la sesión de firma TODAVÍA NO existe a nivel de grupo
                (signing_ready=false ⟺ signing_status='NOT_INITIATED') y NO está
                completada. Este es el ÚNICO caso en que el avance permanece bloqueado:
                la firma aún no se ha iniciado server-side (P200/P201). Antes este
                banner se mostraba también cuando la firma SÍ estaba lista pero el
                token per-guardian no se había resuelto (multi-guardian ambiguo) →
                puerta cerrada para siempre. Ahora el gate es la EXISTENCIA de la
                sesión (la puerta = estado AD + sesión), no la resolución per-guardian
                — esa identidad vive en el ACTO de firma (/sign, P222), no en la puerta.
                NO toca el modelo de autorización (KAL-4: el signing_token sigue
                server-side). */}
            {showYellowBanner && (
              <div
                style={{
                  marginTop: 12, display: 'flex', alignItems: 'flex-start', gap: 8,
                  background: '#fff8e1', border: '1px solid #ffe082', borderRadius: 8,
                  padding: '10px 12px', color: '#7a5c00', fontSize: '0.85rem',
                }}
              >
                <i className="bi bi-hourglass-split" style={{ marginTop: 2 }} />
                <span>{t('submitted.signing_preparing')}</span>
              </div>
            )}
          </div>
        </div>
        {/* REBUILD-8-11 (2026-06-11): la nube de guardado post-submit vive en la MISMA
            wizard-header-bar y POSICIÓN que en los pasos 1-7 (una sola nube en pantalla
            — la instancia que BILLING-EDIT causa 2 metió dentro del header verde se
            integra aquí). Los botones save-later/abandonar no aplican a una solicitud
            enviada → huecos vacíos para conservar el layout homogéneo de la barra. */}
        <div className="wizard-header-bar" style={{ display: 'flex', gap: 12, justifyContent: 'space-between', alignItems: 'center' }}>
          <span />
          <SaveIndicator />
          <span />
        </div>
        </>
      ) : (
        /* Save-later bar */
        <div className="wizard-header-bar" style={{ display: 'flex', gap: 12, justifyContent: 'space-between', alignItems: 'center' }}>
          <button className="save-later-btn" onClick={handleSaveLater}>
            <i className="bi bi-bookmark" /> {t('wizard.save_later')}
          </button>

          {/* WPERF-1 criterios 2+3: indicador global estilo Google Docs (3 estados +
              botón Reintentar en error), extraído a su propio componente. Vive aquí, en
              la barra superior, FUERA de los botones de paso. NUNCA bloquea la navegación. */}
          <SaveIndicator />

          <button
            onClick={handleStartOver}
            disabled={abandoning}
            style={{
              background: 'transparent',
              border: 'none',
              color: '#a02020',
              fontSize: '0.85rem',
              cursor: abandoning ? 'wait' : 'pointer',
              padding: '6px 10px',
              textDecoration: 'underline',
            }}
          >
            <i className="bi bi-arrow-counterclockwise" /> {t('wizard.abandon_link')}
          </button>
        </div>
      )}

      {/* UX-1: resumen de validación en la zona sticky superior (antes salía al pie de
          cada paso). El step eleva su aviso al contexto (validationError); aquí se pinta. */}
      {validationError && (
        <div role="alert" aria-live="assertive" style={{
          background: '#ffeaea', borderBottom: '2px solid #a02020',
          padding: '10px 20px', display: 'flex', alignItems: 'center', gap: 8,
          color: '#a02020', fontSize: '0.9rem',
        }}>
          <i className="bi bi-exclamation-triangle-fill" />
          <span>{validationError}</span>
        </div>
      )}
      </div>{/* /wizard-sticky-top (UX-1) */}

      {/* Step content — DL-C-B (b): durante la rehidratación pintamos el shell
          (header + progress, ya arriba) + un StepSkeleton en el área de contenido,
          en vez de un overlay opaco que tapa todo. El primer paint es inmediato; el
          store se rellena cuando llega el hydrate. */}
      <div className={`wizard-body${isWideStep ? ' wizard-body--wide' : ''}`}>
        {/* SPEC-WIZ-SHELL (cold-load spec §2): el shell (header + WizardProgress, en
            la zona sticky de arriba) pinta al instante, antes de que resuelva el
            hydrate/fetchQuestions. Durante la rehidratación mostramos en el área de
            contenido el LOADER ROTATIVO de IMPL-E (LoadingSpinner, mensajes
            tranquilizadores) SOBRE el StepSkeleton — REUSANDO el mismo componente del
            loader de resume (líneas ~463), no se inventa uno nuevo. Invariantes §2: no
            muestra PII (solo esqueleto + spinner) y no permite interacción que dispare
            un save antes de tener datos (el StepComponent interactivo no se monta hasta
            !rehydrating). El early-return neutro de sesión recuperada por magic-link
            (WIZARD-GATE-ORDER, arriba) queda intacto — su gate de seguridad no cambia. */}
        {/* ⚠️ ESTE ESQUELETO NO ES SOLO COSMÉTICO: es lo que mantiene HONESTA la semilla de
            los pasos (cola 18.bis.59, MEDIDO el 2026-08-09 sobre los 22 recorridos de la
            batería). Los pasos 1, 2, 3 y 5 siembran su estado con `useState(<desde
            stepData>)`, que corre UNA sola vez al montar y NO se vuelve a sembrar. Hoy eso
            no muerde porque aquí la pantalla se DESMONTA mientras se cargan los datos y se
            vuelve a MONTAR cuando ya están: la semilla se recalcula sola. Medido: cero
            paquetes de datos llegan con una de esas pantallas montada; la secuencia es
            siempre monta → desmonta → llegan los datos → monta.

            Si alguien cambia esto por «pintar el paso mientras refresca», los cuatro pasos
            se quedan CONGELADOS con la foto del primer instante — y el paso 4
            (`Step4Health.jsx:314-324` y `:339-351`) es peor: su re-sembrado REEMPLAZA en
            vez de fusionar, así que BORRARÍA lo que la familia esté escribiendo sobre
            alergias, dietas o apoyo educativo. Antes de tocarlo, léete 18.bis.59: la cura,
            si algún día hace falta, es el efecto de `Step6Documents.jsx:258`, que fusiona
            sin pisar. (La batería ya caza esta clase para el paso 5: forzando que los datos
            llegaran 6 s tarde, `respuestas-vuelven` salió ROJA nombrándolo.) */}
        {rehydrating ? (
          <>
            <LoadingSpinner variant="inline" messages={['resume.loading', 'loading.rotating.2', 'loading.rotating.3']} />
            <StepSkeleton rows={6} />
          </>
        ) : (
        <>
        {/* `0º.tricies.novemtricies` §UX (2026-09-06) — durante la firma (Steps 8-11), quién es
            el hijo cuya matrícula se firma. Solo `por_alumno` (fiable); ver la cabecera del
            componente para lo que NO intenta resolver y por qué. */}
        {/* ★ CLI 403 — el SELECTOR de hijos del tramo 8-11 (con 2+ admitidos y estado por hijo);
            con uno solo o sin estado por hijo cae al banner de siempre, como antes. */}
        {currentStep >= FIRST_SIGNING_INDEX && (
          <SigningChildrenSelector
            screenId={screenIdActual}
            selectedEnrollmentId={selectedEnrollmentId}
            onSelect={setSelectedEnrollmentId}
            resueltosLocales={resueltosLocales}
          />
        )}
        <StepComponent
          key={`paso-${currentStep}-${selectedEnrollmentId || ''}-${hidratacionSeq}`}
          onNext={handleNext}
          onBack={handleBack}
          /* MAPEO CENTRAL de modos (Diego 2026-06-12): EDITABLE | PROTECTED | LOCKED.
             UN solo componente de candado (LockedBanner, via StepShell) para TODOS
             los pasos — los pasos no computan su propio lock. */
          locked={stepEditMode(currentStep, { isSubmitted, reviewConfirmed: reviewConfirmedDelPaso, completedSteps }) !== 'EDITABLE'}
          onUnlock={stepEditMode(currentStep, { isSubmitted, reviewConfirmed: reviewConfirmedDelPaso, completedSteps }) === 'PROTECTED' ? handleUnlock : null}
          savePending={hasPendingSave}
          /* DL-E38 merge + REBUILD-8-11: props para los Steps 8-11 de firma inline.
             onAdvance mueve currentStep SIN saveStep (cada step de firma persiste vía
             su propio endpoint, encolado en la MISMA cola FIFO → misma nube).
             signingToken (solo AVISA de que hay que releer: no se manda nunca) y signerCtx alimentan los pasos reconstruidos en steps/Step8..11.
             Ignorados por los Steps 1-7. */
          onAdvance={advanceSigningStep}
          signingToken={signingContext?.signing_token || null}
          /* WIZ-NAV-CANON: el resume_token de SESIÓN es la identidad canónica que los
             actos de firma (Steps 8-11) reenvían al backend; éste resuelve el firmante
             server-side (requireSignerContext_ + binding, @157). El signing_token del
             cliente queda como back-compat opcional, NUNCA como precondición de entrar. */
          resumeToken={resumeToken}
          signerCtx={signerCtx}
          /* DL-B §1: el reparto de billing YA GUARDADO viene en la hidratación
             consolidada → el Step 8 lo consume del store en vez de hacer una lectura
             getSavedBillingSplits por-entrada. null = aún no hidratado (cae a su fetch). */
          savedSplits={billingSplits}
          /* DL-E38 merge: Step 7 advance-to-signing (state-driven). The Step 7
             panel renders the same "Continuar" action TOP and BOTTOM (mirroring the
             standard StepNav positions of steps 1-6) when the file is Approved (AD),
             the group signing session exists (signing_ready) and is not COMPLETED.
             enterSigning resolves the per-guardian signing_token server-side (KAL-4)
             and advances INLINE to Step 8. */
          onAdvanceToSigning={enterSigning}
          canAdvanceToSigning={canAdvance}
        />
        </>
        )}
      </div>

      <Toast message={toastMsg} />
      <LegalFooter />
    </div>
  );
}
