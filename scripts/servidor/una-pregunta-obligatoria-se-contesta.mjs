#!/usr/bin/env node
/**
 * UNA PREGUNTA OBLIGATORIA DEL CUESTIONARIO SE CONTESTA ANTES DE SEGUIR Y ANTES DE ENVIAR.
 *
 * El colegio declara una pregunta como obligatoria y el asistente solo le ponía un asterisco: se podía
 * continuar y enviar la solicitud sin contestarla, y nadie se enteraba.
 *
 * Ejecuta `frontend/src/shared/QbSetRenderer/piezas.js` REAL. Afirma: falta la que se ve y no se ha
 * contestado, una por hijo y con su nombre · un «No», un cero y lo guardado como texto SON respuestas ·
 * no se exige lo que nadie puede contestar (la que su condición esconde, una lista sin opciones) · lo
 * contestado antes de que el KMS dé su identificador a la persona sigue siendo suyo. Que el paso 5 y el
 * paso 7 lo pidan, por líneas. En pantalla lo mide el recorrido `una-obligatoria-se-contesta`.
 */
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'frontend', 'src')
const PIEZAS = 'shared/QbSetRenderer/piezas.js'
const fuente = readFileSync(join(SRC, PIEZAS), 'utf8')
const paso5 = readFileSync(join(SRC, 'pages/steps/Step5Questions.jsx'), 'utf8')
const paso7 = readFileSync(join(SRC, 'pages/steps/Step7Review.jsx'), 'utf8')

const tmp = mkdtempSync(join(tmpdir(), 'obligatorias-'))
let n = 0
let afirmaciones = 0
async function cargar(texto) {
  const raiz = join(tmp, String(++n))
  mkdirSync(join(raiz, 'shared/QbSetRenderer'), { recursive: true })
  mkdirSync(join(raiz, 'lib'), { recursive: true })
  writeFileSync(join(raiz, 'package.json'), '{"type":"module"}')
  cpSync(join(SRC, 'shared/QbSetRenderer/conditions.js'), join(raiz, 'shared/QbSetRenderer/conditions.js'))
  cpSync(join(SRC, 'lib/respuestaGuardada.js'), join(raiz, 'lib/respuestaGuardada.js'))
  cpSync(join(SRC, 'lib/palabrasDelTexto.js'), join(raiz, 'lib/palabrasDelTexto.js'))
  cpSync(join(SRC, 'lib/fechaDeNacimiento.js'), join(raiz, 'lib/fechaDeNacimiento.js'))
  writeFileSync(join(raiz, PIEZAS), texto)
  return import(pathToFileURL(join(raiz, PIEZAS)).href)
}

const q = (id, mas = {}) => ({ question: { question_id: id, question_code: id.toUpperCase(), question_text: id,
  ui_widget: 'switch', is_required: true, audience_category_id: null, options: [], conditions: [], ...mas } })
const HIJOS = [
  { person_type_id: 'applicant', person_id: 'h1', _uid: 'u1', first_name: 'Uno' },
  { person_type_id: 'applicant', person_id: 'h2', first_name: 'Dos' },
  { person_type_id: 'guardian', person_id: 't1', first_name: 'Tutor' },
]

async function comprobar(texto) {
  const malas = []
  const M = await cargar(texto)
  if (typeof M.obligatoriasSinContestar !== 'function') return ['MEDICIÓN CIEGA: ya no existe obligatoriasSinContestar']
  const de = (items, responses, persons = HIJOS) => M.obligatoriasSinContestar({
    sets: [{ set_id: 's', items }], responses, persons, groupId: 'g', initiatorEmail: '' })
  const claves = (...a) => de(...a).map(f => f.key).join(',')
  const es = (que, hay, espero) => { afirmaciones++; if (hay !== espero) malas.push(`${que}: esperaba «${espero}» y sale «${hay}»`) }

  const porHijo = [q('a', { audience_category_id: 'participant' })]
  es('una por hijo', claves(porHijo, {}), 'a__h1,a__h2')
  es('dice de quién es', de(porHijo, {}).map(f => f.nombre).join(','), 'Uno,Dos')
  es('contestada por un hermano, falta la del otro', claves(porHijo, { a__h1: true }), 'a__h2')
  es('un «No» es una respuesta', claves([q('a')], { a__g: false }), '')
  es('un «No» guardado como texto también', claves([q('a')], { a__g: 'false' }), '')
  es('un cero es una respuesta', claves([q('a', { ui_widget: null, response_type_code: 'NUMBER' })], { a__g: 0 }), '')
  es('un espacio no lo es', claves([q('a', { ui_widget: 'input' })], { a__g: '  ' }), 'a__g')
  es('una opcional no falta nunca', claves([q('a', { is_required: false })], {}), '')
  const opc = [{ option_id: 'o', option_value: 'x', text: 'X' }]
  es('casillas desmarcadas faltan', claves([q('a', { ui_widget: 'checkboxes', options: opc })], { a__g: [] }), 'a__g')
  es('casillas guardadas como texto valen', claves([q('a', { ui_widget: 'checkboxes', options: opc })], { a__g: 'x' }), '')
  es('una lista sin opciones no se exige', claves([q('a', { ui_widget: 'radio_or_select' })], {}), '')
  const hija = q('b', { conditions: [{ kind: 'PARENT_ANSWER', parent_question_code: 'A', operator: 'EQ', value: true }] })
  es('la que no se ve no se exige', claves([q('a'), hija], { a__g: false }), '')
  es('al verse, sí', claves([q('a'), hija], { a__g: true }), 'b__g')
  es('lo contestado con el identificador del navegador sigue siendo suyo', claves(porHijo, { a__u1: true, a__h2: true }), '')
  es('y se guarda con el definitivo',
    JSON.stringify(M.respuestasDeCadaCual({ sets: [], responses: { a__u1: true }, persons: HIJOS, groupId: null })), '{"a__h1":true}')
  es('sin persona nueva no se toca nada',
    JSON.stringify(M.respuestasDeCadaCual({ sets: [], responses: { a__h2: 'x' }, persons: HIJOS, groupId: null })), '{"a__h2":"x"}')
  return malas
}

function comprobarPantallas(p5, p7) {
  const malas = []
  afirmaciones += 2
  if (!/if \(puedeContestar && \(faltan\.length[^)]*\)\) \{[\s\S]{0,200}?return;/.test(p5)) malas.push('el paso 5 ya no se detiene con obligatorias sin contestar')
  if (!/if \(obligatoriasQueFaltan\.length\) \{[\s\S]{0,160}?return;/.test(p7)) malas.push('el paso 7 ya no se detiene al enviar')
  return malas
}

const fallos = [...await comprobar(fuente), ...comprobarPantallas(paso5, paso7)]
const propias = afirmaciones

const ROTURAS = [
  ['se ignora lo obligatorio', "if (!q.is_required ||", "if (true ||"],
  ['un «No» deja de ser respuesta', "if (valor === undefined || valor === null) return true;", "if (!valor || valor === 'false') return true;"],
  ['se exige una lista sin opciones', "|| !sePuedeContestar_(q)) return;", ") return;"],
  ['se exige la que no se ve', "if (!meetsConditions(q, null, respuestasEfectivas, groupId, condCtx)) return;", ""],
  ['se pierde lo del identificador del navegador', "const responses = deSuPersona_(tecleadas, persons);", "const responses = tecleadas;"],
]
for (const [nombre, a, b] of ROTURAS) {
  if (fuente.split(a).length !== 2) { fallos.push(`MEDICIÓN CIEGA: no encuentro dónde romper «${nombre}»`); continue }
  const r = await comprobar(fuente.replace(a, b)).catch(e => [String(e)])
  if (!r.length) fallos.push(`la rotura «${nombre}» no se nota`)
}
for (const [nombre, p5, p7] of [
  ['el paso 5 deja pasar', paso5.replace('puedeContestar && (faltan.length || pasadas.length)', 'false'), paso7],
  ['el paso 7 envía igual', paso5, paso7.replace('if (obligatoriasQueFaltan.length)', 'if (false)')],
]) if (!comprobarPantallas(p5, p7).length) fallos.push(`la rotura «${nombre}» no se nota`)

rmSync(tmp, { recursive: true, force: true })
fallos.forEach(f => console.log('✗ ' + f))
console.log(fallos.length ? `VEREDICTO: ROJO — ${fallos[0]}` : `VEREDICTO: VERDE — ${propias} afirmaciones, ${ROTURAS.length + 2} roturas demostradas`)
process.exit(fallos.length ? 1 : 0)
