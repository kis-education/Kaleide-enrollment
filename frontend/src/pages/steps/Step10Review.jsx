import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { gasCall, initiateSigningRead } from '../../api';
import { useWizard } from '../../context/WizardContext';
import StepShell from '../../components/StepShell';
import StepUpReverify from '../../components/StepUpReverify';
import PdfViewer from '../../components/PdfViewer';
import { signingIdentity_, isStepUpRequiredError } from './signingCommon';
import { claveDeLectura, guardadoDeLectura } from '../../lib/lecturaConfirmada';
import { stepLabelKey } from './catalog'; // #11: el nombre del paso sale del catálogo
import * as log from '../../logger';

// Cuántas veces se ha confirmado cada lectura en esta pestaña: la última manda sobre la marca.
const INTENTOS_DE_LECTURA = {};

/**
 * Step 10 — S-REVIEW (paquete contractual + confirmación de lectura, doc a doc).
 *
 * REBUILD-8-11 (Diego 2026-06-11): paso REAL, ciudadano idéntico a los 1-7 — chasis
 * StepShell, guardado OPTIMISTA por la MISMA cola (enqueueSave → nube global), y las
 * ACEPTACIONES por documento en WizardContext (signingForms.review — sobreviven a
 * navegar 10→11→10). Los contratos (initiateSigningRead create_only para members,
 * getDocument vía cache del contexto, confirmReview con accepted:[{file_id,
 * purpose_code, sha256}]) están COPIADOS VERBATIM del SignReview probado (antiguo
 * pages/signing/* (monolito del antiguo host /sign), eliminado en este cambio).
 *
 * Visor (decisión Diego 2026-06-11): UN documento a la vez, ancho completo,
 * "Documento i de N" + prev/siguiente, "He leído y acepto" POR documento
 * (auto-avanza al siguiente no aceptado), confirmar solo con todos aceptados.
 * El iframe va SIN atributo `sandbox`: Chrome BLOQUEA su visor PDF interno dentro
 * de iframes sandboxed (verificado con captura 2026-06-11) — el blob es nuestro
 * propio PDF contractual servido por object URL, no contenido de terceros.
 * Espera ACTIVA mientras el paquete se prepara (poll 6s + progreso visible),
 * JAMÁS "vuelve en unos minutos".
 */
export default function Step10Review({ onAdvance, onBack, signingToken, resumeToken, locked, onUnlock }) {
  const { t } = useTranslation();
  const {
    isStepUpFresh, markStepUpFresh, enqueueSave,
    recoveredEmail, recoveryNonce,
    // STEP10-VIEWER: el cache de documentos vive en el CONTEXTO (object URLs + sha256
    // keyed por file_id) — navegar 10→11→10 NO refetchea.
    docCache, loadDocument, signingMembers, signingMembersDe, setSigningMembers,
    signingForms, updateSigningForm, admissionState , marcarLecturaConfirmada, selectedEnrollmentId, revokeStepUpFresh } = useWizard();
  // MAPEO CENTRAL (Diego 2026-06-12): el candado viene de getStepEditMode via props.
  // members sembrados del cache del contexto → re-entrada al Step 10 pinta al
  // instante; el efecto de abajo los refresca igualmente en background.
  // ★ CLI 468 — UN SOLO CRITERIO de «¿este paquete es del hermano que estoy atendiendo?». El memo
  // del contexto sobrevive al remontaje del paso, así que sin esto el segundo hermano se sembraba
  // con la carta y el contrato del primero. ⛔ Sin hijo elegido los dos lados son `null` ⇒ casan,
  // y la siembra instantánea de siempre (la queja de Diego de 2026-06-11) se conserva entera.
  // ⚠️ LO QUE SU RED CUBRE Y LO QUE NO, medido el 2026-11-15 rompiéndolo a propósito: el
  // recorrido `los-dos-hermanos-firman` sale VERDE con esta línea revertida, así que **no la
  // cubre**. El motivo es que los documentos del primer hermano ya están en `docCache` ⇒ no sale
  // ni una petición que delate la siembra equivocada. Lo que SÍ rompe en el producto, y por eso
  // se hace igual: el visor pinta el PDF del hermano, y como las aceptaciones van por `file_id`
  // y el conjunto es de la SOLICITUD, `allAccepted` llega en `true` ⇒ **«Confirmar y proceder a
  // la firma» sale HABILITADO sobre los documentos del otro hijo**. Afirmarlo desde el navegador
  // exigiría medir una ventana de 800 ms, que es justo la clase de afirmación intermitente que
  // esta batería prohíbe. Se declara en vez de callarse.
  const paqueteDeEsteHijo = ((signingMembersDe || null) === (selectedEnrollmentId || null))
    ? signingMembers : null;
  const [members, setMembers] = useState(paqueteDeEsteHijo); // null=loading/preparando
  const [loadErr, setLoadErr] = useState('');
  const [err, setErr] = useState('');
  // Los documentos que no se han podido traer, para decirlo y dejar volver a pedirlos.
  const [docsSinCargar, setDocsSinCargar] = useState({});
  // DL-E39: la revisión del paquete contractual carga documentos sensibles vía
  // getDocument (handler gateado). Si no hay step-up fresco — o el backend
  // devuelve STEPUP_REQUIRED — exigimos re-verificar antes de cargar/previsualizar.
  const [needStepUp, setNeedStepUp] = useState(!isStepUpFresh());
  const [reloadKey, setReloadKey] = useState(0);
  // ESPERA ACTIVA (STEP-FRAMEWORK): cuando initiateSigningRead devuelve members vacíos
  // (el KMS aún genera la Carta/Contrato), reintento automático (poll corto) con
  // PROGRESO visible — nunca un muro "vuelve en unos minutos".
  const [attempt, setAttempt] = useState(0);
  const POLL_MS = 6000;        // reintento corto mientras el paquete se prepara
  const [idx, setIdx] = useState(0);            // documento visible (0-based)
  // ── Aceptaciones por documento — EN EL CONTEXTO (REBUILD-8-11) ────────────────
  // signingForms.review = { accepted: { [file_id]: true } } → sobrevive a 10→11→10.
  const accepted = (signingForms.review && signingForms.review.accepted) || {};
  const setAccepted = (next) => updateSigningForm('review', f => ({ ...(f || {}), accepted: next }));

  useEffect(() => {
    if (needStepUp) return undefined;
    let alive = true;
    let retryTimer = null;
    // P-REVIEW-READONLY VERBATIM: Step 10 solo LEE los docs/members → create_only (NO
    // despacha el envelope). El dispatch real del acto de firma vive SOLO en Step 11.
    // Data-layer pieza 5: single-flight (de-dupe la tormenta de create_only concurrentes).
    const _t0 = Date.now();
    log.info('[DBG review] initiateSigningRead start', { attempt });
    // IDENTITY-COMPLETION (#30): identidad de SESIÓN (resume_token + `n` del enlace).
    // ★ CLI 468 — con el hijo elegido: el paquete que se revisa es de UN hijo, y sin mandarlo el
    // servidor resolvía la sesión primaria ⇒ el segundo hermano revisaba la carta y el contrato
    // del primero. Sale de donde ya está (`selectedEnrollmentId` del contexto), nunca de una
    // segunda fuente de «qué hijo».
    initiateSigningRead({ resumeToken, signingToken, n: recoveryNonce, recoveredEmail, selectedEnrollmentId })
      .then(res => {
        const ms = Date.now() - _t0;
        const mem = Array.isArray(res.members) ? res.members : [];
        log.info('[DBG review] members', { ms, n: mem.length, attempt, files8: mem.map(m => log.sid(m.file_id)), states: mem.map(m => m.purpose_code || '?') });
        if (!alive) return;
        if (mem.length === 0) {
          // Si ya teníamos members (sembrados del cache del contexto), un read vacío
          // transitorio NO los pisa ni re-arranca la espera activa.
          if (Array.isArray(members) && members.length) return;
          // Paquete aún no listo → ESPERA ACTIVA: re-pollea solo; el render muestra
          // el progreso. members se mantiene en null ("preparando…", no "vacío").
          log.info('[DBG review] paquete no listo — reintento automático', { in_ms: POLL_MS, next_attempt: attempt + 1 });
          retryTimer = setTimeout(() => { if (alive) setAttempt(a => a + 1); }, POLL_MS);
          return;
        }
        setMembers(mem);
        setSigningMembers(mem, selectedEnrollmentId || null); // cache del contexto (re-entrada instantánea), con el hijo del que es
      })
      .catch(e => {
        if (isStepUpRequiredError(e)) {
          log.warn('Step10Review: initiateSigningSession requires step-up');
          if (alive) setNeedStepUp(true);
          return;
        }
        // Un fallo de RED tampoco manda al cliente a "vuelve en unos minutos" —
        // reintento automático con el mismo poll. El error duro solo se muestra si
        // persiste tras varios intentos (loadErr).
        log.warn('Step10Review: initiateSigningRead failed — reintento automático', { attempt, message: e && e.message });
        if (!alive) return;
        // Con members ya sembrados del cache, el refresh fallido no degrada la pantalla.
        if (Array.isArray(members) && members.length) return;
        if (attempt >= 8) { setLoadErr(e.message || t('signing.generic_error')); return; }
        retryTimer = setTimeout(() => { if (alive) setAttempt(a => a + 1); }, POLL_MS);
      });
    return () => { alive = false; if (retryTimer) clearTimeout(retryTimer); };
  }, [signingToken, resumeToken, recoveryNonce, recoveredEmail, needStepUp, reloadKey, attempt]); // eslint-disable-line

  // STEP10-VIEWER VERBATIM (blob-only): resuelve los bytes de cada documento vía el
  // cache del CONTEXTO (loadDocument → object URL + sha256 keyed por file_id).
  // Cache-hit → CERO red (10→11→10 instantáneo). El visor usa SIEMPRE object URLs de
  // PDF (CSP frame-src blob:). NO se revoca nada al desmontar el step: la revocación
  // vive en WizardContext (clearSession / desmontaje del wizard).
  const pedirDocumentoRef = useRef(null);
  useEffect(() => {
    if (!members || !members.length) return undefined;
    let alive = true;
    pedirDocumentoRef.current = (m) => {
      setDocsSinCargar(d => (d[m.file_id] ? { ...d, [m.file_id]: false } : d));
      const _t0 = Date.now();
      log.info('[DBG review] getDocument start', { file8: log.sid(m.file_id) });
      // IDENTITY-COMPLETION (#30): getDocument_ acepta resume_token + `n` (resuelve el
      // signing_token server-side del enlace para el proxy KMS) o signing_token (compat).
      loadDocument({
        file_id: m.file_id,
        ...(resumeToken
          ? { resume_token: resumeToken, n: recoveryNonce || undefined, recovered_email: recoveredEmail || undefined,
              // ★ CLI 468 — el MISMO hijo con el que se pidieron los members, para que los bytes
              // salgan de su sesión. Por la vía del `signing_token` no hace falta: la sesión ya
              // es la del token.
              selected_enrollment_id: selectedEnrollmentId || undefined }
          : { signing_token: signingToken }),
      })
        .then((entry) => {
          log.info('[DBG review] getDocument OK', { file8: log.sid(m.file_id), ms: Date.now() - _t0, has_url: !!(entry && entry.url), has_sha256: !!(entry && entry.sha256) });
        })
        .catch(e => {
          log.warn('[DBG review] getDocument FAIL', { file8: log.sid(m.file_id), ms: Date.now() - _t0, code: e && e.code, message: e && e.message });
          if (isStepUpRequiredError(e)) { if (alive) setNeedStepUp(true); return; }
          log.error('Step10Review: getDocument failed', { file_id: m.file_id, message: e.message });
          if (alive) setDocsSinCargar(d => ({ ...d, [m.file_id]: true }));
        });
    };
    members.forEach(m => {
      if (!m.file_id || docCache[m.file_id]) return; // ya en cache → no refetch
      pedirDocumentoRef.current(m);
    });
    return () => { alive = false; };
  }, [members, signingToken, resumeToken, selectedEnrollmentId]); // eslint-disable-line

  // ── Derivados del visor (UN doc a la vez + aceptación por doc) ────────────────
  // N es DINÁMICO: los members que el paquete declara (cero hardcode de documentos).
  const docs = (members || []).filter(m => m.file_id);
  const total = docs.length;
  const safeIdx = Math.min(idx, Math.max(0, total - 1));
  const current = total ? docs[safeIdx] : null;
  const currentEntry = current ? docCache[current.file_id] : null;
  const acceptedCount = docs.filter(m => accepted[m.file_id]).length;
  const allAccepted = total > 0 && acceptedCount === total;

  // Aceptación explícita del documento visible; al aceptar, auto-avanza al siguiente
  // documento NO aceptado si lo hay ("aceptación de documentos uno a uno").
  const acceptCurrent = () => {
    if (!current) return;
    const next = { ...accepted, [current.file_id]: true };
    setAccepted(next);
    setErr('');
    const nextIdx = docs.findIndex(m => !next[m.file_id]);
    if (nextIdx >= 0) setIdx(nextIdx);
  };

  // Avance OPTIMISTA uniforme con los pasos 1-7: (1) gate LOCAL (todos los documentos
  // aceptados uno a uno — condición del ACTO confirmReview, no una puerta de navegación
  // nueva); (2) payload VERBATIM construido ANTES de encolar; (3) enqueueSave SIN await
  // previo → nube global; (4) avance inmediato. El Step 11 SÍ drena la cola
  // (awaitPendingSave) antes del acto de firma — único await legítimo.
  const confirm = () => {
    log.info('[DBG review] confirm CLICK', { accepted_n: acceptedCount, total: docs.length, locked });
    if (locked) { onAdvance({ sinEscribir: true }); return; } // solo lectura: avanza SIN guardar ⇒ no resuelve al hijo (★ CLI 467)
    if (!allAccepted) { setErr(t('signing.review.must_accept_all')); return; }
    setErr('');
    log.info('[DBG review] confirm — avanzando (confirmReview encolado)');
    // VERBATIM: el acto registra QUÉ versiones se aceptaron — accepted[] con
    // {file_id, purpose_code, sha256}. El sha256 sale del response de getDocument
    // (DOC-BYTES); se tolera null/ausente hasta que el backend lo emita y lo registre.
    // KAL-4/KAL-7 intactos (identidad server-side del token).
    const acceptedPayload = docs.map(m => ({
      file_id:      m.file_id,
      purpose_code: m.purpose_code || null,
      sha256:       (docCache[m.file_id] && docCache[m.file_id].sha256) || null,
    }));
    const payload = { ...signingIdentity_({ resumeToken, signingToken, n: recoveryNonce, recoveredEmail, selectedEnrollmentId }), accepted: acceptedPayload };
    // Lock EN VIVO (Diego 2026-06-12): desde el momento de confirmar, los pasos
    // 8-10 quedan en solo lectura (el backend además rechazará con SIGNING_LOCKED
    // cuando el hito durable aterrice).
    // ★ CLI 467 — se marca EL HIJO ELEGIDO, no la solicitud. Sin hijo elegido (un solo hijo
    // admitido, o servidor sin estado por hijo) se guarda la marca de grupo, igual que ayer.
    //
    // ⚠️ MEDIDO, Y SE DICE: romper esta línea (volver a marcar la solicitud entera) deja el
    // recorrido `los-dos-hermanos-firman` en VERDE — porque lo que de verdad cierra el paso del
    // otro hermano NO es esta marca, es lo que `stepEditMode` recibe como `reviewConfirmed`
    // (`WizardPage.reviewConfirmedDelPaso`), y ÉSE ya pregunta por hijo al lector único. Se cambia
    // igual para que el conjunto guardado no MIENTA sobre de qué hijo es cada marca —el día que
    // alguien lo lea por hijo, la mentira muerde—, pero no se le atribuye una red que no tiene.
    //
    // Y la marca dice la verdad: va «enviando» hasta que el servidor la acepta. Si no llega, se retira
    // —aquí o cuando el trabajo que la escribe falla después (`alFallar`)— y el paso 10 se reabre.
    enqueueSave(guardadoDeLectura({
      clave: claveDeLectura(selectedEnrollmentId),
      poner: marcarLecturaConfirmada,
      intentos: INTENTOS_DE_LECTURA,
      enviar: () => gasCall('confirmReview', payload)
      .then(res => {
        // Baseline tras save OK (espejo de markStepSaved).
        updateSigningForm('review', f => ({ ...(f || {}), baseline: { accepted } }));
        return res;
      })
      .catch(e => {
        // STEPUP_REQUIRED dentro de la cola: no se reintenta a ciegas — propaga a la nube.
        if (isStepUpRequiredError(e)) {
          log.warn('Step10Review: confirmReview requires step-up (queued)');
          revokeStepUpFresh(); // al volver al paso 10 se pide el código, que es lo que falta
        } else log.error('Step10Review: confirmReview failed (background)', { message: e.message });
        throw e;
      }),
    }), { que: t(stepLabelKey('s_review')), clave: `s_review:${selectedEnrollmentId || ''}` });
    onAdvance(); // avance optimista inmediato
  };

  // El nombre del documento es DINÁMICO — del propio member que el paquete declara
  // (designation / purpose_code), con i18n key como preferencia y fallback a lo que el
  // KMS mande. Cero literales de documentos hardcodeados.
  // MEMBER-OWNER (Diego 2026-06-12): con varios hijos hay N contratos/cartas — cada
  // documento se etiqueta con SU participante ("Contrato Escolar — Jara …"). El backend
  // resuelve applicant_name del enrollment dueño del hito; sin nombre (grupo de 1 hijo
  // legacy o fallo best-effort) la etiqueta queda como antes.
  const docLabel = (m) => {
    const base = t('signing.doc.' + (m.purpose_code || ''), { defaultValue: m.designation || m.purpose_code || t('signing.review.document') });
    return m.applicant_name ? base + ' \u2014 ' + m.applicant_name : base;
  };
  // Lista de nombres de los documentos del paquete (para el subtítulo dinámico). Si el
  // paquete aún no cargó, cae al subtítulo genérico (sin nombrar Carta/Contrato a ciegas).
  const memberLabels = (members || []).map(docLabel);

  // DL-E39: gate step-up antes de revelar el paquete contractual (docs sensibles).
  if (needStepUp) {
    const backOnly = (position) => (
      <div className={position === 'top' ? 'd-flex justify-content-between mb-3' : 'd-flex justify-content-between mt-3'}>
        <button className="btn-secondary-kis" onClick={onBack}>
          <i className="bi bi-arrow-left me-1" />{t('nav.back')}
        </button>
        <span />
      </div>
    );
    return (
      <div className="kis-card">
        {backOnly('top')}
        <h2 style={{ color: 'var(--teal-dk)', fontWeight: 800, fontSize: '1.2rem' }}>{t(stepLabelKey('s_review'))}</h2>
        <p style={{ color: 'var(--muted)', fontSize: '0.9rem' }}>{t('stepup.review_gate_body')}</p>
        <StepUpReverify
          /* IDENTITY-COMPLETION (#30): identidad de SESIÓN. _resolveStepUpGroup_ deriva
             el grupo del resume_token (preferente) o signing_token (compat). */
          tokenPayload={signingIdentity_({ resumeToken, signingToken, n: recoveryNonce, recoveredEmail })}
          prompt={t('stepup.review_prompt')}
          onVerified={() => {
            markStepUpFresh();
            // NO se purga el cache de docs del contexto — lo que falló por
            // STEPUP_REQUIRED nunca se cacheó (cache-miss limpio).
            setMembers(paqueteDeEsteHijo);
            setNeedStepUp(false);
            setReloadKey(k => k + 1);
          }}
        />
        {backOnly('bottom')}
      </div>
    );
  }

  // El "Continuar" se bloquea por la gate de validación (lectura confirmada) Y por que
  // el paquete esté listo (members presentes). Hasta entonces la ESPERA es ACTIVA
  // (progreso visible). El subtítulo nombra los documentos REALES del paquete.
  const packageReady = !loadErr && Array.isArray(members) && members.length > 0;
  const subtitle = packageReady && memberLabels.length
    ? t('signing.review.subtitle_named', { docs: memberLabels.join(' · ') })
    : t('signing.review.subtitle');

  // VIEWER-UX (queja Diego: "le das al botón y parece que no avanza […] tampoco da
  // feedback de que haya que aceptar algo"): el Confirmar deshabilitado EXPLICA por
  // qué — hint fijo junto a AMBOS botones (top y bottom; su captura mostraba el botón
  // de arriba, lejos del contador "x de N" del pie del visor).
  const nextHint = !packageReady
    ? t('signing.review.hint_preparing')
    : (!allAccepted ? t('signing.review.hint_accept_all', { accepted: acceptedCount, n: total }) : '');

  return (
    <div className="kis-card">
      <StepShell
        title={t(stepLabelKey('s_review'))}
        subtitle={subtitle}
        onBack={onBack}
        onNext={confirm}
        nextLabel={t('signing.review.submit')}
        nextDisabled={!locked && (!allAccepted || !packageReady)}
        nextHint={locked ? '' : nextHint}
        locked={locked}
        onUnlock={onUnlock}
        error={err}
      >
        {/* ESPERA ACTIVA mientras el paquete se prepara — progreso visible + reintento
            automático, JAMÁS "vuelve en unos minutos". El error DURO (loadErr, tras 8
            reintentos) sí informa con un mensaje accionable (contactar admisiones). */}
        {loadErr ? (
          <div className="kis-card" style={{ textAlign: 'center', color: 'var(--muted)', background: 'var(--bg)' }}>
            <i className="bi bi-exclamation-triangle" style={{ fontSize: '1.5rem', display: 'block', marginBottom: 8, color: '#a02020' }} />
            {t('signing.review.package_error')}
            <div style={{ marginTop: 12 }}>
              <button type="button" className="btn-secondary-kis" data-e2e="reintentar-paquete"
                onClick={() => { setLoadErr(''); setAttempt(0); setReloadKey(k => k + 1); }}>
                <i className="bi bi-arrow-clockwise me-1" />{t('pdf.retry')}
              </button>
            </div>
          </div>
        ) : !packageReady ? (
          <div className="kis-card" style={{ textAlign: 'center', color: 'var(--muted)', background: 'var(--bg)' }}>
            <span className="spinner-border spinner-border-sm me-2" />
            {t('signing.review.package_preparing')}
            <div style={{ fontSize: '0.78rem', marginTop: 6 }}>{t('signing.review.package_auto_refresh')}</div>
          </div>
        ) : (
          <>
            {/* Visor AMPLIO: UN documento a la vez (ancho completo, alto generoso),
                navegación prev/siguiente + "documento i de N" y aceptación explícita
                POR documento. El object URL sale del cache del contexto (blob-only). */}
            {current && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                  <strong style={{ color: 'var(--teal-dk)', fontSize: '1rem' }}>
                    {docLabel(current)}
                    {accepted[current.file_id] && (
                      <span style={{ marginLeft: 10, fontSize: '0.78rem', color: '#2e7d32', fontWeight: 700 }}>
                        <i className="bi bi-check-circle-fill me-1" />{t('signing.review.accepted')}
                      </span>
                    )}
                  </strong>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <span style={{ fontSize: '0.82rem', color: 'var(--muted)', fontWeight: 600 }}>
                      {t('signing.review.doc_counter', { i: safeIdx + 1, n: total })}
                    </span>
                    {currentEntry && (
                      <a href={currentEntry.url} target="_blank" rel="noreferrer" style={{ fontSize: '0.8rem', color: 'var(--teal-dk)' }}>
                        {t('signing.review.open_doc')} <i className="bi bi-box-arrow-up-right ms-1" />
                      </a>
                    )}
                  </span>
                </div>

                {/* VIEWER-UX (Diego 2026-06-11): visor pdf.js PROPIO en <canvas> — el
                    iframe anterior delegaba en el visor nativo de Chrome ("claramente es
                    un visor de google drive […] imposible de manejar": toolbar ajena,
                    dos columnas, y en iOS Safari los PDF multipágina NI renderizan).
                    El src sigue siendo el object URL de NUESTRO PDF contractual (blob
                    del cache del contexto) — el pipeline de descarga no cambia. */}
                {currentEntry ? (
                  <PdfViewer data={currentEntry.bytes} url={currentEntry.url} title={docLabel(current)} />
                ) : docsSinCargar[current.file_id] ? (
                  <div role="alert" data-e2e="documento-sin-cargar"
                    style={{ textAlign: 'center', padding: 48, color: '#a02020', border: '1px solid var(--border)', borderRadius: 8 }}>
                    <div>{t('signing.review.doc_error')}</div>
                    <button type="button" className="btn-secondary-kis" style={{ marginTop: 12 }}
                      onClick={() => pedirDocumentoRef.current && pedirDocumentoRef.current(current)}>
                      <i className="bi bi-arrow-clockwise me-1" />{t('pdf.retry')}
                    </button>
                  </div>
                ) : (
                  <div style={{ textAlign: 'center', padding: 48, color: 'var(--muted)', border: '1px solid var(--border)', borderRadius: 8 }}>
                    <span className="spinner-border spinner-border-sm me-2" />{t('signing.review.docs_loading')}
                  </div>
                )}

                {/* Controles: anterior · aceptar este documento · siguiente */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                  <button type="button" className="btn-secondary-kis" disabled={safeIdx === 0}
                    onClick={() => { setErr(''); setIdx(safeIdx - 1); }}>
                    <i className="bi bi-chevron-left me-1" />{t('signing.review.prev_doc')}
                  </button>
                  {!accepted[current.file_id] ? (
                    <button type="button" className="btn-primary-kis" disabled={!currentEntry} onClick={acceptCurrent}>
                      <i className="bi bi-check2 me-1" />{t('signing.review.accept_doc')}
                    </button>
                  ) : (
                    <span style={{ fontSize: '0.86rem', color: '#2e7d32', fontWeight: 700 }}>
                      <i className="bi bi-check-circle-fill me-1" />{t('signing.review.accepted')}
                    </span>
                  )}
                  <button type="button" className="btn-secondary-kis" disabled={safeIdx >= total - 1}
                    onClick={() => { setErr(''); setIdx(safeIdx + 1); }}>
                    {t('signing.review.next_doc')}<i className="bi bi-chevron-right ms-1" />
                  </button>
                </div>

                {/* Progreso de aceptación — el ACTO "Confirmar y proceder a la firma" se
                    habilita SOLO cuando TODOS los documentos están aceptados. */}
                <p style={{ textAlign: 'center', fontSize: '0.82rem', color: allAccepted ? '#2e7d32' : 'var(--muted)', fontWeight: 600, marginTop: 10, marginBottom: 0 }}>
                  {t('signing.review.accept_progress', { accepted: acceptedCount, n: total })}
                </p>
              </div>
            )}
          </>
        )}
      </StepShell>
    </div>
  );
}
