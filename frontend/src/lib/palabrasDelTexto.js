/**
 * CUÁNTAS PALABRAS TIENE UNA RESPUESTA, para el tope que declara el colegio en una pregunta.
 *
 * Es la misma cuenta que hace el KMS (`qb_palabrasDelTexto_`, `kms-server/_shared/criterios.gs`): un
 * enlace cuenta por su texto, y los signos sueltos no son palabras. La compara caso a caso
 * `scripts/servidor/el-tope-de-palabras-se-respeta.mjs`.
 */
export function palabrasDelTexto(texto) {
  let s = String(texto == null ? '' : texto);
  if (!s) return 0;
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1');
  s = s.replace(/^[ \t]*(#{1,6}|-|\d+\.)[ \t]+/gm, '');
  s = s.replace(/[*`]/g, ' ');
  return s.split(/\s+/).filter(t => t && /[0-9A-Za-zªµºÀ-ɏͰ-ϿЀ-ӿ]/.test(t)).length;
}

/** El tope declarado, o `null`: vacío, cero o algo que no es un entero no son un tope. */
export function topeDePalabras(question) {
  const n = Number(question && question.max_words);
  return Number.isInteger(n) && n > 0 ? n : null;
}
