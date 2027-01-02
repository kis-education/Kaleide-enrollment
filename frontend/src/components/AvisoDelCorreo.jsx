/**
 * «¿QUERÍAS DECIR…?»: bajo la casilla de un correo cuyo dominio parece mal escrito (drenaje `:08` v3148), con la
 * propuesta en un botón que la pone. Pregunta y deja seguir. Sale al dejar de escribir, no a media palabra.
 * Qué se propone lo dice `correoMalEscrito`, en el propio navegador.
 * Red: `scripts/servidor/un-correo-mal-escrito-se-dice.mjs`.
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { correoMalEscrito } from '../lib/correoMalEscrito'
const ESPERA_MS = 700

export default function AvisoDelCorreo({ correo, onCorregir }) {
  const { t } = useTranslation()
  const [quieto, setQuieto] = useState(correo)
  useEffect(() => {
    const reloj = setTimeout(() => setQuieto(correo), ESPERA_MS)
    return () => clearTimeout(reloj)
  }, [correo])
  const propuesto = quieto === correo ? correoMalEscrito(correo) : ''
  if (!propuesto) return null
  return (
    <div className="form-text text-danger" role="status" data-testid="correo-mal-escrito">
      {t('field.email_did_you_mean')}{' '}
      <button type="button" className="btn btn-link btn-sm p-0 align-baseline" style={{ wordBreak: 'break-all' }}
        onClick={() => onCorregir(propuesto)}>{propuesto}</button>
    </div>
  )
}
