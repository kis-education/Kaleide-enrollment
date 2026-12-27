// LO TECLEADO Y AÚN SIN «CONTINUAR» — qué se manda al servidor cuando un tutor vuelve atrás o se va.
//
// Un paso a medias NO ha pasado las comprobaciones de «Continuar», así que no se puede mandar tal cual:
// se manda lo que el servidor sabe guardar y se deja lo que estropearía el resto. Cada función devuelve
// `null` si no hay nada que merezca un viaje.
//
// ⛔ Nada de esto se guarda en el navegador: son datos personales y solo salen por la cola de siempre.
// Red: `scripts/servidor/volver-atras-no-pierde-lo-escrito.mjs`.

/**
 * @param {Array} personas  ya con la forma que lee el servidor (`transformPersonForSave`)
 * @param {Array} [conocidas]  lo último que se dio por bueno (`stepData.persons`)
 * @param {(p:Object)=>boolean} fechaImposible
 * @returns {Array|null}
 */
export function personasAMedias(personas, conocidas, fechaImposible) {
  // Sin ningún nombre el KMS no guarda a nadie: serían dos fichas en blanco.
  // Y quien aún no tiene nombre espera a «Continuar»: a un tutor declarado solo con su correo el KMS
  // lo da de alta con él, y un correo a medio escribir se quedaría así.
  const conNombre = (personas || []).filter(p => p && String(p.first_name || '').trim());
  if (!conNombre.length) return null;
  return conNombre.map(p => {
    if (!fechaImposible(p)) return p;
    // Un año a medio teclear (`0020`) no se guarda: se queda la fecha buena que hubiera.
    const antes = (conocidas || []).find(x => x && x.person_id && x.person_id === p.person_id);
    const buena = antes && antes.date_of_birth && !fechaImposible({ ...p, date_of_birth: antes.date_of_birth });
    return { ...p, date_of_birth: buena ? antes.date_of_birth : '' };
  });
}

/** Los vínculos con la forma y el orden de lo guardado: sin lo que solo es de la pantalla. */
export function vinculosAGuardar(vinculos) {
  return (vinculos || []).map(r => {
    // eslint-disable-next-line no-unused-vars
    const { _kind, _RowNumber, ...limpio } = r;
    return limpio;
  }).sort((a, b) => (a.relation_id || '').localeCompare(b.relation_id || ''));
}

/** Solo los que ya dicen el parentesco: uno sin él tumbaría el guardado de los demás. */
export function vinculosAMedias(vinculos) {
  const dichos = (vinculos || []).filter(r => r && r.relation_type_id);
  return dichos.length ? vinculosAGuardar(dichos) : null;
}
