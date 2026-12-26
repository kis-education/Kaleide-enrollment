import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchDocumentObjectUrl, abrirEnPestana } from '../utils/documentProxy';
import { identidadDelEnlace } from '../api';
import StepUpReverify from './StepUpReverify';
import * as log from '../logger';

/**
 * «Ver archivo» — la ÚNICA pieza con la que una familia abre un archivo suyo (pasos 6 y 7).
 *
 * ⛔ El archivo llega del colegio y tarda más de lo que un navegador deja pasar entre la pulsación y la
 * pestaña nueva (~5 s en Chrome, menos en un iPhone): pasado eso la BLOQUEA sin error ninguno. Entonces
 * el archivo ya está aquí, así que se ofrece un enlace: pulsarlo es una pulsación nueva y sí abre.
 */
export default function VerArchivo({ fileId, resumeToken, identidad, onStepUpVerified }) {
  const { t } = useTranslation();
  const [estado, setEstado] = useState('');   // '' · abriendo · listo · fallo · codigo
  const [url, setUrl] = useState('');
  const urlRef = useRef('');
  const vivo = useRef(true);
  const token = { resume_token: resumeToken, ...identidadDelEnlace(identidad) }; // ②24

  // Con margen: la pestaña recién abierta puede estar todavía leyendo el archivo.
  const soltar = (u) => { if (u) setTimeout(() => URL.revokeObjectURL(u), 60000); };
  useEffect(() => {
    vivo.current = true;
    return () => { vivo.current = false; soltar(urlRef.current); urlRef.current = ''; };
  }, []);

  const ver = async () => {
    if (estado === 'abriendo') return;
    soltar(urlRef.current);
    urlRef.current = '';
    setUrl('');
    setEstado('abriendo');
    try {
      const doc = await fetchDocumentObjectUrl({ file_id: fileId, ...token });
      // La familia ya está en otra pantalla: no se le abre una pestaña que no espera.
      if (!vivo.current) { URL.revokeObjectURL(doc.url); return; }
      if (abrirEnPestana(doc.url)) { soltar(doc.url); setEstado(''); return; }
      urlRef.current = doc.url;
      setUrl(doc.url);
      setEstado('listo');
    } catch (e) {
      const pideCodigo = e?.code === 'STEPUP_REQUIRED' || /STEPUP_REQUIRED/.test(e?.message || '');
      if (pideCodigo) log.warn('VerArchivo: getDocument requires step-up');
      else log.error('VerArchivo: getDocument failed', { message: e.message });
      setEstado(pideCodigo ? 'codigo' : 'fallo');
    }
  };

  const enLinea = { fontSize: 'inherit', verticalAlign: 'baseline' };
  return (
    <>
      <button type="button" className="btn btn-link p-0" style={enLinea} onClick={ver} disabled={estado === 'abriendo'}>
        {estado === 'abriendo' && <span className="spinner-border spinner-border-sm me-1" style={{ width: '0.8em', height: '0.8em' }} />}
        {t(estado === 'abriendo' ? 'doc.view_opening' : 'doc.view')}
      </button>
      {estado === 'listo' && (
        <div role="status" data-e2e="archivo-listo">
          {t('doc.view_ready')}{' '}
          <a href={url} target="_blank" rel="noopener noreferrer">{t('doc.view_open')}</a>
        </div>
      )}
      {estado === 'fallo' && (
        <div className="upload-status error" role="alert">
          <i className="bi bi-exclamation-circle me-1" />{t('doc.view_failed')}
        </div>
      )}
      {/* DL-E39 — el servidor pide el código: se teclea aquí y se vuelve a pedir el archivo. */}
      {estado === 'codigo' && (
        <StepUpReverify
          tokenPayload={token}
          prompt={t('stepup.doc_reveal_prompt')}
          onVerified={() => { onStepUpVerified && onStepUpVerified(); ver(); }}
        />
      )}
    </>
  );
}
