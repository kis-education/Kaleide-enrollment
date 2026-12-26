/**
 * CÓMO SE LEE UNA RESPUESTA DEL CUESTIONARIO QUE VUELVE DE ESTAR GUARDADA.
 *
 * El KMS guarda toda respuesta como TEXTO: un sí/no vuelve como 'true'/'false' y unas casillas como
 * 'a,b'. Leído sin traducir, `!!'false'` pinta un «No» como «Sí», y las casillas salen en blanco (el
 * clic siguiente pisa lo que había). Una respuesta se lee AQUÍ, y en ningún otro sitio.
 */

/** El sí/no de una respuesta: `true`, `false`, o `null` si nadie la ha contestado. */
export function valorDeSiNo(valor) {
  if (typeof valor === 'boolean') return valor;
  const texto = String(valor ?? '').trim().toLowerCase();
  if (!texto) return null;
  return texto === 'true' || texto === '1';
}

/** Las opciones marcadas de unas casillas, vengan de la pantalla (lista) o del servidor (texto). */
export function opcionesMarcadas(valor) {
  if (Array.isArray(valor)) return valor;
  return String(valor ?? '').split(',').map(v => v.trim()).filter(Boolean);
}
