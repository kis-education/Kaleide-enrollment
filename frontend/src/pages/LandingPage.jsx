import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { gasCall } from '../api';
import * as log from '../logger';
import { cargarRecaptcha, tokenDeRecaptcha } from '../lib/recaptcha';
import { useWizard } from '../context/WizardContext';
import AvisoDelCorreo from '../components/AvisoDelCorreo';
import LangToggle from '../components/LangToggle';
import HoneypotField from '../components/HoneypotField';
import LegalFooter from '../components/LegalFooter';
import PrivacyPolicyModal from '../components/PrivacyPolicyModal';
import { useSearchParams } from 'react-router-dom';
import { CONSENT_TEXTS } from '../consentTexts';
import { claveDelCartelDelEnlace } from '../lib/cartelDelEnlace';
import { sinConexion } from '../lib/sinConexion';

const LOGO = 'https://raw.githubusercontent.com/kaleideschool/public/main/favicon.png';
const RECAPTCHA_SITE_KEY = import.meta.env.VITE_RECAPTCHA_SITE_KEY;

export default function LandingPage() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  // WIZ-ENUM: la landing ya no siembra estado del wizard desde la respuesta (el ack
  // es constante por diseño anti-enumeración) — la sesión se entra SIEMPRE por el
  // enlace del email (modelo canónico DL-E38: entrada única por magic-link).
  const { setRecoveredEmail } = useWizard();

  useEffect(() => {
    if (RECAPTCHA_SITE_KEY) cargarRecaptcha(RECAPTCHA_SITE_KEY).catch(() => {});   // el fallo se dice al enviar
  }, []);

  const resumeError = searchParams.get('resume_error') === '1';
  // ★ `2026-09-23-un-solo-cartel-para-cuatro-causas` — CUÁL de las causas, no «alguna».
  // `ResumePage` manda el CÓDIGO de máquina con el que el servidor rechazó el enlace; el
  // mapa (`lib/cartelDelEnlace.js`, UN SOLO SITIO) lo traduce a su texto.
  // ⛔ Nunca se pinta lo que venga en la dirección: es una lista blanca, y lo que no esté
  // en ella —o no venga nada— cae al texto de hoy, byte a byte.
  const claveDelCartel = claveDelCartelDelEnlace(searchParams.get('resume_code'));

  const [email,       setEmail]       = useState(searchParams.get('email') || '');
  const [emailErr,    setEmailErr]    = useState('');
  const [consent,     setConsent]     = useState(false);
  const [submitting,  setSubmitting]  = useState(false);
  const [err,         setErr]         = useState('');
  const [sent,           setSent]           = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);

  const validateEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

  // WIZARD-UX (Diego 2026-06-13) — ENVÍO OPTIMISTA + MENSAJE GENÉRICO (privacidad /
  // anti-enumeración, alineado con KAL-10 silent-ack). Antes la landing ramificaba el
  // UI en 3 pantallas distintas (already_submitted / resumed / sent) según existiera o
  // no una solicitud previa para el email → un atacante que conociera un email podía
  // inferir, por el mensaje que recibía, si esa familia está matriculando. Ahora:
  //   1. Validamos en local (formato de email + consentimiento) — única condición que
  //      bloquea el avance, no revela nada del servidor.
  //   2. Pintamos INMEDIATAMENTE la pantalla genérica "te hemos enviado un enlace" (UN
  //      solo mensaje, idéntico para TODOS los casos: nueva, en curso, ya enviada, o
  //      email inexistente).
  //   3. Disparamos la petición real (UNA sola llamada a sendMagicLink; el SERVIDOR
  //      decide recuperar-vs-crear — WIZ-ENUM, ya no hay señal que ramificar) en
  //      SEGUNDO PLANO (fire-and-forget) — su resultado NUNCA se refleja en el UI, así
  //      que ni el mensaje ni el timing distinguen "existe" de "no existe".
  // El warm best-effort + el seed de estado del wizard se conservan dentro del kick de
  // fondo. KAL-7: el resume_token nuevo nunca llega al cliente aquí — viaja por email.
  const sendAccessLink = async () => {
    // DL-E38 a1: remember the email the family typed as the per-guardian
    // discriminator. Persisted in sessionStorage so the magic-link resume
    // (ResumePage) can re-send it → backend re-resolves the guardian server-side.
    setRecoveredEmail(email);

    try {
      // WIZ-ENUM (audit 2026-07-27) — UNA SOLA llamada. `sendMagicLink` ya NO
      // distingue "existe / no existe" (ack constante `{sent:true, warm_ticket}`,
      // KAL-10): antes lanzaba "Enrollment group not found" y ESTE cliente
      // ramificaba sobre ese error para llamar al alta — es decir,
      // la decisión recuperar-vs-crear se tomaba leyendo el propio oráculo. Ahora la
      // decisión vive SERVER-SIDE: el backend recupera si hay grupo (contra
      // `primary_email` Y contra los emails de guardian → findOpenGroupsByGuardianEmail_)
      // y, si no lo hay, crea la solicitud nueva con `initEnrollmentSession_` (verja
      // reCAPTCHA fail-closed) — por eso el token reCAPTCHA se calcula ANTES y viaja
      // en esta llamada. El cliente ya no ve, ni necesita, ninguna señal de existencia.
      let recaptcha_token = null;
      if (RECAPTCHA_SITE_KEY) recaptcha_token = await tokenDeRecaptcha(RECAPTCHA_SITE_KEY, 'init_application');

      const sentRes = await gasCall('sendMagicLink', {
        primary_email:      email,
        preferred_language: navigator.language?.startsWith('en') ? 'en' : 'es',
        recaptcha_token,
      });
      // SPEC-WIZ-WARMUP-V2 — kick fire-and-forget del precalentado del bundle de
      // entrada (el resume_token nunca llega al cliente: viaja solo por email).
      // Best-effort; el ticket es opaco (y constante por diseño anti-enumeración).
      if (sentRes && sentRes.warm_ticket) gasCall('warmBundle', { ticket: sentRes.warm_ticket }).catch(() => {});
    } catch (e) {
      // Sin la comprobación de Google el servidor rechaza la petición y el correo no sale nunca. Eso se
      // sabe en este navegador, antes de preguntar nada y sea cual sea el correo: decirlo no delata a nadie.
      if (e && e.code === 'RECAPTCHA_NO_DISPONIBLE') {
        log.warn('LandingPage: reCAPTCHA no disponible, no se pidió el enlace', { message: e.message });
        setSent(false);
        setSubmitting(false);
        setErr(t('error.recaptcha_no_disponible'));
        return;
      }
      // Cualquier otro fallo del kick de fondo se traga: el usuario ya vio el mensaje
      // genérico. Loguear (redactado) para diagnóstico, NUNCA mostrar al usuario.
      log.warn('LandingPage: kick de envío falló (silenciado, anti-enum)', { message: e && e.message });
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!validateEmail(email)) { setEmailErr(t('error.invalid_email')); return; }
    if (!consent) { setErr(t('error.consent_required')); return; }
    // Sin red la petición no sale de este aparato, sea cual sea el correo: decirlo no delata a nadie, y
    // «te hemos enviado un enlace» dejaría al tutor esperando un correo que no existe.
    if (sinConexion()) { setErr(t('error.sin_conexion')); return; }

    setEmailErr('');
    setErr('');
    setSubmitting(true);
    // OPTIMISTA: pinta la pantalla genérica YA. El envío real corre en background.
    setSent(true);
    sendAccessLink();
  };

  const header = (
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
  );

  if (sent) {
    // WIZARD-UX (Diego 2026-06-13): UN SOLO mensaje genérico para CUALQUIER supuesto
    // (nueva, en curso, ya enviada, o email inexistente) — anti-enumeración (KAL-10).
    // El UI NO valida ni revela frente al usuario si existe o no una solicitud previa:
    // "si alguien conoce mi email y entra ahí, podría saber si estoy matriculando".
    return (
      <div className="wizard-layout">
        {header}
        <div className="landing-hero">
          <img src={LOGO} alt="KIS" className="landing-logo" />
          <h1 className="landing-title">{t('consent.sent_title')}</h1>
          <p className="landing-subtitle">{t('consent.sent_subtitle', { email })}</p>
          <div className="kis-card" style={{ maxWidth: 480, margin: '0 auto', textAlign: 'center' }}>
            <i className="bi bi-envelope-check" style={{ fontSize: '2.5rem', color: 'var(--teal-dk)' }} />
            <p className="mt-3" style={{ color: 'var(--muted)' }}>{t('consent.sent_note')}</p>
            {/* Quien pulsa deprisa no llega a ver la pregunta bajo la casilla: aquí vuelve con el correo puesto.
                Sale de lo tecleado y de nada más, así que no dice si ese correo tiene solicitud (KAL-10). */}
            <AvisoDelCorreo correo={email} onCorregir={v => { setEmail(v); setSubmitting(false); setSent(false); }} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="wizard-layout">
      {header}

      {resumeError && (
        <div style={{ background: '#fff3ec', borderBottom: '2px solid #f37021', padding: '14px 24px', display: 'flex', alignItems: 'center', gap: 10, color: '#18222e' }}>
          <i className="bi bi-exclamation-triangle-fill" style={{ color: '#f37021', fontSize: '1.1em' }} />
          <span data-testid="landing-resume-error">{t(claveDelCartel)}</span>
        </div>
      )}

      <div className="landing-hero">
        <img src={LOGO} alt="KIS" className="landing-logo" />
        <h1 className="landing-title">{t('landing.title')}</h1>
        <p className="landing-subtitle">{t('landing.subtitle')}</p>

        <div className="kis-card" style={{ maxWidth: 560, margin: '0 auto', textAlign: 'left' }}>
          <form onSubmit={handleSubmit} noValidate>
            <HoneypotField />

            {/* GDPR consent block */}
            <div className="consent-block mb-4">
              <p className="consent-text"><strong>EN:</strong> {CONSENT_TEXTS.gdpr.en}</p>
              <p className="consent-text"><strong>ES:</strong> {CONSENT_TEXTS.gdpr.es}</p>
              <p className="consent-text" style={{ fontSize: '0.82rem' }}>
                <a href="https://kaleide.org/es/legal-es/" target="_blank" rel="noopener noreferrer">{t('legal.notice_link')}</a>
                {' · '}
                <button onClick={() => setShowPrivacy(true)} style={{
                  background: 'none', border: 'none', padding: 0,
                  color: 'var(--teal-dk)', cursor: 'pointer', fontSize: 'inherit',
                  textDecoration: 'underline',
                }}>{t('legal.privacy_link')}</button>
              </p>
              <div className="form-check mt-3">
                <input
                  type="checkbox"
                  className="form-check-input"
                  id="consent_gdpr"
                  checked={consent}
                  onChange={e => { setConsent(e.target.checked); setErr(''); }}
                />
                <label className="form-check-label fw-semibold" htmlFor="consent_gdpr">
                  {t('consent.gdpr_accept')}
                </label>
              </div>
            </div>

            {/* Email */}
            <div className="mb-3">
              <label className="form-label fw-semibold">{t('field.primary_email')}</label>
              <input
                type="email"
                className={`form-control ${emailErr ? 'is-invalid' : ''}`}
                value={email}
                onChange={e => { setEmail(e.target.value); setEmailErr(''); }}
                placeholder="your@email.com"
                required
              />
              {emailErr && <div className="field-error">{emailErr}</div>}
              <AvisoDelCorreo correo={email} onCorregir={v => { setEmail(v); setEmailErr(''); }} />
            </div>

            {err && <div className="field-error mb-3">{err}</div>}

            <button type="submit" className="btn-primary-kis w-100" disabled={submitting}>
              {submitting
                ? <><span className="spinner-border spinner-border-sm me-2" />{t('landing.starting')}</>
                : <>{t('landing.access_btn')} <i className="bi bi-arrow-right ms-1" /></>
              }
            </button>
          </form>
        </div>
      </div>
      <LegalFooter />
      <PrivacyPolicyModal show={showPrivacy} onClose={() => setShowPrivacy(false)} />
    </div>
  );
}
