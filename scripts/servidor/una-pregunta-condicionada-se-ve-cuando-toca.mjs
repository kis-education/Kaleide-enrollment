#!/usr/bin/env node
/**
 * UNA PREGUNTA CON CONDICIÓN SE VE CUANDO TOCA — control que EJECUTA el evaluador del asistente.
 *
 * La edad se comparaba con decimales, así que «entre 3 y 11 años» dejaba fuera a quien ya había cumplido
 * once; un grupo «O» o «NO» se leía como «Y»; y con dos casillas marcadas, la pregunta que colgaba de una
 * de ellas no salía.
 *
 * Ejecuta `conditions.js`, `piezas.js`, `respuestaGuardada.js` y `fechaDeNacimiento.js` REALES, por
 * `contextoDeCondiciones` y `meetsConditions`, que es como los pide el cuestionario. Afirma los casos de
 * abajo —los mismos que el control de este nombre del KMS, porque es la misma cuenta— y que una pregunta
 * por hijo que cuelga de una de la solicitud se ve. En pantalla, el recorrido
 * `una-obligatoria-se-contesta`. Lleva sus roturas dentro. Última línea: `VEREDICTO: …`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'frontend', 'src');
const FICHEROS = { cond: 'shared/QbSetRenderer/conditions.js', piezas: 'shared/QbSetRenderer/piezas.js',
  resp: 'lib/respuestaGuardada.js', edad: 'lib/fechaDeNacimiento.js', palabras: 'lib/palabrasDelTexto.js' };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'condiciones-'));

// ⛔ Los MISMOS casos están en el control de este nombre del otro repositorio: se cambian los dos.
// [qué, condiciones, respuestas, ¿se ve?] — M casillas · P una opción · B sí/no · N número · F fecha.
const r = (code, operator, value) => ({ kind: 'PARENT_ANSWER', parent_question_code: code, operator, value });
const o = (...members) => ({ kind: 'GROUP', operator: 'OR', members });
const no = (...m) => ({ kind: 'GROUP', operator: 'NOT', members: [m] });
const RARA = { kind: 'UNKNOWN', operator: 'EQ', value: 1 };
const CASOS = [
  ['sin condiciones', [], {}, true],
  ['es la opción', [r('P', 'EQ', 'a')], { P: 'a' }, true], ['es otra', [r('P', 'EQ', 'a')], { P: 'b' }, false],
  ['sin contestar', [r('P', 'EQ', 'a')], {}, false], ['«no es», sin contestar', [r('P', 'NEQ', 'a')], {}, false],
  ['«no es»', [r('P', 'NEQ', 'a')], { P: 'b' }, true], ['las dos', [r('P', 'EQ', 'a'), r('B', 'EQ', true)], { P: 'a', B: 'false' }, false],
  ['un sí guardado', [r('B', 'EQ', true)], { B: 'true' }, true], ['un no en vivo', [r('B', 'EQ', true)], { B: false }, false],
  ['un texto con comas no son casillas', [r('P', 'EQ', 'a')], { P: 'a,c' }, false],
  ['casillas: la marcó con otra', [r('M', 'EQ', 'a')], { M: 'a,c' }, true],
  ['casillas: una con coma', [r('M', 'EQ', 'Lunes, miércoles')], { M: 'a,Lunes, miércoles' }, true],
  ['casillas: no la marcó', [r('M', 'EQ', 'a')], { M: 'c' }, false],
  ['casillas: «no es», y la marcó con otra', [r('M', 'NEQ', 'a')], { M: 'a,c' }, false],
  ['casillas: «no es»', [r('M', 'NEQ', 'a')], { M: 'c' }, true], ['casillas vacías', [r('M', 'NEQ', 'a')], { M: '' }, false],
  ['casillas en vivo', [r('M', 'EQ', 'a')], { M: ['c', 'a'] }, true], ['casillas en vivo, ninguna', [r('M', 'NEQ', 'a')], { M: [] }, false],
  ['está entre', [r('P', 'IN', ['a', 'b'])], { P: 'b' }, true], ['no está entre', [r('P', 'IN', ['a', 'b'])], { P: 'c' }, false],
  ['ninguna de', [r('M', 'NOT_IN', ['a', 'b'])], { M: 'c' }, true], ['alguna de', [r('M', 'NOT_IN', ['a', 'b'])], { M: 'c,a' }, false],
  ['«entre» sin lista no oculta', [r('P', 'IN', 'a')], { P: 'c' }, true],
  ['mayor que', [r('N', 'GT', 3)], { N: '10' }, true], ['no mayor que', [r('N', 'GT', 3)], { N: '3' }, false],
  ['menor que', [r('N', 'LT', 3)], { N: 10 }, false], ['menor o igual', [r('N', 'LTE', 3)], { N: 3 }, true],
  ['entre dos números', [r('N', 'BETWEEN', [2, 4])], { N: '5' }, false], ['un texto no es menor que un número', [r('N', 'LT', 3)], { N: 'x' }, false],
  ['un día posterior', [r('F', 'GTE', '2026-02-01')], { F: '2026-10-01' }, true], ['un día anterior', [r('F', 'GTE', '2026-02-01')], { F: '2026-01-31' }, false],
  ['contiene', [r('P', 'CONTAINS', 'uev')], { P: 'huevo' }, true], ['no contiene', [r('P', 'CONTAINS', 'uev')], { P: 'leche' }, false],
  ['vacía', [r('P', 'IS_NULL')], {}, true], ['no vacía', [r('P', 'IS_NULL')], { P: 'a' }, false],
  ['contestada', [r('P', 'IS_NOT_NULL')], { P: 'a' }, true], ['no contestada', [r('P', 'IS_NOT_NULL')], {}, false],
  ['un operador que no conoce no oculta', [r('P', 'RARO', 'a')], {}, true],
  ['«O»: la primera', [o([r('P', 'EQ', 'a')], [r('P', 'EQ', 'b')])], { P: 'a' }, true],
  ['«O»: la segunda', [o([r('P', 'EQ', 'a')], [r('P', 'EQ', 'b')])], { P: 'b' }, true],
  ['«O»: ninguna', [o([r('P', 'EQ', 'a')], [r('P', 'EQ', 'b')])], { P: 'c' }, false],
  ['«O»: sin contestar', [o([r('P', 'EQ', 'a')], [r('B', 'EQ', true)])], {}, false],
  ['«O»: una basta aunque falte otra', [o([r('P', 'EQ', 'a')], [r('B', 'EQ', true)])], { B: true }, true],
  ['«O» con una «Y» dentro', [o([r('P', 'EQ', 'a'), r('B', 'EQ', true)], [r('N', 'EQ', 1)])], { P: 'a', B: false, N: 2 }, false],
  ['«O» con algo que no conoce no oculta', [o([r('P', 'EQ', 'a')], [RARA])], { P: 'b' }, true],
  ['«NO»', [no(r('P', 'EQ', 'a'))], { P: 'b' }, true], ['«NO», y lo es', [no(r('P', 'EQ', 'a'))], { P: 'a' }, false],
  ['«NO», sin contestar', [no(r('P', 'EQ', 'a'))], {}, false], ['«NO» de algo que no conoce no oculta', [no(RARA)], {}, true],
  ['«NO» de una «O»', [no(o([r('P', 'EQ', 'a')], [r('P', 'EQ', 'b')]))], { P: 'b' }, false],
  ['correo', [{ kind: 'INITIATOR_EMAIL', operator: 'EQ', value: 'A@x.invalid ' }], {}, true],
  ['otro correo', [{ kind: 'INITIATOR_EMAIL', operator: 'EQ', value: 'b@x.invalid' }], {}, false],
];
// Edad: [qué, años, meses y días que hace que nació, condiciones, ¿se ve?]
const edad = (operator, value) => ({ kind: 'AGE', operator, value });
const DE_3_A_11 = [edad('GTE', 3), edad('LTE', 11)];
const EDADES = [
  ['once años y medio, «de 3 a 11»', 11, 6, 0, DE_3_A_11, true], ['doce cumplidos hoy', 12, 0, 0, DE_3_A_11, false],
  ['once, la víspera de los doce', 11, 11, 27, DE_3_A_11, true],
  ['tres cumplidos hoy', 3, 0, 0, DE_3_A_11, true], ['siete cumplidos hoy', 7, 0, 0, [edad('GTE', 7)], true],
  ['seis y once meses', 6, 11, 0, [edad('GTE', 7)], false], ['menor de 3, con dos y medio', 2, 6, 0, [edad('LT', 3)], true],
  ['menor de 3, con tres', 3, 0, 1, [edad('LT', 3)], false], ['mayor de 3, con tres y medio', 3, 6, 0, [edad('GT', 3)], false],
  ['tiene 5', 5, 6, 0, [edad('EQ', 5)], true], ['tiene 4 o 5', 6, 1, 0, [edad('IN', [4, 5])], false],
  ['entre dos, sin partir', 11, 6, 0, [edad('BETWEEN', [3, 11])], true],
  ['sin fecha no oculta', null, 0, 0, DE_3_A_11, true],
];
const nacio = (a, m, d) => {
  if (a === null) return null;
  const h = new Date(), f = new Date(h.getFullYear() - a, h.getMonth() - m, Math.min(h.getDate(), 28) - d);
  return [f.getFullYear(), f.getMonth() + 1, f.getDate()].map((x) => String(x).padStart(2, '0')).join('-');
};

const pregunta = (code, ui_widget, valores = [], mas = {}) => ({ question: { question_id: 'id' + code, question_code: code, ui_widget,
  audience_category_id: 'participant', options: valores.map((option_value) => ({ option_value })), ...mas } });
const SETS = [{ items: [pregunta('M', 'checkboxes', ['a', 'Lunes, miércoles', 'c']), pregunta('P', 'radio_or_select', ['a', 'b', 'c']),
  pregunta('B', 'switch'), pregunta('N', 'input'), pregunta('F', 'input'), pregunta('G', 'switch', [], { audience_category_id: null })] }];

let vuelta = 0, total = 0;
async function medir(retoques = []) {
  const raiz = path.join(TMP, String(++vuelta));
  for (const [k, rel] of Object.entries(FICHEROS)) {
    let t = fs.readFileSync(path.join(SRC, rel), 'utf8');
    for (const [cual, de, a] of retoques) {
      if (cual !== k) continue;
      if (!t.includes(de)) throw new Error(`la rotura no encuentra su texto: ${de.slice(0, 60)}`);
      t = t.replace(de, a);
    }
    fs.mkdirSync(path.dirname(path.join(raiz, rel)), { recursive: true });
    fs.writeFileSync(path.join(raiz, rel), t);
  }
  fs.writeFileSync(path.join(raiz, 'package.json'), '{"type":"module"}');
  const { meetsConditions } = await import(pathToFileURL(path.join(raiz, FICHEROS.cond)).href);
  const { contextoDeCondiciones } = await import(pathToFileURL(path.join(raiz, FICHEROS.piezas)).href);
  if (!meetsConditions || !contextoDeCondiciones) throw new Error('MEDICIÓN CIEGA: ya no existe el evaluador');
  const ctx = contextoDeCondiciones(SETS, 'a@X.invalid', 'g');
  const fallos = [];
  const es = (que, conditions, nacimiento, resp, espera) => {
    total++;
    if (meetsConditions({ conditions }, { date_of_birth: nacimiento }, resp, 'h', ctx) !== espera) fallos.push(`${que}: ${espera ? 'NO se ve' : 'se ve'}`);
  };
  const deH = (x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [`id${k}__h`, v]));
  for (const [que, c, resp, espera] of CASOS) es(que, c, null, deH(resp), espera);
  for (const [que, a, m, d, c, espera] of EDADES) es(que, c, nacio(a, m, d), {}, espera);
  es('cuelga de una de la solicitud', [r('G', 'EQ', true)], null, { idG__g: 'true' }, true);
  es('cuelga de una de la solicitud, sin contestar', [r('G', 'EQ', true)], null, { idG__h: 'true' }, false);
  return fallos;
}

const ROTURAS = [
  ['la edad vuelve a llevar decimales', [['edad', 'return ahora.getFullYear() - Number(f[1]) - (antes ? 1 : 0);', 'return (ahora - new Date(valor)) / (365.25 * 864e5);']], /once años y medio, «de 3 a 11»/],
  ['un «O» se lee como «Y»', [['cond', "primero(miembros, ['SI', 'NO_CONSTA', 'PENDIENTE', 'NO'])", "primero(miembros, ['NO', 'PENDIENTE', 'NO_CONSTA', 'SI'])"]], /«O»: la primera/],
  ['un «NO» enseña lo que falta por contestar', [['cond', "miembros[0] === 'NO' ? 'SI' : miembros[0]", "'SI'"]], /«NO», sin contestar/],
  ['las casillas se comparan enteras', [['cond', 'opciones || Array.isArray(actual) ? opcionesMarcadas(actual, opciones)', 'false ? []']], /la marcó con otra/],
  ['las casillas se parten sin mirar sus opciones', [['piezas', "opcionesDe[q.question_code] = q.options || []", "opcionesDe[q.question_code] = []"]], /una con coma/],
  ['lo de la solicitud se busca en el hijo', [['piezas', 'deLaSolicitud[q.question_code] = true', 'void 0']], /cuelga de una de la solicitud:/],
  ['«menor que» deja de leerse', [['cond', "case 'LTE': {", "case 'LTE': { if (op === 'LT') return null;"]], /menor de 3, con tres/],
];

let rojo = null;
try {
  const fallos = await medir();
  const propias = total;
  fallos.forEach((x) => console.log('✗ ' + x));
  rojo = fallos[0] || null;
  for (const [n, retoques, espera] of ROTURAS) {
    const f = await medir(retoques);
    const ok = f.some((x) => espera.test(x));
    console.log(`${ok ? '✓' : '✗'} rotura «${n}»: ${ok ? 'la nombra' : 'NO la nombra — ' + f.join(' · ')}`);
    if (!ok) rojo = rojo || `la rotura «${n}» no se nombra`;
  }
  let ciega = false;
  try { await medir([['cond', 'export function meetsConditions', 'export function otra']]); } catch { ciega = true; }
  if (!ciega) rojo = rojo || 'sin evaluador no sale MEDICIÓN CIEGA';
  if (!rojo) console.log(`VEREDICTO: VERDE — ${propias} afirmaciones, ${ROTURAS.length + 1} roturas demostradas: una pregunta con condición se ve cuando toca`);
} catch (e) { rojo = `error al medir: ${e.message}`; } finally { fs.rmSync(TMP, { recursive: true, force: true }); }
if (rojo) { console.log(`VEREDICTO: ROJO — ${rojo}`); process.exitCode = 1; }
