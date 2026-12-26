import { useEffect } from 'react';
import { meetsConditions } from './conditions';
import CabeceraDeSujeto from '../CabeceraDeSujeto';
import * as log from '../../logger';
import { valorDeSiNo, opcionesMarcadas } from '../../lib/respuestaGuardada';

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
function repeatOverPersonType(q) {
  if (q && q.repeat_over_person_type_id != null) return q.repeat_over_person_type_id || null;
  const aud = q && q.audience_category_id;
  if (aud === 'participant') return 'applicant';
  if (aud === 'client') return 'guardian';
  return null;
}

/**
 * QbSetRenderer — shared question-set renderer (DL-Q05 §5 Capa D qb-render).
 *
 * Single React component consumed by:
 *   - Wizard Step5Questions.jsx (write mode)
 *   - Future KMS qb-admin preview (Q05-S4)
 *   - Future annual quality form / pedagogic intake consumers (Q05-S6/S7)
 *
 * Render rules (matches the legacy inline behaviour 1:1 — see Step5Questions.jsx
 * pre-Q05-S3 commit 0d0ab47):
 *   - Iterate sets → items → questions.
 *   - For each question, fan out by audience_category_id:
 *       · participant → one input per applicant person
 *       · client      → one input per guardian person
 *       · (other)     → one input keyed to the enrollment group id
 *   - Filter individual fan-out instances via meetsConditions().
 *   - Render input by response_type_id (BOOLEAN, SELECT, MULTI_SELECT, TEXT, NUMBER).
 *   - readOnly: render the stored value instead of an interactive input.
 *
 * Props
 * -----
 *   sets         array  Enriched sets from the backend (shape returned by
 *                       fetchQuestions / qb.resolveSetForConsumer).
 *   responses    object Map keyed `${question_id}__${respondentKey}`.
 *   persons      array  Persons in scope. Each entry needs person_type_id
 *                       ('applicant' | 'guardian'), date_of_birth (for age_gte),
 *                       and either person_id or _uid for the response key.
 *   groupId      string Fallback respondent key for non-audience questions.
 *   onResponse   fn     (key, value) => void. Required unless readOnly.
 *   readOnly     bool   When true, render values instead of inputs.
 *   locale       string Currently unused; reserved for future i18n hooks.
 *   t            fn     i18next translator (used for fallback person names).
 */
export default function QbSetRenderer({
  sets = [],
  responses = {},
  persons = [],
  groupId,
  onResponse,
  readOnly = false,
  locale,
  t,
  initiatorEmail,
}) {
  const applicants = persons.filter(p => p.person_type_id === 'applicant');
  const guardians  = persons.filter(p => p.person_type_id === 'guardian');

  // ── ÚNICO SITIO DEL ASISTENTE QUE DECIDE DE QUIÉN ES UNA RESPUESTA AL PINTARLA ──────
  // Una pregunta GENERAL la contesta el EXPEDIENTE: su clave es `question_id__<grupo>`,
  // y así la compone este mismo componente más abajo y así la guarda hoy el KMS.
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
  const respuestasEfectivas = (() => {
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
  })();

  // Map question_code → question_id, derivado de las preguntas recibidas. Lo
  // necesita meetsConditions para resolver las conditions PARENT_ANSWER (que
  // sólo traen parent_question_code) a la clave de respuesta `${id}__${personKey}`.
  const codeToId = {};
  sets.forEach(set => (set.items || []).forEach(item => {
    const q = item.question;
    if (q && q.question_code) codeToId[q.question_code] = q.question_id;
  }));

  // Email del iniciador (Step 1). El consumidor lo pasa explícito; como red de
  // seguridad para otros consumidores, lo leemos de la sesión del wizard.
  const effectiveInitiatorEmail = initiatorEmail != null ? initiatorEmail : readInitiatorEmail();
  const condCtx = { codeToId, initiatorEmail: effectiveInitiatorEmail };

  // ── DBG-SESSION (bug 2 caso C): por cada pregunta×persona, si meetsConditions la
  // muestra u oculta. En un useEffect (NO en render) para no hacer setState durante
  // el render. Prefijos 8 chars, sin PII. Revela si las preguntas existen pero un
  // filtro de condiciones (AGE/PARENT_ANSWER/INITIATOR_EMAIL) las descarta todas.
  useEffect(() => {
    try {
      const decisions = [];
      sets.forEach(set => (set.items || []).forEach(item => {
        const q = item.question;
        if (!q) { decisions.push({ set8: log.sid(set.set_id), q: 'NO_item.question' }); return; }
        const q8 = log.sid(q.question_id);
        const aud = q.audience_category_id;
        const repeatOver = repeatOverPersonType(q);
        if (repeatOver === 'applicant') {
          if (!applicants.length) { decisions.push({ q8, aud, shown: false, reason: 'no_applicants' }); return; }
          applicants.forEach(a => {
            const pk = a.person_id || a._uid;
            decisions.push({ q8, aud, person8: log.sid(pk), shown: meetsConditions(q, a, respuestasEfectivas, pk, condCtx) });
          });
        } else if (repeatOver === 'guardian') {
          if (!guardians.length) { decisions.push({ q8, aud, shown: false, reason: 'no_guardians' }); return; }
          guardians.forEach(g => {
            const pk = g.person_id || g._uid;
            decisions.push({ q8, aud, person8: log.sid(pk), shown: meetsConditions(q, g, respuestasEfectivas, pk, condCtx) });
          });
        } else {
          decisions.push({ q8, aud: aud || 'general/null', shown: meetsConditions(q, null, respuestasEfectivas, groupId, condCtx) });
        }
      }));
      const shown = decisions.filter(d => d.shown).length;
      log.info('[DBG QbRender] decisions', { total: decisions.length, shown, hidden: decisions.length - shown, decisions });
    } catch (e) {
      log.warn('[DBG QbRender] log failed', { message: e.message });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sets, persons, responses]);

  const setResponse = (key, val) => {
    if (readOnly || typeof onResponse !== 'function') return;
    onResponse(key, val);
  };

  const tr = typeof t === 'function' ? t : (s => s);

  // ── 0º.tricies.sexdecies (2026-08-22) · PRIMERO SE DECIDE QUÉ SE PINTA, DESPUÉS CÓMO.
  // El separador con peso solo aparece cuando hay MÁS DE UN SUJETO — con uno solo no hay
  // nada que separar y la pastilla sería ruido. Para saberlo hay que haber evaluado ya las
  // condiciones (un sujeto al que no le queda ninguna pregunta NO cuenta), así que se arma
  // primero la lista de piezas EN ORDEN y se pinta después. El orden de salida es
  // exactamente el de antes.
  //
  // ⭐ 0º.tricies.vicies.septies (2026-08-26) · LA CUENTA ES DEL PASO, NO DEL CONJUNTO.
  // Diego, con captura: «Jara se ve en pequeñito, pero en los paneles anteriores habíamos
  // puesto un pill más resaltado». La cuenta se hacía DENTRO de cada conjunto, así que un
  // conjunto al que por sus condiciones solo le entra UN alumno («Voz del aplicante ≥7
  // años», que por edad deja fuera al hermano pequeño) caía a la línea gris mientras el de
  // al lado sacaba pastilla: LA MISMA PANTALLA CON DOS ASPECTOS. Por eso las piezas de
  // TODOS los conjuntos se calculan antes de pintar ninguno.
  //
  // ⛔ SE CUENTAN SUJETOS DISTINTOS, NO BLOQUES. Con dos conjuntos y UN SOLO hijo hay dos
  // bloques —uno por conjunto— y sigue sin haber nada que separar: contar bloques pondría
  // pastilla a una familia de un solo hijo, que es justo el caso que la regla protege.
  const piezasPorConjunto = sets.map(set => piezasDelConjunto_(set, {
    applicants, guardians, respuestasEfectivas, groupId, condCtx, tr,
  }));
  // ⛔ UN SOLO RECORRIDO, DOS PREGUNTAS DISTINTAS — y las dos son del PASO, no del conjunto:
  //   · `variosSujetos` → ¿el encabezado es pastilla o la línea gris de siempre? (sexdecies)
  //   · `variosHijos`   → ¿manda el SUJETO y el conjunto queda dentro? (2026-09-20, abajo)
  // Se derivan de la MISMA pasada a propósito: una segunda cuenta, hecha en otro sitio y con
  // otro criterio, es exactamente cómo volvieron a divergir las dos formas del encabezado.
  const sujetosDelPaso = new Set();
  const hijosDelPaso = new Set();
  piezasPorConjunto.forEach(piezas => piezas.forEach(p => {
    if (p.tipo !== 'sujeto') return;
    sujetosDelPaso.add(p.personKey);
    if (p.esAlumno) hijosDelPaso.add(p.personKey);
  }));
  const variosSujetos = sujetosDelPaso.size > 1;
  const variosHijos = hijosDelPaso.size > 1;

  // ── LO QUE SE PINTA, en tres piezas reutilizadas por las DOS formas de la pantalla ─────
  // Están aquí, y no repetidas en cada rama, para que la forma de HOY (un solo hijo) siga
  // produciendo EXACTAMENTE el mismo DOM: dos copias del mismo JSX divergen.

  // Una pregunta DE LA SOLICITUD: su clave es el expediente.
  const pintarGeneral = pieza => (
    <div key={pieza.key} className="mb-4">
      <QuestionField
        question={pieza.q}
        value={respuestasEfectivas[pieza.key]}
        onChange={v => setResponse(pieza.key, v)}
        readOnly={readOnly}
        respondentKey={groupId}
        t={tr}
      />
    </div>
  );

  // Las preguntas que le tocan a UN sujeto dentro de UN conjunto.
  const pintarPreguntasDe = pieza => pieza.suyas.map(q => {
    // ⛔ LA CLAVE NO CAMBIA: es la que guarda y recupera la respuesta.
    const key = `${q.question_id}__${pieza.personKey}`;
    return (
      <div key={key} className="mb-3">
        <QuestionField
          question={q}
          value={respuestasEfectivas[key]}
          onChange={v => setResponse(key, v)}
          readOnly={readOnly}
          respondentKey={pieza.personKey}
          t={tr}
        />
      </div>
    );
  });

  // El área de un sujeto DENTRO de un conjunto: su nombre una vez y sus preguntas debajo.
  const bloqueDeSujeto = pieza => (
    <div key={`qb-sujeto-${pieza.bi}-${pieza.personKey}`}
         className={variosSujetos ? 'sujeto-bloque' : 'mb-4'}
         data-qb-sujeto={pieza.personKey}>
      <CabeceraDeSujeto nombre={pieza.name} icono={pieza.icono}
                        destacado={variosSujetos} />
      {pintarPreguntasDe(pieza)}
    </div>
  );

  // ── (2026-09-20) · CON VARIOS HIJOS MANDA EL SUJETO, Y EL CONJUNTO QUEDA DENTRO ────────
  //
  // Diego, 2026-09-20: «el wizard presenta las preguntas de forma caótica. Debería agrupar
  // por sujeto, de tal forma que todas las preguntas de un hijo estén juntas».
  //
  // El agrupador de `0º.tricies.decies` EXISTE y se llama — lo que fallaba era EL NIVEL:
  // agrupa dentro de CADA conjunto (su acumulador es local, `agruparPorSujeto_`) y el paso
  // pintaba UNA TARJETA POR CONJUNTO. Con cuatro conjuntos y dos hijos eso da
  // `[higiene: Jara, Pepito][valores: …][antecedentes: Jara, Pepito]…`: cada bloque ordenado
  // por dentro y las preguntas de un mismo hijo REPARTIDAS por toda la pantalla.
  //
  // ⛔ CON UN SOLO HIJO LA PANTALLA NO CAMBIA. Sin nada que separar, una sección de primer
  // nivel por sujeto es ruido — mismo criterio que la pastilla. La rama de abajo es la de
  // siempre, sin tocar: es lo que hace que esa promesa se pueda comprobar y no solo decir.
  if (!variosHijos) {
    return (
      <>
        {sets.map((set, si) => {
          const piezas = piezasPorConjunto[si] || [];
          // Un conjunto sin ninguna pieza QUE PINTAR —ni preguntas declaradas, ni
          // preguntas que sobrevivan a sus condiciones para este solicitante— no pinta
          // recuadro: ni su título, ni su tarjeta vacía. Mismo criterio que la rama de
          // varios hijos de abajo (`if (!piezas.length) return null;`); antes de esto
          // divergían y ésta era la única que dejaba pasar el recuadro vacío.
          if (!piezas.length) return null;
          return (
            <div key={set.set_id} className="kis-card">
              {set.designation && (
                <h3 style={TITULO_DEL_CONJUNTO}>{set.designation}</h3>
              )}
              {piezas.map(pieza => (
                pieza.tipo === 'general' ? pintarGeneral(pieza) : bloqueDeSujeto(pieza)
              ))}
            </div>
          );
        })}
      </>
    );
  }

  // Con varios hijos: primero LO QUE NO ES DE UN HIJO —la solicitud y el tutor, que se
  // contestan UNA vez— y después una sección por cada hijo. Intercalarlas obliga a saltar,
  // que es justo lo que se viene a quitar.
  const piezasSinHijo = piezasPorConjunto.map(
    piezas => piezas.filter(p => p.tipo === 'general' || !p.esAlumno));

  // Una sección por hijo, EN EL ORDEN EN QUE APARECE, y dentro sus conjuntos TAL Y COMO
  // LLEGAN. ⛔ No se ordena nada: hoy no hay ningún `sort` en el frontal y el `display_order`
  // ya viaja resuelto desde el servidor — inventar aquí una ordenación sería un segundo
  // criterio sobre lo que el centro declara.
  const seccionesPorHijo = [];
  const dondeVaCadaHijo = {};
  piezasPorConjunto.forEach((piezas, si) => piezas.forEach(pieza => {
    if (pieza.tipo !== 'sujeto' || !pieza.esAlumno) return;
    if (dondeVaCadaHijo[pieza.personKey] === undefined) {
      dondeVaCadaHijo[pieza.personKey] = seccionesPorHijo.length;
      seccionesPorHijo.push({
        personKey: pieza.personKey, name: pieza.name, icono: pieza.icono, conjuntos: [],
      });
    }
    seccionesPorHijo[dondeVaCadaHijo[pieza.personKey]].conjuntos.push({ set: sets[si], pieza });
  }));

  return (
    <>
      {sets.map((set, si) => {
        const piezas = piezasSinHijo[si] || [];
        // Un conjunto que solo tenía preguntas de alumno ya no pinta tarjeta propia: sus
        // preguntas viven dentro de cada hijo. Una tarjeta con solo el título es ruido.
        if (!piezas.length) return null;
        return (
          <div key={set.set_id} className="kis-card">
            {set.designation && (
              <h3 style={TITULO_DEL_CONJUNTO}>{set.designation}</h3>
            )}
            {piezas.map(pieza => (
              pieza.tipo === 'general' ? pintarGeneral(pieza) : bloqueDeSujeto(pieza)
            ))}
          </div>
        );
      })}

      {seccionesPorHijo.map(seccion => (
        <div key={`qb-hijo-${seccion.personKey}`} className="kis-card">
          {/* ⛔ LA PASTILLA SE REUSA: `CabeceraDeSujeto` + `.sujeto-bloque` son el ÚNICO
              sitio que decide cómo se ve un separador de sujeto. Copiar aquí su aspecto a
              mano es exactamente cómo divergieron el cuestionario y el simulador de cuotas
              antes de que ese componente existiera. */}
          <div className="sujeto-bloque" data-qb-sujeto={seccion.personKey}>
            <CabeceraDeSujeto nombre={seccion.name} icono={seccion.icono} destacado />
            {seccion.conjuntos.map(cj => (
              <div key={`${seccion.personKey}-${cj.set.set_id}`}
                   data-qb-conjunto={cj.set.set_id} className="mb-2">
                {/* El título del conjunto SE CONSERVA — es lo que el centro declara y lo
                    que da sentido a la pregunta. Lo que cambia es que deja de ser el
                    contenedor de primer nivel. */}
                {cj.set.designation && (
                  <h4 style={TITULO_DEL_CONJUNTO_EN_UN_HIJO}>{cj.set.designation}</h4>
                )}
                {pintarPreguntasDe(cj.pieza)}
              </div>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

// El título de un conjunto, en sus dos sitios: de primer nivel (una tarjeta por conjunto) y
// dentro de la sección de un hijo, donde va subordinado a su pastilla.
const TITULO_DEL_CONJUNTO = { color: 'var(--teal-dk)', fontSize: '1.05rem' };
const TITULO_DEL_CONJUNTO_EN_UN_HIJO = {
  color: 'var(--teal-dk)', fontSize: '0.92rem', fontWeight: 700, margin: '0 0 10px',
};

// ─── QUÉ PIEZAS PINTA UN CONJUNTO, en orden ──────────────────────────────────────────
//
// Salió del cuerpo del componente el 2026-08-26 (`0º.tricies.vicies.septies`) SIN cambiar
// una línea de lo que decide: hacía falta poder calcular las piezas de TODOS los conjuntos
// antes de pintar ninguno, para saber cuántos sujetos distintos tiene el PASO. Qué se pinta
// y en qué orden es exactamente lo de antes.
//
// ⛔ NO decide de quién es una pregunta (lo declara el catálogo con `audience_category_id`)
// ni compone la clave de la respuesta: eso sigue donde estaba, al pintar.
function piezasDelConjunto_(set, { applicants, guardians, respuestasEfectivas, groupId, condCtx, tr }) {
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

// ─── Internal: single input renderer ─────────────────────────────────────────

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

function controlDeLaPregunta(question) {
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

/**
 * ⛔⛔ `0º.tricies.vicies.decies` (2026-08-26) · EL GRUPO DE REDONDELES LLEVA A LA PERSONA.
 *
 * Diego: «si selecciono una respuesta de la primera pregunta, cuando selecciono una
 * respuesta de la segunda, se desactiva lo seleccionado en la primera».
 *
 * El atributo `name` de un redondel agrupa EN TODO EL DOCUMENTO. Puesto solo por pregunta
 * (`q_<question_id>`), las dos copias de la MISMA pregunta —una por hijo, desde que se
 * agrupa por sujeto— eran UN SOLO grupo para el navegador: marcar la de un hijo DESMARCABA
 * la del otro. Y no se recuperaba solo, que es lo que lo hacía destructivo: el redondel
 * está gobernado por React (`checked={value === o.option_value}`) y, cuando el navegador
 * desmarca por su cuenta, React no ve cambio y no lo repone.
 *
 * ⛔ `respondentKey` NO es la clave de la respuesta: es de quién es esta copia de la
 * pregunta. La clave (`${question_id}__${personKey}`) se compone al pintar y NO se toca —
 * es la que guarda y recupera lo contestado, y tocarla desvincularía todo lo ya respondido.
 */
function QuestionField({ question, value, onChange, readOnly, respondentKey, t = s => s }) {
  // ③51 — el CONTROL sale de lo declarado (`ui_widget`), con caída al código del tipo.
  const control = controlDeLaPregunta(question);

  // ── readOnly path: render value as plain text, regardless of type ──────────
  if (readOnly) {
    const display = formatReadOnlyValue(question, value, t);
    return (
      <div>
        <label className="form-label">
          {question.question_text}{question.is_required && ' *'}
        </label>
        <div style={{ color: 'var(--text)', fontWeight: 500, fontSize: '0.92rem' }}>
          {display || <span style={{ color: 'var(--muted)' }}>—</span>}
        </div>
      </div>
    );
  }

  // Sí y No se eligen los dos: con un interruptor, «No» y «sin contestar» se ven igual, y quien no
  // lo tocaba creía haber dicho que no mientras al colegio no le llegaba ninguna respuesta.
  if (control === 'switch') {
    const contestado = valorDeSiNo(value);
    return (
      <div data-e2e="pregunta-si-no">
        <div className="form-label">{question.question_text}{question.is_required && ' *'}</div>
        {question.help_text && <div className="form-text mb-1">{question.help_text}</div>}
        {[true, false].map(v => (
          <label key={String(v)} className="form-check" style={{ cursor: 'pointer' }}>
            <input type="radio" className="form-check-input"
              name={`q_${question.question_id}__${respondentKey}`}
              checked={contestado === v}
              onChange={() => onChange(v)} />
            <span className="form-check-label">{t(v ? 'yes' : 'no')}</span>
          </label>
        ))}
      </div>
    );
  }

  if (control === 'radio_or_select') {
    return (
      <div>
        <label className="form-label">{question.question_text}{question.is_required && ' *'}</label>
        {question.help_text && <div className="form-text mb-1">{question.help_text}</div>}
        {question.options?.length <= 5 ? (
          <div>
            {question.options.map(o => (
              <div key={o.option_id} className="form-check">
                <input type="radio" className="form-check-input"
                  name={`q_${question.question_id}__${respondentKey}`}
                  checked={value === o.option_value}
                  onChange={() => onChange(o.option_value)} />
                <label className="form-check-label">{o.text}</label>
              </div>
            ))}
          </div>
        ) : (
          <select className="form-select" value={value || ''} onChange={e => onChange(e.target.value)}>
            <option value="" />
            {question.options.map(o => <option key={o.option_id} value={o.option_value}>{o.text}</option>)}
          </select>
        )}
      </div>
    );
  }

  if (control === 'checkboxes') {
    const sel = opcionesMarcadas(value);
    return (
      <div>
        <label className="form-label">{question.question_text}{question.is_required && ' *'}</label>
        {question.help_text && <div className="form-text mb-1">{question.help_text}</div>}
        {(question.options || []).map(o => (
          <div key={o.option_id} className="form-check">
            <input type="checkbox" className="form-check-input"
              checked={sel.includes(o.option_value)}
              onChange={e => {
                if (e.target.checked) onChange([...sel, o.option_value]);
                else onChange(sel.filter(v => v !== o.option_value));
              }} />
            <label className="form-check-label">{o.text}</label>
          </div>
        ))}
      </div>
    );
  }

  if (control === 'number') {
    return (
      <div>
        <label className="form-label">{question.question_text}{question.is_required && ' *'}</label>
        {question.help_text && <div className="form-text mb-1">{question.help_text}</div>}
        <input type="number" className="form-control"
          placeholder={question.placeholder_text || ''}
          value={value ?? ''}
          onChange={e => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
      </div>
    );
  }

  if (control === 'input') {
    return (
      <div>
        <label className="form-label">{question.question_text}{question.is_required && ' *'}</label>
        {question.help_text && <div className="form-text mb-1">{question.help_text}</div>}
        <input type="text" className="form-control"
          placeholder={question.placeholder_text || ''}
          value={value || ''}
          onChange={e => onChange(e.target.value)} />
      </div>
    );
  }

  // Default (control 'textarea' y la CAÍDA de todo lo que no se sepa pintar): área de texto.
  return (
    <div>
      <label className="form-label">{question.question_text}{question.is_required && ' *'}</label>
      {question.help_text && <div className="form-text mb-1">{question.help_text}</div>}
      <textarea className="form-control" rows={3}
        placeholder={question.placeholder_text || ''}
        value={value || ''}
        onChange={e => onChange(e.target.value)} />
    </div>
  );
}

function formatReadOnlyValue(question, value, t = s => s) {
  if (value === null || value === undefined || value === '') return '';
  // ③51 — el MISMO resolvedor que elige el control: cómo se muestra una respuesta guardada y
  // con qué se contestó son la misma pregunta. Dos criterios aquí divergirían (una pregunta
  // declarada de casillas mostraría su lista sin unir).
  const control = controlDeLaPregunta(question);

  if (control === 'switch') {
    return t(valorDeSiNo(value) ? 'yes' : 'no');
  }

  if (control === 'radio_or_select') {
    const opt = (question.options || []).find(o => o.option_value === value);
    return opt ? opt.text : String(value);
  }

  if (control === 'checkboxes') {
    return opcionesMarcadas(value)
      .map(v => {
        const opt = (question.options || []).find(o => o.option_value === v);
        return opt ? opt.text : v;
      })
      .join(', ');
  }

  return String(value);
}

export { QuestionField, formatReadOnlyValue };
