/**
 * «REVISA EL CÓDIGO POSTAL»: el aviso bajo la casilla de uno que no puede ser de España (drenaje `:08` v3150).
 * Avisa y deja seguir. Qué no cuadra lo dice `codigoPostalQueNoCuadra`.
 * Red: `scripts/servidor/un-codigo-postal-que-no-cuadra-se-dice.mjs`.
 */
import { useTranslation } from 'react-i18next'
import { codigoPostalQueNoCuadra } from '../lib/codigoPostalQueNoCuadra'
import { useYaQuieto } from '../lib/useYaQuieto'

export default function AvisoDelCodigoPostal({ codigo, pais }) {
  const { t } = useTranslation()
  if (!useYaQuieto(codigo) || !codigoPostalQueNoCuadra(codigo, pais)) return null
  return <div className="form-text text-danger" role="status" data-testid="codigo-postal-no-cuadra">{t('field.zip_check')}</div>
}
