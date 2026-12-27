#!/usr/bin/env node
/**
 * UNA FECHA DE NACIMIENTO IMPOSIBLE NO PASA DEL PASO 2 — control que EJECUTA el criterio.
 *
 * QUÉ PROTEGE: que un tutor no pueda seguir con un año a medio teclear (`0020`, que la casilla de fecha
 * da por bueno) o un día que no ha llegado, y que a un alumno por nacer sí se le pueda apuntar.
 * El KMS se niega a guardarla en sus pantallas con el mismo criterio, pero el paso del asistente le llega
 * por una cola: aquí es donde hay alguien delante para corregirla.
 *
 * Importa `frontend/src/lib/fechaDeNacimiento.js` REAL, y comprueba por líneas que el paso 2 lo pide
 * antes de avanzar y que sus textos existen en los dos idiomas. ⚠️ No abre la pantalla.
 * Lleva sus roturas dentro; un renombrado sale MEDICIÓN CIEGA. Última línea: `VEREDICTO: …`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const leer = (r) => fs.readFileSync(path.join(RAIZ, r), 'utf8');
const LIB = leer('frontend/src/lib/fechaDeNacimiento.js');
const PASO = leer('frontend/src/pages/steps/Step2Persons.jsx');
const cargar = async (src) => (await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))).fechaDeNacimientoImposible;

const AHORA = new Date(2026, 11, 23, 12);
const CASOS = [
  ['un año a medio teclear', '0020-03-01', true, 'IMPOSIBLE'], ['otro', '0202-03-01', false, 'IMPOSIBLE'],
  ['hace 121 años', '1905-12-22', false, 'IMPOSIBLE'], ['hace 120 justos', '1906-12-23', false, ''],
  ['una normal', '2019-02-28', true, ''], ['la de hoy', '2026-12-23', false, ''],
  ['un alumno por nacer', '2027-08-01', true, ''], ['un tutor por nacer', '2027-08-01', false, 'FUTURA'],
  ['un alumno dentro de un año', '2027-12-23', true, 'FUTURA'], ['vacía', '', true, ''], ['sin campo', undefined, true, ''],
  ['ilegible', 'ayer', true, ''],
];
async function medir(lib, paso) {
  const f = await cargar(lib);
  if (typeof f !== 'function') throw new Error('MEDICIÓN CIEGA: el módulo no exporta fechaDeNacimientoImposible');
  for (const [q, v, nacer, espera] of CASOS) {
    const r = f(v, AHORA, nacer);
    if (r !== espera) return `${q}: se esperaba «${espera}» y sale «${r}»`;
  }
  const i = paso.indexOf('const handleNext = () => {');
  if (i < 0) throw new Error('MEDICIÓN CIEGA: el paso 2 ya no tiene handleNext');
  const cuerpo = paso.slice(i);
  // El criterio vive en un ayudante que también usa lo que se manda al salir del paso sin avanzar.
  if (!/const nacimientoImposible_ = \(p\) =>\s*fechaDeNacimientoImposible\(p\.date_of_birth, new Date\(\), p\.person_type_id === 'applicant'\);/.test(paso)) return 'el paso 2 no pide el criterio con su excepción del alumno por nacer';
  const pide = cuerpo.search(/const que = nacimientoImposible_\(p\);\s*if \(que\) \{/);
  if (pide < 0 || pide > cuerpo.indexOf("onNext('persons', transformed")) return 'el paso 2 no lo comprueba antes de avanzar';
  for (const l of ['es', 'en']) for (const k of ['error.birth_date_future', 'error.birth_date_too_old']) {
    if (!JSON.parse(leer(`frontend/public/locales/${l}/translation.json`))[k]) return `falta ${k} en ${l}`;
  }
  return null;
}
const ROTURAS = [
  ['la de hoy se rechaza', LIB.replace('dia > iso(', 'dia >= iso('), PASO],
  ['sin tope por detrás', LIB.replace('a - 120', 'a - 9000'), PASO],
  ['un alumno por nacer no cabe', LIB.replace('m + 10', 'm'), PASO],
  ['un tutor por nacer cabe', LIB.replace('antesDeNacer ? ', 'true ? '), PASO],
  ['el paso 2 deja de preguntarlo', LIB, PASO.split('fechaDeNacimientoImposible(p.').join('otra(p.')],
  ['el paso 2 no lo mira al avanzar', LIB, PASO.replace('const que = nacimientoImposible_(p)', "const que = ''")],
];

let rojo = null;
try {
  rojo = await medir(LIB, PASO);
  if (!rojo) for (const [q, l, p] of ROTURAS) {
    if (l === LIB && p === PASO) { rojo = `MEDICIÓN CIEGA: la rotura «${q}» no encuentra su ancla`; break; }
    const c = await medir(l, p);
    console.log(`${c ? '✓' : '✗'} rotura «${q}»${c ? ' ⇒ ' + c : ''}`);
    if (!c) { rojo = `la rotura «${q}» no se caza`; break; }
  }
  if (!rojo) {
    const ciega = await medir(LIB.split('fechaDeNacimientoImposible').join('renombrada'), PASO).catch((e) => e.message);
    if (!/^MEDICIÓN CIEGA/.test(String(ciega))) rojo = 'un renombrado no sale MEDICIÓN CIEGA';
  }
} catch (e) { rojo = e.message; }
console.log(rojo ? `VEREDICTO: ROJO — ${rojo}` : `VEREDICTO: VERDE — ${CASOS.length + 6} afirmaciones`);
process.exit(rojo ? 1 : 0);
