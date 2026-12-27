import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useWizard } from '../../context/WizardContext';
import * as log from '../../logger';
import AddressForm, { emptyAddress } from '../../components/AddressForm';
import { COUNTRIES } from '../../constants/countries';
import { languageLabel } from '../../constants/languages';
import LockedBanner from '../../components/LockedBanner';
import StepNav from '../../components/StepNav';
import { generateUuid } from '../../utils/uuid';
import { validatePhone } from '../../utils/phone';
import { parseBool, preparePersonForUI, preparePersonsForUI, deriveSameAddressFlags, addressIsEmpty_, ADDRESS_FIELDS } from './personShape';
import { confirmarYQuitar } from '../../lib/quitar';
import { cuantosTutores } from '../../lib/tutoresDeLaSolicitud';
import { fechaDeNacimientoImposible, edadCumplida } from '../../lib/fechaDeNacimiento';
import { personasAMedias } from '../../lib/loTecleado';
import StepUpReverify from '../../components/StepUpReverify';
import { identidadDelEnlace, avisarATutor } from '../../api';
import { useListasDelColegio } from '../../lib/useListasDelColegio';
import AvisoListasNoCargadas from '../../components/AvisoListasNoCargadas';
import { translateGender, translateIdType, translatePhoneType, translateEmailType } from '../../utils/enumLabels';

const EMAIL_TYPES = ['personal', 'work', 'emergency'];
const PHONE_TYPES = ['mobile', 'home', 'work'];
const ID_TYPES_LEGACY = ['passport', 'dni', 'nie', 'other'];

/**
 * `①83` TRAMO A — el desplegable HÍBRIDO de documento/teléfono/correo.
 *
 * Con catálogo del KMS (`typesOfIDs`/`phoneNrTypes`/`emailTypes`, `code` = Row ID de
 * AppSheet — ninguna de las tres tablas declara un código legible, medido y escrito
 * en `enr_catalogoDeFilas_`): se ofrecen sus filas, y SI el valor YA GUARDADO en esta
 * persona/teléfono/correo es uno de los CUATRO literales legados en inglés
 * (`passport`/`dni`/`nie`/`other`, `mobile`/`home`/`work`, `personal`/`work`/
 * `emergency` — lo que `renewal-preload.gs` sigue escribiendo mientras este tramo no
 * publique el lado del asistente) y NO casa con ningún `code` del catálogo, se añade
 * UNA opción sintética que lo representa con su traducción de siempre. Así una
 * solicitud EN CURSO o precargada por renovación no se queda con el desplegable
 * vacío al reabrirse (`EN-CURSO.md`, bloque `RESERVA LIBERADA — ①83 TRAMO A, lado del
 * asistente`, 2026-09-08 — el hallazgo que paró este tramo la primera vez).
 *
 * Sin catálogo (aún no llegó, o el KMS está caído): cae a la lista legada de
 * siempre — NUNCA un desplegable vacío, que sería peor que el comportamiento de hoy.
 *
 * Las selecciones NUEVAS escriben lo que el desplegable ofrezca: el `code` del
 * catálogo (Row ID) cuando lo hay, o el literal legado cuando no.
 *
 * @param {Array<{code:string, designation:string}>} catalogo
 * @param {string} valorActual  el valor YA guardado en este campo, si lo hay
 * @param {string[]} legacyList los cuatro/tres literales legados, para el respaldo
 * @param {Function} legacyTranslate  `translateIdType`/`translatePhoneType`/`translateEmailType`
 * @param {Function} t
 * @returns {Array<{value:string, label:string}>}
 */
function opcionesHibridas_(catalogo, valorActual, legacyList, legacyTranslate, t) {
  if (!catalogo || !catalogo.length) {
    return legacyList.map(v => ({ value: v, label: legacyTranslate(v, t) }));
  }
  const opciones = catalogo.map(c => ({ value: c.code, label: c.designation }));
  const casaEnCatalogo = valorActual && catalogo.some(c => c.code === valorActual);
  if (valorActual && !casaEnCatalogo) {
    opciones.push({ value: valorActual, label: legacyTranslate(valorActual, t) });
  }
  return opciones;
}

// CLI 8 (DL-E39 ENMIENDA 3): versión del texto de atestación de tutor único. Se
// registra junto al acto (attestant + timestamp) para trazabilidad legal; bumpea si
// cambia el texto de la atestación.
const SOLE_GUARDIAN_ATTESTATION_VERSION = 'v1';

// Email efectivo de un tutor (normalizado lowercase/trim): el default, o el primero.
function guardianEmail_(p) {
  const list = p && Array.isArray(p.emails) ? p.emails : [];
  const def = list.find(e => e && (e.is_default === true || e.is_default === 'true'));
  const chosen = def || list[0] || null;
  const raw = chosen ? (chosen.email_address || chosen.value || '') : '';
  return String(raw).trim().toLowerCase();
}

// person_id generated client-side at creation. Backend savePersons_ accepts
// the provided id (`person.person_id || generateUuid_()`), so the round-trip
// returns the same id — no stamping needed. Step3Relations can reference
// these persons by person_id from the moment they exist, eliminating the
// optimistic-UI race where the temp _uid would otherwise be used downstream.
// _uid is preserved for backwards-compat (React keys in legacy components
// and the personIdMap fallback in WizardPage handle the very edge case of
// a resumed session that pre-dates this change).
const emptyPerson = (type) => ({
  _uid:                        Date.now() + Math.random(),
  person_id:                   generateUuid(),
  person_type_id:              type,
  first_name:                  '',
  middle_name:                 '',
  last_name:                   '',
  date_of_birth:               '',
  place_of_birth:              '',
  gender:                      '',
  nationality:                 '',
  id_type_id:                  '',
  id_number:                   '',
  // ①45 — idiomas HABLADOS por esta persona. Multi-valor y OPCIONAL: dejarlo vacío
  // no impide avanzar ni dispara ningún aviso. Cada entrada es {language_id}, la
  // forma EXACTA que el escritor del KMS lee (`enr_persistPersons_` →
  // `(p.languages || []).forEach(l => l.language_id)`).
  languages:                   [],
  emails:                      [],
  phones:                      [],
  previous_schools:            [],
  address:                     emptyAddress(),
  _sameAddress:                false,
  copy_address_from_person_id: null,
});

const emptyEmail = () => ({
  _uid: Date.now() + Math.random(),
  email_address: '',
  email_type_id: '',
  is_default: false,
  is_emergency: false,
});

const emptyPhone = () => ({
  _uid: Date.now() + Math.random(),
  phone_number: '',
  phone_type_id: '',
  is_default: false,
  is_emergency: false,
  is_whatsapp: false,
  is_telegram: false,
});

const emptySchool = () => ({
  _uid: Date.now() + Math.random(),
  school_name: '',
  city: '',
  country_id: '',
  from_year: '',
  to_year: '',
  education_level_description: '',
  language_of_instruction: '',
});

// ─── `①84` · LOS PAÍSES SON **DOS PREGUNTAS**, NO UNA LISTA CON DOS USOS ──────────
//
// El KMS sirve UNA sola lista (`countries`, ~250) y cada fila lleva su `dial` SOLO si el
// colegio se lo declaró (`phone_dial_code`) — un solo catálogo, dos usos, para que no
// puedan divergir (`enr_catalogoDePaises_`, `kis-app kms-server/enr/wizard-gateway.gs`).
// El consumidor es quien decide cuál de las dos preguntas está haciendo:
//
//   ¿de qué país eres / dónde vives / dónde estudiaste?  →  la lista ENTERA
//   ¿de qué país es este teléfono? (⇒ qué prefijo se compone) →  SOLO las que declaran `dial`
//
// ⛔ La segunda NO es un recorte de la primera por comodidad: es su DEFINICIÓN. Un país sin
// prefijo declarado no es una respuesta válida a esa pregunta — el sistema no sabría qué
// número componer. Por eso DL-E40 (el conjunto CERRADO que valida el teléfono) no se afloja:
// sigue siendo cerrado, y sigue siendo el que valida; lo único que cambia es de dónde sale.
//
// MEDIDO el 2026-09-09 contra la tabla real (`manual_diagIsoAlpha2ConDialVsAsistente`):
// 250 países con ISO, **118 declaran prefijo**, y esos 118 casan EXACTO —uno a uno, en los
// dos sentidos— con los 118 de `constants/countries.js`. Por eso pasar la validación del
// teléfono al catálogo del servidor NO estrecha ni ensancha el conjunto que hoy acepta.
function paisesConPrefijo_(paises) {
  const conDial = (paises || []).filter(c => c && c.dial);
  // Sin ninguno que declare prefijo (catálogo aún sin llegar, o un colegio que no ha
  // declarado ninguno) se cae a la lista estática — NUNCA a un desplegable vacío ni a un
  // conjunto cerrado desactivado en silencio. Mismo criterio que el desplegable del tipo
  // de documento («sin catálogo, la lista legada completa»), y por el mismo motivo: aquí
  // un hueco no es cosmético — sin país no se puede componer el número, y sin conjunto
  // cerrado se cuela un prefijo que el colegio no maneja.
  return conDial.length ? conDial : COUNTRIES;
}

// El conjunto CERRADO de prefijos (DL-E40) derivado de la MISMA lista. Se memoiza por
// identidad de la lista: `paisesEfectivos` es una referencia estable (o el estado del
// catálogo, o la constante), así que el Set se calcula una vez y no en cada tecla.
const _prefijosPorLista = new WeakMap();
function prefijosDe_(paises) {
  const base = paisesConPrefijo_(paises);
  let s = _prefijosPorLista.get(base);
  if (!s) {
    s = new Set(base.map(c => c.dial).filter(Boolean));
    _prefijosPorLista.set(base, s);
  }
  return s;
}

// D (selector de país): detecta el país de un número legacy SIN '+' por su prefijo de
// marcación. Elige el `dial` MÁS LARGO que prefije el número (varios países comparten
// dial, p.ej. '1' US/CA → gana el match de prefijo más largo; con empate, el primero de
// la lista). REUTILIZA la lista efectiva (no se crea otra). Devuelve ISO alpha-2 o ''.
function detectCountryByDial(rawInput, paises = COUNTRIES) {
  const digits = (rawInput || '').replace(/\D/g, '');
  if (!digits) return '';
  let best = '', bestLen = 0;
  for (const c of paisesConPrefijo_(paises)) {
    if (c.dial && digits.startsWith(c.dial) && c.dial.length > bestLen) {
      best = c.value; bestLen = c.dial.length;
    }
  }
  return best;
}

// D: construye el mejor input para `validatePhone` usando el país del selector, SIN tocar
// phone.js (la normalización/validación E.164 + set cerrado DL-E40 quedan intactas — solo
// CONSTRUIMOS mejor el input). Fallback ordenado: (1) si el usuario escribe con '+' →
// internacional explícito; (2) si hay país elegido → nacional con ese país; (3) caso legacy
// 11-díg internacional sin '+' (p.ej. 34609211201 con país ES) → si el número empieza por el
// dial del país y el nacional falla, reintenta como +<numerocompleto>; (4) sin país → cae al
// country de la dirección (comportamiento previo). El valor persistido sigue siendo res.e164.
function resolvePhoneValidation(rawInput, phoneCountry, countryISO, paises = COUNTRIES) {
  const raw = (rawInput || '').trim();
  // `①84` — el conjunto CERRADO de DL-E40 sale de la MISMA lista que el desplegable, así
  // que lo que se puede elegir y lo que se acepta no pueden divergir nunca.
  const prefijos = prefijosDe_(paises);
  if (!raw) return validatePhone(raw, phoneCountry || countryISO || '', prefijos);
  if (raw.startsWith('+')) return validatePhone(raw, '', prefijos);  // internacional explícito
  if (phoneCountry) {
    const res = validatePhone(raw, phoneCountry, prefijos);         // nacional con el país elegido
    if (res.valid) return res;
    const dial = paisesConPrefijo_(paises).find(c => c.value === phoneCountry)?.dial;
    const digits = raw.replace(/\D/g, '');
    if (dial && digits.startsWith(dial)) {                          // legacy internacional sin '+'
      const intl = validatePhone('+' + digits, '', prefijos);
      if (intl.valid) return intl;
    }
    return res;                                                     // ya pasamos country → no needCountry muerto
  }
  return validatePhone(raw, countryISO || '', prefijos);            // sin país elegido: country de la dirección
}

// ─── Lo que se VE en pantalla y lo que se GUARDA no pueden diferir (cola 18.bis.21) ───
// El número que la familia teclea vive en el estado del control (país del desplegable +
// número nacional del input); a `phone.phone_number` solo llegaba al SALIR del campo Y si
// la validación decía «válido». Por eso la puerta del paso 2 juzgaba lo PERSISTIDO, que es
// justo lo que está vacío (o viejo) en el caso que falla: un alumno perdía su teléfono sin
// una palabra, y a un tutor se le decía «falta un teléfono» con el número escrito delante.
//
// Estos dos ayudantes son EL ÚNICO sitio que contesta «¿qué teléfono hay aquí?». El control
// eleva lo tecleado a `_escrito`/`_pais` (campos SOLO de pantalla — `transformPersonForSave`
// los quita antes de guardar), y todo lo demás pregunta por aquí. NO se reparte la lógica.
function evaluarTelefonoEscrito(escrito, pais, countryISO, paises = COUNTRIES) {
  const national = String(escrito || '').trim();
  const selDial  = paisesConPrefijo_(paises).find(c => c.value === pais)?.dial || '';
  const candidate = national
    ? (selDial ? '+' + selDial + national.replace(/\D/g, '') : national)
    : '';
  return { national, candidate, res: resolvePhoneValidation(candidate, pais, countryISO, paises) };
}

/**
 * Qué teléfono hay de verdad en esta fila. Si la familia TOCÓ la fila (`_escrito` definido)
 * manda lo que se ve; si no la tocó, se cae a lo ya guardado. Devuelve además el veredicto
 * crudo de la validación para poder decir el MOTIVO exacto (falta el país / prefijo no
 * admitido / número inválido) en vez de un «no es válido» a secas.
 */
function telefonoEfectivo_(ph, countryISO, paises = COUNTRIES) {
  const tocado = ph && ph._escrito !== undefined && ph._escrito !== null;
  if (tocado) {
    const { national, res } = evaluarTelefonoEscrito(ph._escrito, ph._pais, countryISO, paises);
    return { enPantalla: true, hayAlgo: !!national, valido: !!(res.valid && res.e164), e164: res.e164 || '', res };
  }
  const guardado = String((ph && (ph.phone_number || ph.value)) || '').trim();
  if (!guardado) return { enPantalla: false, hayAlgo: false, valido: false, e164: '', res: null };
  const r = validatePhone(guardado, countryISO, prefijosDe_(paises));
  return { enPantalla: false, hayAlgo: true, valido: !!r.valid, e164: r.e164 || guardado, res: r };
}

// El motivo REAL por el que no vale, para que el aviso diga qué hacer.
function claveMotivoTelefono_(res) {
  if (res && res.needCountry) return 'step2.phone.country_needed_for';
  if (res && res.notInSet)    return 'step2.phone.unsupported_country_for';
  return 'step2.phone.invalid_for';
}

function PhoneRow({ phone, idx, countryISO, onChange, onRemove, catalogoTel = [], paises = COUNTRIES }) {
  const { t } = useTranslation();
  const [touched, setTouched] = useState(false);
  // IMPL-G: separar el DIAL (desplegable de país) del NÚMERO NACIONAL (input). El valor
  // PERSISTIDO sigue siendo E.164 completo en `phone.phone_number` (contrato intacto); el
  // dial vive SOLO en el desplegable y el input muestra SOLO el número nacional, sin '+'.
  // Derivación de montaje: a partir del E.164 persistido (o legacy sin '+') se reparte en
  // { país del desplegable, número nacional del input } detectando el dial MÁS LARGO que
  // prefija (reutiliza detectCountryByDial/COUNTRIES — no se inventa lista).
  const deriveFromPersisted = () => {
    const digits = (phone.phone_number || '').replace(/\D/g, '');
    if (digits) {
      const detected = detectCountryByDial(digits, paises);   // legacy '+34…' o '34…' → país por dial
      if (detected) {
        const dial = paisesConPrefijo_(paises).find(c => c.value === detected)?.dial || '';
        return { country: detected, national: digits.slice(dial.length) };
      }
      // Sin dial detectable: el desplegable cae al país de la dirección; el input muestra
      // los dígitos tal cual (NUNCA con '+').
      return { country: countryISO || '', national: digits };
    }
    return { country: countryISO || '', national: '' };
  };
  const initial = deriveFromPersisted();
  const [phoneCountry, setPhoneCountry] = useState(initial.country);
  const [nationalNumber, setNationalNumber] = useState(initial.national);
  const update = (fields) => onChange({ ...phone, ...fields });

  // IMPL-G: construye el candidato internacional combinando (dial del desplegable) +
  // (número nacional del input) → +<dial><national>; sin dial cae al país de la dirección.
  // La normalización/validación E.164 + set cerrado DL-E40 las sigue haciendo validatePhone
  // (vía resolvePhoneValidation) — phone.js NO se toca. El input NUNCA contiene el dial.
  const { national, res } = evaluarTelefonoEscrito(nationalNumber, phoneCountry, countryISO, paises);
  const showError = touched && national && !res.valid;
  const errKey = res.needCountry  ? 'step2.phone.country_needed'
               : res.notInSet     ? 'step2.phone.unsupported_country'
               :                     'step2.phone.invalid';

  // Cada tecla y cada cambio de país ELEVAN lo que se ve (`_escrito`/`_pais`) al objeto del
  // teléfono. No se persiste ahí el número: se persiste en `phone_number` cuando es válido
  // (al salir del campo, o al elegir el país). Lo elevado es lo que permite que la puerta
  // del paso juzgue la PANTALLA y no un hueco.
  const cambiarNumero = (v) => { setNationalNumber(v); update({ _escrito: v, _pais: phoneCountry }); };
  const cambiarPais = (v) => {
    setPhoneCountry(v);
    const ev = evaluarTelefonoEscrito(nationalNumber, v, countryISO, paises);
    const campos = { _pais: v, _escrito: nationalNumber };
    // Elegir el país es justo lo que convierte en válido un número que ya estaba escrito:
    // se guarda en el acto, sin obligar a volver a entrar y salir del campo.
    if (ev.res.valid && ev.res.e164) campos.phone_number = ev.res.e164;
    update(campos);
  };

  const handleBlur = () => {
    setTouched(true);
    // Input vacío → persistir vacío; NUNCA re-inyectar el dial.
    if (!national) {
      if (phone.phone_number) update({ phone_number: '' });
      return;
    }
    // Al salir del campo, si es válido persistimos el valor NORMALIZADO a E.164.
    if (res.valid && res.e164 && res.e164 !== phone.phone_number) {
      update({ phone_number: res.e164 });
    }
  };

  return (
    <div className="border rounded p-2 mb-2" style={{ background: 'var(--bg)' }}>
      <div className="row g-2 align-items-center mb-2">
        <div className="col-auto" style={{ minWidth: 120 }}>
          <select className="form-select form-select-sm" value={phone.phone_type_id || ''}
            onChange={e => update({ phone_type_id: e.target.value })}>
            <option value="">{t('placeholder.select')}</option>
            {opcionesHibridas_(catalogoTel, phone.phone_type_id, PHONE_TYPES, translatePhoneType, t)
              .map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
        {/* D: selector de país/prefijo en la misma fila — da el camino para corregir un
            número legacy in-place. `①84`: aquí la pregunta es «¿de qué país es este
            teléfono?», así que se ofrecen SOLO los que declaran prefijo — un país sin él
            no es una respuesta válida (no habría número que componer). Sale de la MISMA
            lista del servidor que la nacionalidad, filtrada por `dial`. */}
        <div className="col-auto" style={{ minWidth: 150 }}>
          <select className="form-select form-select-sm" value={phoneCountry}
            aria-label={t('field.phone_country')} data-testid={`phone-country-${idx}`}
            onChange={e => cambiarPais(e.target.value)}>
            <option value="">{t('field.phone_country')}</option>
            {paisesConPrefijo_(paises).map(c => (
              <option key={c.value} value={c.value}>{c.label} (+{c.dial})</option>
            ))}
          </select>
        </div>
        <div className="col">
          <input type="tel"
            className={'form-control form-control-sm' + (showError ? ' is-invalid' : '')}
            aria-invalid={showError ? 'true' : undefined}
            placeholder="600 000 000"
            value={nationalNumber}
            onChange={e => cambiarNumero(e.target.value)}
            onBlur={handleBlur} />
          {showError && <div className="field-error" style={{ fontSize: '0.78rem' }}>{t(errKey)}</div>}
        </div>
        <div className="col-auto">
          <button className="remove-btn" onClick={onRemove}>&times;</button>
        </div>
      </div>
      <div className="d-flex gap-3 flex-wrap">
        <div className="form-check mb-0">
          <input type="checkbox" className="form-check-input" id={`def_ph_${idx}`}
            checked={phone.is_default}
            onChange={e => update({ is_default: e.target.checked, is_emergency: e.target.checked ? false : phone.is_emergency })} />
          <label className="form-check-label small" htmlFor={`def_ph_${idx}`}>{t('contact.is_default')}</label>
        </div>
        <div className="form-check mb-0">
          <input type="checkbox" className="form-check-input" id={`emerg_ph_${idx}`}
            checked={phone.is_emergency}
            onChange={e => update({ is_emergency: e.target.checked, is_default: e.target.checked ? false : phone.is_default })} />
          <label className="form-check-label small" htmlFor={`emerg_ph_${idx}`}>{t('contact.is_emergency')}</label>
        </div>
        <div className="form-check mb-0">
          <input type="checkbox" className="form-check-input" id={`wa_${idx}`}
            checked={phone.is_whatsapp} onChange={e => update({ is_whatsapp: e.target.checked })} />
          <label className="form-check-label small" htmlFor={`wa_${idx}`}>WhatsApp</label>
        </div>
        <div className="form-check mb-0">
          <input type="checkbox" className="form-check-input" id={`tg_${idx}`}
            checked={phone.is_telegram} onChange={e => update({ is_telegram: e.target.checked })} />
          <label className="form-check-label small" htmlFor={`tg_${idx}`}>Telegram</label>
        </div>
      </div>
    </div>
  );
}

function PreviousSchoolRow({ school, onChange, onRemove, birthYear, countries = COUNTRIES }) {
  const { t } = useTranslation();
  const u = (f, v) => onChange({ ...school, [f]: v });
  const currentYear = new Date().getFullYear();
  const minYear     = birthYear || currentYear - 30;
  const fromYear    = parseInt(school.from_year) || null;
  const minToYear   = fromYear ? Math.max(minYear, fromYear) : minYear;

  const yearRange = (min, max) =>
    Array.from({ length: max - min + 1 }, (_, i) => max - i);

  return (
    <div className="border rounded p-2 mb-2" style={{ background: 'var(--bg)' }}>
      <div className="row g-2">
        <div className="col-md-5">
          <input className="form-control form-control-sm" placeholder={t('field.school_name')}
            value={school.school_name} onChange={e => u('school_name', e.target.value)} />
        </div>
        <div className="col-md-3">
          <input className="form-control form-control-sm" placeholder={t('field.city')}
            value={school.city} onChange={e => u('city', e.target.value)} />
        </div>
        <div className="col-md-4">
          <select className="form-select form-select-sm" value={school.country_id}
            onChange={e => u('country_id', e.target.value)}>
            <option value="">{t('field.country')}</option>
            {countries.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </div>
        <div className="col-md-2">
          <select className="form-select form-select-sm" value={school.from_year || ''}
            onChange={e => {
              const val = e.target.value;
              const updates = { from_year: val };
              if (school.to_year && parseInt(school.to_year) < parseInt(val)) updates.to_year = val;
              onChange({ ...school, ...updates });
            }}>
            <option value="">{t('field.from_year')}</option>
            {yearRange(minYear, currentYear).map(y => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
        <div className="col-md-2">
          <select className="form-select form-select-sm" value={school.to_year || ''}
            onChange={e => u('to_year', e.target.value)}>
            <option value="">{t('field.to_year')}</option>
            {yearRange(minToYear, currentYear).map(y => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
        <div className="col-md-4">
          <input className="form-control form-control-sm" placeholder={t('field.edu_level_desc')}
            value={school.education_level_description}
            onChange={e => u('education_level_description', e.target.value)} />
        </div>
        <div className="col-md-2">
          <input className="form-control form-control-sm" placeholder={t('field.lang_instruction')}
            value={school.language_of_instruction}
            onChange={e => u('language_of_instruction', e.target.value)} />
        </div>
        <div className="col-md-2 d-flex align-items-center">
          <button className="remove-btn w-100" onClick={onRemove}>{t('action.remove')}</button>
        </div>
      </div>
    </div>
  );
}

/**
 * DL-E49 §4/§9 — el botón «Avisar» de un tutor declarado.
 *
 * Manda a ESE tutor su propio enlace de la solicitud. Sin esto, la familia declara al
 * segundo tutor y **no le llega nada**: puede entrar tecleando su correo en la portada,
 * pero nadie se lo dice, así que la solicitud se queda esperando su parte (DL-E49 §1).
 *
 * ⛔ NO FINGE. Solo dice «Aviso enviado» cuando el servidor confirma que salió; si falla,
 * lo dice y deja volver a pulsar. Repetir es inofensivo: el servidor reenvía el mismo
 * enlace al mismo buzón, sin crear ni duplicar nada.
 *
 * ⚠️ EL REINTENTO NO ES ADORNO. Lo que la familia escribe se guarda **por detrás**: al
 * pulsar recién tecleado, la ficha de ese tutor puede no estar guardada todavía y el
 * servidor contesta `AUN_NO_CONSTA` — que NO es un error, es «todavía no». Se reintenta
 * dos veces por su cuenta antes de pedirle nada a la familia.
 */
function AvisarTutorBoton({ person, avisar }) {
  const { t } = useTranslation();
  const [estado, setEstado] = useState('idle');   // idle | enviando | enviado | fallo
  const [detalle, setDetalle] = useState('');
  const email = guardianEmail_(person);

  // Sin correo declarado no hay a dónde mandar nada: se explica en vez de ofrecer un
  // botón que solo puede fallar.
  if (!email) {
    return <div className="form-text mt-2">{t('avisar_tutor.falta_correo')}</div>;
  }

  const pulsar = async () => {
    setEstado('enviando');
    setDetalle('');
    const r = await avisar(person);
    if (r.enviado) {
      setEstado('enviado');
      setDetalle(r.destino || '');
      return;
    }
    setEstado('fallo');
    setDetalle(r.motivo || '');
  };

  return (
    <div className="mt-2">
      <button
        type="button"
        className="add-btn"
        disabled={estado === 'enviando'}
        onClick={pulsar}
      >
        <i className="bi bi-send me-1" />
        {estado === 'enviando'
          ? t('avisar_tutor.enviando')
          : (estado === 'enviado' ? t('avisar_tutor.volver_a_enviar') : t('avisar_tutor.boton'))}
      </button>
      <div className="form-text">{t('avisar_tutor.explicacion')}</div>
      {estado === 'enviado' && (
        <div className="form-text" style={{ color: 'var(--teal-dk)' }}>
          <i className="bi bi-check-circle me-1" />
          {t('avisar_tutor.enviado', { destino: detalle })}
        </div>
      )}
      {estado === 'fallo' && (
        <div className="form-text text-danger">{detalle || t('avisar_tutor.no_se_pudo')}</div>
      )}
    </div>
  );
}

/**
 * DL-E49 §3 punto 2 — la declaración VOLUNTARIA y ABREVIADA de un tutor adicional: SOLO
 * su correo y, si acaso, su nombre. Sustituye al alta con FICHA COMPLETA que aquí vivía
 * (documento, fecha de nacimiento, dirección, teléfonos): los datos personales de una
 * persona los rellena esa persona (§2), no quien la declara.
 *
 * Cita literal de Diego (2026-08-09): «Esta parte debe ser voluntaria, y no añadir los
 * datos completos del tutor, sino los datos abreviados (un email, y si acaso el nombre).»
 *
 * ⛔ NO es un `PersonSection`: no pinta documento, fecha de nacimiento, dirección ni
 * teléfono — a propósito. `handleNext` exime a estas fichas (marcadas
 * `_declaracionAbreviada`) del nombre y del teléfono obligatorios; el correo SÍ es
 * obligatorio si la fila existe (sin él no hay a quién avisar ni identificar).
 *
 * El botón «Avisar» (DL-E49 §4, ya construido) va pegado aquí — es el mismo momento en
 * que la familia acaba de escribir el correo.
 */
function AbbreviatedGuardianRow({ person, onChange, onRemove, avisar, invalid }) {
  const { t } = useTranslation();
  const email = guardianEmail_(person);
  const setEmail = (v) => {
    const existing = (person.emails || [])[0] || {};
    onChange({ ...person, emails: [{ ...existing, email_address: v, is_default: true }] });
  };
  const setName = (v) => onChange({ ...person, first_name: v });

  return (
    <div className="border rounded p-2 mb-2" style={{ background: 'var(--bg)' }} data-testid="tutor-abreviado">
      <div className="row g-2 align-items-center">
        <div className="col-md-5">
          <input
            type="email"
            className={'form-control form-control-sm' + (invalid ? ' is-invalid' : '')}
            aria-invalid={invalid ? 'true' : undefined}
            data-testid="tutor-abreviado-email"
            placeholder={t('step2.other_guardians.email_placeholder')}
            value={email}
            onChange={e => setEmail(e.target.value)}
          />
        </div>
        <div className="col-md-5">
          <input
            className="form-control form-control-sm"
            data-testid="tutor-abreviado-nombre"
            placeholder={t('step2.other_guardians.name_placeholder')}
            value={person.first_name || ''}
            onChange={e => setName(e.target.value)}
          />
        </div>
        <div className="col-md-2 text-end">
          <button className="remove-btn" onClick={onRemove}>{t('action.remove')}</button>
        </div>
      </div>
      <AvisarTutorBoton person={person} avisar={avisar} />
    </div>
  );
}

function PersonSection({ person, idx, isFirst, onChange, onRemove, firstPersonId, primaryEmail, invalidFields = {}, onFieldEdit, pedirQuitar, avisar, valoresDeSexo = [], sexoNoDisponible = false, catalogoDeIdiomas = [], idiomasNoDisponible = false, catalogoDoc = [], catalogoTel = [], catalogoCorreo = [], catalogoPaises = COUNTRIES }) {
  const { t } = useTranslation();
  // UX-2: resaltado por-campo. `inv(field)` consulta si está marcado inválido; editar un
  // campo lo limpia (vía onFieldEdit, subido al estado del padre).
  const _pk = person.person_id || person._uid;
  const inv = (f) => !!invalidFields[`${_pk}:${f}`];
  const u = (f, v) => { if (onFieldEdit) onFieldEdit(`${_pk}:${f}`); onChange({ ...person, [f]: v }); };
  const isGuardian  = person.person_type_id === 'guardian';
  const isApplicant = person.person_type_id === 'applicant';
  // `①87` — el idioma marcado en el desplegable, a la espera de que se pulse «Añadir».
  // Vive AQUÍ (por instancia de persona), nunca en `person.languages`: es una elección a
  // medio hacer, no un dato de la solicitud.
  const [pendingLang, setPendingLang] = useState('');

  const handleSameAddress = (checked) => {
    if (checked && firstPersonId) {
      onChange({ ...person, _sameAddress: true, copy_address_from_person_id: firstPersonId });
    } else {
      onChange({ ...person, _sameAddress: false, copy_address_from_person_id: null });
    }
  };

  // Single-default enforcement for emails
  const updateEmail = (i, updated) => {
    const next = (person.emails || []).map((e, j) =>
      j === i ? updated : (updated.is_default ? { ...e, is_default: false } : e)
    );
    u('emails', next);
  };
  // Quitar un correo YA GUARDADO tiene que llegar al servidor: si solo desaparece de la
  // pantalla, al volver a entrar sigue ahí (y sigue recibiendo los avisos del colegio).
  const removeEmail = (i) => {
    const antes = [...(person.emails || [])];
    const em = antes[i] || {};
    pedirQuitar({
      clase: 'CORREO',
      id: em.email_id,
      pregunta: t('quitar.confirmar_correo'),
      quitarDeLaPantalla: () => { const n = [...antes]; n.splice(i, 1); u('emails', n); },
      volverAPonerlo: () => u('emails', antes),
    });
  };

  // Single-default enforcement for phones
  const updatePhone = (i, updated) => {
    const next = (person.phones || []).map((p, j) =>
      j === i ? updated : (updated.is_default ? { ...p, is_default: false } : p)
    );
    u('phones', next);
  };

  // ①45 — IDIOMAS HABLADOS. Multi-valor sobre `person.languages`, que es la MISMA forma
  // que viaja al servidor: aquí no hay campos de pantalla que luego haya que limpiar
  // (a diferencia de `nationality`/`id_type_id`, que son aplanados de un array de uno).
  //
  // ①82 — un idioma YA GUARDADO (`record_id` presente) SÍ SE PUEDE quitar, con el
  // mismo camino que un correo o un teléfono: se pide confirmación y se avisa al
  // servidor (`clase: 'IDIOMA'`, `id: record_id`) por `pedirQuitar` — el KMS ya
  // reconoce esa clase en `enr/retirada.gs` (`kms-server @1544`). Diego, 2026-09-06:
  // «¿Cómo que no se puede? Siempre se debe poder editar el idioma.» Un idioma añadido
  // en esta misma sesión, sin `record_id` todavía, se quita directo — nunca se
  // guardó, no hay nada que avisarle al servidor (mismo criterio que `emails`/`phones`).
  const hablaIdioma = (code) =>
    (person.languages || []).some(l => l && l.language_id === code);
  const toggleLanguage = (code) => {
    const actuales = person.languages || [];
    const item = actuales.find(l => l && l.language_id === code);
    if (item && item.record_id) {
      pedirQuitar({
        clase: 'IDIOMA',
        id: item.record_id,
        pregunta: t('quitar.confirmar_idioma'),
        quitarDeLaPantalla: () => u('languages', actuales.filter(l => !(l && l.language_id === code))),
        volverAPonerlo: () => u('languages', actuales),
      });
      return;
    }
    const next = hablaIdioma(code)
      ? actuales.filter(l => !(l && l.language_id === code))
      : [...actuales, { language_id: code }];
    u('languages', next);
  };
  // `①87` — el desplegable de AÑADIR solo ofrece lo que todavía NO está declarado; lo ya
  // añadido se ve en la lista apilada de abajo, con su propio botón de quitar.
  const idiomasParaAnadir = catalogoDeIdiomas.filter(o => !hablaIdioma(o.code));

  const updateSchool = (i, val) => {
    const ps = [...(person.previous_schools || [])];
    ps[i] = val;
    u('previous_schools', ps);
  };
  const removeSchool = (i) => {
    const ps = [...(person.previous_schools || [])];
    ps.splice(i, 1);
    u('previous_schools', ps);
  };

  const canCopyAddress = (isApplicant || !isFirst) && !!firstPersonId;
  const typeLabel = isGuardian
    ? t('guardian.title', { n: idx + 1 })
    : t('applicant.title', { n: idx + 1 });

  const canUseAppEmail = isGuardian && isFirst && !!primaryEmail && (person.emails || []).length === 0;

  return (
    <div className="dynamic-section">
      <div className="dynamic-section-header">
        <span className="dynamic-section-title">
          {typeLabel}
          {person.first_name ? ` — ${person.first_name} ${person.last_name}` : ''}
        </span>
        {!isFirst && <button className="remove-btn" onClick={onRemove}>{t('action.remove')}</button>}
      </div>

      {/* Core fields */}
      <div className="row g-3">
        <div className="col-md-4">
          <label className="form-label">{t('field.first_name')} *</label>
          <input className={'form-control' + (inv('first_name') ? ' is-invalid' : '')} aria-invalid={inv('first_name') ? 'true' : undefined}
            value={person.first_name} onChange={e => u('first_name', e.target.value)} />
        </div>
        <div className="col-md-4">
          <label className="form-label">{t('field.middle_name')}</label>
          <input className="form-control" value={person.middle_name} onChange={e => u('middle_name', e.target.value)} />
        </div>
        <div className="col-md-4">
          <label className="form-label">{t('field.last_name')} *</label>
          <input className={'form-control' + (inv('last_name') ? ' is-invalid' : '')} aria-invalid={inv('last_name') ? 'true' : undefined}
            value={person.last_name} onChange={e => u('last_name', e.target.value)} />
        </div>
        <div className="col-md-3">
          <label className="form-label">{t('field.date_of_birth')}{isApplicant && ' *'}</label>
          {/* DL-E39 ENMIENDA (gate de entrada): DOB visible — PII protegida por el gate de entrada. */}
          <input type="date" className={'form-control' + (inv('date_of_birth') ? ' is-invalid' : '')} aria-invalid={inv('date_of_birth') ? 'true' : undefined}
            data-testid={`nacimiento-${_pk}`} value={person.date_of_birth} onChange={e => u('date_of_birth', e.target.value)} />
          {/* La edad solo se dice de quien ha nacido: con una fecha que no ha llegado salía en negativo. */}
          {isApplicant && (() => {
            const edad = edadCumplida(person.date_of_birth);
            if (!edad || edad.anos < 0) return null;
            return <div className="form-text" data-testid={`edad-${_pk}`}>
              {t('edad.anos', { count: edad.anos })}, {t('edad.meses', { count: edad.meses })}
            </div>;
          })()}
        </div>
        <div className="col-md-3">
          <label className="form-label">{t('field.gender')}</label>
          {/* `0º.tricies.duodecies` · DL-E51 — las opciones salen del CATÁLOGO que manda el
              servidor (`genderValues`); aquí no se escribe ni un código. La etiqueta la
              resuelve el único sitio que decide eso: `translateGender`.
              ⛔ NO se reintroduce una lista escrita a mano «por si acaso»: fue el RESPALDO
              que este tramo retiró (2026-08-22), y su condición de retirada —que el KMS que
              sirve `genderValues` esté publicado— se cumplió en `@1471`. Si el catálogo no
              llega, la pantalla lo DICE (abajo) en vez de quedarse muda. */}
          <select className="form-select" data-testid={`sexo-${_pk}`}
            value={person.gender} onChange={e => u('gender', e.target.value)}
            disabled={sexoNoDisponible}>
            <option value="">{t('placeholder.select')}</option>
            {valoresDeSexo.map(v => (
              <option key={v.code} value={v.code}>{translateGender(v.code, t, v)}</option>
            ))}
          </select>
          {/* El campo es OPCIONAL (nada en `handleNext` lo exige), así que un desplegable
              vacío NO bloquearía el paso — y ése era justo el peligro: la familia avanzaba y
              el dato se perdía sin que nadie dijera nada. Falla NOMBRANDO. */}
          {sexoNoDisponible && (
            <div className="form-text text-danger" data-testid={`sexo-no-disponible-${_pk}`}>
              {t('field.gender_unavailable')}
            </div>
          )}
        </div>
        <div className="col-md-3">
          <label className="form-label">{t('field.nationality')}</label>
          <select className="form-select" data-testid={`nationality-${_pk}`}
            value={person.nationality} onChange={e => u('nationality', e.target.value)}>
            <option value="">{t('placeholder.select')}</option>
            {catalogoPaises.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </div>
        <div className="col-md-3">
          <label className="form-label">{t('field.place_of_birth')}</label>
          <input className="form-control" value={person.place_of_birth} onChange={e => u('place_of_birth', e.target.value)} />
        </div>
        <div className="col-md-4">
          <label className="form-label">{t('field.id_type')}</label>
          <select className="form-select" data-testid={`id-type-${_pk}`}
            value={person.id_type_id} onChange={e => u('id_type_id', e.target.value)}>
            <option value="">{t('placeholder.select')}</option>
            {opcionesHibridas_(catalogoDoc, person.id_type_id, ID_TYPES_LEGACY, translateIdType, t)
              .map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
        <div className="col-md-4">
          <label className="form-label">{t('field.id_number')}</label>
          {/* DL-E39 ENMIENDA (gate de entrada): nº de identidad visible — PII protegida por el gate de entrada. */}
          <input className="form-control" value={person.id_number} onChange={e => u('id_number', e.target.value)} />
        </div>
        {/* ①45 — IDIOMAS HABLADOS (opcional, varios). Diego 2026-08-16: «El wizard debería
            recoger el idioma o idiomas hablados por la familia como dato opcional.»
            NO es el «idioma preferente» del centro: aquí se pregunta QUÉ habla esta
            persona, admite varios, y no está acotado a los idiomas en los que el KMS
            rinde (una familia habla francés aunque el sistema no hable francés).
            ①82 — un idioma YA guardado se puede quitar igual que los demás; ver
            `toggleLanguage` arriba para el camino de retirada.
            `①83` fila IDIOMAS — las opciones salen del CATÁLOGO que manda el servidor
            (`catalogoDeIdiomas`), mismo molde que el sexo unas líneas arriba.
            `①87` — Diego, 2026-09-09: «decenas de marcadores… debería ser un desplegable
            apilable. Selecciono uno de la lista y lo añado.» Se sustituye la rejilla de
            casillas (una por idioma del catálogo, decenas de filas) por: lo YA declarado
            en una lista apilada (una fila por idioma, con su botón de quitar — copia el
            molde de correos/teléfonos de arriba) + un desplegable con SOLO lo que falta
            por declarar y un botón «Añadir». Un idioma ya declarado que hoy no esté en
            el catálogo (heredado, u otro camino) sigue viéndose con `languageLabel()`
            como respaldo de etiqueta — esconderlo mentiría sobre lo que hay guardado. */}
        <div className="col-12">
          <label className="form-label">{t('field.languages')}</label>
          <div data-testid={`idiomas-${_pk}`}>
            {(person.languages || []).filter(l => l && l.language_id).map((l) => {
              const code = l.language_id;
              const enCatalogo = catalogoDeIdiomas.find(o => o.code === code);
              const label = enCatalogo ? enCatalogo.designation : languageLabel(code);
              return (
                <div key={code} className="border rounded p-2 mb-2 d-flex align-items-center justify-content-between"
                     style={{ background: 'var(--bg)' }} data-testid={`idioma-fila-${code}`}>
                  <span className="small">{label}</span>
                  <button type="button" className="remove-btn" data-testid={`idioma-quitar-${code}`}
                    onClick={() => toggleLanguage(code)}>&times;</button>
                </div>
              );
            })}
            <div className="row g-2 align-items-center">
              <div className="col-auto" style={{ minWidth: 200 }}>
                <select className="form-select form-select-sm" data-testid={`idioma-select-${_pk}`}
                  value={pendingLang}
                  disabled={idiomasNoDisponible || idiomasParaAnadir.length === 0}
                  onChange={e => setPendingLang(e.target.value)}>
                  <option value="">{t('placeholder.select')}</option>
                  {idiomasParaAnadir.map(o => (
                    <option key={o.code} value={o.code}>{o.designation}</option>
                  ))}
                </select>
              </div>
              <div className="col-auto">
                <button type="button" className="add-btn" data-testid={`idioma-anadir-${_pk}`}
                  disabled={!pendingLang}
                  onClick={() => { toggleLanguage(pendingLang); setPendingLang(''); }}>
                  <i className="bi bi-plus" /> {t('field.languages_add')}
                </button>
              </div>
            </div>
          </div>
          {/* El campo es OPCIONAL, así que un desplegable vacío NO bloquearía el paso —
              y ése es justo el peligro: la familia avanza y el dato se pierde sin que
              nadie diga nada. Falla NOMBRANDO, mismo criterio que `field.gender_unavailable`. */}
          {idiomasNoDisponible && (
            <div className="form-text text-danger" data-testid={`idiomas-no-disponible-${_pk}`}>
              {t('field.languages_unavailable')}
            </div>
          )}
          <div className="form-text">{t('field.languages_help')}</div>
        </div>
      </div>

      {/* Emails */}
      <div className="mt-3">
        <h6 style={{ color: 'var(--muted)' }}>{t('contact.email')}</h6>
        <p className="form-text mb-2" style={{ fontSize: '0.8rem' }}>{t('contact.emergency_note')}</p>
        {/* CLI 8 (DL-E42): el email de cada tutor es su credencial de identidad
            per-guardian (recuperación + firma + decisiones legales a su nombre) →
            por eso los emails de distintos tutores deben ser distintos. */}
        {isGuardian && (
          <div className="alert alert-light border d-flex align-items-start gap-2 mb-2 py-2 px-2"
               style={{ fontSize: '0.8rem', borderLeft: '3px solid var(--teal)' }}>
            <i className="bi bi-shield-lock" style={{ color: 'var(--teal)' }} />
            <span>{t('step2.identity_note')}</span>
          </div>
        )}
        {canUseAppEmail && (
          <button className="add-btn mb-2" onClick={() => u('emails', [{
            ...emptyEmail(), email_address: primaryEmail, email_type_id: 'personal', is_default: true,
          }])}>
            <i className="bi bi-envelope-fill me-1" /> {t('guardian.use_app_email')}
          </button>
        )}
        {(person.emails || []).map((em, i) => (
          <div key={em._uid || i} className="border rounded p-2 mb-2" style={{ background: 'var(--bg)' }}>
            <div className="row g-2 align-items-center">
              <div className="col-auto" style={{ minWidth: 140 }}>
                <select className="form-select form-select-sm" value={em.email_type_id || ''}
                  onChange={e => updateEmail(i, { ...em, email_type_id: e.target.value })}>
                  <option value="">{t('placeholder.select')}</option>
                  {opcionesHibridas_(catalogoCorreo, em.email_type_id, EMAIL_TYPES, translateEmailType, t)
                    .map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
              <div className="col">
                <input type="email" className="form-control form-control-sm"
                  placeholder="email@example.com"
                  value={em.email_address}
                  onChange={e => updateEmail(i, { ...em, email_address: e.target.value })} />
              </div>
              <div className="col-auto">
                <div className="form-check form-check-inline mb-0">
                  <input type="checkbox" className="form-check-input" id={`def_em_${idx}_${i}`}
                    checked={em.is_default}
                    onChange={e => updateEmail(i, { ...em, is_default: e.target.checked })} />
                  <label className="form-check-label small" htmlFor={`def_em_${idx}_${i}`}>{t('contact.is_default')}</label>
                </div>
              </div>
              <div className="col-auto">
                <button className="remove-btn" onClick={() => removeEmail(i)}>&times;</button>
              </div>
            </div>
          </div>
        ))}
        <button className="add-btn" onClick={() => u('emails', [...(person.emails || []), emptyEmail()])}>
          <i className="bi bi-plus" /> {t('contact.add_email')}
        </button>
        {/* DL-E49 §4/§9 — AVISAR a este tutor. Va aquí, pegado a su correo, porque es el
            momento en que la familia acaba de escribirlo. Solo para los tutores DISTINTOS
            del que está rellenando (`!isFirst`): avisarse a uno mismo no tiene sentido, y
            el servidor lo rechazaría nombrándolo. */}
        {isGuardian && !isFirst && (
          <AvisarTutorBoton person={person} avisar={avisar} />
        )}
      </div>

      {/* Phones */}
      <div className="mt-3">
        <h6 style={{ color: 'var(--muted)' }}>{t('contact.phone')}</h6>
        <p className="form-text mb-2" style={{ fontSize: '0.8rem' }}>{t('contact.emergency_note')}</p>
        {(person.phones || []).map((ph, i) => (
          <PhoneRow
            key={ph._uid || i}
            phone={ph}
            idx={`${idx}_${i}`}
            countryISO={person.address?.country_id || ''}
            catalogoTel={catalogoTel}
            paises={catalogoPaises}
            onChange={val => updatePhone(i, val)}
            onRemove={() => {
              const antes = [...person.phones];
              pedirQuitar({
                clase: 'TELEFONO',
                id: ph.phone_id,
                pregunta: t('quitar.confirmar_telefono'),
                quitarDeLaPantalla: () => { const n = [...antes]; n.splice(i, 1); u('phones', n); },
                volverAPonerlo: () => u('phones', antes),
              });
            }}
          />
        ))}
        <button className="add-btn" onClick={() => u('phones', [...(person.phones || []), emptyPhone()])}>
          <i className="bi bi-plus" /> {t('contact.add_phone')}
        </button>
      </div>

      {/* Address */}
      <div className="mt-3">
        <div className="d-flex align-items-center gap-3 mb-2">
          <h6 className="mb-0" style={{ color: 'var(--muted)' }}>{t('field.address')}</h6>
          {canCopyAddress && (
            <div className="form-check mb-0">
              <input type="checkbox" className="form-check-input"
                id={`sameAddr_${idx}`}
                checked={person._sameAddress || false}
                onChange={e => handleSameAddress(e.target.checked)} />
              <label className="form-check-label small" htmlFor={`sameAddr_${idx}`}>
                {t('person.same_address_as_first')}
              </label>
            </div>
          )}
        </div>
        {!person._sameAddress && (
          /* DL-E39 ENMIENDA (gate de entrada): dirección visible — PII protegida por el gate de entrada. */
          <AddressForm
            address={person.address || emptyAddress()}
            onChange={addr => u('address', addr)}
            countries={catalogoPaises}
          />
        )}
      </div>

      {/* Previous schools (applicants only) */}
      {isApplicant && (
        <div className="mt-3">
          <h6 style={{ color: 'var(--muted)' }}>{t('applicant.prev_schools')}</h6>
          {(() => {
            const birthYear = person.date_of_birth
              ? Number(String(person.date_of_birth).slice(0, 4)) : null;
            const dobMissing = !birthYear;
            return (
              <>
                {(person.previous_schools || []).map((s, i) => (
                  <PreviousSchoolRow key={s._uid || i} school={s}
                    birthYear={birthYear}
                    countries={catalogoPaises}
                    onChange={val => updateSchool(i, val)}
                    onRemove={() => removeSchool(i)} />
                ))}
                <button className="add-btn"
                  disabled={dobMissing}
                  title={dobMissing ? t('applicant.dob_required_for_school') : undefined}
                  onClick={() => u('previous_schools', [...(person.previous_schools || []), emptySchool()])}>
                  <i className="bi bi-plus" /> {t('applicant.add_school')}
                </button>
                {dobMissing && (
                  <p className="small mt-1" style={{ color: 'var(--muted)' }}>
                    {t('applicant.dob_required_for_school')}
                  </p>
                )}
              </>
            );
          })()}
        </div>
      )}
    </div>
  );
}

/**
 * Converts a stored/resumed person (arrays) back to the flat UI fields that
 * PersonSection uses (nationality, id_type_id, id_number).
 */
// AppSheet returns booleans as strings "TRUE" / "FALSE". Normalise to real
// JS booleans so checkbox `checked` and conditional renders work correctly.

// ─── #6: re-derivación del checkbox "Mismo domicilio que Tutor 1" ─────────────
// `_sameAddress` es estado UI-only (transformPersonForSave lo borra), así que al
// re-sembrar el paso (rehidratación tras resume, o volver al Step 2 en sesión) se
// perdía y aparecían los campos de domicilio duplicados aunque el domicilio fuera
// el mismo. Estos helpers re-derivan el estado del checkbox en la siembra:
//  (a) por igualdad de domicilio campo a campo (normalizando trim/case) con la
//      primera persona, o
//  (b) por la marca in-session `copy_address_from_person_id` (presente en stepData
//      cuando el usuario marcó el checkbox en esta sesión; el server no la devuelve).


/**
 * Transforms a person's flat UI fields into the arrays savePersons_ expects.
 * NOTE: _uid is intentionally preserved — Step3Relations depends on it to
 * build unique guardian_person_id keys before the backend assigns person_id.
 */
function transformPersonForSave(person, idx, arr) {
  const out = { ...person };

  // #6: con "Mismo domicilio que Tutor 1" marcado, materializa la COPIA de los
  // campos de domicilio de la primera persona en el save. Sin esto el backend
  // (enr_persistPersons_ ignora copy_address_from_person_id y solo escribe
  // p.address con datos) no persistía NINGÚN domicilio para esa persona y el
  // round-trip de rehidratación no podía re-derivar el checkbox (#6). Se copian
  // SOLO los 6 campos canónicos (nunca address_id/record propios, que se
  // preservan para el upsert). Si los valores ya son iguales, el objeto no
  // cambia → el dirty-check no se ensucia.
  if (out._sameAddress && Array.isArray(arr) && idx > 0 && arr[0] && !addressIsEmpty_(arr[0].address)) {
    const src = arr[0].address || {};
    const copied = {};
    // Copia VERBATIM (sin coerciones) — si los valores ya eran iguales, el objeto
    // resultante es idéntico al baseline y el dirty-check no dispara saves extra.
    ADDRESS_FIELDS.forEach(f => { copied[f] = (src[f] !== undefined ? src[f] : ''); });
    out.address = { ...(out.address || {}), ...copied };
  }

  // Spread existing array entry as base to preserve server fields (e.g. person_id)
  // so the dirty check stays stable on resume.
  const existingNat = (person.nationalities || [])[0] || {};
  out.nationalities = person.nationality
    ? [{ ...existingNat, ...(person._nat_record_id ? { record_id: person._nat_record_id } : {}), nationality_id: person.nationality }]
    : [];
  delete out.nationality;
  delete out._nat_record_id;

  // ①45 — IDIOMAS: la pantalla ya trabaja sobre la MISMA forma que el servidor lee
  // (`{language_id}` + los campos de la fila cuando vino del servidor), así que aquí NO
  // hay nada que aplanar ni que limpiar — al revés que `nationality`/`id_type_id`, que
  // son campos de pantalla y por eso se borran unas líneas más abajo. Se copia la fila
  // entera VERBATIM (mismo criterio que `...existingNat` justo arriba): si el idioma no
  // se tocó, el objeto resultante es idéntico al del baseline y el dirty-check no
  // dispara guardados de más. Único filtro: una entrada sin `language_id` no se manda —
  // el escritor del KMS la descartaría igual (`if (!l || !l.language_id) return;`), y
  // mandarla sería ruido.
  out.languages = (person.languages || [])
    .filter(l => l && l.language_id)
    .map(l => ({ ...l }));

  const existingId = (person.ids || [])[0] || {};
  out.ids = (person.id_type_id && person.id_number)
    ? [{ ...existingId, ...(person._id_record_id ? { record_id: person._id_record_id } : {}), id_type_id: person.id_type_id, id_number: person.id_number }]
    : [];
  delete out.id_type_id;
  delete out.id_number;
  delete out._id_record_id;

  delete out._sameAddress;
  // DL-E49 §3 punto 2 — marca SOLO de pantalla: dice si esta ficha nació por la
  // declaración voluntaria y abreviada de otro tutor (para que `handleNext` no le exija
  // nombre/teléfono). No aporta nada al servidor, que decide por lo que llega (o no
  // llega) en cada campo — nunca por esta marca.
  delete out._declaracionAbreviada;

  // Normalize phones to server-canonical shape: remove UI-added alias fields
  // (phone_number, phone_type_id) that preparePersonForUI adds on top of the
  // server fields (value, phone_nr_type_id). Without this, the dirty check
  // always returns true for resumed sessions because the baseline has the
  // raw server shape while the transformed data has both old and new field names.
  if (Array.isArray(out.phones)) {
    out.phones = out.phones.map(ph => {
      // `_escrito`/`_pais` son campos SOLO de pantalla (lo que la familia está tecleando):
      // se quitan aquí para que NUNCA lleguen al servidor ni ensucien el dirty-check.
      // eslint-disable-next-line no-unused-vars
      const { phone_number, phone_type_id, _uid, _escrito, _pais, ...rest } = ph;
      // ★ 18.bis.21 — MANDA LO DE LA PANTALLA. Aquí ponía `if (!rest.value && phone_number)`:
      // en un teléfono que ya venía del servidor, `rest.value` trae el número VIEJO, así que
      // corregirlo en la pantalla NUNCA llegaba al servidor — se guardaba el de antes y la
      // familia veía el nuevo. `phone_number` es siempre la verdad de la pantalla
      // (`preparePersonForUI` lo siembra desde `value`), así que cuando hay número, ese
      // gana. Vacío NO se propaga: dejar un campo en blanco no es la forma de quitar un
      // teléfono — para eso está «quitar de la solicitud», que sí avisa al servidor.
      if (phone_number)                         rest.value            = phone_number;
      if (!rest.phone_nr_type_id && phone_type_id) rest.phone_nr_type_id = phone_type_id;
      return rest;
    });
  }

  // Same normalization for emails: remove UI-added email_address alias and _uid.
  // ★ 18.bis.21 — MANDA LO DE LA PANTALLA, mismo arreglo que los teléfonos de arriba.
  // Aquí ponía `if (!rest.value && email_address)`: en un correo que ya venía del
  // servidor, `rest.value` trae el correo VIEJO, así que corregirlo en la pantalla
  // NUNCA llegaba al servidor — se guardaba el de antes y la familia veía el nuevo.
  // `email_address` es siempre la verdad de la pantalla (`preparePersonForUI` lo
  // siembra desde `value`), así que cuando hay correo, ese gana. Vacío NO se
  // propaga: dejar el campo en blanco no es la forma de quitar un correo — para eso
  // está «quitar de la solicitud», que sí avisa al servidor.
  if (Array.isArray(out.emails)) {
    out.emails = out.emails.map(e => {
      // eslint-disable-next-line no-unused-vars
      const { email_address, _uid, ...rest } = e;
      if (email_address) rest.value = email_address;
      return rest;
    });
  }

  return out;
}

/**
 * Lleva a `phone_number` lo que se VE en pantalla, para que lo guardado y lo visible sean
 * lo mismo: un número escrito y válido se guarda aunque la familia no saliera del campo, y
 * un campo que se dejó vacío deja de guardar el número viejo. Lo que NO es válido no se
 * guarda — la puerta de `handleNext` lo para antes, nombrando el motivo (no se afloja nada).
 */
function rescatarTelefonosDeLaPantalla(persons, paises = COUNTRIES) {
  return persons.map(p => ({
    ...p,
    phones: (p.phones || []).map(ph => {
      const ef = telefonoEfectivo_(ph, p.address?.country_id || '', paises);
      if (ef.valido && ef.e164 && ef.e164 !== ph.phone_number) return { ...ph, phone_number: ef.e164 };
      if (ef.enPantalla && !ef.hayAlgo && ph.phone_number)      return { ...ph, phone_number: '' };
      return ph;
    }),
  }));
}

/** ¿La fecha de nacimiento de esta persona es imposible? A un alumno se le puede apuntar antes de nacer. */
const nacimientoImposible_ = (p) =>
  fechaDeNacimientoImposible(p.date_of_birth, new Date(), p.person_type_id === 'applicant');

/**
 * Los tutores que no son quien opera se pintan SIEMPRE con la fila abreviada (correo y nombre), así que se
 * juzgan como tal también al volver al paso: la marca no se guarda, y sin ella se les exigían apellidos y
 * teléfono sin dónde escribirlos y no se podía pasar del paso 2.
 */
function marcarTutoresDeclarados_(personas) {
  const yo = personas.find(p => p.person_type_id === 'guardian');
  return personas.map(p => (p.person_type_id === 'guardian' && p !== yo ? { ...p, _declaracionAbreviada: true } : p));
}

export default function Step2Persons({ onNext, onBack, locked, onUnlock, savePending }) {
  const { t, i18n } = useTranslation();
  const {
    stepData, updateStep, recognition,
    registrarBorradorDelPaso,   // 0º.tricies.quintricies
    touchActivity, setValidationError,
    resumeToken,                       // para avisar al servidor de lo que la familia QUITA
    recoveryNonce, recoveredEmail,     // ②24 — quién está operando (identidad del enlace)
    markStepUpFresh,                   // ②27 — quitar exige el código de un solo uso
  } = useWizard();
  const identidad = { n: recoveryNonce, recoveredEmail };
  const primaryEmail = stepData.email?.primary_email || '';

  // `0º.tricies.duodecies` · DL-E51 — LOS VALORES QUE ADMITE EL SEXO DE UNA PERSONA.
  //
  // Salen del CATÁLOGO del producto y viajan por el canal que el asistente YA usa: el KMS
  // los mete en las mismas listas que sirven alergias, dietas, tipos de vínculo y tipos de
  // documento (`genderValues`, `enr_wizardFetchLookups`). NO se abre ninguna llamada nueva.
  // Mismo molde que `Step6Documents` con `recTypesInterestedParty` — el precedente probado.
  //
  // ⛔ NO HAY RESPALDO ESCRITO A MANO, y su retirada (2026-08-22) es deliberada. Hubo una
  // lista de cuatro valores aquí dentro, declarada como RESPALDO para la ventana de
  // despliegue, con su condición de retirada escrita: «en cuanto el KMS que sirve
  // `genderValues` esté publicado y se compruebe que la lista llega». Se cumplió en `@1471`,
  // y lo vestigial se elimina en cuanto se detecta. Una segunda lista aquí es exactamente la
  // divergencia que este tramo vino a cerrar: se reintroduce y el catálogo deja de mandar.
  //
  // ⚠️ Sin respaldo, el caso «no llegó el catálogo» NO PUEDE QUEDARSE MUDO: el campo es
  // OPCIONAL (nada en `handleNext` lo exige), así que un desplegable vacío dejaría avanzar y
  // el dato se perdería para siempre en quien pase por ahí, sin un solo aviso. Por eso hay
  // TRES situaciones, no dos: cargando (aún no se sabe) · con catálogo · sin catálogo, que
  // se DICE en pantalla al lado del campo.
  const [valoresDeSexo, setValoresDeSexo] = useState([]);
  // `①83` fila IDIOMAS — LOS IDIOMAS QUE PUEDE DECLARAR CADA PERSONA.
  //
  // Mismo molde que `valoresDeSexo`, dos filas arriba, y la MISMA llamada a
  // `fetchLookups`: el KMS ya sirve el catálogo (`languages`, `enr_idiomasDelCatalogo_`)
  // en la misma lista que sexo/alergias/tipos de vínculo — no se abre una petición nueva.
  //
  // ⛔ `constants/languages.js` (`LANGUAGES`) deja de ser la fuente de las opciones y pasa
  // a ser SOLO el diccionario de respaldo para pintar la etiqueta de un código que la
  // familia ya declaró y que hoy no está en el catálogo del servidor (heredado, u otro
  // camino que escribió otro código) — cada fila apilada de idiomas ya declarados,
  // más abajo, sigue necesitando ese respaldo para no ocultar un dato ya guardado.
  //
  // ⚠️ Igual que el sexo: sin catálogo el campo NO puede quedarse mudo (es OPCIONAL, nada
  // en `handleNext` lo exige), así que un fallo se DICE en vez de dejar un control vacío
  // que la familia no note.
  const [catalogoDeIdiomas, setCatalogoDeIdiomas] = useState([]);
  // `①83` TRAMO A — los tres catálogos del desplegable HÍBRIDO (documento/teléfono/
  // correo), servidos por el KMS (`typesOfIDs`/`phoneNrTypes`/`emailTypes`) en la
  // MISMA llamada que ya trae `genderValues`: NO se abre un segundo viaje al KMS.
  // Lista vacía = catálogo ilegible, sin declarar, o un KMS que aún no los sirve —
  // `opcionesHibridas_` cae entonces a la lista legada de siempre, nunca a un
  // desplegable vacío (esos tres campos, a diferencia del sexo, YA tenían opciones
  // antes de que existiera el catálogo).
  const [catalogoDoc, setCatalogoDoc] = useState([]);
  const [catalogoTel, setCatalogoTel] = useState([]);
  const [catalogoCorreo, setCatalogoCorreo] = useState([]);
  // `①83` fila 1 (países) — a diferencia de los tres catálogos de arriba, `countries` SÍ
  // declara un código legible y ESTABLE: `iso_alpha2` (medido `manual_diagIsoAlpha2DePaises`,
  // 2026-09-08 — 250 de 252 filas vivas lo tienen, sin duplicados). Por eso NO hace falta el
  // patrón híbrido de TRAMO A (opción sintética por divergencia de identificador): el valor
  // persistido (ISO alpha-2) es el MISMO en los dos catálogos, así que ampliar de 118 a ~250
  // países no puede dejar huérfano ningún valor ya guardado.
  //
  // ★ `①84` (2026-09-09) — ESTA LISTA ALIMENTA AHORA **LAS DOS PREGUNTAS**, y el
  //   párrafo anterior decía lo contrario. Decía que el selector de país del TELÉFONO se
  //   quedaba en `COUNTRIES` porque el subconjunto con prefijo del servidor ya se había
  //   medido idéntico (118/118) y ampliarlo «no sumaría ningún país». **Eso era cierto ese
  //   día y no es un argumento para congelarlo**: mientras la lista del teléfono siga
  //   escrita a mano, el día que el colegio declare el prefijo de un país nuevo el
  //   desplegable de nacionalidad lo verá y el del teléfono NO — dos lectores del mismo
  //   dato, divergiendo en silencio, que es justo el defecto que esta ficha vino a cerrar.
  //   Re-medido el 2026-09-09 (`manual_diagIsoAlpha2ConDialVsAsistente`): 250 con ISO, **118
  //   con prefijo**, y esos 118 casan EXACTO con los 118 de `constants/countries.js` en los
  //   DOS sentidos ⇒ pasar la validación del teléfono al catálogo del servidor no estrecha
  //   ni ensancha lo que hoy se acepta. Quién decide qué subconjunto usa cada pregunta:
  //   `paisesConPrefijo_` / `prefijosDe_`, arriba.
  //
  // Sin catálogo (aún no llegó, o el KMS todavía sirve el paquete de ayer): `paisesEfectivos`
  // cae a la lista estática de siempre — NUNCA un desplegable vacío. ⚠️ Y ESO DEJA VIVA
  // `constants/countries.js` como RESPALDO, a propósito: aquí un hueco no es cosmético —
  // sin país no se puede componer el número, y un conjunto cerrado vacío desactivaría en
  // silencio la puerta de DL-E40. Retirarlo cambia lo que ve una familia cuando el catálogo
  // no llega, así que se PROPONE (cola `①83`, punto 3), no se barre de oficio.
  const [catalogoPaises, setCatalogoPaises] = useState([]);
  const paisesEfectivos = catalogoPaises.length ? catalogoPaises : COUNTRIES;
  const listas = useListasDelColegio({
    paso: 'Step2', claves: ['genderValues', 'languages'], idioma: i18n.language,
    alLlegar: (data) => {
      const vs = ((data && data.genderValues) || []).filter(v => v && v.code);
      log.info('Step2: valores de sexo del catálogo', {
        count: vs.length, motivo: (data && data.genderValuesReason) || null,
      });
      setValoresDeSexo(vs);
      const ls = ((data && data.languages) || []).filter(l => l && l.code);
      log.info('Step2: idiomas del catálogo', {
        count: ls.length, motivo: (data && data.languagesReason) || null,
      });
      setCatalogoDeIdiomas(ls);
      const doc = ((data && data.typesOfIDs) || []).filter(v => v && v.code);
      const tel = ((data && data.phoneNrTypes) || []).filter(v => v && v.code);
      const correo = ((data && data.emailTypes) || []).filter(v => v && v.code);
      log.info('Step2: catálogos de documento/teléfono/correo', {
        doc: doc.length, tel: tel.length, correo: correo.length,
      });
      setCatalogoDoc(doc);
      setCatalogoTel(tel);
      setCatalogoCorreo(correo);
      // `①83` fila 1 — el mapeo {code,designation} → {value,label} es el MISMO que ya
      // usan nacionalidad/colegio anterior/dirección con `constants/countries.js`, así
      // que el resto de la pantalla no tiene que distinguir de dónde salió la lista.
      // `①84` — el `dial` se NORMALIZA a solo dígitos al entrar. El conjunto cerrado lo
      // compara contra `pn.countryCallingCode` de libphonenumber, que viene SIN '+', y el
      // candidato internacional se compone como `'+' + dial + nacional`: un '+' o un
      // espacio guardado en `phone_dial_code` rompería la puerta para TODOS los números
      // (o compondría '++34'). Un solo sitio lo limpia, aquí, al cruzar la frontera.
      const paises = ((data && data.countries) || [])
        .filter(v => v && v.code && v.designation)
        .map(c => {
          const dial = String(c.dial || '').replace(/\D/g, '');
          return { value: c.code, label: c.designation, dial: dial || null };
        });
      log.info('Step2: catálogo de países', {
        count: paises.length, motivo: (data && data.countriesReason) || null,
      });
      setCatalogoPaises(paises);
    },
  });
  // Lista vacía = catálogo ilegible, sin declarar, o un KMS que aún no lo sirve: se dice junto al campo,
  // que es opcional, y arriba con el botón de volver a pedirlo.
  const sexoNoDisponible    = listas.cuales.includes('genderValues');
  const idiomasNoDisponible = listas.cuales.includes('languages');

  // DL-E39 ENMIENDA (gate de entrada): el enmascarado per-campo (DOB/DNI/dirección)
  // se ELIMINA. Toda la PII está protegida por el GATE DE ENTRADA del wizard
  // (StepUpGate en WizardPage). Una vez dentro, los datos se muestran con
  // normalidad. `touchActivity` resetea el contador de inactividad.

  const [persons, setPersons] = useState(() => {
    if (stepData.persons?.length) {
      // #6: tras preparar la shape UI, re-deriva el checkbox "Mismo domicilio que
      // Tutor 1" comparando domicilios (trim/case) — se perdía en cada re-siembra.
      const ui = marcarTutoresDeclarados_(deriveSameAddressFlags(stepData.persons.map(preparePersonForUI)));
      log.debug('Step2: init persons from stepData (preparePersonForUI applied)', ui);
      return ui;
    }
    log.debug('Step2: init persons with empty defaults');
    return [emptyPerson('guardian'), emptyPerson('applicant')];
  });
  // `0º.tricies.quintricies` — PUBLICAR LO TECLEADO, para que salga si la página muere.
  // Lo que el tutor escribe vive AQUÍ (`persons`) y no llega al contexto hasta que se pulsa
  // Continuar; con esto, el único oyente de `WizardPage` puede preguntarlo cuando la pantalla
  // se oculta y mandarlo por la MISMA cola. ⛔ No persiste nada: es una función en memoria
  // (KAL-7). **Añadir otro paso cuesta exactamente estas cuatro líneas.**
  // Sale con la forma que lee el servidor, no con la de la pantalla: tal cual se perdían la
  // nacionalidad, el documento de identidad y un teléfono recién escrito, que aquí son campos sueltos.
  const aGuardar = () => rescatarTelefonosDeLaPantalla(persons, paisesEfectivos).map(transformPersonForSave);
  const borradorRef = useRef(null);
  borradorRef.current = () => {
    const data = locked ? null : personasAMedias(aGuardar(), stepData.persons, nacimientoImposible_);
    return data && { stepKey: 'persons', data };
  };
  useEffect(() => registrarBorradorDelPaso(() => borradorRef.current()), [registrarBorradorDelPaso]);

  const [err, setErr] = useState('');
  // ②27 — cuando el servidor pide el código de un solo uso para QUITAR: guarda el gesto
  // pendiente para repetirlo tras verificar (null | () => void). Copiado del `stepUpRetry`
  // de Step6Documents, que es el patrón ya probado en esta aplicación.
  const [quitarStepUp, setQuitarStepUp] = useState(null);
  // UX-1: eleva el aviso de validación a la zona sticky superior (WizardPage lo pinta en
  // lugar del banner local al pie). Se limpia al corregir (err→'') y al desmontar.
  useEffect(() => { setValidationError(err); }, [err, setValidationError]);
  useEffect(() => () => setValidationError(''), [setValidationError]);
  // UX-2: campos concretos marcados inválidos (is-invalid + aria-invalid). Clave =
  // `${person_id||_uid}:${field}` (o 'attestation'). Se limpia al corregir el campo y al
  // re-validar OK (handleNext resetea). Aditivo — NO cambia qué se considera válido.
  const [invalidFields, setInvalidFields] = useState({});
  const markInvalid = (keys) => setInvalidFields(Object.fromEntries(keys.map(k => [k, true])));
  const clearInvalidField = (k) => setInvalidFields(prev => (prev[k] ? (() => { const n = { ...prev }; delete n[k]; return n; })() : prev));
  const pkey = (p) => p.person_id || p._uid;
  const [highlightEdit, setHighlightEdit] = useState(false);
  // DL-E49 §3 punto 1 — LA PREGUNTA EXPLÍCITA, SIEMPRE VISIBLE y SIN VALOR POR DEFECTO.
  // Tres estados: `null` (sin contestar, bloquea el avance) · `true` (monoparental) ·
  // `false` (no). Se persiste en `stepData.familia_monoparental` (leído aquí, escrito en
  // `handleNext`) para que volver de otro paso no obligue a re-contestar — pero NUNCA se
  // deduce del conteo de tutores (`totalGuardians`): es un acto explícito de la familia.
  const [familiaMonoparental, setFamiliaMonoparental] = useState(() => {
    const v = stepData.familia_monoparental;
    return typeof v === 'boolean' ? v : null;
  });
  // CLI 8: atestación de tutor único (familia monoparental / único tutor legal).
  // Persistido en el save vía sole_guardian_attestation; se rehidrata si ya constaba.
  const [soleGuardianAttested, setSoleGuardianAttested] = useState(
    !!stepData.sole_guardian_attestation?.attested
  );
  // DL-E49 §3: además de declarar que es familia monoparental, se declara OSTENTAR LA
  // PATRIA POTESTAD. Son dos declaraciones distintas y se registran por separado en el
  // libro de consentimientos — juntarlas en una casilla haría imposible probar cuál aceptó.
  const [parentalAuthorityAttested, setParentalAuthorityAttested] = useState(
    !!stepData.sole_guardian_attestation?.parental_authority_attested
  );
  // D-E18: dismissed flag survives only within this render of Step2; if the user
  // declines the banner, hide it for the rest of the session.
  const [recognitionDismissed, setRecognitionDismissed] = useState(false);

  // True when a guardian already carries a personal_id (set by accepting the
  // recognition banner, or hydrated from a resumed session). Used to hide the
  // banner once the user has accepted the match.
  const recognitionAccepted = persons.some(p =>
    p.person_type_id === 'guardian' && p.personal_id
  );

  const acceptRecognition = (recPerson) => {
    // Pre-fill the first guardian slot with the recognised person and stamp
    // personal_id so savePersons_ writes the FK reverse to enrPersons.
    setPersons(prev => {
      const next = [...prev];
      const i = next.findIndex(p => p.person_type_id === 'guardian');
      if (i === -1) return next;
      next[i] = {
        ...next[i],
        first_name:  recPerson.first_name || next[i].first_name || '',
        last_name:   recPerson.last_name  || next[i].last_name  || '',
        personal_id: recPerson.personal_id,
      };
      return next;
    });
  };

  const guardians  = persons.filter(p => p.person_type_id === 'guardian');
  const applicants = persons.filter(p => p.person_type_id === 'applicant');
  const firstPerson = persons[0] || null;

  // DL-E49 §2/§3 — `guardians` solo trae AL PROPIO tutor (el servidor recorta al otro), así que
  // su longitud NO contesta "¿es una familia monoparental?". El criterio —y el porqué— viven en
  // UN solo sitio desde DL-E70: `lib/tutoresDeLaSolicitud.js`. Antes estaba escrito aquí, en un
  // comentario, y quien construyó la pantalla del reparto de pagos no lo leyó: preguntó por la
  // longitud y su aviso no se pintaba nunca.
  const totalGuardians = cuantosTutores(stepData, persons);
  const firstPersonId = firstPerson ? (firstPerson.person_id || firstPerson._uid) : null;

  const updatePerson = (i, val) => {
    const next = [...persons];
    next[i] = val;
    setPersons(next);
  };

  const addPerson = (type) => setPersons([...persons, emptyPerson(type)]);

  // DL-E49 §3 punto 2 — declarar a otro tutor de forma VOLUNTARIA y ABREVIADA (solo
  // correo y, si acaso, nombre). Sustituye al alta de tutor con ficha completa que aquí
  // vivía: los datos personales de una persona los rellena esa persona (§2), no quien la
  // declara. `_declaracionAbreviada` es marca SOLO de pantalla (transformPersonForSave la
  // quita antes de guardar) que exime a esta ficha del nombre/teléfono obligatorios.
  const addAbbreviatedGuardian = () =>
    setPersons([...persons, { ...emptyPerson('guardian'), _declaracionAbreviada: true }]);

  /**
   * DL-E49 §4/§9 — AVISAR a un tutor declarado: se le manda SU enlace de la solicitud.
   *
   * ⚠️ Lo que la familia escribe se guarda POR DETRÁS, así que al pulsar recién tecleado la
   * ficha puede no estar todavía en el servidor. Eso NO es un error: el servidor contesta
   * `AUN_NO_CONSTA` y aquí se reintenta un par de veces antes de molestar a la familia.
   * **No se da de alta nada desde este camino** — hacerlo duplicaría al tutor cuando el
   * guardado que va por detrás llegue con su propia ficha.
   *
   * Devuelve `{enviado, motivo?, destino?}`. NUNCA lanza: quien lo llama pinta el resultado.
   */
  const avisarATutorDeclarado = async (p, intento = 0) => {
    try {
      const r = await avisarATutor(resumeToken, p.person_id, identidad);
      if (r && r.ok) {
        // El servidor puede haber aceptado la petición y aun así no haber podido mandar el
        // correo. Se distingue: decir «enviado» sin estarlo es justo lo que no se hace.
        return r.aviso_enviado
          ? { enviado: true, destino: r.destino_enmascarado || '' }
          : { enviado: false, motivo: t('avisar_tutor.no_se_pudo') };
      }
      const motivo = r && r.motivo;
      if (motivo === 'AUN_NO_CONSTA' && intento < 2) {
        await new Promise(res => setTimeout(res, 6000));
        return avisarATutorDeclarado(p, intento + 1);
      }
      if (motivo === 'AUN_NO_CONSTA')  return { enviado: false, motivo: t('avisar_tutor.aun_no_consta') };
      if (motivo === 'SIN_CORREO')     return { enviado: false, motivo: t('avisar_tutor.falta_correo') };
      if (motivo === 'NO_ES_TUTOR')    return { enviado: false, motivo: t('avisar_tutor.no_es_tutor') };
      return { enviado: false, motivo: t('avisar_tutor.no_se_pudo') };
    } catch (e) {
      // ②27 — «hay que comprobar que eres tú» NO es «no se pudo»: se enseña el cuadro de
      // verificación y, al acertar, se repite el gesto. Mismo patrón que quitar y subir.
      if (e && (e.code === 'STEPUP_REQUIRED' || /STEPUP_REQUIRED/.test(e.message || ''))) {
        setQuitarStepUp(() => () => { avisarATutorDeclarado(p); });
        return { enviado: false, motivo: t('quitar.necesita_codigo') };
      }
      log.warn('[avisar-tutor] no se pudo avisar', { error: String((e && e.message) || e) });
      return { enviado: false, motivo: t('avisar_tutor.no_se_pudo') };
    }
  };

  /**
   * QUITAR de la solicitud — un solo camino para las tres cosas que se quitan en este paso
   * (persona, correo, teléfono). Se pregunta antes, desaparece al instante, y si el servidor
   * dice que NO se pudo se vuelve a ver con el motivo. Nunca se finge que se quitó.
   */
  const pedirQuitar = (o) => confirmarYQuitar({
    resumeToken,
    identidad,                         // ②24 — el código va al buzón del tutor que opera
    clase:               o.clase,
    id:                  o.id,
    pregunta:            o.pregunta,
    motivoPorDefecto:    t('quitar.no_se_pudo'),
    motivoCodigo:        t('quitar.necesita_codigo'),
    quitarDeLaPantalla:  o.quitarDeLaPantalla,
    volverAPonerlo:      o.volverAPonerlo,
    avisar:              (m) => setErr(m || t('quitar.no_se_pudo')),
    // ②27 — el servidor pide el código: se enseña el cuadro de verificación y, al acertar,
    // se repite el gesto entero. Mismo patrón que Step6Documents con las subidas.
    pedirCodigo:         (reintentar) => setQuitarStepUp(() => reintentar),
  });

  const removePerson = (i) => {
    const antes = [...persons];
    const p = antes[i] || {};
    pedirQuitar({
      clase: 'PERSONA',
      id: p.person_id,
      pregunta: t('quitar.confirmar_persona'),
      quitarDeLaPantalla: () => { const n = [...antes]; n.splice(i, 1); setPersons(n); setErr(''); },
      volverAPonerlo: () => setPersons(antes),
    });
  };

  /**
   * «SÍ, monoparental» declara que NO hay más tutores (DL-E49 §3): los ya declarados se quitan. Al que ya
   * se guardó hay que quitarlo también en el servidor —con su pregunta, y si no se puede o la familia dice
   * que no, la respuesta no cambia—; dejarlo allí contradiría lo que se acaba de declarar.
   */
  const contestarMonoparentalSi = () => {
    const contestar = () => {
      setFamiliaMonoparental(true);
      clearInvalidField('familia_monoparental');
      setPersons(prev => prev.filter(p => !p._declaracionAbreviada));
    };
    const guardados = persons.filter(p => p._declaracionAbreviada
      && (stepData.persons || []).some(g => g.person_id && g.person_id === p.person_id));
    const quitar = (p, pregunta, alQuitar) => pedirQuitar({
      clase: 'PERSONA',
      id: p.person_id,
      pregunta,
      quitarDeLaPantalla: alQuitar,
      volverAPonerlo: () => {
        setPersons(prev => (prev.some(x => x.person_id === p.person_id) ? prev : [...prev, p]));
        setFamiliaMonoparental(false);
      },
    });
    if (!guardados.length) { contestar(); return; }
    const [primero, ...resto] = guardados;
    quitar(primero, t('quitar.confirmar_persona'), () => {
      contestar();
      setErr('');
      resto.forEach(p => quitar(p, '', contestar));
    });
  };

  const handleBack = () => {
    // 18.bis.21 — volver atrás tampoco puede tirar un número escrito y válido: se rescata
    // lo de la pantalla igual que al avanzar (lo inválido no se guarda, se queda como está).
    updateStep('persons', aGuardar());
    onBack();
  };

  const handleNext = () => {
    // DL-C-B (a): en modo locked/read-only (editable:false — revisando dato histórico)
    // NO re-validamos los pasos 1-7. El fieldset está disabled (sin ediciones), así que
    // el avance es un pass-through: dato legacy que no cumple E.164/gates nuevos NO debe
    // bloquear la navegación. WizardPage.handleNext no guardará (no dirty). Preserva las
    // validaciones íntegras en modo edición (locked=false).
    if (locked) { setErr(''); onNext('persons', persons); return; }
    setInvalidFields({});  // UX-2: reset del resaltado antes de re-validar
    if (!guardians.length) {
      setErr(t('error.guardian_required'));
      return;
    }
    if (!applicants.length) {
      setErr(t('error.applicant_required'));
      return;
    }
    // De QUIÉN se habla. Mismo patrón que `error.person_name_required` (abajo): con dos
    // tutores, un aviso sin nombre obliga a la familia a adivinar cuál de los dos falla.
    const etiquetaDe = (p) => {
      const sameType = persons.filter(x => x.person_type_id === p.person_type_id);
      const n = sameType.indexOf(p) + 1;
      return p.person_type_id === 'applicant'
        ? t('applicant.title', { n })
        : t('guardian.title', { n });
    };
    // DL-E49 §3 punto 2 — la declaración abreviada de otro tutor NO exige nombre («el
    // correo y, si acaso, el nombre»): lo único obligatorio es el correo, sin el cual la
    // ficha declarada no serviría para identificar ni avisar a nadie.
    for (const p of persons) {
      if (p._declaracionAbreviada && !guardianEmail_(p)) {
        markInvalid([`${pkey(p)}:email`]);
        setErr(t('error.other_guardian_email_required'));
        return;
      }
    }
    // Every person must have first_name + last_name (salvo la declaración abreviada,
    // ya comprobada arriba con su propio criterio).
    for (const p of persons) {
      if (p._declaracionAbreviada) continue;
      if (!p.first_name?.trim() || !p.last_name?.trim()) {
        const label = etiquetaDe(p);
        // UX-2: marca el/los campo(s) de nombre vacío(s) de ESA persona.
        const bad = [];
        if (!p.first_name?.trim()) bad.push(`${pkey(p)}:first_name`);
        if (!p.last_name?.trim())  bad.push(`${pkey(p)}:last_name`);
        markInvalid(bad);
        setErr(t('error.person_name_required', { name: label }));
        return;
      }
    }
    // Un año a medio teclear («0020») lo da por bueno la casilla de fecha, y de ahí salen la edad y el
    // nivel. Se para AQUÍ: el KMS recibe el paso por una cola, y negarse allí perdería el paso entero.
    for (const p of persons) {
      const que = nacimientoImposible_(p);
      if (que) {
        markInvalid([`${pkey(p)}:date_of_birth`]);
        setErr(t(que === 'FUTURA' ? 'error.birth_date_future' : 'error.birth_date_too_old', { name: etiquetaDe(p) }));
        return;
      }
    }
    // CLI PHONE-E164: gate de teléfono. (a) cualquier teléfono NO vacío debe ser
    // E.164 válido; (b) cada guardian (firmante — Click&Sign lo exige) necesita ≥1
    // teléfono válido. Applicants: teléfono opcional, pero si está, válido.
    //
    // ★ 18.bis.21 — se juzga lo que se VE (`telefonoEfectivo_`), no lo persistido. Antes se
    // miraba `phone_number`, que está vacío justo cuando el número escrito no llegó a
    // guardarse (sin país elegido, o sin salir del campo): al ALUMNO se le perdía el
    // teléfono sin una palabra, y al TUTOR se le decía «falta un teléfono» teniéndolo
    // escrito delante. Aplica IGUAL a alumnos y tutores. No se afloja ninguna validación:
    // lo que cambia es CUÁNDO y CÓMO se avisa.
    for (const p of persons) {
      const countryISO = p.address?.country_id || '';
      const phones = p.phones || [];
      for (const ph of phones) {
        const ef = telefonoEfectivo_(ph, countryISO, paisesEfectivos);
        if (ef.hayAlgo && !ef.valido) {
          markInvalid([`${pkey(p)}:phone`]);  // UX-2 (el PhoneRow ya resalta inline; refuerza)
          setErr(t(claveMotivoTelefono_(ef.res), { name: etiquetaDe(p) }));
          return;
        }
      }
      // DL-E49 §3 punto 2 — la declaración abreviada NO pide teléfono: quien lo rellenará
      // es el propio tutor declarado, al entrar por su enlace (§5), no quien lo declara.
      if (p.person_type_id === 'guardian' && !p._declaracionAbreviada) {
        const hasValid = phones.some(ph => telefonoEfectivo_(ph, countryISO, paisesEfectivos).valido);
        if (!hasValid) {
          markInvalid([`${pkey(p)}:phone`]);  // UX-2
          setErr(t('step2.phone.guardian_required_for', { name: etiquetaDe(p) }));
          return;
        }
      }
    }
    // CLI 8 (DL-E42): email único por tutor. El email de cada tutor es su credencial
    // de identidad per-guardian → dos tutores del grupo NO pueden compartirlo. Gate de
    // avance (defensa backend en assertUniqueGuardianEmails_). El primer tutor recibe
    // el email de sesión (primaryEmail) inyectado abajo; lo consideramos aquí también.
    {
      const seen = {};
      for (let gi = 0; gi < guardians.length; gi++) {
        const g = guardians[gi];
        let email = guardianEmail_(g);
        if (!email && gi === 0 && primaryEmail) email = String(primaryEmail).trim().toLowerCase();
        if (!email) continue;
        if (seen[email] !== undefined) {
          markInvalid([`${pkey(g)}:email`]);  // UX-2: marca el email duplicado
          setErr(t('error.duplicate_guardian_email'));
          return;
        }
        seen[email] = gi;
      }
    }
    // DL-E49 §3 punto 1 — LA PREGUNTA EXPLÍCITA. Cita literal de Diego (2026-08-09): «No
    // puedes pasar del paso 2 si no declaras bien que eres familia monoparental o bien
    // añadiendo otros tutores.» Sin contestar, no se avanza — y NO se deduce de cuántos
    // tutores hay declarados (`totalGuardians`), que es justo lo que había antes y lo que
    // este punto corrige.
    if (familiaMonoparental === null) {
      markInvalid(['familia_monoparental']);
      setErr(t('error.family_structure_required'));
      return;
    }
    // Contestar SÍ es la declaración de familia monoparental: exige las dos atestaciones
    // (tutor único + patria potestad), exactamente como ya estaba construido
    // (DL-E39 ENMIENDA 3 · DL-E49 §3). Contestar NO no exige ninguna de las dos — se le
    // ofrece declarar a los demás tutores de forma voluntaria y abreviada (JSX de abajo).
    if (familiaMonoparental === true) {
      if (!soleGuardianAttested) {
        markInvalid(['attestation']);  // UX-2: resalta la atestación
        setErr(t('error.sole_guardian_attestation_required'));
        return;
      }
      if (!parentalAuthorityAttested) {
        markInvalid(['parental_authority']);
        setErr(t('error.parental_authority_required'));
        return;
      }
    }
    setErr('');
    setInvalidFields({});  // UX-2: validación OK → limpia el resaltado
    // Inject primary email BEFORE transformPersonForSave so the injected entry
    // goes through the same normalization as existing emails. Doing it after
    // would leave { email_address } on the injected entry while the rest have
    // { value }, making the dirty-check always return true.
    let firstGuardianDone = false;
    const withPrimaryEmail = persons.map(p => {
      if (p.person_type_id === 'guardian' && primaryEmail && !firstGuardianDone) {
        firstGuardianDone = true;
        const alreadyHas = (p.emails || []).some(
          e => (e.email_address || e.value || '') === primaryEmail
        );
        if (!alreadyHas) {
          return {
            ...p,
            emails: [{ email_address: primaryEmail, is_default: true }, ...(p.emails || [])],
          };
        }
      }
      return p;
    });
    // CLI PHONE-E164 + 18.bis.21: lo que se ve en pantalla se guarda. Normaliza a E.164 y
    // recoge el número escrito que aún no se había persistido (Continuar sin salir del
    // campo, o el país elegido después). Lo inválido nunca llega aquí: la puerta de arriba
    // ya paró el avance nombrando el motivo y la persona.
    const withE164 = rescatarTelefonosDeLaPantalla(withPrimaryEmail, paisesEfectivos);
    const transformed = withE164.map(transformPersonForSave);
    log.info('Step2: onNext persons (transformed)', transformed);
    updateStep('persons', transformed);
    // DL-E49 §3 punto 1 — LA RESPUESTA A LA PREGUNTA se persiste (nunca solo en memoria
    // del componente): sin esto, volver de otro paso remontaría `Step2Persons` con
    // `familiaMonoparental` a `null` y obligaría a contestar otra vez algo que ya se dijo.
    updateStep('familia_monoparental', familiaMonoparental);
    // CLI 8: si contestó SÍ, adjunta el acto declarativo al save (sole_guardian_attestation).
    // attestant = email del tutor único (su credencial de identidad) o el email de
    // sesión. El backend lo persiste best-effort (group-scoped).
    let extra = null;
    if (familiaMonoparental === true) {
      const attestant = guardianEmail_(guardians[0]) || String(primaryEmail || '').trim().toLowerCase() || null;
      extra = {
        sole_guardian_attestation: {
          // ⚠️ Lo que se declara aquí tiene que SOBREVIVIR hasta el envío (paso 7), que es
          // donde entra en el libro de consentimientos. `extra` viaja SOLO en la llamada de
          // guardado (`WizardPage.jsx:259`) y NO se queda en el estado del asistente — por eso
          // más abajo se hace además `updateStep('sole_guardian_attestation', …)`. Sin esa
          // línea la declaración se pierde entre el paso 2 y el 7 y no se registra en ninguna
          // parte, que es exactamente el defecto que DL-E49 §3 viene a cerrar.
          attested:            true,
          attestant_guardian:  attestant,
          attested_at:         new Date().toISOString(),
          attestation_version: SOLE_GUARDIAN_ATTESTATION_VERSION,
          // DL-E49 §3 — lo que convierte esto en un REGISTRO LEGAL es el TEXTO EXACTO que
          // la familia leyó. Se captura AQUÍ, en el momento de aceptarlo y en el idioma en
          // que se mostró; el paso 7 lo lleva al libro de consentimientos tal cual. Si se
          // reconstruyera al enviar, se registraría un texto que quizá nadie vio.
          parental_authority_attested: parentalAuthorityAttested,
          texts: {
            sole_guardian:     t('step2.sole_guardian.attestation_label'),
            parental_authority: t('step2.parental_authority.attestation_label'),
          },
        },
      };
      updateStep('sole_guardian_attestation', extra.sole_guardian_attestation);
    }
    onNext('persons', transformed, extra);
  };

  return (
    <>
      <div className="mb-2">
        <h2 style={{ color: 'var(--teal-dk)', fontWeight: 800 }}>{t('step.persons')}</h2>
        <p style={{ color: 'var(--muted)' }}>{t('step2.subtitle')}</p>
      </div>

      <StepNav position="top" onBack={handleBack} onNext={handleNext} savePending={savePending} />

      {locked && <LockedBanner onUnlock={onUnlock} highlight={highlightEdit} />}
      {!locked && <AvisoListasNoCargadas listas={listas} texto={t('listas.personas')} />}

      {/* ②27 — quitar exige el código de un solo uso, igual que corregir. Si la ventana se
          agotó, se pide aquí y al acertar se repite el gesto que la familia ya confirmó. */}
      {quitarStepUp && (
        <div className="mb-3">
          <StepUpReverify
            // ②24 — el código va al buzón del tutor que opera, no siempre al del tutor 1.
            tokenPayload={{ resume_token: resumeToken, ...identidadDelEnlace(identidad) }}
            prompt={t('stepup.quitar_prompt')}
            onVerified={() => {
              markStepUpFresh();
              const reintentar = quitarStepUp;
              setQuitarStepUp(null);
              reintentar();
            }}
          />
        </div>
      )}

      {/* D-E18: legacy family recognised by email — offer to pre-fill */}
      {recognition?.matched && !recognitionAccepted && !recognitionDismissed && (
        <div className="alert alert-info d-flex align-items-start gap-3 mb-3" style={{ borderLeft: '4px solid var(--teal)' }}>
          <i className="bi bi-people-fill" style={{ fontSize: '1.4rem', color: 'var(--teal)' }} />
          <div className="flex-grow-1">
            <strong>{t('step2.recognized_title', 'Reconocimos tu familia')}</strong>
            <p className="mb-2" style={{ fontSize: '0.92rem' }}>
              {t('step2.recognized_body', 'Tenemos a las siguientes personas registradas con tu email. Si alguna es el progenitor que inicia esta solicitud, pulsa para pre-rellenar:')}
            </p>
            <div className="d-flex gap-2 flex-wrap">
              {recognition.persons.map(rp => (
                <button
                  key={rp.personal_id}
                  type="button"
                  className="btn btn-outline-primary btn-sm"
                  onClick={() => acceptRecognition(rp)}
                >
                  {[rp.first_name, rp.last_name].filter(Boolean).join(' ') || rp.personal_id}
                </button>
              ))}
              <button
                type="button"
                className="btn btn-link btn-sm text-muted"
                onClick={() => setRecognitionDismissed(true)}
              >
                {t('step2.recognized_dismiss', 'Ninguno · seguir como familia nueva')}
              </button>
            </div>
          </div>
        </div>
      )}

      <div
        onClick={locked
          ? () => { setHighlightEdit(true); setTimeout(() => setHighlightEdit(false), 600); }
          : touchActivity}
      >
      <fieldset disabled={locked} style={{ border: 'none', padding: 0, margin: 0, pointerEvents: locked ? 'none' : undefined }}>
        {/* Guardians */}
        <h5 style={{ color: 'var(--teal-dk)', marginTop: 16, marginBottom: 8 }}>
          {t('person.guardians_section')}
        </h5>
        {/* DL-E49 §3 punto 2 — la ficha COMPLETA solo la rellena quien inicia (el tutor
            que está delante de la pantalla): el primero de `guardians`. Los datos
            personales de cualquier OTRO tutor los rellena él mismo (§2), nunca quien lo
            declara — por eso ya no hay `PersonSection` para `guardianIdx > 0`. */}
        {persons.map((p, i) => {
          if (p.person_type_id !== 'guardian') return null;
          const guardianIdx = guardians.indexOf(p);
          if (guardianIdx !== 0) return null;
          return (
            <PersonSection
              key={p.person_id || p._uid || i}
              person={p}
              idx={guardianIdx}
              isFirst
              onChange={val => updatePerson(i, val)}
              onRemove={() => removePerson(i)}
              pedirQuitar={pedirQuitar}
              avisar={avisarATutorDeclarado}
              firstPersonId={firstPersonId}
              primaryEmail={primaryEmail}
              invalidFields={invalidFields}
              onFieldEdit={clearInvalidField}
              valoresDeSexo={valoresDeSexo}
              sexoNoDisponible={sexoNoDisponible}
              catalogoDeIdiomas={catalogoDeIdiomas}
              idiomasNoDisponible={idiomasNoDisponible}
              catalogoDoc={catalogoDoc}
              catalogoTel={catalogoTel}
              catalogoCorreo={catalogoCorreo}
              catalogoPaises={paisesEfectivos}
            />
          );
        })}

        {/* DL-E49 §3 punto 1 — LA PREGUNTA EXPLÍCITA, SIEMPRE VISIBLE, sin valor por
            defecto. Bloquea el avance mientras no se conteste (handleNext la exige antes
            de cualquiera de las dos ramas de abajo). NO se deduce del conteo de tutores. */}
        <div className="alert alert-light border mt-3 mb-1 py-2 px-3" style={{ borderLeft: '4px solid var(--teal)' }}>
          <div className="fw-semibold mb-2" style={{ fontSize: '0.92rem' }}>
            {t('step2.family_structure.question')}
          </div>
          <div className="d-flex gap-4 flex-wrap">
            <label className="d-flex align-items-center gap-2 mb-0" style={{ cursor: 'pointer' }}>
              <input
                type="radio"
                name="familia_monoparental"
                data-testid="monoparental-si"
                className={'form-check-input mt-0' + (invalidFields['familia_monoparental'] ? ' is-invalid' : '')}
                aria-invalid={invalidFields['familia_monoparental'] ? 'true' : undefined}
                checked={familiaMonoparental === true}
                onChange={contestarMonoparentalSi}
              />
              {t('step2.family_structure.yes')}
            </label>
            <label className="d-flex align-items-center gap-2 mb-0" style={{ cursor: 'pointer' }}>
              <input
                type="radio"
                name="familia_monoparental"
                data-testid="monoparental-no"
                className={'form-check-input mt-0' + (invalidFields['familia_monoparental'] ? ' is-invalid' : '')}
                aria-invalid={invalidFields['familia_monoparental'] ? 'true' : undefined}
                checked={familiaMonoparental === false}
                onChange={() => { setFamiliaMonoparental(false); clearInvalidField('familia_monoparental'); }}
              />
              {t('step2.family_structure.no')}
            </label>
          </div>
        </div>

        {/* CLI 8 (DL-E39 ENMIENDA 3 punto 4): atestación de tutor único. Aparece solo
            cuando la familia CONTESTÓ SÍ a la pregunta de arriba; sin marcarla no se
            avanza. El acto (attestant + timestamp + versión) se registra en el save. */}
        {familiaMonoparental === true && (
          <div className="alert alert-warning mt-2 mb-1 py-2 px-3" style={{ fontSize: '0.86rem', borderLeft: '4px solid var(--amber, #f0a500)' }}>
            <label className="d-flex align-items-start gap-2 mb-0" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                className={'form-check-input mt-1' + (invalidFields['attestation'] ? ' is-invalid' : '')}
                aria-invalid={invalidFields['attestation'] ? 'true' : undefined}
                checked={soleGuardianAttested}
                onChange={e => { setSoleGuardianAttested(e.target.checked); clearInvalidField('attestation'); }}
              />
              <span>{t('step2.sole_guardian.attestation_label')}</span>
            </label>
            {/* DL-E49 §3: la patria potestad se declara APARTE. Dos casillas, dos registros
                en el libro de consentimientos: así consta cuál de las dos aceptó la familia. */}
            <label className="d-flex align-items-start gap-2 mb-0 mt-2" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                className={'form-check-input mt-1' + (invalidFields['parental_authority'] ? ' is-invalid' : '')}
                aria-invalid={invalidFields['parental_authority'] ? 'true' : undefined}
                checked={parentalAuthorityAttested}
                onChange={e => { setParentalAuthorityAttested(e.target.checked); clearInvalidField('parental_authority'); }}
              />
              <span>{t('step2.parental_authority.attestation_label')}</span>
            </label>
          </div>
        )}

        {/* DL-E49 §3 punto 2 — contestó NO: se ofrece declarar a los demás tutores de
            forma VOLUNTARIA y ABREVIADA (solo correo y, si acaso, nombre). No declarar a
            nadie NO bloquea el avance — se avisa que deben contactar con la escuela (§4,
            ya construido: `enr.addGuardianToApplication`, botón «Añadir tutor y
            avisarle» en la ficha del KMS). */}
        {familiaMonoparental === false && (
          <div className="mt-2 mb-1">
            <p className="form-text mb-2">{t('step2.other_guardians.intro')}</p>
            {persons.map((p, i) => {
              if (p.person_type_id !== 'guardian') return null;
              if (guardians.indexOf(p) === 0) return null;
              return (
                <AbbreviatedGuardianRow
                  key={p.person_id || p._uid || i}
                  person={p}
                  onChange={val => updatePerson(i, val)}
                  onRemove={() => removePerson(i)}
                  avisar={avisarATutorDeclarado}
                  invalid={!!invalidFields[`${pkey(p)}:email`]}
                />
              );
            })}
            <button className="add-btn" data-testid="anadir-tutor-abreviado" onClick={addAbbreviatedGuardian}>
              <i className="bi bi-plus-lg" /> {t('step2.other_guardians.add_button')}
            </button>
            {Math.max(totalGuardians, guardians.length) <= 1 && (
              <div className="form-text mt-2" data-testid="aviso-contactar-escuela">
                {t('step2.other_guardians.contact_school_warning')}
              </div>
            )}
          </div>
        )}

        {/* Applicants */}
        <h5 style={{ color: 'var(--teal-dk)', marginTop: 28, marginBottom: 8 }}>
          {t('person.applicants_section')}
        </h5>
        {persons.map((p, i) => {
          if (p.person_type_id !== 'applicant') return null;
          const applicantIdx = applicants.indexOf(p);
          return (
            <PersonSection
              key={p.person_id || p._uid || i}
              person={p}
              idx={applicantIdx}
              isFirst={applicantIdx === 0}
              onChange={val => updatePerson(i, val)}
              onRemove={() => removePerson(i)}
              pedirQuitar={pedirQuitar}
              firstPersonId={firstPersonId}
              primaryEmail={primaryEmail}
              invalidFields={invalidFields}
              onFieldEdit={clearInvalidField}
              valoresDeSexo={valoresDeSexo}
              sexoNoDisponible={sexoNoDisponible}
              catalogoDeIdiomas={catalogoDeIdiomas}
              idiomasNoDisponible={idiomasNoDisponible}
              catalogoDoc={catalogoDoc}
              catalogoTel={catalogoTel}
              catalogoCorreo={catalogoCorreo}
              catalogoPaises={paisesEfectivos}
            />
          );
        })}
        <button className="add-btn" onClick={() => addPerson('applicant')}>
          <i className="bi bi-plus-lg" /> {t('person.add_applicant')}
        </button>

        {/* UX-1: el aviso de validación se muestra ahora en la zona sticky superior
            (WizardPage lo pinta desde validationError); ya no al pie del paso. */}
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
