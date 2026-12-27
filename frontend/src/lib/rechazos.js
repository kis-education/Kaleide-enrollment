/**
 * UN SOLO SITIO decide si un rechazo del servidor se vuelve a intentar (cola 18.bis.85).
 *
 * ── El defecto que esto quita ────────────────────────────────────────────────────────
 * La cola de guardado del asistente reintenta sola: cuando el servidor acepta CUALQUIER
 * escritura, el canal está demostrablemente vivo, así que se vuelve a mandar el guardado
 * que había fallado (`alConfirmarEscritura` en `WizardContext`). Eso es correcto para un
 * fallo de red — y es un viaje condenado a fallar cuando el servidor rechazó por un motivo
 * que no cambia: `FICHAS_DE_OTRO_TUTOR_RECHAZADAS` lo va a rechazar exactamente igual, y la
 * familia se lleva el susto DOS veces, porque el aviso reaparece como episodio nuevo.
 *
 * Ese conocimiento vivía SOLO dentro de `SaveIndicator` (para esconder «Reintentar»), así
 * que el contexto no podía consultarlo sin copiarlo. Dos listas del mismo criterio
 * divergen; una sola, no. Vive aquí, y la consumen los dos:
 *   · `WizardContext` → si el rechazo es definitivo, NO se recuerda para reintentarlo;
 *   · `SaveIndicator` → lo explica en llano y NO ofrece «Reintentar».
 *
 * ── Cómo se amplía mañana (es la herramienta, no un parche) ──────────────────────────
 * Un código nuevo se declara AQUÍ, en una línea, con su texto. No hay que tocar ni el
 * contexto ni el aviso: los dos ya preguntan.
 *
 * ── Falla hacia el lado seguro ───────────────────────────────────────────────────────
 * Solo NO se reintenta lo que está declarado. Un código DESCONOCIDO —o ninguno, que es lo
 * que trae un fallo de red— se sigue reintentando exactamente como hasta hoy. Al revés
 * (no reintentar por defecto) convertiría un corte de red pasajero en trabajo perdido.
 *
 * ── Lo que esta lista NO es ──────────────────────────────────────────────────────────
 * `SubmitErrorBanner` tiene su propio mapa de textos y NO se funde con éste a propósito:
 * responde a otra pregunta. Allí los códigos (`INVALID_PHONE`, `STEPUP_REQUIRED`) SÍ se
 * pueden reintentar con provecho —la familia corrige el teléfono o vuelve a verificarse y
 * entonces el envío entra—, por eso aquel aviso conserva su botón. Aquí solo entra lo que
 * el servidor va a rechazar igual hiciera lo que hiciera la familia. Si algún día un
 * rechazo definitivo necesita además su propio texto en el envío, esta tabla crece un
 * campo — nunca nace una segunda lista.
 */

/**
 * Rechazos que el servidor repetiría idénticos: código → clave del texto que se le enseña
 * a la familia en el carril de guardado.
 */
export const RECHAZOS_DEFINITIVOS = {
  // ⭐ 2026-08-24 (DL-E49 §8) — AQUÍ VIVÍA `PARTE_YA_ENVIADA`, Y SE RETIRA.
  // Diego cambió el criterio: el tutor que ya envió **SÍ** sigue rellenando; lo que ocurre es
  // que su envío se invalida. Nadie emite ya ese código —ni el asistente (retiró su rechazo
  // previo) ni el KMS (retiró el bloqueo de §6 y con él `skipped_already_submitted`)—, así que
  // dejarlo aquí sería declarar definitivo un rechazo que no puede llegar.
  // 18.bis.84 — el KMS rechaza que un tutor toque la FICHA YA EXISTENTE de otro tutor
  // (DL-E49 §2). Reintentar la rechazaría igual: el criterio es de quién es la ficha, y
  // eso no cambia por volver a mandarla. Nace con código propio y NO reusando el de
  // arriba porque su texto habla del cuestionario, y aquí sería una explicación falsa:
  // la familia buscaría en el paso equivocado.
  FICHAS_DE_OTRO_TUTOR_RECHAZADAS: 'wizard.save_error.fichas_de_otro_tutor',
  // `0º.duodetricies` (ficha de la cola, 2026-09-06) — el KMS ya manda estos cinco descartes
  // y el asistente los trataba como éxito silencioso (`estado==='hecho'` sin rechazo). Los
  // cinco son definitivos: reenviar el mismo cuestionario/paso los reproduce igual, porque
  // el motivo no depende de CUÁNTAS veces se manda sino de QUÉ se manda o de cómo está
  // configurado el tenant — ninguno de los dos cambia por reintentar.
  //
  // Las tres primeras son per-respuesta (③51/DL-Q10, DL-E49 §2, 0º.vicies.nonies); las dos
  // últimas descartan el LOTE ENTERO por falta de configuración/datos resolubles del tenant
  // (`enr_persistResponses_`, `skipped_no_context`/`skipped_no_initiator`) — ninguna la puede
  // arreglar la familia, así que el texto no le pide nada, solo dice que escriba a admisiones.
  RESPUESTAS_RECHAZADAS_POR_QUIEN_CONTESTA: 'wizard.save_error.rechazadas_por_quien_contesta',
  RESPUESTAS_RECHAZADAS_POR_FORMATO_NO_DECLARADO: 'wizard.save_error.formato_no_declarado',
  NEAE_VACIADO_NO_DECLARADO: 'wizard.save_error.neae_vaciado_no_declarado',
  RESPUESTAS_SIN_CONTEXTO_DE_TENANT: 'wizard.save_error.sin_contexto_de_tenant',
  RESPUESTAS_SIN_INICIADOR_RESOLUBLE: 'wizard.save_error.sin_iniciador_resoluble',
  // ⛔ `2026-11-12-el-candado-de-la-firma-echa-al-otro-tutor` (CLI 458) — EL CANDADO DE LA FIRMA.
  // El KMS cierra los pasos 8 (datos de pago) y 9 (consentimientos) de un hijo en cuanto ESE
  // tutor ha confirmado su documentación y se ha enviado a firma (decisión de Diego 2026-06-12,
  // `enr_assertSigningNotLocked_`). Es DEFINITIVO para ese tutor y ese hijo: reintentarlo lo
  // rechaza igual, porque el motivo no es el canal sino que el paquete ya se aceptó — y además
  // reintentar le repetiría el susto, porque el aviso reaparece como episodio nuevo.
  // ⚠️ Desde CLI 458 el candado es por hijo **Y POR TUTOR** (DL-E44 ★ENMIENDA 2026-08-27), así
  // que esto YA NO le puede salir a un tutor que no ha confirmado nada: cuando salta, salta de
  // verdad. Antes se lo comía el aviso genérico y se reintentaba para siempre.
  SIGNING_LOCKED: 'wizard.save_error.firma_ya_aceptada',
};

/**
 * 18.bis.84 · ¿EL TRABAJO QUE EL KMS DEJÓ APUNTADO DESCARTÓ ALGO QUE NO VOLVERÁ A ENTRAR?
 *
 * El KMS no guarda los pasos en el acto: los apunta y los hace después. Cuando el trabajo
 * termina puede haber descartado contenido A PROPÓSITO, y eso llega en un objeto de
 * recuentos y banderas (`descartes`) — no en un código de error, porque desde el punto de
 * vista del servidor el trabajo NO falló: hizo justo lo que su regla manda.
 *
 * Aquí se traduce ese objeto al código de rechazo que ya entiende el resto del asistente,
 * y por eso vive EN ESTE FICHERO: el código, su texto y lo que lo produce se declaran en
 * el mismo sitio, así que ampliar esto mañana es añadir una línea aquí y nada más. Repartir
 * la traducción por el contexto habría creado la segunda lista que esta herramienta existe
 * para evitar.
 *
 * FALLA HACIA EL LADO SEGURO: sin descartes —o con descartes que no reconocemos— devuelve
 * `undefined` y el guardado se trata como lo que el servidor dijo que fue. Nunca se
 * inventa un rechazo.
 *
 * @param {Object} [descartes] lo que el trabajo descartó, tal cual lo manda el KMS.
 * @returns {string|undefined} código de rechazo definitivo, o `undefined` si no descartó nada.
 */
export function codigoDelDescarte(descartes) {
  if (!descartes || typeof descartes !== 'object') return undefined;
  // Se cambió el correo o el nombre de otro tutor que ya rellenó su ficha (DL-E49 §2/§3): el KMS no lo
  // guarda. No se mira `fichas_de_otro_tutor_rechazadas`: un KMS anterior a esta clave cuenta ahí toda
  // ficha ajena que viaja, y avisaría sin que nadie hubiera cambiado nada.
  // `> 0` y no «existe la clave»: un cero significa que no se descartó nada.
  if (Number(descartes.cambios_de_otro_tutor_no_guardados) > 0) return 'FICHAS_DE_OTRO_TUTOR_RECHAZADAS';
  // `0º.duodetricies` — los cinco descartes que el KMS ya envía. Todos `> 0`/`=== true`, nunca
  // «existe la clave»: un cero o un `false` es que no se descartó nada, y avisar sería asustar
  // por nada. El orden no importa (son mutuamente excluyentes en la práctica, y aunque no lo
  // fueran, cualquiera de ellos ya merece el mismo tratamiento: no reintentar y decirlo).
  if (Number(descartes.rechazadas_por_quien_puede_contestar) > 0) return 'RESPUESTAS_RECHAZADAS_POR_QUIEN_CONTESTA';
  if (Number(descartes.rechazadas_por_formato_no_declarado) > 0) return 'RESPUESTAS_RECHAZADAS_POR_FORMATO_NO_DECLARADO';
  if (Number(descartes.neae_vaciado_no_declarado) > 0) return 'NEAE_VACIADO_NO_DECLARADO';
  if (descartes.skipped_no_context === true) return 'RESPUESTAS_SIN_CONTEXTO_DE_TENANT';
  if (descartes.skipped_no_initiator === true) return 'RESPUESTAS_SIN_INICIADOR_RESOLUBLE';
  return undefined;
}

/**
 * Clave del texto con el que se explica un rechazo definitivo, o `undefined` si ese código
 * no lo es (y entonces se usa el aviso genérico de siempre, byte-idéntico).
 * @param {string} [codigo] código de error devuelto por el servidor
 * @returns {string|undefined}
 */
export function claveDelRechazoDefinitivo(codigo) {
  if (!codigo || typeof codigo !== 'string') return undefined;
  // `hasOwnProperty` y no `RECHAZOS_DEFINITIVOS[codigo]` a secas: un código que viniera
  // llamándose `toString` o `constructor` heredaría un valor del prototipo y se colaría
  // como si estuviera declarado.
  return Object.prototype.hasOwnProperty.call(RECHAZOS_DEFINITIVOS, codigo)
    ? RECHAZOS_DEFINITIVOS[codigo]
    : undefined;
}

/**
 * ¿Merece la pena volver a mandar un guardado que falló con este código?
 * Todo lo que no esté declarado como rechazo definitivo, SÍ (fallo de red incluido).
 * @param {string} [codigo] código de error devuelto por el servidor
 * @returns {boolean}
 */
export function seReintentaTrasFallo(codigo) {
  return !claveDelRechazoDefinitivo(codigo);
}
