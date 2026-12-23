// ¿ESTA FECHA DE NACIMIENTO ES IMPOSIBLE? — lo pregunta el paso 2 antes de dejar avanzar.
//
// ⛔ Es el MISMO criterio que `sys_fechaDeNacimientoImposible_` del KMS (`kms-server/_shared/criterios.gs`),
// con el que se niegan a guardarla sus pantallas. El guardado del asistente llega allí por una COLA, y
// negarse en ella tiraría el paso entero de las personas sin que el tutor lo viera: por eso se para aquí.
//
// Red: `scripts/servidor/una-fecha-de-nacimiento-imposible-no-avanza.mjs`.

/**
 * @param {string} valor   `AAAA-MM-DD`, lo que entrega un `<input type="date">`
 * @param {Date} ahora
 * @param {boolean} [antesDeNacer]  a un alumno se le puede apuntar antes de nacer (hasta diez meses)
 * @returns {''|'FUTURA'|'IMPOSIBLE'}  `''` también si está vacía o no se puede leer
 */
export function fechaDeNacimientoImposible(valor, ahora, antesDeNacer = false) {
  const dia = String(valor || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return '';
  const a = ahora.getFullYear(), m = ahora.getMonth(), d = ahora.getDate();
  const iso = (f) => `${String(f.getFullYear()).padStart(4, '0')}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
  if (dia > iso(antesDeNacer ? new Date(a, m + 10, d) : ahora)) return 'FUTURA';
  return dia < iso(new Date(a - 120, m, d)) ? 'IMPOSIBLE' : '';
}
