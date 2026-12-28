/**
 * LA LECTURA QUE EL TUTOR CONFIRMA EN EL PASO 10 — qué consta y qué solo se ha intentado.
 *
 * Al confirmar se cierran los pasos 8-10 al instante, pero eso es una promesa hasta que el servidor la
 * acepta: si no llega, la marca se retira y se dice. Solo lo que consta sobrevive a recargar.
 *
 * `marcas` = `{ [enrollment_id | '*']: true | 'enviando' | 'fallida' }`. `'*'` es la marca de la solicitud
 * entera (un solo hijo admitido, o sesiones de firma antiguas).
 */
export const MARCA_DE_GRUPO = '*';
export const REGISTRADA = true;
export const ENVIANDO = 'enviando';
export const FALLIDA = 'fallida';

export const claveDeLectura = (enrollmentId) => (enrollmentId ? String(enrollmentId) : MARCA_DE_GRUPO);

/** Las marcas con una cambiada; la MISMA referencia si no cambia nada. */
export function ponerMarca(marcas, clave, estado) {
  if (marcas && marcas[clave] === estado) return marcas;
  return { ...(marcas || {}), [clave]: estado };
}

/** Lo que se guarda en la pestaña: solo lo que consta. */
export function paraGuardar(marcas) {
  return Object.fromEntries(Object.entries(marcas || {}).filter(([, e]) => e === REGISTRADA));
}

/** ¿Hay alguna lectura confirmada, conste ya o esté de camino? */
export const hayConfirmada = (marcas) => Object.values(marcas || {}).some(e => e === REGISTRADA || e === ENVIANDO);

/** ¿Alguna está todavía de camino? */
export const hayEnviando = (marcas) => Object.values(marcas || {}).includes(ENVIANDO);

/** Las claves cuya confirmación NO llegó. */
export const lecturasFallidas = (marcas) => Object.keys(marcas || {}).filter(k => marcas[k] === FALLIDA);

/**
 * El servidor dice que una lectura se perdió después de aceptarla (el aviso del pulso, que no dice de
 * qué hijo): se retiran las que aquí constaban, salvo las que él mismo da por hechas. Sin esto, tras
 * recargar, el paso 10 seguía cerrado y no había forma de repetirla. Confirmar dos veces no cambia nada.
 */
export function retirarLasQueSePerdieron(marcas, porAlumno) {
  const conPasos = (porAlumno || []).filter(a => a && a.pasos);
  const hechas = conPasos.filter(a => a.pasos.review_completed === true).map(a => claveDeLectura(a.enrollment_id));
  // La marca de la solicitud entera solo está hecha si lo están todos.
  if (conPasos.length && hechas.length === conPasos.length) hechas.push(MARCA_DE_GRUPO);
  return Object.keys(marcas || {}).filter(k => marcas[k] === REGISTRADA && !hechas.includes(k))
    .reduce((m, k) => ponerMarca(m, k, FALLIDA), marcas);
}

/**
 * El guardado de una lectura, llevando su marca. Vale para la cola de guardado y para sus reintentos;
 * `alFallar` es para cuando el servidor la aceptó y después no pudo escribirla.
 *
 * Una confirmación más nueva del mismo hijo manda: lo que le pase a la anterior ya no toca la marca.
 *
 * @param {{clave: string, enviar: () => Promise, poner: (clave, estado) => void, intentos: Object}} p
 */
export function guardadoDeLectura({ clave, enviar, poner, intentos }) {
  const mio = (intentos[clave] || 0) + 1;
  intentos[clave] = mio;
  const marcar = (estado) => { if (intentos[clave] === mio) poner(clave, estado); };
  marcar(ENVIANDO);
  const guardar = () => {
    marcar(ENVIANDO);
    return enviar().then(
      (res) => { marcar(REGISTRADA); return res; },
      (e) => { marcar(FALLIDA); throw e; }
    );
  };
  guardar.alFallar = () => marcar(FALLIDA);
  return guardar;
}

/**
 * Lo resuelto en esta sesión sin las lecturas que no llegaron: un hijo cuya confirmación falló vuelve
 * a estar pendiente en el paso 10, y deja de estarlo si el reintento entra.
 */
export function sinLecturasFallidas(resueltosLocales, marcas) {
  const deLaRevision = resueltosLocales && resueltosLocales.s_review;
  const fallidas = lecturasFallidas(marcas).filter(k => deLaRevision && deLaRevision[k]);
  if (!fallidas.length) return resueltosLocales;
  return {
    ...resueltosLocales,
    s_review: Object.fromEntries(Object.entries(deLaRevision).filter(([k]) => !fallidas.includes(k))),
  };
}
