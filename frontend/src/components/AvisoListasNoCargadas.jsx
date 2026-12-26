import { useTranslation } from 'react-i18next';

/**
 * Dice que una lista del colegio no llegó y deja volver a pedirla. Va FUERA del `<fieldset>` del paso,
 * para que el botón siga vivo. No se cierra solo: mientras falte la lista, es la verdad.
 */
export default function AvisoListasNoCargadas({ listas, texto }) {
  const { t } = useTranslation();
  if (!listas.faltan) return null;
  return (
    <div className="alert alert-warning mb-3" role="alert" data-e2e="listas-no-cargadas">
      <p className="mb-2">{texto}</p>
      <button type="button" className="btn btn-sm btn-outline-secondary" data-e2e="listas-reintentar"
        disabled={listas.pidiendo} onClick={listas.reintentar}>
        {listas.pidiendo ? t('listas.cargando') : t('listas.reintentar')}
      </button>
    </div>
  );
}
