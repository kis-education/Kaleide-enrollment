// «ESE CÓDIGO POSTAL NO PUEDE SER DE ESPAÑA» (drenaje `:08` v3150): son cinco cifras y las dos primeras dicen la
// provincia, del 01 al 52. «8001» (le falta el cero) o «3500» se guardaban sin una palabra y salían así en las facturas.
// ⛔ ES UN AVISO, NUNCA UNA PUERTA, y solo con España elegida: cada país tiene los suyos.
// Es la cuenta del KMS, con el mismo cuerpo (`kis-app kms-server/_shared/criterios.gs`, `sys_codigoPostalQueNoCuadra_`).
// Red: `scripts/servidor/un-codigo-postal-que-no-cuadra-se-dice.mjs`.
export function codigoPostalQueNoCuadra(codigo, pais) {
  var v = (codigo === null || codigo === undefined ? '' : String(codigo)).replace(/\s/g, '');
  return pais === 'ES' && v !== '' && !/^(0[1-9]|[1-4][0-9]|5[0-2])[0-9]{3}$/.test(v);
}
