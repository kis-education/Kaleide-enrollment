import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useWizard } from '../../context/WizardContext';
import { saveNeae } from '../../api';
import LockedBanner from '../../components/LockedBanner';
import StepNav from '../../components/StepNav';
import * as log from '../../logger';
import { isStepUpRequiredError } from './signingCommon';
import { useListasDelColegio } from '../../lib/useListasDelColegio';
import AvisoListasNoCargadas from '../../components/AvisoListasNoCargadas';

// ── NEAE enums (fixed catalogues; design kis-app neae-module-2026-07-12.md) ──
// El staging siempre escribe provenance=FAMILY_DECLARED server-side. Q4
// (willing_to_share_reports) retirada por decisión de Diego 2026-07-12.
//
// ── `①83` TRAMO C (2026-09-08 + 2026-09-10) — las CUATRO listas de arriba SALEN
// DEL CATÁLOGO ────
// Diego: «Mira todos los catálogos que están hardcodeados en el wizard y arréglalo
// de una puta vez. No quiero ver ni un solo dato hardcodeado!!». El KMS ya sirve
// `neaeCategories`/`neaeSupportTypes`/`neaeScopes`/`neaeDiagnosisStatuses` por el
// MISMO canal que `genderValues` (`enr.wizardFetchLookups` → `enr_catalogoDeOpciones_`),
// con la designación YA localizada en el idioma pedido — mismo molde que
// `0º.tricies.duodecies`, copiado sin rediseñar. Las cuatro se piden en el
// `useEffect` de más abajo y se pintan con las TRES situaciones de siempre: cargando
// (aún no se sabe) · con catálogo · sin catálogo (se DICE al lado del campo, campo
// opcional ⇒ nunca se calla).
//
// ⛔ El diagnóstico NO es la máquina de estados que el diseño reserva para el
// seguimiento del CASO por el colegio (`sysStates_T`, SUSPECTED→IN_EVALUATION→
// DIAGNOSED, design/neae-module-2026-07-12.md §7 decisión 4, sin sembrar todavía):
// lo que se sirve aquí es el catálogo PLANO de 4 códigos que la FAMILIA declara al
// rellenar el cuestionario — la misma lista que ya pinta a mano el panel de
// personal del KMS (`ApplicationDetailPage.jsx`, `diagOpciones`), servida por el
// canal declarativo en vez de escrita dos veces. `docs/kms/pendiente-diego.md` D132.

// ── RE-SEMBRADO QUE FUSIONA, NUNCA PISA (2026-08-10) ──────────────────────────
// Molde copiado de `Step6Documents.jsx:258-273` («SOLO AÑADE lo que falta, NUNCA
// reemplaza»). Este paso lo tenía del tipo PROHIBIDO: el efecto de re-sembrado
// hacía `setHealthData(<lo que venga del servidor>)` y REEMPLAZABA la lista
// entera ⇒ si el paquete del servidor llegaba con la pantalla ya montada,
// BORRABA lo que la familia estuviera escribiendo sobre alergias, dietas o
// apoyo educativo. Hoy no muerde porque `WizardPage.jsx:845` pinta un esqueleto
// mientras carga (la pantalla se desmonta y se vuelve a montar, así que la
// semilla se recalcula sola), pero esa protección no está escrita en ninguna
// parte: el día que caiga, congelarse sería malo y borrar datos de salud a
// medio escribir sería PEOR.
//
// Criterio, en una línea: LO QUE LA FAMILIA TIENE DELANTE MANDA; el paquete del
// servidor solo RELLENA HUECOS.
//   · ficha que la familia ha tocado en esta pantalla → se queda intacta;
//   · ficha con algo escrito → se queda intacta (red de seguridad por si la
//     marca de «tocada» se perdiera, p.ej. si el identificador provisional de
//     un solicitante se sella entretanto);
//   · ficha vacía y sin tocar → se acepta la del servidor (es justo el caso que
//     el re-sembrado existe para cubrir: datos que llegan tarde);
//   · solicitante que ya no está en la lista de personas → deja de estar;
//   · solicitante nuevo → entra vacío.
//
// EN QUÉ SE APARTA DEL MOLDE, y por qué: en el paso 6 la unidad es la FILA de un
// adjunto y su identidad es el `file_id`, así que fusionar = añadir las filas
// que no estaban. Aquí la unidad es la FICHA DE UN SOLICITANTE (dos por
// solicitante: salud y apoyo educativo) y la lista va ALINEADA POSICIONALMENTE
// con `applicants` (el render usa `healthData[i]`/`neaeData[i]`) ⇒ no se puede
// «añadir al final»: hay que recorrer los solicitantes y decidir ficha a ficha.
// El criterio de fondo es el mismo, y es UNO SOLO para las dos listas.

/** Identificador con el que se casan las fichas: el definitivo, o el provisional del navegador. */
const idSolicitante = (a) => (a && (a.person_id || a._uid)) || '';

const saludVacia = (pid) => ({ person_id: pid, allergies: [], dietary: [], medical: [] });
const neaeVacia  = (pid) => ({ person_id: pid, conditions: [], supports: [] });

const listaConAlgo = (v) => Array.isArray(v) && v.length > 0;
const saludConContenido = (h) => !!h && (listaConAlgo(h.allergies) || listaConAlgo(h.dietary) || listaConAlgo(h.medical));
const neaeConContenido  = (n) => !!n && (listaConAlgo(n.conditions) || listaConAlgo(n.supports));

/**
 * Fusiona la lista que la familia tiene delante con la que llega del servidor.
 * Función PURA a propósito: se puede ejecutar aislada para comprobarla.
 *
 * @param {Array}    solicitantes  personas de tipo `applicant`, en el orden en que se pintan
 * @param {Array}    previas       lo que hay ahora mismo en la pantalla
 * @param {Array}    delServidor   lo que acaba de llegar del servidor
 * @param {Set}      tocadas       identificadores de las fichas que la familia ha editado
 * @param {Function} conContenido  ¿esta ficha tiene algo escrito?
 * @param {Function} normalizar    (pid, fichaDelServidor) → ficha para la pantalla
 * @param {Function} vacia         (pid) → ficha vacía
 */
function fusionarPorSolicitante(solicitantes, previas, delServidor, tocadas, conContenido, normalizar, vacia) {
  const anteriores = previas    || [];
  const servidor   = delServidor || [];
  return (solicitantes || []).map(a => {
    const pid    = idSolicitante(a);
    const previa = anteriores.find(x => x && x.person_id === pid);
    // Lo que la familia tiene delante MANDA: tocada, o con algo escrito, no se pisa.
    if (previa && (tocadas.has(pid) || conContenido(previa))) return previa;
    const delSrv = servidor.find(x => x && x.person_id === pid);
    if (delSrv) return normalizar(pid, delSrv);
    return previa || vacia(pid);
  });
}

function TagSelect({ options, selected, onChange, placeholder, testId }) {
  const [input,   setInput]   = useState('');
  const [focused, setFocused] = useState(false);
  const available    = options.filter(o => !selected.find(s => s.id === o.id));
  const filtered     = available.filter(o => o.label.toLowerCase().includes(input.toLowerCase()));
  const showDropdown = focused && filtered.length > 0;
  return (
    <div>
      <div className="input-group input-group-sm">
        <input
          className="form-control"
          data-testid={testId}
          value={input}
          onChange={e => setInput(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={placeholder}
        />
      </div>
      {showDropdown && (
        <div className="border rounded mt-1" style={{ maxHeight: 180, overflowY: 'auto' }}>
          {filtered.map(o => (
            <div key={o.id} className="px-3 py-1" style={{ cursor: 'pointer' }}
              onMouseDown={e => { e.preventDefault(); onChange([...selected, o]); setInput(''); }}>
              {o.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function SelectedItemRows({ items, onRemove, onObservationChange, observationsPlaceholder }) {
  if (!items.length) return null;
  return (
    <div className="mt-2 d-flex flex-column gap-2">
      {items.map((item, i) => (
        <div key={item.id || i} className="d-flex align-items-center gap-2">
          <span className="badge d-flex align-items-center gap-1 flex-shrink-0"
            style={{ background: 'var(--teal-lt)', color: 'var(--teal-dk)', padding: '5px 10px', borderRadius: 20 }}>
            {item.label}
            <button onClick={() => onRemove(i)}
              style={{ background: 'none', border: 'none', color: 'var(--teal-dk)', cursor: 'pointer', padding: 0, fontSize: '0.8rem', lineHeight: 1 }}>
              &times;
            </button>
          </span>
          <input className="form-control form-control-sm" placeholder={observationsPlaceholder}
            value={item.observations || ''}
            onChange={e => onObservationChange(i, e.target.value)} />
        </div>
      ))}
    </div>
  );
}

function ApplicantHealthSection({ applicant, health, onChange, allergiesOpts, dietaryOpts, medicalOpts, children }) {
  const { t } = useTranslation();
  const name = [applicant.first_name, applicant.last_name].filter(Boolean).join(' ') || t('applicant.unnamed');

  const update = (field, val) => onChange({ ...health, [field]: val });

  const allergiesSelected = (health.allergies || []).map(a => { const opt = allergiesOpts.find(o => o.id === (a.food_allergy_id || a._uid)); return { id: a.food_allergy_id || a._uid, label: a.label || opt?.label || a.food_allergy_id, observations: a.observations || '' }; });
  const dietarySelected   = (health.dietary   || []).map(d => { const opt = dietaryOpts.find(o => o.id === (d.diet_id || d._uid));                return { id: d.diet_id || d._uid,                   label: d.label || opt?.label || d.diet_id,           observations: d.observations || '' }; });
  const medicalSelected   = (health.medical   || []).map(m => { const opt = medicalOpts.find(o => o.id === (m.medical_condition_id || m._uid));    return { id: m.medical_condition_id || m._uid,         label: m.label || opt?.label || m.medical_condition_id, observations: m.observations || '' }; });

  return (
    <div className="dynamic-section">
      <div className="dynamic-section-title mb-3">{name}</div>

      <div className="mb-3">
        <label className="form-label fw-semibold">{t('health.allergies')}</label>
        <TagSelect
          options={allergiesOpts}
          selected={allergiesSelected}
          onChange={sel => update('allergies', sel.map(s => ({ food_allergy_id: s.id, label: s.label, observations: (health.allergies || []).find(x => x.food_allergy_id === s.id)?.observations || '' })))}
          placeholder={t('health.search_allergies')}
        />
        <SelectedItemRows
          items={allergiesSelected}
          observationsPlaceholder={t('health.observations')}
          onRemove={i => update('allergies', (health.allergies || []).filter((_, j) => j !== i))}
          onObservationChange={(i, val) => {
            const next = [...(health.allergies || [])];
            next[i] = { ...next[i], observations: val };
            update('allergies', next);
          }}
        />
      </div>

      <div className="mb-3">
        <label className="form-label fw-semibold">{t('health.dietary')}</label>
        <TagSelect
          options={dietaryOpts}
          selected={dietarySelected}
          onChange={sel => update('dietary', sel.map(s => ({ diet_id: s.id, label: s.label, observations: (health.dietary || []).find(x => x.diet_id === s.id)?.observations || '' })))}
          placeholder={t('health.search_dietary')}
        />
        <SelectedItemRows
          items={dietarySelected}
          observationsPlaceholder={t('health.observations')}
          onRemove={i => update('dietary', (health.dietary || []).filter((_, j) => j !== i))}
          onObservationChange={(i, val) => {
            const next = [...(health.dietary || [])];
            next[i] = { ...next[i], observations: val };
            update('dietary', next);
          }}
        />
      </div>

      <div className="mb-3">
        <label className="form-label fw-semibold">{t('health.medical')}</label>
        <TagSelect
          options={medicalOpts}
          selected={medicalSelected}
          onChange={sel => update('medical', sel.map(s => ({ medical_condition_id: s.id, label: s.label, observations: (health.medical || []).find(x => x.medical_condition_id === s.id)?.observations || '' })))}
          placeholder={t('health.search_medical')}
        />
        <SelectedItemRows
          items={medicalSelected}
          observationsPlaceholder={t('health.observations')}
          onRemove={i => update('medical', (health.medical || []).filter((_, j) => j !== i))}
          onObservationChange={(i, val) => {
            const next = [...(health.medical || [])];
            next[i] = { ...next[i], observations: val };
            update('medical', next);
          }}
        />
      </div>
      {children}
    </div>
  );
}

/** Etiqueta de un código del catálogo: la `designation` que manda el servidor, ya
 * localizada. Nunca en blanco — sin catálogo delante, cae al propio código (nunca
 * una etiqueta vacía). Mismo criterio que `translateGender` de `Step2Persons.jsx`. */
const designacionDe_ = (catalogo, code) => {
  const fila = (catalogo || []).find(o => o && o.code === code);
  return (fila && fila.designation) || code;
};

// NEAE sub-section (Necesidades Específicas de Apoyo Educativo, RGPD Art. 9).
// Dos ejes: CONDICIÓN (category_code + diagnosis_status + observations) y
// APOYOS (support_type + provider_scope + observations). Todo opcional; tono
// sensible. Reutiliza TagSelect/estilos de badge de la sección de salud.
//
// `①83` TRAMO C — las TRES listas (categorías, apoyos, ámbitos) llegan por props
// desde `Step4Health`, que las pide UNA vez al catálogo del servidor. Aquí no se
// escribe ni un código: se PINTA lo que llega y se DICE cuando no llega nada.
function ApplicantNeaeSection({
  neae, onChange,
  categorias, categoriasNoDisponible,
  apoyos, apoyosNoDisponible,
  ambitos, ambitosNoDisponible,
  diagnosticos, diagnosticosNoDisponible,
}) {
  const { t } = useTranslation();

  const conditions = neae.conditions || [];
  const supports   = neae.supports   || [];

  const catOptions = (categorias || [])
    .filter(o => o && o.code && !conditions.find(c => c.category_code === o.code))
    .map(o => ({ id: o.code, label: o.designation }));

  const [supType,  setSupType]  = useState('');
  const [supScope, setSupScope] = useState('');

  // El ámbito por defecto es la PRIMERA opción del catálogo, en cuanto llega — nunca
  // un código escrito a mano. Mientras no haya catálogo, se queda vacío y el
  // desplegable (deshabilitado) no ofrece nada que elegir.
  useEffect(() => {
    if (!supScope && (ambitos || []).length) setSupScope(ambitos[0].code);
  }, [ambitos]); // eslint-disable-line

  const setConditions = (next) => onChange({ ...neae, conditions: next });
  const setSupports   = (next) => onChange({ ...neae, supports: next });

  const addCondition = (code) =>
    setConditions([...conditions, { category_code: code, diagnosis_status: '', observations: '' }]);
  const removeCondition = (i) => setConditions(conditions.filter((_, j) => j !== i));
  const updateCondition = (i, field, val) => {
    const next = [...conditions];
    next[i] = { ...next[i], [field]: val };
    setConditions(next);
  };

  const addSupport = () => {
    if (!supType || !supScope) return;
    setSupports([...supports, { support_type: supType, provider_scope: supScope, is_current: supScope === 'EXTERNAL_CURRENT', observations: '' }]);
    setSupType('');
    setSupScope((ambitos && ambitos[0] && ambitos[0].code) || '');
  };
  const removeSupport = (i) => setSupports(supports.filter((_, j) => j !== i));
  const updateSupport = (i, field, val) => {
    const next = [...supports];
    next[i] = { ...next[i], [field]: val };
    setSupports(next);
  };

  return (
    // `data-testid`/`data-person-id`: el bloque de apoyo educativo de UN alumno, para poder
    // comprobar desde la batería que la declaración de vaciado es POR PERSONA (0º.vicies.nonies)
    // — tocar el bloque de un hijo no puede declarar el vaciado del otro.
    <div className="mt-4 pt-3" data-testid="paso4-neae-ficha" data-person-id={neae && neae.person_id}
         style={{ borderTop: '1px dashed var(--border, #dee2e6)' }}>
      <div className="dynamic-section-title mb-1">{t('neae.section_title')}</div>
      <p className="mb-3" style={{ color: 'var(--muted)', fontSize: '0.9rem' }}>{t('neae.intro')}</p>

      {/* Q3 — condición(es) (multi) */}
      <div className="mb-3">
        <label className="form-label fw-semibold">{t('neae.conditions_label')}</label>
        <TagSelect
          testId="neae-cat-search"
          options={catOptions}
          selected={conditions.map(c => ({ id: c.category_code, label: designacionDe_(categorias, c.category_code) }))}
          onChange={sel => {
            // TagSelect passes the full selected array; only additions are new codes.
            const nextCodes = sel.map(s => s.id);
            const added = nextCodes.filter(code => !conditions.find(c => c.category_code === code));
            if (added.length) added.forEach(addCondition);
          }}
          placeholder={t('neae.search_conditions')}
        />
        {/* Campo OPCIONAL: sin catálogo la búsqueda no ofrece nada nuevo — se DICE, no se calla. */}
        {categoriasNoDisponible && (
          <div className="form-text text-danger" data-testid="neae-cat-no-disponible">
            {t('neae.categories_unavailable')}
          </div>
        )}
        {conditions.length > 0 && (
          <div className="mt-2 d-flex flex-column gap-2">
            {conditions.map((c, i) => (
              <div key={c.category_code || i} data-testid="paso4-neae-condicion"
                   className="p-2 rounded" style={{ background: 'var(--teal-lt)' }}>
                <div className="d-flex align-items-center justify-content-between gap-2 mb-2">
                  <span className="fw-semibold" style={{ color: 'var(--teal-dk)' }}>{designacionDe_(categorias, c.category_code)}</span>
                  <button onClick={() => removeCondition(i)}
                    style={{ background: 'none', border: 'none', color: 'var(--teal-dk)', cursor: 'pointer', padding: 0, fontSize: '1rem', lineHeight: 1 }}>
                    &times;
                  </button>
                </div>
                <div className="row g-2">
                  <div className="col-12 col-md-5">
                    <label className="form-label form-label-sm mb-1" style={{ fontSize: '0.8rem' }}>{t('neae.diagnosis_label')}</label>
                    <select className="form-select form-select-sm" data-testid="neae-diag-select"
                      value={c.diagnosis_status || ''} disabled={diagnosticosNoDisponible}
                      onChange={e => updateCondition(i, 'diagnosis_status', e.target.value)}>
                      <option value="">{t('neae.diagnosis_placeholder')}</option>
                      {(diagnosticos || []).map(o => <option key={o.code} value={o.code}>{o.designation}</option>)}
                    </select>
                    {diagnosticosNoDisponible && (
                      <div className="form-text text-danger" data-testid="neae-diag-no-disponible">
                        {t('neae.diagnosis_unavailable')}
                      </div>
                    )}
                  </div>
                  <div className="col-12 col-md-7">
                    <label className="form-label form-label-sm mb-1" style={{ fontSize: '0.8rem' }}>{t('health.observations')}</label>
                    <input className="form-control form-control-sm"
                      placeholder={t('neae.condition_obs_placeholder')}
                      value={c.observations || ''}
                      onChange={e => updateCondition(i, 'observations', e.target.value)} />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Q1 + Q5 — apoyos (centro anterior / externo actual) */}
      <div className="mb-2">
        <label className="form-label fw-semibold">{t('neae.supports_label')}</label>
        <div className="row g-2 align-items-end mb-2">
          <div className="col-12 col-md-5">
            <select className="form-select form-select-sm" data-testid="neae-support-type-select"
              value={supType} onChange={e => setSupType(e.target.value)} disabled={apoyosNoDisponible}>
              <option value="">{t('neae.support_type_placeholder')}</option>
              {(apoyos || []).map(o => <option key={o.code} value={o.code}>{o.designation}</option>)}
            </select>
          </div>
          <div className="col-8 col-md-5">
            <select className="form-select form-select-sm" data-testid="neae-scope-select"
              value={supScope} onChange={e => setSupScope(e.target.value)} disabled={ambitosNoDisponible}>
              {(ambitos || []).map(o => <option key={o.code} value={o.code}>{o.designation}</option>)}
            </select>
          </div>
          <div className="col-4 col-md-2">
            <button type="button" className="btn btn-sm btn-outline-secondary w-100" onClick={addSupport} disabled={!supType || !supScope}>
              <i className="bi bi-plus-lg" />
            </button>
          </div>
        </div>
        {/* Campo OPCIONAL: sin catálogo no se puede declarar un apoyo NUEVO — se DICE. */}
        {(apoyosNoDisponible || ambitosNoDisponible) && (
          <div className="form-text text-danger mb-2" data-testid="neae-support-no-disponible">
            {t('neae.supports_unavailable')}
          </div>
        )}
        {supports.length > 0 && (
          <div className="d-flex flex-column gap-2">
            {supports.map((s, i) => (
              <div key={i} data-testid="paso4-neae-apoyo" className="d-flex align-items-center gap-2 flex-wrap">
                <span className="badge d-flex align-items-center gap-1 flex-shrink-0"
                  style={{ background: 'var(--teal-lt)', color: 'var(--teal-dk)', padding: '5px 10px', borderRadius: 20 }}>
                  {designacionDe_(apoyos, s.support_type)} · {designacionDe_(ambitos, s.provider_scope || 'PRIOR_SCHOOL')}
                  <button onClick={() => removeSupport(i)}
                    style={{ background: 'none', border: 'none', color: 'var(--teal-dk)', cursor: 'pointer', padding: 0, fontSize: '0.8rem', lineHeight: 1 }}>
                    &times;
                  </button>
                </span>
                <input className="form-control form-control-sm" style={{ minWidth: 160, flex: 1 }}
                  placeholder={t('health.observations')}
                  value={s.observations || ''}
                  onChange={e => updateSupport(i, 'observations', e.target.value)} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function Step4Health({ onNext, onBack, locked, onUnlock, savePending }) {
  const { t, i18n } = useTranslation();
  const {
    stepData, updateStep,
    touchActivity, resumeToken,
    recoveryNonce, recoveredEmail,   // ②24 — quién está operando (identidad del enlace)
    enqueueSave, neaeSinAceptarRef, revokeStepUpFresh, registrarBorradorDelPaso,
  } = useWizard();
  const applicants = (stepData.persons || []).filter(p => p.person_type_id === 'applicant');
  // `2026-09-16-la-salud-no-se-recupera` — la hidratación degradó en el lote que trae
  // las tres tablas de salud Y las dos de NEAE (`person_subreads`, ver el comentario
  // de `WizardContext.jsx` donde se lee). Con esto en `true`, lo que se ve vacío
  // abajo puede no serlo: «no se pudo cargar», no «no hay nada declarado».
  const healthLoadFailed = !!stepData.healthLoadFailed;

  // DL-E39 ENMIENDA (gate de entrada): la salud Art.9 RGPD está protegida por el
  // GATE DE ENTRADA del wizard (StepUpGate), no por ocultación per-campo. Una vez
  // dentro, se muestra con normalidad. `touchActivity` resetea el contador de
  // inactividad para no re-pedir el OTP mientras la familia interactúa.

  const [highlightEdit, setHighlightEdit] = useState(false);
  const [healthData, setHealthData] = useState(() =>
    applicants.map(a => {
      const existing = (stepData.health || []).find(h => h.person_id === idSolicitante(a));
      return existing || saludVacia(idSolicitante(a));
    })
  );

  // Fichas que la familia ha editado en ESTA pantalla. Lo que está aquí no lo pisa
  // el paquete del servidor (ver el bloque «RE-SEMBRADO QUE FUSIONA» de arriba).
  const saludTocada = useRef(new Set());
  const neaeTocada  = useRef(new Set());

  // Re-sembrado: si los datos de salud del servidor llegan DESPUÉS de montar esta
  // pantalla, se incorporan a las fichas vacías y sin tocar. FUSIONA, no reemplaza.
  useEffect(() => {
    if (!stepData.health?.length) return;
    setHealthData(prev => fusionarPorSolicitante(
      (stepData.persons || []).filter(p => p.person_type_id === 'applicant'),
      prev,
      stepData.health,
      saludTocada.current,
      saludConContenido,
      (pid, h) => h,
      saludVacia,
    ));
  }, [stepData.health]); // eslint-disable-line

  // NEAE state — parallel to healthData, one entry per applicant.
  const emptyNeae = neaeVacia;
  const normalizarNeae = (pid, n) => ({ person_id: pid, conditions: n.conditions || [], supports: n.supports || [] });
  const [neaeData, setNeaeData] = useState(() =>
    applicants.map(a => {
      const pid = idSolicitante(a);
      const existing = (stepData.neae || []).find(n => n.person_id === pid);
      return existing ? normalizarNeae(pid, existing) : emptyNeae(pid);
    })
  );
  // Baseline snapshot of the last persisted NEAE — used to skip redundant saves.
  // Sigue siendo lo que el SERVIDOR tiene guardado (no lo que se ve en pantalla):
  // si la familia ha escrito algo que no está ahí, `persistNeae` lo detecta y lo guarda.
  const neaeBaselineRef = useRef(JSON.stringify(stepData.neae || []));

  // Re-sembrado del apoyo educativo. Mismo criterio que arriba: FUSIONA, no reemplaza.
  useEffect(() => {
    if (!stepData.neae?.length) return;
    neaeBaselineRef.current = JSON.stringify(stepData.neae);
    setNeaeData(prev => fusionarPorSolicitante(
      (stepData.persons || []).filter(p => p.person_type_id === 'applicant'),
      prev,
      stepData.neae,
      neaeTocada.current,
      neaeConContenido,
      normalizarNeae,
      emptyNeae,
    ));
  }, [stepData.neae]); // eslint-disable-line

  const updateNeae = (i, val) => {
    const pid = idSolicitante(applicants[i]) || (neaeData[i] && neaeData[i].person_id);
    if (pid) neaeTocada.current.add(pid);
    const next = [...neaeData];
    next[i] = val;
    setNeaeData(next);
  };

  const [allergiesOpts, setAllergiesOpts] = useState([]);
  const [dietaryOpts,   setDietaryOpts]   = useState([]);
  const [medicalOpts,   setMedicalOpts]   = useState([]);

  // `①83` TRAMO C — los TRES catálogos NEAE, del servidor. Mismo molde que
  // `genderValues` (`0º.tricies.duodecies`): tres situaciones — cargando (aún vacío
  // y `NoDisponible=false`) · con catálogo · sin catálogo (`NoDisponible=true`, se
  // dice al lado del campo, nunca se calla). NEAE es opcional de punta a punta, así
  // que sin catálogo el peor caso es «no se puede declarar uno nuevo ahora mismo» —
  // nunca se bloquea el paso.
  const [categoriasOpts, setCategoriasOpts] = useState([]);
  const [apoyosOpts, setApoyosOpts] = useState([]);
  const [ambitosOpts, setAmbitosOpts] = useState([]);
  // `①83` fila 7 (2026-09-10) — catálogo PLANO de 4 códigos de diagnóstico, mismo molde.
  const [diagOpts, setDiagOpts] = useState([]);

  const listas = useListasDelColegio({
    paso: 'Step4', idioma: i18n.language,
    claves: ['allergies', 'dietary', 'medical', 'neaeCategories', 'neaeSupportTypes', 'neaeScopes', 'neaeDiagnosisStatuses'],
    alLlegar: (data) => {
      setAllergiesOpts(data.allergies || []);
      setDietaryOpts(data.dietary   || []);
      setMedicalOpts(data.medical   || []);

      const cats = ((data && data.neaeCategories)   || []).filter(v => v && v.code);
      const sups = ((data && data.neaeSupportTypes) || []).filter(v => v && v.code);
      const amb  = ((data && data.neaeScopes)        || []).filter(v => v && v.code);
      const diag = ((data && data.neaeDiagnosisStatuses) || []).filter(v => v && v.code);
      log.info('Step4: catálogos NEAE del servidor', {
        categorias: cats.length, motivoCategorias: (data && data.neaeCategoriesReason) || null,
        apoyos: sups.length, motivoApoyos: (data && data.neaeSupportTypesReason) || null,
        ambitos: amb.length, motivoAmbitos: (data && data.neaeScopesReason) || null,
        diagnostico: diag.length, motivoDiagnostico: (data && data.neaeDiagnosisStatusesReason) || null,
      });
      setCategoriasOpts(cats);
      setApoyosOpts(sups);
      setAmbitosOpts(amb);
      setDiagOpts(diag);
    },
  });

  const falta = (...claves) => claves.some((c) => listas.cuales.includes(c));
  const categoriasNoDisponible = falta('neaeCategories');
  const apoyosNoDisponible     = falta('neaeSupportTypes');
  const ambitosNoDisponible    = falta('neaeScopes');
  const diagNoDisponible       = falta('neaeDiagnosisStatuses');

  const updateHealth = (i, val) => {
    const pid = idSolicitante(applicants[i]) || (healthData[i] && healthData[i].person_id);
    if (pid) saludTocada.current.add(pid);
    const next = [...healthData];
    next[i] = val;
    setHealthData(next);
  };

  // Persist NEAE staging in the background (action 'saveNeae'), only when it
  // actually changed vs the last persisted snapshot — avoids append-only churn
  // on clean re-visits. Va por la cola de guardado y EN ORDEN, como la salud: el KMS descarta
  // el apoyo educativo de un alumno que todavía no existe, así que tiene que salir después de
  // «Personas»; y si no entra, la pantalla lo dice y lo reenvía. No bloquea la navegación.
  const persistNeae = () => {
    updateStep('neae', neaeData);
    const snapshot = JSON.stringify(neaeData);
    if (locked || !resumeToken || snapshot === neaeBaselineRef.current) return;

    // ⛔ 0º.vicies.septies (2026-08-22) — UNA PANTALLA QUE NUNCA CARGÓ NO PUEDE PASAR POR UN
    // VACIADO DELIBERADO. El escritor del KMS es «whole-set supersede»: por persona y por eje
    // da de baja el conjunto activo previo e inserta el nuevo. Con el conjunto VACÍO eso da de
    // baja lo anterior y no inserta nada ⇒ **el apoyo educativo de un menor desaparece**.
    //
    // Y el guarda de arriba NO lo evitaba, que es justo lo que había que averiguar: la
    // referencia arranca en `"[]"` (`stepData.neae` está vacío antes de hidratar) mientras que
    // la pantalla ya vale `[{person_id, conditions:[], supports:[]}]` — son textos DISTINTOS,
    // así que el guarda dejaba pasar el guardado del conjunto vacío.
    //
    // ⚠️ VACIAR A PROPÓSITO ES LEGÍTIMO (retirar una condición que ya no aplica) y sigue
    // funcionando: quien vacía TOCA su bloque, y `neaeTocada` lo registra. Lo que se descarta
    // es SOLO la ficha que está vacía **y que la familia no ha tocado en esta pantalla** —
    // que es exactamente «no llegó a cargar», nunca «lo quité yo».
    const vaciadoAdrede = (pid) => neaeTocada.current.has(pid) || neaeSinAceptarRef.current.has(pid);
    const seEnvia = (n) => {
      const pid = n && n.person_id;
      const tieneContenido = !!((n.conditions || []).length || (n.supports || []).length);
      return tieneContenido || (pid && vaciadoAdrede(pid));
    };
    const aEnviar = neaeData.filter(seEnvia);
    if (!aEnviar.length) {
      // Nada que decir de nadie: no se llama. Guardar aquí sería dar de baja lo que hay.
      log.info('Step4: saveNeae omitido — ninguna ficha con contenido ni tocada por la familia');
      return;
    }
    neaeBaselineRef.current = snapshot;
    const sourceLocale = (i18n.language || '').slice(0, 2) || undefined;
    // ⭐ 0º.vicies.nonies (decisión de Diego, 2026-08-22, opción (b)) — EL VACIADO SE
    // DECLARA. El KMS no añade: SUSTITUYE (da de baja el conjunto activo previo e inserta
    // el nuevo entero), así que una ficha vacía RETIRA lo que hubiera. El servidor ya no
    // acepta ese vacío a ciegas: solo si viene declarado deliberado.
    //
    // ⛔ La marca dice UNA cosa y solo una: **la familia tocó ESTE bloque en esta sesión**
    // (`neaeTocada`). Nunca va por defecto — si fuera siempre `true`, la protección no
    // existiría y esto sería un cambio de nada. Y va POR ALUMNO: uno puede venir declarado
    // y otro no en el mismo envío, y el servidor los resuelve por separado.
    const payload = aEnviar.map(n => ({
      person_id:          n.person_id,
      conditions:         n.conditions || [],
      supports:           n.supports   || [],
      source_locale:      sourceLocale,
      vaciado_declarado:  !!(n.person_id && vaciadoAdrede(n.person_id)),
    }));
    // ②24 — quién está operando: el servidor gatea esta escritura con el código de un
    // solo uso y la marca es DEL BUZÓN que se verificó.
    const declarados = payload.filter(n => n.vaciado_declarado).map(n => n.person_id);
    declarados.forEach(pid => neaeSinAceptarRef.current.add(pid));
    enqueueSave(() => saveNeae(resumeToken, payload, { n: recoveryNonce, recoveredEmail })
      .then(res => {
        log.success('Step4: saveNeae OK (background)');
        declarados.forEach(pid => neaeSinAceptarRef.current.delete(pid));
        return res;
      })
      .catch(err => {
        log.warn('Step4: saveNeae failed (background)', { message: err?.message });
        if (isStepUpRequiredError(err)) revokeStepUpFresh(); // falta el código: que se pida
        throw err;
      }), { que: t('step.health'), clave: 'neae' }); // el nombre es el de la pantalla; no es el guardado de la salud
  };

  // `2026-09-16-la-salud-no-se-recupera` — UNA CATEGORÍA VACÍA Y NO TOCADA NO SE
  // MANDA A CIEGAS CUANDO LA CARGA DEGRADÓ. Mismo criterio que ya protege al NEAE
  // (`seEnvia`, más abajo en `persistNeae`), aplicado aquí PORQUE el escritor del
  // KMS ya sabe leerlo: `enr_persistHealth_` (kis-app kms-server/enr/wizard-gateway.gs
  // :4749-4753) SOLO da de baja la categoría cuyo campo llega DEFINIDO — «si el
  // payload omite una categoría, no la tocamos». Con `healthLoadFailed`, una ficha
  // vacía-y-sin-tocar por la familia manda `undefined` en sus tres campos en vez de
  // `[]`, para que el servidor no confunda «no se pudo cargar» con «se ha borrado
  // todo». Devuelve la MISMA forma con la que se siembra `stepData.health` (nunca
  // dos formas del mismo dato: una divergiría de la otra en la próxima navegación).
  const healthAEnviar_ = () => {
    if (!healthLoadFailed) return healthData;
    return healthData.map(h => {
      const pid = h && h.person_id;
      if (pid && saludTocada.current.has(pid)) return h;
      if (saludConContenido(h)) return h;
      return { person_id: pid, allergies: undefined, dietary: undefined, medical: undefined };
    });
  };

  // Lo escrito sale también al volver atrás o al irse de la página (`mandarLoTecleado`, WizardPage).
  // La salud, solo si se ha tocado aquí: una ficha en blanco sin tocar no es una declaración.
  const borradorRef = useRef(null);
  borradorRef.current = () => {
    if (locked) return null;
    return saludTocada.current.size
      ? { stepKey: 'health', data: healthAEnviar_(), ademas: persistNeae }
      : { ademas: persistNeae };
  };
  useEffect(() => registrarBorradorDelPaso(() => borradorRef.current()), [registrarBorradorDelPaso]);

  const handleBack = () => {
    const aEnviar = healthAEnviar_();
    updateStep('health', aEnviar);
    persistNeae();
    onBack();
  };

  const handleNext = () => {
    const aEnviar = healthAEnviar_();
    log.info('Step4: onNext health', aEnviar);
    updateStep('health', aEnviar);
    persistNeae();
    onNext('health', aEnviar);
  };

  return (
    <>
      <div className="mb-2">
        <h2 style={{ color: 'var(--teal-dk)', fontWeight: 800 }}>{t('step.health')}</h2>
        <p style={{ color: 'var(--muted)' }}>{t('step4.subtitle')}</p>
      </div>

      <StepNav position="top" onBack={handleBack} onNext={handleNext} savePending={savePending} />

      {locked && <LockedBanner onUnlock={onUnlock} highlight={highlightEdit} />}

      {/* `2026-09-16-la-salud-no-se-recupera` — banner HONESTO: lo vacío de abajo
          puede ser «no se pudo cargar», no «nada declarado». Persistente mientras
          dure la degradación de ESTA hidratación — no tiene botón de cerrar, porque
          cerrarlo no cambia si el dato de verdad se pudo leer. */}
      {healthLoadFailed && (
        <div className="alert alert-warning" role="alert" data-testid="paso4-salud-no-cargo">
          {t('health.load_failed')}
        </div>
      )}

      {!locked && applicants.length > 0 && (
        <AvisoListasNoCargadas listas={listas}
          texto={t(falta('allergies', 'dietary', 'medical') ? 'listas.salud' : 'listas.apoyo')} />
      )}

      <div onClick={locked ? () => { setHighlightEdit(true); setTimeout(() => setHighlightEdit(false), 600); } : touchActivity}>
      <fieldset disabled={locked} style={{ border: 'none', padding: 0, margin: 0, pointerEvents: locked ? 'none' : undefined }}>
        {applicants.map((a, i) => (
          <ApplicantHealthSection
            key={a.person_id || a._uid || i}
            applicant={a}
            health={healthData[i] || { allergies: [], dietary: [], medical: [] }}
            onChange={val => updateHealth(i, val)}
            allergiesOpts={allergiesOpts}
            dietaryOpts={dietaryOpts}
            medicalOpts={medicalOpts}
          >
            <ApplicantNeaeSection
              neae={neaeData[i] || { conditions: [], supports: [] }}
              onChange={val => updateNeae(i, val)}
              categorias={categoriasOpts} categoriasNoDisponible={categoriasNoDisponible}
              apoyos={apoyosOpts} apoyosNoDisponible={apoyosNoDisponible}
              ambitos={ambitosOpts} ambitosNoDisponible={ambitosNoDisponible}
              diagnosticos={diagOpts} diagnosticosNoDisponible={diagNoDisponible}
            />
          </ApplicantHealthSection>
        ))}

        {applicants.length === 0 && (
          <div className="text-center py-4" style={{ color: 'var(--muted)' }}>
            {t('step4.no_applicants')}
          </div>
        )}
      </fieldset>
      </div>

      <div className="d-flex justify-content-between mt-4">
        <button className="btn-secondary-kis" onClick={handleBack}>
          <i className="bi bi-arrow-left me-1" /> {t('nav.back')}
        </button>
        {/* WPERF-1 (criterios 1+2): no se bloquea ni muestra "Guardando…" por save en vuelo. */}
        <button className="btn-primary-kis" onClick={handleNext}>
          {t('nav.continue')} <i className="bi bi-arrow-right ms-1" />
        </button>
      </div>
    </>
  );
}
