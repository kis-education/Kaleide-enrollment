// «ESTO PARECE UN DNI, PERO NO CUADRA» (drenaje `:08` v3146): le falta o le sobra una cifra, no lleva su letra
// o lleva otra. Sin esto nadie lo decía hasta que Hacienda rechazaba la factura de esa persona, meses después.
// ⛔ ES UN AVISO, NUNCA UNA PUERTA: un documento de otro país puede tener la misma forma, y nadie se queda sin
// poder seguir. Lo que no se parece a uno español (casi todo pasaporte) no avisa.
// ⛔ Y no se propone la letra «buena»: con una cifra mal escrita sería la letra de otra persona.
// Es la cuenta del KMS (`kis-app kms-server/_shared/criterios.gs`, `sys_documentoQueNoCuadra_`), sin empresas.
// Red: `scripts/servidor/un-dni-que-no-cuadra-se-dice-al-escribirlo.mjs`.
const LETRAS = 'TRWAGMYFPDXBNJZSQVHLCKE'
// La inicial de un NIE cuenta como 0, 1 o 2; la de un NIF especial (K, L, M) no cuenta.
const INICIAL = { X: '0', Y: '1', Z: '2' }

export function documentoQueNoCuadra(valor) {
  const v = String(valor ?? '').toUpperCase().replace(/[\s.-]/g, '')
  if (!/^(\d{8}|\d{7,9}[A-Z]|[XYZKLM]\d{6,8}[A-Z]?)$/.test(v)) return false
  if (!/^(\d|[XYZKLM])\d{7}[A-Z]$/.test(v)) return true
  const cifras = (/^\d/.test(v) ? v[0] : INICIAL[v[0]] || '') + v.slice(1, 8)
  return v[8] !== LETRAS[Number(cifras) % 23]
}
