/**
 * ¿LLEGÓ LA LISTA QUE ESTE PASO NECESITA? — un solo sitio lo decide.
 *
 * Las listas del colegio (parentescos, alergias, tipos de documento…) viajan juntas en una respuesta.
 * Falta una si no viene como lista, o si viene VACÍA: el KMS lee cada tabla por separado y una lectura
 * caída sale como `[]`, igual que una tabla sin filas. De este lado no se distinguen, y para quien rellena
 * son lo mismo: no hay nada que elegir. Por eso el aviso dice «no hemos podido cargar», nunca «no hay».
 */
export function faltaAlgunaLista(respuesta, claves) {
  return claves.some((c) => !(respuesta && Array.isArray(respuesta[c]) && respuesta[c].length > 0));
}
