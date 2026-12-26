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

/**
 * Las opciones marcadas de unas casillas, vengan de la pantalla (lista) o del servidor (texto).
 *
 * El valor de una opción puede llevar una coma («Lunes, miércoles»), así que se casa contra las que
 * declara la pregunta, la más larga primero; lo que no case (una opción retirada) sale igual.
 * ⛔ Es la MISMA cuenta que `qb_opcionesMarcadas_` del KMS (`kms-server/_shared/criterios.gs`).
 */
export function opcionesMarcadas(valor, opciones) {
  if (Array.isArray(valor)) return valor;
  const norma = v => String(v).trim().toLowerCase();
  const declarado = new Map();
  (opciones || []).forEach(({ option_value: v } = {}) => {
    if (v !== undefined && v !== null && norma(v)) declarado.set(norma(v), v);
  });
  const trozos = String(valor ?? '').split(',');
  const marcadas = [];
  for (let i = 0; i < trozos.length; i++) {
    let fin = trozos.length;
    while (fin > i && !declarado.has(norma(trozos.slice(i, fin).join(',')))) fin--;
    if (fin > i) {
      marcadas.push(declarado.get(norma(trozos.slice(i, fin).join(','))));
      i = fin - 1;
    } else if (trozos[i].trim()) marcadas.push(trozos[i].trim());
  }
  return marcadas;
}
