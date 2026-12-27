import React from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { gasCall } from '../../api';
import { useWizard } from '../../context/WizardContext';
import StepShell from '../../components/StepShell';
import SplitEditor from '../../components/SplitEditor';
import CabeceraDeSujeto from '../../shared/CabeceraDeSujeto';
import CalendarioDePagos from '../../shared/CalendarioDePagos';
import SelectorDeFormaDePago from '../../shared/SelectorDeFormaDePago';
import AvisoListasNoCargadas from '../../components/AvisoListasNoCargadas';
import { signingIdentity_, isStepUpRequiredError } from './signingCommon';
import { stepLabelKey } from './catalog'; // #11: el nombre del paso sale del catálogo
// DL-E70 — cuántos tutores tiene la solicitud, con la señal que SOBREVIVE al recorte de DL-E49 §2.
import { hayMasDeUnTutor } from '../../lib/tutoresDeLaSolicitud';
import { traeAlgunReparto, elRepartoEsPorHijo, repartoSinConocer } from '../../lib/repartoGuardado';
import * as log from '../../logger';
import { importeLegible } from '../../utils/dinero'; // v1177: EL único formateador de importes

/**
 * Step 8 — S-BILLING (Reparto del pago entre tutores).
 *
 * REBUILD-8-11 (Diego 2026-06-11: "bórralos y reconstrúyelos desde cero"): paso REAL,
 * ciudadano idéntico a los 1-7 — chasis StepShell, guardado OPTIMISTA por la MISMA
 * cola FIFO (enqueueSave → nube global SaveIndicator), estado del formulario en
 * WizardContext (signingForms.billing: sobrevive a 8→9→8; el server solo siembra si
 * el usuario no tocó; baseline tras save OK). Los contratos de datos (payload de
 * saveBillingInfo group-level `payers[]` / per-hijo `per_participant[]`, lectura
 * getSavedBillingSplits, seedPayers) están COPIADOS VERBATIM del SignBilling probado
 * (antiguo pages/signing/* (monolito del antiguo host /sign), eliminado en este cambio).
 *
 * El formulario fiscal se eliminó (billing rediseño 2026-06-08): los datos fiscales
 * viven en el registro core del pagador y el KMS los deriva por payer_person_id.
 * CLI 10 (DL-E42 §3/§5): reparto per-PARTICIPANTE opcional (un reparto por hijo).
 * El KMS deriva grupo+enrollments del token (KAL-4) y mapea hijo → finSubscription.
 */
/**
 * `0º.quadragies.ter` (2026-08-29) — ¿LA SECCIÓN DEL REPARTO TRAE ALGO?
 *
 * ⛔ **ES DINERO Y SE FIRMA.** El paso 8 daba por hablado al servidor en cuanto la sección
 * `billing_splits` LLEGABA (`seededFromServer: !!src`) — **aunque llegara VACÍA**. Y la
 * hidratación se arma **best-effort por sección** (`enr_wizardHydrateCompute_`: *«cualquier
 * tabla/sección que falle degrada a su default … sin lanzar»*), así que una lectura caída la
 * deja vacía sin que nadie proteste. A partir de ahí el 60/40 REAL —que sí trae
 * `enr.getSavedBillingSplits`— no podía corregir la siembra, y el tutor **firmaría un reparto
 * distinto del pactado**.
 *
 * ⛔ **UN SOLO CRITERIO (`traeAlgunReparto`, `lib/repartoGuardado.js`), consumido por los TRES sitios** que lo necesitan: la lectura, la
 * siembra y la revalidación. Escribirlo tres veces es exactamente cómo divergen — y aquí la
 * divergencia se paga con el reparto que una familia firma.
 *
 * ⚠️ **Y eran DOS sitios, no uno** (medido: con solo `seededFromServer` arreglado, el
 * deslizador seguía en 100). Además de la guardia, **la lectura trataba una sección vacía como
 * «ya lo tengo» y retornaba sin pedir nada** ⇒ nunca llegaba a existir el 60/40 que corregir.
 */

export default function Step8Billing({ onAdvance, onBack, signingToken, resumeToken, signerCtx, savedSplits: savedSplitsProp, locked, onUnlock }) {
  const { t, i18n } = useTranslation();
  // Mismo criterio que el paso 7 (`Step7Review.jsx`): el idioma con el que `fechaLegible`
  // escribe las fechas del calendario compartido.
  const lang = i18n.language?.startsWith('en') ? 'en' : 'es';
  const {
    stepData, enqueueSave, recoveredEmail, recoveryNonce,
    signingForms, updateSigningForm, selectedEnrollmentId,
  } = useWizard();
  // MAPEO CENTRAL (Diego 2026-06-12): el modo de edición viene del contexto
  // (getStepEditMode, via props locked/onUnlock) — este paso NO computa su candado.
  // Default payer = signing guardian (DL-E38: identity derived server-side from the
  // token). KAL-4 intact — the KMS re-derives enrollment_group_id + signer from the
  // token, never from this payload.
  const guardianPersonId = signerCtx && signerCtx.guardian_person_id;
  const persons = (stepData && stepData.persons) || [];
  const guardians  = persons.filter(p => p.person_type_id === 'guardian');
  const applicants = persons.filter(p => p.person_type_id === 'applicant');
  // ⛔ D121 — identificador + nombre del OTRO tutor, y NADA MÁS. Se consume EXCLUSIVAMENTE
  // en el reparto de pagos de abajo. Si esto acaba usándose en otro sitio, es un fallo.
  const otrosPagadores = (stepData && stepData.otrosPagadores) || [];

  const fullNameOf = (g) => [g.first_name, g.middle_name, g.last_name]
    .filter(x => x && String(x).trim()).join(' ').trim();

  // VERBATIM (WPERF-4 bug 1): rehidrata desde el reparto GUARDADO si existe (savedList =
  // [{payer_person_id, split_percentage}] de enr.getSavedBillingSplits). Si no hay
  // guardado, cae al default firmante 100% / resto 0%. Fallback (sin stepData):
  // una sola fila GUARDIAN (el firmante) al 100%.
  const seedPayers = (savedList) => {
    const savedByPid = {};
    (savedList || []).forEach(s => {
      if (s && s.payer_person_id != null) savedByPid[String(s.payer_person_id)] = Number(s.split_percentage) || 0;
    });
    const hasSaved = Object.keys(savedByPid).length > 0;
    // ⭐ D121 (2026-08-27) — LOS DOS PAGADORES. `guardians` sale de la hidratación, que
    // recorta al tutor que mira (DL-E49 §2) ⇒ hasta hoy cada tutor SE VEÍA SOLO A SÍ MISMO y
    // el segundo se quedaba ATASCADO: con el 60 % guardado y una sola fila, el editor le
    // pintaba «100 %» y la puerta —que exige sumar 100— no le dejaba pasar sin decir por qué.
    // ⛔ Del otro tutor llegan DOS campos y nada más (`otrosPagadores`, ver el tope en
    // `enr_wizardOtrosPagadores_` del KMS). Se juntan SOLO aquí, para el reparto.
    const candidatos = guardians
      .map((g, i) => ({ pid: g.person_id || g._uid,
                        nombre: fullNameOf(g) || t('signing.billing.split.guardian_fallback', { n: i + 1 }) }))
      .concat(otrosPagadores.map((o, i) => ({
        pid: o && o.person_id,
        nombre: (o && o.display_name) || t('signing.billing.split.guardian_fallback', { n: guardians.length + i + 1 }),
      })).filter(x => x.pid));
    if (candidatos.length) {
      const rows = candidatos.map((c, i) => {
        const pid = c.pid;
        const isSigner = guardianPersonId ? pid === guardianPersonId : i === 0;
        const split = hasSaved
          ? (savedByPid[String(pid)] != null ? savedByPid[String(pid)] : 0)
          : (isSigner ? 100 : 0);
        return {
          key: 'g_' + (pid || i),
          payer_person_id: pid || (isSigner ? guardianPersonId : null) || null,
          name: c.nombre,
          split,
        };
      });
      // Si el guardado no casó con ningún tutor (o no había guardado), garantiza un 100%.
      if (!rows.some(r => (Number(r.split) || 0) > 0) && rows.length) {
        const si = rows.findIndex(r => guardianPersonId && r.payer_person_id === guardianPersonId);
        rows[si >= 0 ? si : 0].split = 100;
      }
      return rows;
    }
    return [{ key: 'signer', payer_person_id: guardianPersonId || null, name: t('signing.billing.split.you'), split: 100 }];
  };

  // ── Estado del formulario — EN EL CONTEXTO (REBUILD-8-11) ─────────────────────
  // signingForms.billing = { payers, perChild, childSplits } | undefined (sin sembrar).
  // El componente solo SIEMBRA cuando el slice no existe; cada edición escribe al
  // contexto → navegar 8→9→8 conserva el reparto del usuario (no re-siembra del server).
  const form = signingForms.billing || null;
  const payers      = (form && form.payers) || [];
  const perChild    = !!(form && form.perChild);
  const childSplits = (form && form.childSplits) || {};
  const [err, setErr] = useState('');
  // Reparto YA GUARDADO leído del server (null = aún cargando) — SOLO alimenta la
  // siembra inicial; jamás pisa un formulario ya existente en el contexto.
  const [savedSplits, setSavedSplits] = useState(null);
  // Cada pulsación de «Volver a intentarlo» vuelve a pedir lo que no llegó.
  const [intentoReparto, setIntentoReparto] = useState(0);
  const [intentoPresupuesto, setIntentoPresupuesto] = useState(0);

  // ── DL-080-A · PRESUPUESTO del borrador + elección de modalidad ──────────────
  // El presupuesto sale SIEMPRE del motor del KMS (un solo lector). Este componente
  // NO calcula dinero: solo formatea `amount_cents/100`. La elección se APLICA al
  // borrador (opción A "el borrador ES el sitio") y la respuesta trae el presupuesto
  // ya refrescado → repintado sin segunda llamada.
  const [budget, setBudget]         = useState(null);   // null = cargando
  const [budgetErr, setBudgetErr]   = useState('');     // fallo de LECTURA (degrada)
  const [modalityErr, setModalityErr] = useState('');   // fallo de MONEY → PERSISTENTE
  const [applying, setApplying]     = useState(null);   // modality_id en curso

  // ★ D66 (2026-09-11, Diego «La a») — al menos una suscripción del grupo llegó marcada
  // `budget_error` (el servidor NO pudo calcular su presupuesto — p.ej. un impuesto sin
  // declarar, DL-087). Se distingue de «no hay nada que pagar»: eso es `budget_error:null`
  // con `occurrences:[]`, y sigue pintándose exactamente como hoy.
  const hayPresupuestoNoCalculable = !!(budget && (budget.subscriptions || [])
    .some(sub => sub && sub.budget_error));

  // ⭐ EL PASO 8 AL DÍA (2026-08-27) — lo que el KMS dice que le toca pagar a cada tutor,
  // indexado por el identificador con el que ESTA pantalla nombra sus filas
  // (`payer_person_id`, el de la solicitud — el KMS ya lo traduce desde el del núcleo).
  // Se SUMA lo de todas las suscripciones del grupo porque el reparto es del grupo entero.
  // ⛔ Sumar los importes de varias suscripciones NO es calcular el reparto: cada uno viene
  // ya repartido del motor; esto solo los junta para enseñarlos en una línea.
  const importesDelReparto = React.useMemo(() => {
    const out = {};
    ((budget && budget.subscriptions) || []).forEach(sub => {
      (sub.payers || []).forEach(p => {
        if (!p || !p.payer_person_id || p.amount_cents == null) return;
        const k = String(p.payer_person_id);
        if (!out[k]) out[k] = { amount_cents: 0, currency_code: p.currency_code || 'EUR',
                                split_percentage: p.split_percentage };
        out[k].amount_cents += Number(p.amount_cents) || 0;
      });
    });
    return out;
  }, [budget]);

  useEffect(() => {
    let alive = true;
    if (!resumeToken && !signingToken) { setBudget({ subscriptions: [], modalities_available: false }); return undefined; }
    gasCall('getSubscriptionBudget', signingIdentity_({ resumeToken, signingToken, n: recoveryNonce, recoveredEmail }))
      .then(res => {
        if (!alive) return;
        setBudgetErr('');
        setBudget((res && typeof res === 'object') ? res : { subscriptions: [], modalities_available: false });
      })
      .catch(e => {
        // Best-effort: el resto del Step 8 (reparto) debe funcionar igual.
        log.warn('Step8Billing: getSubscriptionBudget failed', { message: e && e.message });
        if (!alive) return;
        setBudgetErr(t('signing.billing.budget.load_error'));
        setBudget({ subscriptions: [], modalities_available: false });
      });
    return () => { alive = false; };
  }, [resumeToken, signingToken, recoveryNonce, recoveredEmail, intentoPresupuesto]); // eslint-disable-line

  // MONEY: no se finge éxito ni se pintan números falsos — se espera la respuesta del
  // motor y se repinta con SUS céntimos. El fallo deja alerta PERSISTENTE (solo la
  // descarta una acción del usuario), nunca un auto-dismiss silencioso.
  const applyModality = (subscriptionId, modalityId) => {
    if (locked || applying) return;
    setModalityErr('');
    setApplying(modalityId);
    gasCall('applyPaymentModality', {
      ...signingIdentity_({ resumeToken, signingToken, n: recoveryNonce, recoveredEmail }),
      subscription_id: subscriptionId,
      modality_id:     modalityId,
    })
      .then(res => {
        if (res && res.budget) setBudget(res.budget);
        log.info('[DBG billing] modality applied', {
          sub8: log.sid(subscriptionId), mod8: log.sid(modalityId),
          applied: res && res.applied, items: res && res.items_updated,
        });
      })
      .catch(e => {
        const code = (e && (e.code || (e.error && e.error.code))) || '';
        log.error('Step8Billing: applyPaymentModality failed', { message: e && e.message, code });
        setModalityErr(
          code === 'NOT_EDITABLE'            ? t('signing.billing.modality.not_editable')
          : code === 'MODALITY_NOT_APPLICABLE' ? t('signing.billing.modality.not_applicable')
          // ②27 — elegir cómo se paga es dinero y exige el código de un solo uso, igual que
          // el reparto entre pagadores de esta misma pantalla. «Reintentar» no lo arregla:
          // se dice qué hay que hacer, en vez del error genérico.
          : isStepUpRequiredError(e)         ? t('signing.billing.modality.stepup_required')
          : t('signing.billing.modality.apply_error'));
      })
      .finally(() => setApplying(null));
  };

  // El ÚNICO formateador de importes del asistente (`utils/dinero.js`): aquí vivía una copia
  // byte a byte igual a la del otro paso de dinero (drenaje :08 v1177).
  const money = importeLegible;
  // ⚠️ Aquí vivía `dateFmt`, un SEGUNDO formateador de fechas. Se retira (2026-08-27): las
  // fechas del calendario las escribe ahora `fechaLegible` (`utils/fechas.js`), el ÚNICO
  // formateador declarado desde `0º.vicies.sexies` y el que usa el paso 7 — o sea que las
  // dos pantallas de dinero llegaron a escribir las fechas de dos maneras distintas.


  // Construye el slice sembrado completo desde un reparto guardado normalizado (o
  // defaults si src=null). Compartido por la siembra inmediata y la revalidación.
  const buildSeed_ = (src) => {
    const seeded = seedPayers(src ? src.payers : null);
    const map = {};
    if (applicants.length) {
      const perChildSaved = {};
      ((src && src.per_participant) || []).forEach(pp => {
        if (pp && pp.applicant_person_id) perChildSaved[String(pp.applicant_person_id)] = pp.payers;
      });
      applicants.forEach(a => { const k = a.person_id || a._uid; map[k] = seedPayers(perChildSaved[String(k)]); });
    }
    // Con repartos DISTINTOS por hijo se abre el modo por hijo: enseñar el del primero para todos
    // haría que continuar pisara el de los demás.
    return { payers: seeded, perChild: applicants.length > 1 && elRepartoEsPorHijo(src), childSplits: map };
  };

  // DL-B §1 VERBATIM: el reparto guardado YA viene en la hidratación consolidada
  // (savedSplitsProp, del store WizardContext.billingSplits). Si está presente lo
  // usamos directamente y NO hacemos la lectura getSavedBillingSplits por-entrada.
  // Solo caemos al fetch si el prop no llegó. Si el formulario YA existe en el
  // contexto (usuario tocó / siembra previa) ni siquiera leemos: su valor manda.
  // VIEWER-UX (revalidación silenciosa): el fetch corre EN BACKGROUND — la siembra
  // de abajo NO lo espera (el paso pinta interactivo al instante con defaults).
  useEffect(() => {
    let alive = true;
    if (form && (form.touched || form.seededFromServer)) return undefined; // el input del usuario manda — cero lecturas
    // `0º.quadragies.ter` — SOLO si trae ALGO. Con la sección vacía se cae al fetch de abajo,
    // que es el único que puede traer el reparto de verdad. Antes se retornaba aquí y el 60/40
    // no llegaba a existir.
    if (savedSplitsProp && typeof savedSplitsProp === 'object' && traeAlgunReparto(savedSplitsProp)) {
      setSavedSplits({
        payers:          savedSplitsProp.payers || [],
        per_participant: savedSplitsProp.per_participant || [],
      });
      return undefined;
    }
    // IDENTITY-COMPLETION (#30): identidad de SESIÓN (resume_token preferente; el backend
    // resuelve el firmante server-side). El signing_token queda como compat. Si no hay
    // NINGUNA identidad → reparto vacío.
    if (!resumeToken && !signingToken) { setSavedSplits({ payers: [], per_participant: [] }); return undefined; }
    gasCall('getSavedBillingSplits', signingIdentity_({ resumeToken, signingToken, n: recoveryNonce, recoveredEmail }))
      .then(res => {
        const norm = (res && typeof res === 'object')
          ? { payers: res.payers || [], per_participant: res.per_participant || [] }
          : { payers: [], per_participant: [] };
        log.info('[DBG billing] saved splits', {
          group_payers: norm.payers.map(p => ({ pid8: log.sid(p.payer_person_id), split: p.split_percentage })),
          per_participant_n: norm.per_participant.length,
        });
        if (alive) setSavedSplits(norm);
      })
      .catch(e => {
        log.warn('[DBG billing] getSavedBillingSplits failed', { message: e && e.message });
        if (alive) setSavedSplits({ payers: [], per_participant: [] });
      });
    return () => { alive = false; };
  }, [signingToken, resumeToken, recoveryNonce, recoveredEmail, intentoReparto]); // eslint-disable-line

  // Siembra INMEDIATA del formulario al CONTEXTO (VIEWER-UX, queja Diego: "sigue sin
  // hacer guardado optimista en el paso 8-9 […] clic → spinner"): el paso pinta
  // INTERACTIVO al instante. Si la hidratación consolidada (savedSplitsProp) o una
  // lectura previa (savedSplits) ya trajeron el reparto guardado, se siembra de ahí
  // (seededFromServer); si no, defaults (firmante 100%) SIN esperar al fetch — la
  // lectura de arriba pasa a revalidación en background (efecto de abajo).
  // updateSigningForm con función: si otra carrera ya sembró, NO se pisa.
  useEffect(() => {
    if (form) return;
    const fromProp = (savedSplitsProp && typeof savedSplitsProp === 'object')
      ? { payers: savedSplitsProp.payers || [], per_participant: savedSplitsProp.per_participant || [] } // eslint-disable-line react/prop-types
      : null;
    const src = fromProp || savedSplits; // null → defaults (siembra optimista)
    const seed = buildSeed_(src);
    log.info('[DBG billing] seed', {
      signer8:    guardianPersonId && log.sid(guardianPersonId),
      has_signerCtx: !!signerCtx,
      from:       fromProp ? 'hydration' : (savedSplits ? 'fetch' : 'defaults'),
      has_saved:  !!(src && (src.payers || []).length),
      guardians:  guardians.length,
      applicants: applicants.length,
      payers:     seed.payers.map(p => ({ key: p.key, pid8: log.sid(p.payer_person_id), split: p.split })),
    });
    updateSigningForm('billing', prev => prev || { ...seed, touched: false, seededFromServer: traeAlgunReparto(src) });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guardians.length, applicants.length, guardianPersonId, savedSplits, form]);

  // REVALIDACIÓN SILENCIOSA (VIEWER-UX): cuando la lectura background resuelve con un
  // reparto realmente guardado y el usuario NO tocó nada (siembra default intacta),
  // re-siembra con el dato del server. Si tocó, su valor manda — el server no lo pisa.
  useEffect(() => {
    if (!savedSplits) return;
    if (!traeAlgunReparto(savedSplits)) return;
    updateSigningForm('billing', f => {
      if (!f || f.touched || f.seededFromServer) return f; // el usuario (o el server) ya manda
      log.info('[DBG billing] revalidación silenciosa — re-siembra desde server');
      return { ...buildSeed_(savedSplits), touched: false, seededFromServer: true };
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedSplits]);

  // Ediciones del usuario → contexto (su valor manda toda la sesión; el server no lo
  // pisa — `touched` sella el slice contra la revalidación background).
  const setPayers     = (next) => updateSigningForm('billing', f => ({ ...(f || { perChild: false, childSplits: {} }), payers: next, touched: true }));
  const setPerChild   = (v)    => updateSigningForm('billing', f => ({ ...(f || { payers: [], childSplits: {} }), perChild: v, touched: true }));
  const setChildSplit = (key, next) => updateSigningForm('billing', f => ({
    ...(f || { payers: [], perChild: true }), childSplits: { ...((f && f.childSplits) || {}), [key]: next }, touched: true,
  }));

  // Ya hay un reparto acordado (el candado o el hito lo dicen) y esta pantalla no lo tiene.
  const consta = !!locked || !!(signerCtx && signerCtx.steps && signerCtx.steps.billing_confirmed);
  const sinConocer = repartoSinConocer({ consta, variosPagadores: payers.length > 1, form });
  const buscandoReparto = sinConocer && savedSplits === null;
  const avisoReparto = {
    faltan: sinConocer && savedSplits !== null,
    pidiendo: false,
    reintentar: () => { setSavedSplits(null); setIntentoReparto(n => n + 1); },
  };
  const avisoPresupuesto = {
    faltan: !!budgetErr,
    pidiendo: budget === null,
    reintentar: () => { setBudget(null); setIntentoPresupuesto(n => n + 1); },
  };

  const childKey = (a) => a.person_id || a._uid;
  // Solo ofrecemos "personalizar por hijo" cuando tiene sentido: ≥2 hijos y ≥2 tutores.
  // D121 — se cuentan los pagadores REALES (el que mira + el otro), no solo los visibles:
  // con el recorte, `guardians.length` es siempre 1 y esta opción no se ofrecía jamás.
  const canPerChild = applicants.length > 1 && (guardians.length + otrosPagadores.length) > 1;

  // VERBATIM — is_primary del reparto = el pagador con mayor %, el primero en empate
  // (el KMS exige exactamente uno por reparto). Solo aplica al payload per-participante.
  const withPrimary = (rows) => {
    const active = rows.filter(r => (Number(r.split) || 0) > 0);
    const list = active.length ? active : rows.slice(0, 1);
    let primaryKey = list[0] && list[0].key, max = -1;
    list.forEach(r => { const s = Number(r.split) || 0; if (s > max) { max = s; primaryKey = r.key; } });
    return list.map(r => ({
      payer_type:       'GUARDIAN',
      payer_person_id:  r.payer_person_id || null,
      split_percentage: Number(r.split) || 0,
      is_primary:       r.key === primaryKey,
    }));
  };

  // VERBATIM — Group-level payload (compat byte a byte con lo desplegado): SOLO
  // payer_person_id + split (sin fiscales — el KMS los deriva de core; sin is_primary
  // — el KMS lo deriva).
  const buildGroupPayload = () => payers
    .filter(p => (Number(p.split) || 0) > 0 || payers.length === 1)
    .map(p => ({
      payer_type:       'GUARDIAN',
      payer_person_id:  p.payer_person_id || null,
      split_percentage: Number(p.split) || 0,
    }));

  // VERBATIM — Per-participante payload: un reparto por hijo (keyed por
  // applicant_person_id; el KMS resuelve enrollment + finSubscription, KAL-4).
  const buildPerParticipantPayload = () => applicants.map(a => ({
    applicant_person_id: childKey(a),
    payers:              withPrimary(childSplits[childKey(a)] || seedPayers()),
  }));

  // VERBATIM — Gate de avance: cada reparto activo suma 100 (±0.5 redondeo) y tiene
  // un primario (algún pagador con % > 0). Suma 100 por construcción — red de seguridad.
  const sumOk = (rows) => Math.abs(rows.reduce((s, r) => s + (Number(r.split) || 0), 0) - 100) <= 0.5;
  const validate = () => {
    if (perChild) {
      for (const a of applicants) {
        const rows = childSplits[childKey(a)] || [];
        if (!rows.length || !sumOk(rows) || !rows.some(r => (Number(r.split) || 0) > 0)) {
          return t('signing.billing.split.err_child', { name: fullNameOf(a) || t('signing.billing.split.child', { n: 1 }) });
        }
      }
      return '';
    }
    return (payers.length && sumOk(payers) && payers.some(r => (Number(r.split) || 0) > 0))
      ? '' : t('signing.billing.split.err_sum');
  };

  // Avance OPTIMISTA uniforme con los pasos 1-7: (1) gate de validación LOCAL;
  // (2) body construido ANTES de encolar (la factory cierra sobre los valores ACTUALES,
  // re-ejecutable por Reintentar); (3) enqueueSave SIN await previo → nube global;
  // (4) avance inmediato (onAdvance). Baseline al contexto tras save OK.
  // KAL-4/KAL-7 intactos: el KMS deriva grupo/signer del token; el payload solo lleva %.
  const submit = () => {
    if (locked) { onAdvance({ sinEscribir: true }); return; } // solo lectura: avanza SIN guardar ⇒ no resuelve al hijo (★ CLI 467)
    // ★ D66 — con el presupuesto sin calcular NO se avanza. El colegio ya está avisado
    // (`enr_avisarPresupuestoNoCalculable_`, best-effort, KMS); aquí solo se bloquea el paso
    // hasta que la configuración se arregle — ⛔ SIN botón de reintentar (PASO 1: los fallos no
    // se pueden acreditar como transitorios).
    if (hayPresupuestoNoCalculable) { setErr(t('signing.billing.budget.not_calculable_blocks')); return; }
    // Lo que hay en pantalla es el valor de partida: guardarlo pisaría el reparto acordado.
    if (sinConocer) { setErr(t('signing.billing.split.unknown_blocks')); return; }
    const v = validate();
    if (v) { setErr(v); return; }
    setErr('');
    // IDENTITY-FROM-LINK: identidad canónica = resume_token + `n` (email_id del enlace);
    // el backend resuelve el firmante server-side. signing_token solo back-compat.
    const body = { ...signingIdentity_({ resumeToken, signingToken, n: recoveryNonce, recoveredEmail, selectedEnrollmentId }) };
    if (perChild && applicants.length) body.per_participant = buildPerParticipantPayload();
    else body.payers = buildGroupPayload();
    log.info('[DBG billing] submit', {
      mode: (perChild && applicants.length) ? 'per_participant' : 'group',
      payers: body.payers && body.payers.map(p => ({ pid8: log.sid(p.payer_person_id), split: p.split_percentage })),
      per_participant_n: body.per_participant && body.per_participant.length,
    });
    const baselineSnapshot = { payers, perChild, childSplits };
    updateSigningForm('billing', f => ({ ...(f || baselineSnapshot), enviado: true }));
    enqueueSave(() => gasCall('saveBillingInfo', body)
      .then(res => {
        // Baseline tras save OK (espejo de markStepSaved de los pasos 1-7).
        updateSigningForm('billing', f => ({ ...(f || baselineSnapshot), baseline: baselineSnapshot }));
        return res;
      })
      .catch(e => {
        // STEPUP_REQUIRED dentro de la cola: NO se reintenta a ciegas — se propaga y la
        // nube marca 'error' (el gate de step-up vive en los actos que lo exigen, DL-E39).
        if (isStepUpRequiredError(e)) log.warn('Step8Billing: saveBillingInfo requires step-up (queued)');
        else log.error('Step8Billing: saveBillingInfo failed (background)', { message: e.message });
        throw e; // surface vía SaveIndicator ('error' + Reintentar)
      }), { que: t(stepLabelKey('s_billing')), clave: `s_billing:${selectedEnrollmentId || ''}` });
    onAdvance(); // avance optimista inmediato
  };

  return (
    <div className="kis-card">
      {/* Fuera del `<fieldset>` de StepShell: con el paso bloqueado, el botón tiene que seguir vivo. */}
      <div data-testid="paso8-presupuesto-no-llego">
        <AvisoListasNoCargadas listas={avisoPresupuesto} texto={budgetErr} />
      </div>
      <div data-testid="paso8-reparto-no-llego">
        <AvisoListasNoCargadas listas={avisoReparto} texto={t('signing.billing.split.unknown')} />
      </div>
      <StepShell
        title={t(stepLabelKey('s_billing'))}
        subtitle={t('signing.billing.subtitle')}
        onBack={onBack}
        onNext={submit}
        nextLabel={locked ? undefined : t('signing.billing.submit')}
        locked={locked}
        onUnlock={onUnlock}
        error={err}
      >
        {/* ── DL-E70 · el reparto ya consta: se VALIDA y, si hay dos tutores, cambiarlo es un acto
            consciente (desbloquear) que avisa al otro. Con un solo tutor no se pinta nada.
            ⛔ CUÁNTOS tutores hay NO se cuenta aquí: `guardians` viene recortado a «yo» por
            DL-E49 §2, así que su longitud es 1 SIEMPRE y esta frase no se pintaría nunca. El
            criterio vive en `lib/tutoresDeLaSolicitud.js`. ─────────────────────────────────── */}
        {locked && onUnlock && hayMasDeUnTutor(stepData, persons) && (
          <p data-testid="reparto-ya-elegido" style={{ color: 'var(--muted)', fontSize: '0.84rem', marginTop: 8 }}>
            {t('signing.billing.reparto_ya_elegido')}
          </p>
        )}

        {/* ── DL-080-A · Presupuesto del borrador + elección de modalidad ────── */}
        {budget === null && (
          <p style={{ color: 'var(--muted)', fontSize: '0.84rem', marginTop: 8 }}>
            {t('signing.billing.budget.loading')}
          </p>
        )}
        {/* ⭐ EL PASO 8 AL DÍA (2026-08-27) — DECIR POR QUÉ NO HAY NADA QUE ELEGIR.
            MEDIDO ese día: el presupuesto devolvía CERO suscripciones porque NINGÚN
            expediente había llegado a admitido — y como todo el bloque se pinta dentro del
            `map`, la pantalla no decía NADA. Diego lo leyó como «no me deja elegir la forma
            de pago», y no era eso: es que no había nada que elegir todavía.
            ⛔ Son TRES situaciones y no dos —cargando · todavía no toca · hay opciones—,
            el mismo criterio del paso 1 y del simulador del paso 7. El MOTIVO lo dice el
            servidor (`sin_nada_que_elegir`): esta pantalla no puede saber si falta la
            admisión o si falta el borrador. ⛔ Y no se afloja nada: solo se NOMBRA lo que
            ya pasaba en silencio. */}
        {budget && !(budget.subscriptions || []).length && !budgetErr && (
          <p data-testid="paso8-sin-nada-que-elegir"
             style={{ color: 'var(--muted)', fontSize: '0.84rem', marginTop: 8 }}>
            {budget.sin_nada_que_elegir === 'SIN_BORRADOR_DE_MATRICULA'
              ? t('signing.billing.budget.no_draft_yet')
              : t('signing.billing.budget.not_admitted_yet')}
          </p>
        )}
        {budget && (budget.subscriptions || []).map(sub => (
          <div key={sub.subscription_id} style={{ marginBottom: 24 }}>
            <h3 style={{ color: 'var(--teal-dk)', fontWeight: 700, fontSize: '0.98rem', marginBottom: 4 }}>
              {t('signing.billing.budget.title')}
            </h3>
            <p style={{ color: 'var(--muted)', fontSize: '0.84rem', marginBottom: 12 }}>
              {t('signing.billing.budget.subtitle')}
            </p>

            {/* ⭐ EL PASO 8 AL DÍA (2026-08-27) — UN DESPLEGABLE, NO TARJETAS.
                Diego lo mandó quitar en el paso 7 (`0º.tricies`) y esta pantalla —que es la
                MISMA pantalla de dinero— se quedó dos pasadas por detrás con una tarjeta por
                modalidad. Ahora las dos usan el MISMO control (`shared/SelectorDeFormaDePago`).
                ⛔ La diferencia real con el paso 7 se queda AQUÍ, que es donde vive: allí
                marcar es COMPARAR y no sale del navegador; aquí es la elección EN FIRME, que
                viaja al borrador (`applyModality`) y se firma. */}
            {(sub.modality_previews || []).length > 0 && (
              <div style={{ marginBottom: 16 }}>
                <SelectorDeFormaDePago
                  modalidades={sub.modality_previews}
                  elegida={(sub.modality_previews || []).find(x => x.modality_id === sub.applied_modality_id)
                    || (sub.modality_previews || []).filter(x => x.available !== false)[0]
                    || (sub.modality_previews || [])[0]
                    || null}
                  onElegir={id => applyModality(sub.subscription_id, id)}
                  money={money}
                  prefijo="paso8"
                  idCampo={'paso8-modalidad-' + String(sub.subscription_id)}
                  deshabilitado={locked || !sub.is_draft || !!applying}
                  pieDeAviso={!sub.is_draft ? t('signing.billing.modality.locked_hint')
                    : (applying ? t('signing.billing.modality.applying') : null)}
                />
              </div>
            )}

            {/* Alerta PERSISTENTE de fallo money (no auto-dismiss). */}
            {modalityErr && (
              <div className="alert alert-danger" role="alert" style={{ fontSize: '0.84rem' }}>
                {modalityErr}
                <button type="button" className="btn-close float-end" aria-label="close"
                  onClick={() => setModalityErr('')} />
              </div>
            )}

            {/* ⭐ EL PASO 8 AL DÍA (2026-08-27) — LAS CINCO COLUMNAS Y EL SUBTOTAL.
                Esta tabla tenía TRES (concepto · fecha · importe), sin descuento y sin
                subtotal, mientras el paso 7 ya tenía cinco. Es el MISMO componente
                (`shared/CalendarioDePagos`), así que no pueden volver a separarse.
                ⛔ AQUÍ NO SE CALCULA DINERO (DL-080-A): las tres cifras de cada fila y las
                tres del subtotal las proyecta el KMS (`fin_previewSchedule`). El asistente
                solo formatea. ⛔ Y el desglose del descuento POR VENCIMIENTO depende de que
                el motor lo reparta por plazo (`0º.tricies.sextricies`): cuando un número
                llegue `null`, la columna pinta «—» EXACTAMENTE igual que en el paso 7. */}
            {/* ★ D66 (2026-09-11, Diego «La a») — el presupuesto de ESTA suscripción no se pudo
                calcular (p.ej. un impuesto sin declarar en el artículo, DL-087). Se dice claro,
                se avisa que ya se ha avisado al colegio, y NO se ofrece «Reintentar»: el PASO 1
                del encargo (`cli-el-presupuesto-que-no-se-pudo-calcular.md`) midió que ningún
                código de fallo de este camino se puede acreditar como transitorio — ofrecer un
                botón que reintenta un fallo de configuración es una promesa falsa. */}
            {sub.budget_error ? (
              <div className="alert alert-danger" role="alert"
                   data-testid="paso8-presupuesto-no-calculable"
                   style={{ fontSize: '0.84rem' }}>
                {t('signing.billing.budget.not_calculable')}
              </div>
            ) : ((sub.budget && sub.budget.occurrences) || []).length > 0 ? (
              <CalendarioDePagos
                filas={(sub.budget.occurrences || []).map(o => ({
                  concepto:        o.concept,
                  due_date:        o.due_date,
                  amount_cents:    o.amount_cents,
                  descuento_cents: o.discount_cents,
                  neto_cents:      o.net_cents,
                }))}
                subtotal={sub.budget}
                moneda={sub.budget.currency_code}
                money={money}
                prefijo="paso8"
                lang={lang}
              />
            ) : (
              !budgetErr && (
                <p data-testid="paso8-presupuesto-vacio" style={{ color: 'var(--muted)', fontSize: '0.84rem' }}>
                  {t('signing.billing.budget.empty')}
                </p>
              )
            )}
          </div>
        ))}

        {buscandoReparto && (
          <p data-testid="paso8-buscando-reparto" style={{ color: 'var(--muted)', fontSize: '0.84rem', marginTop: 8 }}>
            {t('signing.billing.split.loading')}
          </p>
        )}
        {/* Bloqueado y sin conocer lo acordado no se pinta ninguno: sería enseñar uno inventado. */}
        {!(sinConocer && locked) && (
        <div style={{ marginTop: 8 }}>
          <h3 style={{ color: 'var(--teal-dk)', fontWeight: 700, fontSize: '0.98rem', marginBottom: 4 }}>
            {t('signing.billing.split.title')}
          </h3>
          <p style={{ color: 'var(--muted)', fontSize: '0.84rem', marginBottom: 16 }}>
            {t('signing.billing.split.subtitle')}
          </p>

          {/* CLI 10 — toggle "personalizar por hijo" (solo si ≥2 hijos y ≥2 tutores). */}
          {canPerChild && (
            <div className="form-check form-switch" style={{ marginBottom: 16 }}>
              <input className="form-check-input" type="checkbox" id="perChildToggle"
                checked={perChild} onChange={e => { setPerChild(e.target.checked); setErr(''); }} />
              <label className="form-check-label" htmlFor="perChildToggle" style={{ fontSize: '0.86rem', fontWeight: 600 }}>
                {t('signing.billing.split.per_child_toggle')}
              </label>
              <div style={{ fontSize: '0.78rem', color: 'var(--muted)', marginTop: 2 }}>
                {t('signing.billing.split.per_child_hint')}
              </div>
            </div>
          )}

          {/* ⭐ EL PASO 8 AL DÍA (2026-08-27) — EL REPARTO, EN EUROS.
              Diego veía «60 % / 40 %» y nunca cuánto era eso, con el presupuesto en la tabla
              de encima. Ahora cada tutor lleva su importe al lado.
              ⛔ EL IMPORTE LO PROYECTA EL KMS (`enr_pagadoresConSuImporte_`), que reparte el
              NETO de CADA vencimiento con el MISMO repartidor del cobro real y lo suma. Aquí
              NO se multiplica un total por un porcentaje: sería una segunda aritmética del
              dinero (DL-080-A) y con céntimos sueltos daría otro número. */}
          {!perChild && (
            <SplitEditor payers={payers} onChange={setPayers}
                         importes={importesDelReparto} money={money} />
          )}

          {/* Personalizar por hijo: un reparto por participante. */}
          {perChild && applicants.map(a => (
            <div key={childKey(a)} style={{ marginBottom: 18, paddingBottom: 14, borderBottom: '1px solid var(--border)' }}>
              {/* ⭐ EL PASO 8 AL DÍA (2026-08-27) — la MISMA pastilla que el paso 7
                  (`0º.tricies.sexdecies`), no un `<h4>` suelto: un solo sitio decide cómo se
                  ve un separador de hijo. `destacado` porque este bloque solo se pinta con
                  ≥2 hijos (`canPerChild`), que es justo cuando hay algo que separar. */}
              <CabeceraDeSujeto nombre={fullNameOf(a) || t('signing.billing.split.child', { n: 1 })} destacado />
              <SplitEditor
                payers={childSplits[childKey(a)] || []}
                onChange={(next) => setChildSplit(childKey(a), next)}
              />
            </div>
          ))}
        </div>
        )}
      </StepShell>
    </div>
  );
}
