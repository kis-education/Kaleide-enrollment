/**
 * EL REPARTO DE PAGOS YA GUARDADO — qué trae, si es el mismo para todos los hijos y si consta uno
 * que esta pantalla no ha podido leer. Es dinero y se firma: el paso 8 no enseña ni guarda un
 * reparto que no es el acordado.
 *
 * Forma de `reparto`: `{ payers: [...], per_participant: [{ applicant_person_id, payers: [...] }] }`,
 * con `payers[i] = { payer_person_id, split_percentage }`.
 */

/** Una sección que llega VACÍA no es «no hay reparto»: la hidratación degrada sección a sección. */
export function traeAlgunReparto(reparto) {
  return !!(reparto && (
    ((reparto.payers || []).length > 0) || ((reparto.per_participant || []).length > 0)
  ));
}

/** El reparto de un hijo como texto comparable: quién paga y cuánto, sin los que pagan cero. */
function huella_(payers) {
  const porPagador = {};
  (payers || []).forEach(p => {
    const pct = Number(p && p.split_percentage) || 0;
    if (p && p.payer_person_id != null && pct > 0) porPagador[String(p.payer_person_id)] = pct;
  });
  return Object.keys(porPagador).sort().map(id => id + '=' + porPagador[id]).join('|');
}

/**
 * `true` si dos hijos tienen guardado un reparto DISTINTO. El servidor manda siempre el de cada hijo,
 * también cuando se eligió uno para todos, así que lo que lo dice es la diferencia, no que lleguen.
 */
export function elRepartoEsPorHijo(reparto) {
  const huellas = ((reparto && reparto.per_participant) || [])
    .map(h => huella_(h && h.payers))
    .filter(Boolean);
  return new Set(huellas).size > 1;
}

/**
 * `true` si consta que ya hay un reparto acordado y la pantalla no lo tiene: lo que pinta es entonces
 * el valor de partida, no lo acordado. Con un solo tutor no hay reparto que confundir.
 *
 * @param {{consta: boolean, variosPagadores: boolean, form: ?Object}} p
 */
export function repartoSinConocer({ consta, variosPagadores, form }) {
  if (!consta || !variosPagadores) return false;
  return !(form && (form.touched || form.seededFromServer || form.enviado || form.baseline));
}
