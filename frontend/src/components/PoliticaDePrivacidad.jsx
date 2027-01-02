/**
 * LA POLÍTICA DE PRIVACIDAD DEL COLEGIO, la que tiene en vigor en su gestor de documentos. La pintan la
 * ventana (pie y portada) y `/privacy`. Son CUATRO situaciones: cargando · el texto · el colegio aún no la ha
 * publicado aquí · no se pudo cargar, que se puede volver a pedir. ⛔ Nunca un texto escrito por nosotros.
 *
 * El documento llega ya saneado por el KMS y se pinta aislado: un marco sin scripts ni acceso a esta página.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { pedirLaPoliticaDePrivacidad } from '../api';
import { paginaDeLectura } from '../lib/paginaDeLectura';

export default function PoliticaDePrivacidad({ alto = '60vh' }) {
  const { t, i18n } = useTranslation();
  const idioma = i18n.language;
  const [estado, setEstado] = useState({ que: 'cargando' });
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    let vivo = true;
    setEstado({ que: 'cargando' });
    pedirLaPoliticaDePrivacidad(idioma).then(
      (r) => { if (vivo) setEstado(r.publicada ? { que: 'texto', html: r.html } : { que: 'sin_publicar' }); },
      () => { if (vivo) setEstado({ que: 'fallo' }); },
    );
    return () => { vivo = false; };
  }, [idioma, intento]);
  const otraVez = useCallback(() => setIntento((n) => n + 1), []);

  if (estado.que === 'texto') {
    return (
      <iframe
        data-testid="politica-texto"
        title={t('legal.privacy_title')}
        srcDoc={paginaDeLectura(estado.html)}
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        style={{ width: '100%', height: alto, border: '1px solid var(--border)', borderRadius: 6, display: 'block', background: '#fff' }}
      />
    );
  }
  return (
    <div data-testid={`politica-${estado.que}`} role="status">
      <p className="mb-2">{t(`legal.privacy_${estado.que}`)}</p>
      {estado.que === 'fallo' && (
        <button type="button" className="btn-secondary-kis" onClick={otraVez}>{t('listas.reintentar')}</button>
      )}
    </div>
  );
}
