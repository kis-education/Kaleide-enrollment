import { meetsConditions } from './conditions.js';
import { opcionesMarcadas } from '../../lib/respuestaGuardada.js';
import { palabrasDelTexto, topeDePalabras } from '../../lib/palabrasDelTexto.js';

/**
 * QUÉ PREGUNTAS DEL CUESTIONARIO SE LE HACEN A ESTA SOLICITUD, DE QUIÉN ES CADA UNA Y CUÁLES FALTAN.
 *
 * Sin pantalla dentro: lo piden quien las pinta (`index.jsx`), el paso 5 al continuar y el paso 7 al
 * enviar. Una obligatoria que no se ve —porque su condición no se cumple— no se le puede exigir a
 * nadie, y por eso «se ve» y «falta» salen del mismo recorrido.
 */

/**
 * `0º.tricies.septies` (2026-09-09) — a qué `person_type_id` repite esta pregunta.
 *
 * Lee el campo YA RESUELTO por el KMS (`qb_audienceRepeatOverPersonType_`,
 * `kis-app kms-server/qb/audience-categories.gs`) — el catálogo Capa 2 declarado ahí es
 * la fuente de verdad, no una comparación escrita a mano en este fichero. Diego,
 * 2026-09-09: *«No se hardcodean valores en el código. Jamás. Los catálogos son siempre
 * de clase 2.»*
 *
 * **Con respaldo declarado, no ciego**: si la hidratación todavía no proyecta
 * `repeat_over_person_type_id` (ventana de publicación entre repos, o una hidratación
 * vieja en caché), se cae a comparar el código crudo con los DOS valores que ya se
 * guardan hoy (`participant`/`client`) — el comportamiento byte-idéntico de antes de
 * este cambio. Un tercer código futuro solo funciona sin tocar este fichero cuando el
 * KMS manda el campo resuelto.
 *
 * @param {object} q la pregunta enriquecida
 * @returns {?string} 'applicant' | 'guardian' | null
 */
export function repeatOverPersonType(q) {
  if (q && q.repeat_over_person_type_id != null) return q.repeat_over_person_type_id || null;
  const aud = q && q.audience_category_id;
  if (aud === 'participant') return 'applicant';
  if (aud === 'client') return 'guardian';
  return null;
}

/**
 * Una persona recién añadida contesta con el identificador del navegador (`_uid`) hasta que el KMS
 * manda el suyo. Sin esto, lo contestado en ese rato dejaba de verse al llegar el definitivo.
 */
function deSuPersona_(responses, persons) {
  if (!responses) return responses;
  let out = responses;
  (persons || []).forEach(p => {
    if (!p || !p.person_id || !p._uid || String(p._uid) === String(p.person_id)) return;
    const sufijo = `__${p._uid}`;
    Object.keys(responses).filter(k => k.endsWith(sufijo)).forEach(vieja => {
      if (out === responses) out = { ...responses };
      const buena = vieja.slice(0, -sufijo.length) + `__${p.person_id}`;
      if (out[buena] === undefined) out[buena] = responses[vieja];
      delete out[vieja];
    });
  });
  return out;
}

// ── ÚNICO SITIO DEL ASISTENTE QUE DECIDE DE QUIÉN ES UNA RESPUESTA AL PINTARLA ──────
// Una pregunta GENERAL la contesta el EXPEDIENTE: su clave es `question_id__<grupo>`,
// y así la compone quien la pinta y así la guarda hoy el KMS.
//
// Pero durante un tiempo el KMS guardó esas respuestas contra el PRIMER TUTOR del grupo
// (el iniciador de la sesión de respuestas, que no es el sujeto de la respuesta). Al
// volver, ninguna clave casaba y el cuestionario salía EN BLANCO con las respuestas
// guardadas y servidas correctamente: 31 contestadas, 0 pintadas (medido 2026-08-09).
// El escritor ya está arreglado y lo guardado se migró, pero una respuesta que la
// familia dejó escrita NO se vuelve a perder por venir atribuida a otro: si de una
// pregunta general llega UNA respuesta y no trae la clave del expediente, se pinta
// igual. Una pregunta general tiene UNA respuesta por expediente, así que no hay a
// quién confundir.
//
// Se normaliza AQUÍ, una sola vez y antes de nada, para que el valor que se pinta y las
// condiciones que deciden si la pregunta se ve miren EXACTAMENTE lo mismo. Repartir
// esta regla entre el pintado y las condiciones es cómo vuelven a divergir.
export function respuestasDeCadaCual({ sets = [], responses: tecleadas, persons = [], groupId }) {
  const responses = deSuPersona_(tecleadas, persons);
  if (!groupId || !responses) return responses;
  const generales = [];
  sets.forEach(set => (set.items || []).forEach(item => {
    const q = item.question;
    if (q && q.question_id && !repeatOverPersonType(q)) generales.push(q.question_id);
  }));
  let out = responses;
  generales.forEach(qid => {
    const claveDelExpediente = `${qid}__${groupId}`;
    if (out[claveDelExpediente] !== undefined && out[claveDelExpediente] !== '') return;
    const suelta = Object.keys(responses).find(
      k => k.startsWith(`${qid}__`) && responses[k] !== undefined && responses[k] !== ''
    );
    if (!suelta) return;
    if (out === responses) out = { ...responses };
    out[claveDelExpediente] = responses[suelta];
  });
  return out;
}

// Map question_code → question_id, derivado de las preguntas recibidas. Lo
// necesita meetsConditions para resolver las conditions PARENT_ANSWER (que
// sólo traen parent_question_code) a la clave de respuesta `${id}__${personKey}`.
// Con ella van las dos cosas que hacen falta para leer esa respuesta: las opciones, si se
// contesta con casillas, y si la contesta la solicitud entera en vez de cada persona.
function preguntasPorCodigo_(sets) {
  const codeToId = {}, opcionesDe = {}, deLaSolicitud = {};
  sets.forEach(set => (set.items || []).forEach(item => {
    const q = item.question;
    if (!q || !q.question_code) return;
    codeToId[q.question_code] = q.question_id;
    if (controlDeLaPregunta(q) === 'checkboxes') opcionesDe[q.question_code] = q.options || [];
    if (!repeatOverPersonType(q)) deLaSolicitud[q.question_code] = true;
  }));
  return { codeToId, opcionesDe, deLaSolicitud };
}

/** Con qué se evalúan las condiciones. Sin `initiatorEmail`, sale de la sesión del asistente. */
export function contextoDeCondiciones(sets, initiatorEmail, groupId) {
  return {
    ...preguntasPorCodigo_(sets),
    groupId,
    initiatorEmail: initiatorEmail != null ? initiatorEmail : readInitiatorEmail(),
  };
}

// ─── QUÉ PIEZAS PINTA UN CONJUNTO, en orden ──────────────────────────────────────────
//
// Salió del cuerpo del componente el 2026-08-26 (`0º.tricies.vicies.septies`) SIN cambiar
// una línea de lo que decide: hacía falta poder calcular las piezas de TODOS los conjuntos
// antes de pintar ninguno, para saber cuántos sujetos distintos tiene el PASO. Qué se pinta
// y en qué orden es exactamente lo de antes.
//
// ⛔ NO decide de quién es una pregunta (lo declara el catálogo con `audience_category_id`)
// ni compone la clave de la respuesta: eso sigue donde estaba, al pintar.
export function piezasDelConjunto_(set, { applicants, guardians, respuestasEfectivas, groupId, condCtx, tr }) {
  const piezas = [];
  agruparPorSujeto_(set).forEach((bloque, bi) => {
    // Preguntas DE LA SOLICITUD: igual que siempre, una por una y sin encabezado —
    // no tienen sujeto que agrupar (su clave es el expediente).
    if (bloque.tipo === 'general') {
      const q = bloque.pregunta;
      // Conditions (INITIATOR_EMAIL, etc.) se evalúan con la clave de grupo.
      if (!meetsConditions(q, null, respuestasEfectivas, groupId, condCtx)) return;
      piezas.push({ tipo: 'general', q, key: `${q.question_id}__${groupId}` });
      return;
    }

    // Preguntas CON AUDIENCIA declarada: un área por sujeto, con su nombre UNA vez
    // y todas sus preguntas debajo (0º.tricies.decies).
    const esAlumno = bloque.repeatOver === 'applicant';
    const sujetos  = esAlumno ? applicants : guardians;
    sujetos.forEach((persona, pi) => {
      const personKey = persona.person_id || persona._uid;
      // Las condiciones se siguen evaluando POR SUJETO: una pregunta que no aplica
      // a este hijo no sale en SU grupo. Si no le queda ninguna, no se pinta.
      const suyas = bloque.preguntas.filter(
        q => meetsConditions(q, persona, respuestasEfectivas, personKey, condCtx));
      if (!suyas.length) return;
      const name = [persona.first_name, persona.last_name].filter(Boolean).join(' ')
        || (esAlumno
          ? `${tr('applicant.title', { n: pi + 1 }) || 'Applicant'} ${pi + 1}`
          : `${tr('guardian.title',  { n: pi + 1 }) || 'Guardian'} ${pi + 1}`);
      piezas.push({
        // `esAlumno` viaja en la pieza desde 2026-09-20: quien pinta necesita distinguir
        // «de un hijo» de «del tutor» para decidir qué va en una sección propia y qué se
        // queda arriba. ⛔ NO decide de quién es la pregunta — eso ya venía resuelto.
        tipo: 'sujeto', bi, personKey, suyas, name, esAlumno,
        icono: esAlumno ? 'bi-person' : 'bi-person-fill',
      });
    });
  });
  return piezas;
}

// ─── 0º.tricies.decies (2026-08-22) · LAS PREGUNTAS SE AGRUPAN POR SUJETO ────────────
//
// Diego, 2026-08-22: «tampoco salen agrupadas. Tienes que ir al alimón, mirando a quién le
// corresponden. Lo lógico es que dentro de cada pill, haya un área de agrupación por sujeto».
//
// El recorrido de siempre era pregunta×sujeto (`items.map` por fuera, `applicants.map` por
// dentro) ⇒ con dos hijos salía: pregunta 1 de Jara · pregunta 1 de Pepito · pregunta 2 de
// Jara… La familia saltaba de un hijo a otro en CADA línea y tenía que leer el nombre en
// todas para saber a quién contestaba. Esta función invierte el recorrido: reparte los
// elementos del conjunto en BLOQUES, y quien pinta recorre sujeto → sus preguntas.
//
// ⛔ EL SITIO DEL BLOQUE ES EL DE SU PRIMERA PREGUNTA, no el final del conjunto. Un conjunto
// que mezcla preguntas de la solicitud con preguntas de alumno conserva así el orden en que
// el colegio las declaró; empujar los grupos al final movería preguntas que hoy salen arriba.
// Con un conjunto homogéneo —el caso normal— el resultado es idéntico a cualquier otra regla.
//
// ⛔ SOLO agrupa lo que tiene AUDIENCIA declarada (repite por `applicant`/`guardian`, hoy
// `participant`/`client`). Una pregunta de la solicitud no tiene sujeto: se queda como
// bloque suelto y se pinta EXACTAMENTE como hoy.
//
// ⛔ NO decide de quién es una pregunta: eso lo declara el catálogo (`audience_category_id`,
// resuelto por el KMS a `repeat_over_person_type_id` — `0º.tricies.septies`) y llega ya
// resuelto. Aquí solo se AGRUPA lo que llega, conservando el orden de `set.items` (que es
// el `sequence`/`display_order` del conjunto) dentro de cada sujeto.
function agruparPorSujeto_(set) {
  const bloques = [];
  const abierto = {};   // repeatOver → el bloque ya abierto, para que TODAS caigan en él
  (set.items || []).forEach(item => {
    const q = item && item.question;
    if (!q) return;
    const repeatOver = repeatOverPersonType(q);
    if (!repeatOver) {
      bloques.push({ tipo: 'general', pregunta: q });
      return;
    }
    if (!abierto[repeatOver]) {
      abierto[repeatOver] = { tipo: 'audiencia', repeatOver, preguntas: [] };
      bloques.push(abierto[repeatOver]);
    }
    abierto[repeatOver].preguntas.push(q);
  });
  return bloques;
}

// Lee el email del iniciador desde la sesión del wizard (sessionStorage
// 'kis_wizard_session' → stepData.email.primary_email). Fallback cuando el
// consumidor no pasa initiatorEmail como prop. Ver WizardContext SESSION_KEY.
function readInitiatorEmail() {
  try {
    const s = JSON.parse(sessionStorage.getItem('kis_wizard_session') || 'null');
    return (s && s.email && s.email.primary_email) || '';
  } catch (e) {
    return '';
  }
}

// ─── ③51 (2026-08-16) · EL CONTROL LO DECIDE LO DECLARADO, NO EL CÓDIGO DEL TIPO ─────
//
// La ficha de un tipo de respuesta DECLARA con qué control se pinta (`ui_widget`, catálogo
// Capa 2 del KMS `config/qb-response-types.html`). Hasta ③51 esa declaración NO LLEGABA aquí
// y este fichero elegía por el CÓDIGO del tipo: cambiar el control declarado no tenía NINGÚN
// efecto, y los dos tipos de escala —declarados `scale_buttons`— se pintaban como un área de
// texto libre.
//
// ⛔ LA CAÍDA NO ES ADORNO: sin control declarado, o con uno que este fichero no sabe pintar,
// se pinta EXACTAMENTE lo de siempre. Una familia no puede quedarse sin poder contestar
// porque el colegio declare un control que la pantalla aún no conoce.
//
// El vocabulario vive en el catálogo y AQUÍ; el servidor lo transporta VERBATIM sin
// validarlo (una tercera copia de la lista es justo el defecto que ③51 cerró).
const CONTROLES_QUE_SE_SABEN_PINTAR = ['input', 'textarea', 'switch', 'radio_or_select', 'checkboxes'];

export function controlDeLaPregunta(question) {
  const declarado = (question.ui_widget || '').toString().trim().toLowerCase();
  if (declarado && CONTROLES_QUE_SE_SABEN_PINTAR.includes(declarado)) return declarado;
  if (declarado) {
    // `scale_buttons` cae aquí HOY, y se dice: el control declarado no dice de 1 a cuánto va
    // la escala, y sacar el rango del código del tipo sería volver a elegir por el código —
    // exactamente lo que ③51 cierra. Decisión abierta anotada en la cola (③51).
    console.warn(`[QbSetRenderer] control declarado "${declarado}" que esta pantalla aún no sabe pintar — se pinta el de siempre (por el código del tipo).`);
  }
  // CAÍDA: el código del tipo, tal y como se elegía hasta ③51. Verbatim.
  const type = (question.response_type_code || question.response_type_id || 'text').toString().toLowerCase();
  if (type === 'boolean') return 'switch';
  if (type === 'select') return 'radio_or_select';
  if (type === 'multi_select' || type === 'multi-select') return 'checkboxes';
  if (type === 'number') return 'number';
  return 'textarea';
}

/** ¿Está sin contestar? Un «No» (`false`) y un cero SON respuestas; un espacio en blanco, no. */
function sinValor_(valor) {
  if (valor === undefined || valor === null) return true;
  if (Array.isArray(valor)) return valor.length === 0;
  return String(valor).trim() === '';
}

/** Una lista sin opciones no se puede contestar: exigirla dejaría la solicitud sin salida. */
function sePuedeContestar_(q) {
  const control = controlDeLaPregunta(q);
  if (control !== 'radio_or_select' && control !== 'checkboxes') return true;
  return (q.options || []).length > 0;
}

/** Recorre cada pregunta A LA VISTA, una vez por persona y en el orden en que se pintan. */
function cadaPreguntaALaVista_({ sets = [], responses, persons = [], groupId, initiatorEmail, t }, mirar) {
  const tr = typeof t === 'function' ? t : (s => s);
  const respuestasEfectivas = respuestasDeCadaCual({ sets, responses, persons, groupId }) || {};
  const condCtx = contextoDeCondiciones(sets, initiatorEmail, groupId);
  const applicants = persons.filter(p => p.person_type_id === 'applicant');
  const guardians  = persons.filter(p => p.person_type_id === 'guardian');
  const vistas = new Set();
  const una = (q, key, nombre) => {
    if (vistas.has(key)) return;
    vistas.add(key);
    mirar(q, key, nombre, respuestasEfectivas[key]);
  };
  sets.forEach(set => {
    piezasDelConjunto_(set, { applicants, guardians, respuestasEfectivas, groupId, condCtx, tr }).forEach(p => {
      if (p.tipo === 'general') una(p.q, p.key, null);
      else p.suyas.forEach(q => una(q, `${q.question_id}__${p.personKey}`, p.name));
    });
  });
}

/**
 * Las obligatorias A LA VISTA que siguen sin respuesta, en el orden en que se pintan.
 *
 * @returns {Array<{key:string, pregunta:string, nombre:?string}>} `nombre`: de quién es, si es de alguien
 */
export function obligatoriasSinContestar(cuestionario) {
  const faltan = [];
  cadaPreguntaALaVista_(cuestionario, (q, key, nombre, valor) => {
    if (!q.is_required || !sePuedeContestar_(q)) return;
    const vacia = controlDeLaPregunta(q) === 'checkboxes' ? !opcionesMarcadas(valor, q.options).length : sinValor_(valor);
    if (vacia) faltan.push({ key, pregunta: q.question_text || '', nombre });
  });
  return faltan;
}

/** El tope de palabras de una pregunta que se contesta escribiendo; en las demás no hay tope. */
export function topeDeLaPregunta(q) {
  const control = controlDeLaPregunta(q);
  return control === 'input' || control === 'textarea' ? topeDePalabras(q) : null;
}

/**
 * Las respuestas A LA VISTA con más palabras de las que admite su pregunta, en el orden en que se pintan.
 *
 * @returns {Array<{key:string, pregunta:string, nombre:?string, n:number, tope:number}>}
 */
export function respuestasQueSePasan(cuestionario) {
  const pasadas = [];
  cadaPreguntaALaVista_(cuestionario, (q, key, nombre, valor) => {
    const tope = topeDeLaPregunta(q);
    if (!tope) return;
    const n = palabrasDelTexto(valor);
    if (n > tope) pasadas.push({ key, pregunta: q.question_text || '', nombre, n, tope });
  });
  return pasadas;
}
