#!/usr/bin/env node
/**
 * EL TOPE DE PALABRAS QUE DECLARA EL COLEGIO EN UNA PREGUNTA SE RESPETA EN EL ASISTENTE.
 *
 * El KMS lo manda (`max_words`) y el asistente lo tiraba al traducir el catálogo: se podía escribir y
 * enviar una respuesta de cualquier largo, y en el KMS esa misma pregunta sí la rechaza.
 *
 * EJECUTA `fetchQuestions_adaptKmsResponse_` de `backend/Code.js`, `lib/palabrasDelTexto.js` y
 * `QbSetRenderer/piezas.js` REALES. Afirma: el tope llega · se cuentan palabras como las cuenta el KMS
 * (y, si el repositorio del KMS está al lado, contra su función real) · la que se pasa se dice una vez
 * por persona, con cuántas lleva · no se mira la que no se ve ni la que no se contesta escribiendo.
 * Que los pasos 5 y 7 se paren, por líneas; en pantalla lo mide `una-respuesta-larga-se-dice`.
 * Lleva sus roturas dentro. Última línea: `VEREDICTO: …`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = path.join(RAIZ, 'frontend', 'src');
const PIEZAS = 'shared/QbSetRenderer/piezas.js', PALABRAS = 'lib/palabrasDelTexto.js';
const DEL_FRONTAL = [PIEZAS, PALABRAS, 'shared/QbSetRenderer/conditions.js', 'lib/respuestaGuardada.js', 'lib/fechaDeNacimiento.js'];
const F = {
  codigo: fs.readFileSync(path.join(RAIZ, 'backend/Code.js'), 'utf8'),
  paso5: fs.readFileSync(path.join(SRC, 'pages/steps/Step5Questions.jsx'), 'utf8'),
  paso7: fs.readFileSync(path.join(SRC, 'pages/steps/Step7Review.jsx'), 'utf8'),
  ...Object.fromEntries(DEL_FRONTAL.map((r) => [r, fs.readFileSync(path.join(SRC, r), 'utf8')])),
};
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tope-'));

const TEXTOS = [
  ['', 0], [null, 0], ['   ', 0], ['una', 1], ['una  dos\ntres', 3], ['una - dos , tres', 3], ['**muy** `bien`', 2],
  ['# Título\n- uno\n2. dos', 3], ['mira [la web nueva](https://x.invalid/a-b) ya', 5], ['año 2026', 2], ['¿Qué?', 1], ['1.234,5 €', 1],
];
const pregunta = (id, mas = {}) => ({ question: { question_id: id, question_code: id.toUpperCase(), question_text: id,
  ui_widget: 'textarea', audience_category_id: null, options: [], conditions: [], max_words: 2, ...mas } });
const HIJOS = [{ person_type_id: 'applicant', person_id: 'h1', first_name: 'Uno' }, { person_type_id: 'applicant', person_id: 'h2', first_name: 'Dos' }];

let vuelta = 0, total = 0;
async function medir(f) {
  const malas = [];
  const es = (que, hay, espero) => { total++; if (JSON.stringify(hay) !== JSON.stringify(espero)) malas.push(`${que}: esperaba ${JSON.stringify(espero)} y sale ${JSON.stringify(hay)}`); };

  const desde = f.codigo.indexOf('function fetchQuestions_adaptKmsResponse_(');
  const hasta = f.codigo.indexOf('\n}\n', desde);
  if (desde < 0 || hasta < 0) return ['MEDICIÓN CIEGA: ya no existe fetchQuestions_adaptKmsResponse_'];
  const caja = vm.createContext({});
  vm.runInContext(f.codigo.slice(desde, hasta + 3), caja);
  const q = (max) => ({ question_id: 'a', question_code: 'A', response_type_code: 'TEXT', designation: 'a', max_words: max });
  const llega = (max) => caja.fetchQuestions_adaptKmsResponse_({ sets: [{ set_id: 's', questions: [q(max)] }] }, 'es').sets[0].items[0].question.max_words;
  es('el tope llega al navegador', llega(150), 150);
  es('sin tope, llega que no lo hay', llega(null), null);

  const raiz = path.join(TMP, String(++vuelta));
  for (const r of DEL_FRONTAL) {
    fs.mkdirSync(path.dirname(path.join(raiz, r)), { recursive: true });
    fs.writeFileSync(path.join(raiz, r), f[r]);
  }
  fs.writeFileSync(path.join(raiz, 'package.json'), '{"type":"module"}');
  const { palabrasDelTexto, topeDePalabras } = await import(pathToFileURL(path.join(raiz, PALABRAS)).href);
  const { respuestasQueSePasan } = await import(pathToFileURL(path.join(raiz, PIEZAS)).href);
  if (!palabrasDelTexto || !topeDePalabras || !respuestasQueSePasan) return ['MEDICIÓN CIEGA: ya no existe la cuenta de palabras'];
  for (const [texto, n] of TEXTOS) es(`palabras de ${JSON.stringify(texto)}`, palabrasDelTexto(texto), n);
  for (const [dicho, tope] of [[10, 10], ['10', 10], [0, null], ['', null], [null, null], [-1, null], ['x', null], [2.5, null]]) {
    es(`el tope ${JSON.stringify(dicho)}`, topeDePalabras({ max_words: dicho }), tope);
  }

  const de = (items, responses) => respuestasQueSePasan({ sets: [{ set_id: 's', items }], responses, persons: HIJOS, groupId: 'g', initiatorEmail: '' });
  const porHijo = [pregunta('a', { audience_category_id: 'participant' })];
  es('la que se pasa, con cuántas y de quién', de(porHijo, { a__h1: 'uno dos', a__h2: 'uno dos tres' }), [{ key: 'a__h2', pregunta: 'a', nombre: 'Dos', n: 3, tope: 2 }]);
  es('sin contestar no se pasa', de(porHijo, {}), []);
  es('sin tope no se pasa', de([pregunta('a', { max_words: null })], { a__g: 'uno dos tres' }), []);
  es('una lista no lleva tope', de([pregunta('a', { ui_widget: 'radio_or_select', options: [{ option_id: 'o', option_value: 'uno dos tres', text: 'X' }] })], { a__g: 'uno dos tres' }), []);
  const hija = pregunta('b', { conditions: [{ kind: 'PARENT_ANSWER', parent_question_code: 'A', operator: 'EQ', value: 'si' }] });
  es('la que no se ve no se mira', de([pregunta('a'), hija], { a__g: 'no', b__g: 'uno dos tres' }), []);
  es('al verse, sí', de([pregunta('a'), hija], { a__g: 'si', b__g: 'uno dos tres' }).map((x) => x.key), ['b__g']);

  total += 2;
  if (!/if \(puedeContestar && \(faltan\.length \|\| pasadas\.length\)\) \{[\s\S]{0,200}?return;/.test(f.paso5)) malas.push('el paso 5 ya no se para con una respuesta larga');
  if (!/if \(respuestasLargas\.length\) \{[\s\S]{0,160}?return;/.test(f.paso7)) malas.push('el paso 7 ya no se para con una respuesta larga');
  return malas;
}

/** La función del KMS, si su repositorio está al lado: las dos cuentas tienen que dar lo mismo. */
async function contraElKms() {
  const kms = path.resolve(RAIZ, '..', 'kis-app', 'kms-server', '_shared', 'criterios.gs');
  if (!fs.existsSync(kms)) return { nota: 'el repositorio del KMS no está al lado: no se coteja con su función', malas: [] };
  const t = fs.readFileSync(kms, 'utf8'), d = t.indexOf('function qb_palabrasDelTexto_('), h = t.indexOf('\n}\n', d);
  if (d < 0) return { nota: '', malas: ['MEDICIÓN CIEGA: el KMS ya no tiene qb_palabrasDelTexto_'] };
  const caja = vm.createContext({});
  vm.runInContext(t.slice(d, h + 3), caja);
  return { nota: 'cotejado con la función del KMS', malas: TEXTOS.filter(([x, n]) => caja.qb_palabrasDelTexto_(x) !== n).map(([x]) => `el KMS cuenta distinto ${JSON.stringify(x)}`) };
}

const ROTURAS = [
  ['el tope se vuelve a perder por el camino', 'codigo', 'max_words:          q.max_words || null,', '', /el tope llega/],
  ['un signo suelto cuenta como palabra', PALABRAS, "t => t && /", "t => t || /", /palabras de "una - dos/],
  ['un cero pasa por tope', PALABRAS, 'n > 0', 'n >= 0', /el tope 0/],
  ['justo el tope ya se pasa', PIEZAS, 'if (n > tope)', 'if (n >= tope)', /la que se pasa/],
  ['se mira la que no se ve', PIEZAS, 'if (!meetsConditions(q, null, respuestasEfectivas, groupId, condCtx)) return;', '', /la que no se ve/],
  ['una lista lleva tope', PIEZAS, "return control === 'input' || control === 'textarea' ? topeDePalabras(q) : null;", 'return topeDePalabras(q);', /una lista no lleva/],
  ['el paso 5 deja pasar', 'paso5', 'puedeContestar && (faltan.length || pasadas.length)', 'puedeContestar && faltan.length', /el paso 5/],
  ['el paso 7 envía igual', 'paso7', 'if (respuestasLargas.length) {', 'if (false) {', /el paso 7/],
  ['ya no existe el traductor', 'codigo', 'function fetchQuestions_adaptKmsResponse_(', 'function otra_(', /MEDICIÓN CIEGA/],
];
const { nota, malas } = await contraElKms();
const fallos = [...await medir(F), ...malas];
const propias = total;
for (const [nombre, cual, a, b, espera] of ROTURAS) {
  if (F[cual].split(a).length !== 2) { fallos.push(`MEDICIÓN CIEGA: no encuentro dónde romper «${nombre}»`); continue; }
  const r = await medir({ ...F, [cual]: F[cual].replace(a, b) }).catch((e) => [String(e)]);
  if (!r.some((x) => espera.test(x))) fallos.push(`la rotura «${nombre}» no se nota: ${r[0] || 'todo verde'}`);
}
fs.rmSync(TMP, { recursive: true, force: true });
fallos.forEach((f) => console.log('✗ ' + f));
if (nota) console.log(nota);
console.log(fallos.length ? `VEREDICTO: ROJO — ${fallos[0]}` : `VEREDICTO: VERDE — ${propias} afirmaciones, ${ROTURAS.length} roturas demostradas`);
process.exit(fallos.length ? 1 : 0);
