/**
 * ¿LLEGÓ LA LISTA QUE ESTE PASO NECESITA? — un solo sitio lo decide.
 *
 * Las listas del colegio (parentescos, alergias, tipos de documento…) viajan juntas en una respuesta.
 * Falta una si no viene como lista, o si viene VACÍA: para quien rellena es lo mismo, no hay nada que
 * elegir. Por eso el aviso dice «no hemos podido cargar», nunca «no hay».
 */
export function listasQueFaltan(respuesta, claves) {
  return claves.filter((c) => !(respuesta && Array.isArray(respuesta[c]) && respuesta[c].length > 0));
}

/**
 * ¿El KMS dice que alguna lista NO SE PUDO LEER? Esa respuesta se usa, pero no se guarda: guardada, dejaría
 * toda la visita sin esa lista, y sin guardar el paso siguiente la vuelve a pedir.
 */
export function vinoAMedias(respuesta) {
  return !!(respuesta && Array.isArray(respuesta.listas_no_leidas) && respuesta.listas_no_leidas.length > 0);
}
