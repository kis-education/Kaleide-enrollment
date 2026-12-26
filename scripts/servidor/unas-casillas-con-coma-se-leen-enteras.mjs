#!/usr/bin/env node
/**
 * LO MARCADO EN UNAS CASILLAS DEL CUESTIONARIO SE LEE COMO SE MARCÓ — control que EJECUTA el criterio.
 *
 * Se guarda como los valores unidos por comas, y el valor de una opción puede llevar la suya
 * («Lunes, miércoles»): al volver salía sin marcar y el siguiente guardado la perdía.
 *
 * Importa `frontend/src/lib/respuestaGuardada.js` REAL, con los mismos casos que el control del KMS del
 * mismo nombre (es la misma cuenta que `qb_opcionesMarcadas_`), y comprueba por líneas que el
 * cuestionario le pasa siempre las opciones de la pregunta. En pantalla lo mide el recorrido
 * `un-no-guardado-sigue-siendo-no`. Lleva sus roturas dentro. Última línea: `VEREDICTO: …`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const leer = (r) => fs.readFileSync(path.join(RAIZ, r), 'utf8');
const LIB = leer('frontend/src/lib/respuestaGuardada.js');
const PANTALLA = leer('frontend/src/shared/QbSetRenderer/index.jsx') + leer('frontend/src/shared/QbSetRenderer/piezas.js');

const V = ['a', 'Lunes, miércoles', 'c'];
const CASOS = [
  ['una opción con coma', 'a,Lunes, miércoles,c', V, V], ['ella sola', 'Lunes, miércoles', V, ['Lunes, miércoles']],
  ['dos sin coma', 'a,c', V, ['a', 'c']], ['manda la más larga', 'x,y', ['x', 'x,y', 'y'], ['x,y']],
  ['una retirada no se pierde', 'a, vieja', V, ['a', 'vieja']], ['devuelve lo declarado', ' A ,C', V, ['a', 'c']],
  ['una lista, tal cual', ['a', 'z,z'], V, ['a', 'z,z']], ['vacía', '', V, []], ['sin campo', undefined, V, []],
  ['solo una coma', ',', V, []], ['un valor llamado como una propiedad', 'constructor,a', V, ['constructor', 'a']],
  ['un valor numérico', '1,2', [1, 2], [1, 2]], ['sin opciones declaradas', 'a,b', undefined, ['a', 'b']],
];
async function medir(lib, pantalla) {
  const f = (await import('data:text/javascript;base64,' + Buffer.from(lib).toString('base64'))).opcionesMarcadas;
  if (typeof f !== 'function') return 'MEDICIÓN CIEGA: ya no existe opcionesMarcadas';
  for (const [q, v, vals, espera] of CASOS) {
    const r = JSON.stringify(f(v, vals && vals.map((option_value) => ({ option_value }))));
    if (r !== JSON.stringify(espera)) return `${q}: sale ${r}`;
  }
  const usos = pantalla.match(/opcionesMarcadas\([^)]*\)/g) || [];
  if (usos.length < 3) return `MEDICIÓN CIEGA: el cuestionario lee sus casillas en ${usos.length} sitios y se esperaban 3`;
  return usos.every((u) => /, (q|question)\.options\)$/.test(u)) ? null : `el cuestionario lee unas casillas sin sus opciones: ${usos.join(' · ')}`;
}
const ROTURAS = [
  ['se parte por la coma a secas', LIB.replace('if (Array.isArray(valor)) return valor;', "if (Array.isArray(valor)) return valor;\n  return String(valor ?? '').split(',').map(v => v.trim()).filter(Boolean);"), PANTALLA],
  ['lo retirado se pierde', LIB.replace('else if (trozos[i].trim()) marcadas.push(trozos[i].trim());', ''), PANTALLA],
  ['manda la más corta', LIB.replace('let fin = trozos.length;', 'let fin = i + 1;'), PANTALLA],
  ['una pantalla deja de pasar las opciones', LIB, PANTALLA.replace('opcionesMarcadas(value, question.options)', 'opcionesMarcadas(value)')],
  ['ya no existe la pieza', LIB.replace('function opcionesMarcadas', 'function otra'), PANTALLA],
];

let rojo = null;
try {
  rojo = await medir(LIB, PANTALLA);
  for (const [n, lib, pantalla] of ROTURAS) {
    if (lib === LIB && pantalla === PANTALLA) { rojo = rojo || `la rotura «${n}» no encuentra su texto`; continue; }
    const r = await medir(lib, pantalla);
    console.log(`${r ? '✓' : '✗'} rotura «${n}»: ${r || 'NO la nombra'}`);
    if (!r) rojo = rojo || `la rotura «${n}» no se nombra`;
  }
} catch (e) { rojo = `error al medir: ${e.message}`; }
console.log(rojo ? `VEREDICTO: ROJO — ${rojo}` : `VEREDICTO: VERDE — ${CASOS.length + 1} afirmaciones y ${ROTURAS.length} roturas: lo marcado en unas casillas se lee entero`);
process.exitCode = rojo ? 1 : 0;
