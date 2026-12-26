import { opcionesMarcadas } from '../../lib/respuestaGuardada.js';
import { anosCumplidos } from '../../lib/fechaDeNacimiento.js';

/**
 * QbSetRenderer — conditions helper (DL-Q05 §5 qb-render).
 *
 * Evaluator compartido por wizard, KMS qb-admin preview, annual quality forms,
 * pedagogic intake.
 *
 * Shape PLANO nuevo (backend `qbExpandCondition_` aplana el polimorfismo
 * groups → items → conditions atómicas → dimensions a este shape):
 *   { kind: 'AGE',             operator, value }          // la edad, en años CUMPLIDOS
 *   { kind: 'PARENT_ANSWER',   parent_question_code: <string>, operator, value }
 *   { kind: 'INITIATOR_EMAIL', operator, value: <string> }
 *   { kind: 'GROUP',           operator: 'OR'|'NOT', members: [[…], […]] }  // cada miembro, con AND
 *   { kind: 'UNKNOWN', dimension_code, operator, value }   // permissive — nunca oculta
 *
 * Shape LEGACY (backward-compat con consumidores antiguos):
 *   { condition_operator: 'age_gte', condition_value: <number> }
 *   { condition_operator: 'eq',      condition_value: '<question_id>:<expected>' }
 *
 * Semántica: el array `conditions` se evalúa con AND implícito — la pregunta se
 * muestra sólo si TODAS se cumplen. Operadores/kinds desconocidos → permissive
 * (true) para no ocultar una pregunta por un typo del catálogo. EXCEPCIÓN
 * deliberada: PARENT_ANSWER con parent sin responder devuelve false (la
 * bifurcación condicional no debe aparecer hasta que el padre se responda).
 *
 * ⛔ Es la MISMA cuenta que `qb_core_veredicto_` / `qb_core_opera_` del KMS (`kms-server/qb/qb-core.gs`),
 * con la que la ficha de la solicitud dice qué preguntas proceden: se cambian los dos o ninguno.
 * Red: `scripts/servidor/una-pregunta-condicionada-se-ve-cuando-toca.mjs`.
 *
 * @param {Object} question                     pregunta enriquecida (con .conditions)
 * @param {Object} person                       persona en scope (date_of_birth para AGE)
 * @param {Object} responses                    map `${question_id}__${personKey}` → valor
 * @param {string} personKey                    clave de la persona/grupo en `responses`
 * @param {Object} [ctx]                         lo compone `contextoDeCondiciones` (`piezas.js`)
 * @param {Object} [ctx.codeToId]                question_code → question_id (PARENT_ANSWER)
 * @param {Object} [ctx.opcionesDe]              question_code → opciones, si se contesta con casillas
 * @param {Object} [ctx.deLaSolicitud]           question_code → true si la contesta la solicitud entera
 * @param {string} [ctx.groupId]                 la clave de lo que contesta la solicitud entera
 * @param {string} [ctx.initiatorEmail]          email del iniciador (INITIATOR_EMAIL)
 */
export function meetsConditions(question, person, responses, personKey, ctx = {}) {
  if (!question?.conditions?.length) return true;
  const scope = { ...ctx, person, responses, personKey };

  return question.conditions.every(c => {
    if (!c) return true;

    // ── Shape PLANO nuevo ────────────────────────────────────────────────────
    if (c.kind) {
      const dice = veredicto(c, scope);
      return dice !== 'NO' && dice !== 'PENDIENTE';
    }

    // ── Shape LEGACY (backward-compat) ───────────────────────────────────────
    if (c.condition_operator === 'age_gte' && person?.date_of_birth) {
      return anosCumplidos(person.date_of_birth) >= parseFloat(c.condition_value || 0);
    }
    if (c.condition_operator === 'eq' && c.condition_value) {
      const [refQid, expectedVal] = String(c.condition_value).split(':');
      const actual = responses && responses[`${refQid}__${personKey}`];
      return String(actual) === expectedVal || actual === (expectedVal === 'true');
    }
    // Operador legacy desconocido → permissive.
    return true;
  });
}

// ─── Internal ────────────────────────────────────────────────────────────────

/**
 * Lo que dice UNA condición. Son cuatro respuestas, no dos: 'SI' · 'NO' · 'PENDIENTE' (depende de una
 * pregunta sin contestar: todavía no se enseña) · 'NO_CONSTA' (no se puede evaluar: se enseña).
 * Las dos últimas no se dan la vuelta con un «NO»: negar lo que no se sabe no lo aclara.
 */
function veredicto(c, scope) {
  if (!c) return 'NO_CONSTA';
  const op = String(c.operator || '').toUpperCase();
  const decir = cumple => (cumple === null ? 'NO_CONSTA' : cumple ? 'SI' : 'NO');

  switch (c.kind) {
    case 'GROUP': {
      const miembros = (c.members || []).map(m => primero((m || []).map(x => veredicto(x, scope)),
        ['NO', 'PENDIENTE', 'NO_CONSTA', 'SI']));
      if (op === 'NOT') {
        // Un «NO» lo es de UNA cosa.
        if (miembros.length !== 1) return 'NO_CONSTA';
        return miembros[0] === 'SI' ? 'NO' : miembros[0] === 'NO' ? 'SI' : miembros[0];
      }
      return op === 'OR' ? primero(miembros, ['SI', 'NO_CONSTA', 'PENDIENTE', 'NO']) : 'NO_CONSTA';
    }

    case 'AGE': {
      const age = anosCumplidos(scope.person?.date_of_birth);
      // Sin edad no se puede evaluar → permissive (no blanquea).
      if (age === null || !/^(EQ|NEQ|GTE?|LTE?|IN|NOT_IN|BETWEEN)$/.test(op)) return 'NO_CONSTA';
      let esperada = c.value;
      if (op === 'BETWEEN' && !Array.isArray(esperada)) esperada = [c.value_min, c.value_max];
      if (op === 'EQ' || op === 'NEQ') {
        if (Number.isNaN(parseFloat(esperada))) return 'NO_CONSTA';
        esperada = Math.floor(parseFloat(esperada));
      }
      return decir(opera(op, [age], esperada));
    }

    case 'PARENT_ANSWER': {
      const code = c.parent_question_code;
      const parentId = (scope.codeToId || {})[code];
      // Una pregunta de la solicitud se contesta UNA vez, también cuando de ella cuelga una por hijo.
      const quien = (scope.deLaSolicitud || {})[code] && scope.groupId ? scope.groupId : scope.personKey;
      const actual = parentId && scope.responses ? scope.responses[`${parentId}__${quien}`] : undefined;
      const opciones = (scope.opcionesDe || {})[code];
      const valores = opciones || Array.isArray(actual) ? opcionesMarcadas(actual, opciones)
        : (actual !== undefined && actual !== null && actual !== '' ? [actual] : []);
      if (op === 'IS_NULL')     return decir(!valores.length);
      if (op === 'IS_NOT_NULL') return valores.length ? 'SI' : 'PENDIENTE';
      // Parent sin responder → la bifurcación NO aparece todavía.
      const r = opera(op, valores, c.value);
      return r !== null && !valores.length ? 'PENDIENTE' : decir(r);
    }

    case 'INITIATOR_EMAIL': {
      const norma = v => String(v == null ? '' : v).trim().toLowerCase();
      if (!/^(EQ|NEQ|IN|NOT_IN)$/.test(op)) return 'NO_CONSTA';
      return decir(opera(op, [norma(scope.initiatorEmail)], Array.isArray(c.value) ? c.value.map(norma) : norma(c.value)));
    }

    case 'UNKNOWN':
    default:
      // Dimensión no soportada → permissive (nunca oculta por desconocimiento).
      return 'NO_CONSTA';
  }
}

/** De varios veredictos, el que más pesa según `orden`. */
function primero(veredictos, orden) {
  return orden.find(x => veredictos.includes(x)) || 'NO_CONSTA';
}

/**
 * ¿Cumple alguno de estos valores? Es una LISTA porque unas casillas tienen varias respuestas;
 * «no es X» y «no está entre» exigen que no lo sea NINGUNA. `null` = no se puede contestar.
 */
function opera(op, valores, esperado) {
  const es = v => compareAnswer(v, esperado);
  const esta = v => esperado.some(e => compareAnswer(v, e));
  switch (op) {
    case 'EQ':       return valores.some(es);
    case 'NEQ':      return !valores.some(es);
    case 'IN':       return Array.isArray(esperado) ? valores.some(esta) : null;
    case 'NOT_IN':   return Array.isArray(esperado) ? !valores.some(esta) : null;
    case 'CONTAINS': return valores.some(v => String(v).includes(String(esperado)));
    case 'GT': case 'GTE': case 'LT': case 'LTE': {
      if (ordena(esperado, esperado) === null) return null;
      return valores.some(v => {
        const r = ordena(v, esperado);
        return r !== null && (op === 'GT' ? r > 0 : op === 'GTE' ? r >= 0 : op === 'LT' ? r < 0 : r <= 0);
      });
    }
    case 'BETWEEN': {
      // Un extremo que no se lee no acota; sin ninguno de los dos no hay nada que comparar.
      const [lo, hi] = Array.isArray(esperado) ? esperado : [];
      const hayLo = ordena(lo, lo) !== null, hayHi = ordena(hi, hi) !== null;
      if (!hayLo && !hayHi) return null;
      return valores.some(v => (!hayLo || opera('GTE', [v], lo)) && (!hayHi || opera('LTE', [v], hi)));
    }
    default: return null;
  }
}

/** Cuál va antes: dos números o dos días (`AAAA-MM-DD`). `null` si no son comparables. */
function ordena(a, b) {
  const numero = v => typeof v !== 'boolean' && v != null && String(v).trim() !== '' && Number.isFinite(Number(v));
  if (numero(a) && numero(b)) return Number(a) - Number(b);
  const dia = v => /^\d{4}-\d{2}-\d{2}/.test(String(v));
  if (!dia(a) || !dia(b)) return null;
  const x = String(a).slice(0, 10), y = String(b).slice(0, 10);
  return x < y ? -1 : (x > y ? 1 : 0);
}

function compareAnswer(actual, expected) {
  if (typeof expected === 'boolean') {
    if (typeof actual === 'boolean') return actual === expected;
    return String(actual).toLowerCase() === String(expected);
  }
  return String(actual) === String(expected);
}
