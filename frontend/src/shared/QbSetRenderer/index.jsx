import { useEffect } from 'react';
import { meetsConditions } from './conditions';
import CabeceraDeSujeto from '../CabeceraDeSujeto';
import * as log from '../../logger';
import { valorDeSiNo, opcionesMarcadas } from '../../lib/respuestaGuardada';
import {
  repeatOverPersonType, respuestasDeCadaCual, contextoDeCondiciones, piezasDelConjunto_, controlDeLaPregunta,
  topeDeLaPregunta,
} from './piezas';
import { palabrasDelTexto } from '../../lib/palabrasDelTexto';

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
 *   sinContestar Set    Claves de las obligatorias que faltan: se señalan bajo su pregunta.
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
  sinContestar,
}) {
  const applicants = persons.filter(p => p.person_type_id === 'applicant');
  const guardians  = persons.filter(p => p.person_type_id === 'guardian');


  // Lo que se pinta y lo que decide si una pregunta se ve miran EXACTAMENTE lo mismo.
  const respuestasEfectivas = respuestasDeCadaCual({ sets, responses, persons, groupId });
  const condCtx = contextoDeCondiciones(sets, initiatorEmail, groupId);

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
        falta={!!(sinContestar && sinContestar.has(pieza.key))}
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
          falta={!!(sinContestar && sinContestar.has(key))}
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

// ─── Internal: single input renderer ─────────────────────────────────────────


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
function QuestionField({ falta = false, ...props }) {
  const { t = s => s } = props;
  if (!falta) return <CampoDeLaPregunta {...props} />;
  return (
    <div data-e2e="obligatoria-sin-contestar">
      <CampoDeLaPregunta {...props} />
      <div className="field-error">{t('step5.required_one')}</div>
    </div>
  );
}

/** Cuántas palabras lleva de las que admite el colegio. Avisa mientras se escribe; no corta lo escrito. */
function CuentaDePalabras({ question, value, t }) {
  const tope = topeDeLaPregunta(question);
  if (!tope) return null;
  const n = palabrasDelTexto(value);
  const pasa = n > tope;
  return (
    <div data-e2e={pasa ? 'pasa-del-tope' : 'cuenta-de-palabras'} className={pasa ? 'field-error' : 'form-text'}>
      {t(pasa ? 'step5.words_over' : 'step5.words', { n, tope })}
    </div>
  );
}

function CampoDeLaPregunta({ question, value, onChange, readOnly, respondentKey, t = s => s }) {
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
              <label key={o.option_id} className="form-check" style={{ cursor: 'pointer' }}>
                <input type="radio" className="form-check-input"
                  name={`q_${question.question_id}__${respondentKey}`}
                  checked={value === o.option_value}
                  onChange={() => onChange(o.option_value)} />
                <span className="form-check-label">{o.text}</span>
              </label>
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
    const sel = opcionesMarcadas(value, question.options);
    return (
      <div>
        <label className="form-label">{question.question_text}{question.is_required && ' *'}</label>
        {question.help_text && <div className="form-text mb-1">{question.help_text}</div>}
        {(question.options || []).map(o => (
          <label key={o.option_id} className="form-check" style={{ cursor: 'pointer' }}>
            <input type="checkbox" className="form-check-input"
              checked={sel.includes(o.option_value)}
              onChange={e => {
                if (e.target.checked) onChange([...sel, o.option_value]);
                else onChange(sel.filter(v => v !== o.option_value));
              }} />
            <span className="form-check-label">{o.text}</span>
          </label>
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
        <CuentaDePalabras question={question} value={value} t={t} />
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
      <CuentaDePalabras question={question} value={value} t={t} />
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
    return opcionesMarcadas(value, question.options)
      .map(v => {
        const opt = (question.options || []).find(o => o.option_value === v);
        return opt ? opt.text : v;
      })
      .join(', ');
  }

  return String(value);
}

export { QuestionField, formatReadOnlyValue };
