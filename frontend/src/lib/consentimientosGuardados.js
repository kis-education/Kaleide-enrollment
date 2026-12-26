/**
 * LOS CONSENTIMIENTOS QUE EL TUTOR YA CONTESTÓ (paso 9) — qué se sabe de lo guardado y qué se manda.
 *
 * El registro es legal y solo añade: la última respuesta es la que vale, así que mandar un «no» que
 * nadie ha marcado RETIRA un permiso dado. Una casilla de la que consta respuesta y no se conoce no se
 * manda si el tutor no la toca.
 *
 * `form` = `{ gen: {id: bool}, img: {sujeto: {id: bool}}, v, delServidor?, completo?, tocados? }`.
 */

/** La clave de una casilla dentro de `tocados`. Las generales no llevan sujeto. */
export const claveDeCasilla = (id, sujeto) => (sujeto ? sujeto + '|' + id : id);

/** Lo que contestó el servidor, marcado como tal. */
export function delServidor(guardado) {
  return { ...guardado, delServidor: true };
}

/**
 * ¿Hay respuestas anteriores que esta pantalla no conoce? Por separado las generales y las de imagen.
 * Un servidor anterior manda los usos de imagen juntos bajo su tipo: ahí las de imagen no se conocen.
 *
 * @param {{constaRespuesta: boolean, form: ?Object, codigosDeImagen: string[]}} p
 * @returns {{gen: boolean, img: boolean}}
 */
export function sinConocer({ constaRespuesta, form, codigosDeImagen }) {
  if (form && form.completo) return { gen: false, img: false };
  if (form && form.delServidor) {
    const juntos = Object.values(form.img || {}).some(usos => (codigosDeImagen || []).some(c => usos && c in usos));
    return { gen: false, img: juntos };
  }
  return { gen: !!constaRespuesta, img: !!constaRespuesta };
}

/** ¿Se manda esta casilla? Solo se calla la que consta contestada, no se conoce y nadie ha tocado. */
export function seManda({ desconocido, tocados, clave }) {
  return !desconocido || !!(tocados && tocados[clave]);
}
