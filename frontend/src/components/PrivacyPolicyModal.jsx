/**
 * La ventana de la política de privacidad. Se cierra con «Cerrar», la ×, `Esc`, pulsando fuera y con el
 * «atrás» del móvil dentro de la solicitud; el foco entra en ella, no se va por detrás y vuelve a donde estaba.
 */
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import PoliticaDePrivacidad from './PoliticaDePrivacidad';

let cerrarLaAbierta = null;
/** Cierra la ventana si está abierta, como `Esc`. `false` si no lo está. */
export function cerrarLaPolitica() {
  if (!cerrarLaAbierta) return false;
  cerrarLaAbierta();
  return true;
}

export default function PrivacyPolicyModal({ show, onClose }) {
  return show ? <Ventana onClose={onClose} /> : null;
}

function Ventana({ onClose }) {
  const { t } = useTranslation();
  const cajaRef = useRef(null);
  const aspaRef = useRef(null);
  const cerrarRef = useRef(onClose);
  cerrarRef.current = onClose;

  useEffect(() => {
    const cerrar = () => cerrarRef.current();
    const previo = document.activeElement;
    const desplazaba = document.body.style.overflow;
    cerrarLaAbierta = cerrar;
    document.body.style.overflow = 'hidden';
    aspaRef.current?.focus();
    // En el documento y no en la caja: pulsar el texto, o un botón que desaparece, deja el foco fuera de ella.
    const alTeclear = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); cerrar(); return; }
      const caja = cajaRef.current;
      if (e.key !== 'Tab' || !caja) return;
      const botones = caja.querySelectorAll('button');
      const primero = botones[0];
      const ultimo = botones[botones.length - 1];
      const en = document.activeElement;
      if (!caja.contains(en) || en === (e.shiftKey ? primero : ultimo)) {
        e.preventDefault();
        (e.shiftKey ? ultimo : primero).focus();
      }
    };
    document.addEventListener('keydown', alTeclear);
    return () => {
      document.removeEventListener('keydown', alTeclear);
      if (cerrarLaAbierta === cerrar) cerrarLaAbierta = null;
      document.body.style.overflow = desplazaba;
      try { previo?.focus?.(); } catch { /* se fue de la pantalla */ }
    };
  }, []);

  return (
    <div
      data-testid="ventana-de-privacidad"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      style={{
        position: 'fixed', inset: 0, zIndex: 1050, background: 'rgba(0,0,0,0.45)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem',
      }}
    >
      <div
        ref={cajaRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="politica-titulo"
        style={{
          background: '#fff', borderRadius: 12, maxWidth: 720, width: '100%',
          maxHeight: '90vh', display: 'flex', flexDirection: 'column', boxShadow: '0 8px 32px rgba(0,0,0,0.18)',
        }}
      >
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '1rem 1.25rem', borderBottom: '1px solid var(--border)',
        }}>
          <h5 id="politica-titulo" style={{ margin: 0, color: 'var(--teal-dk)', fontWeight: 700 }}>
            {t('legal.privacy_title')}
          </h5>
          <button ref={aspaRef} type="button" onClick={onClose} aria-label={t('common.close')} style={{
            background: 'none', border: 'none', fontSize: '1.4rem', cursor: 'pointer', color: 'var(--muted)', lineHeight: 1,
          }}>&times;</button>
        </div>
        <div style={{ padding: '1.25rem', overflowY: 'auto', textAlign: 'left' }}>
          <PoliticaDePrivacidad />
        </div>
        <div style={{ padding: '0 1.25rem 1rem', textAlign: 'right' }}>
          <button type="button" className="btn-secondary-kis" onClick={onClose}>{t('common.close')}</button>
        </div>
      </div>
    </div>
  );
}
