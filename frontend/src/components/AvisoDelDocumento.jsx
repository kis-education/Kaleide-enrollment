/**
 * «REVISA EL NÚMERO»: el aviso bajo la casilla de un documento de identidad que parece español y no cuadra
 * con su letra (drenaje `:08` v3146). Avisa y deja seguir. Sale al dejar de escribir, no a media cifra.
 * Red: `scripts/servidor/un-dni-que-no-cuadra-se-dice-al-escribirlo.mjs`.
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { documentoQueNoCuadra } from '../lib/documentoQueNoCuadra'
const ESPERA_MS = 700

export default function AvisoDelDocumento({ numero }) {
  const { t } = useTranslation()
  const [quieto, setQuieto] = useState(numero)
  useEffect(() => {
    const reloj = setTimeout(() => setQuieto(numero), ESPERA_MS)
    return () => clearTimeout(reloj)
  }, [numero])
  if (quieto !== numero || !documentoQueNoCuadra(numero)) return null
  return <div className="form-text text-danger" role="status" data-testid="documento-no-cuadra">{t('field.id_number_check')}</div>
}
