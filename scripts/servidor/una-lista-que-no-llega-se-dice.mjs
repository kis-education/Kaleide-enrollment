#!/usr/bin/env node
/**
 * UNA LISTA DEL COLEGIO QUE NO LLEGA SE DICE Y SE PUEDE VOLVER A PEDIR — control que EJECUTA el criterio.
 *
 * QUÉ PROTEGE: que los pasos 3 (parentescos), 4 (alergias, dieta, condiciones) y 6 (tipos de documento) no
 * callen que su lista no cargó. El KMS manda `[]` cuando la lectura de UNA tabla cae, así que una lista
 * vacía cuenta como no llegada; y el reintento va a la red, porque esa respuesta a medias queda en la copia.
 *
 * Ejecuta `frontend/src/lib/listasDelColegio.js` y el `fetchLookups` de `frontend/src/api.js` REALES con
 * dobles; que cada paso pide la pieza con sus claves y sus textos existen, por líneas. ⚠️ No abre la
 * pantalla: eso lo mide el recorrido `la-lista-que-no-llega-se-dice` del muro.
 * Lleva sus roturas dentro; un renombrado sale MEDICIÓN CIEGA. Última línea: `VEREDICTO: …`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const leer = (r) => fs.readFileSync(path.join(RAIZ, r), 'utf8');
const P = 'frontend/src/pages/steps/';
const BUENO = {
  lib: leer('frontend/src/lib/listasDelColegio.js'), api: leer('frontend/src/api.js'),
  s3: leer(P + 'Step3Relations.jsx'), s4: leer(P + 'Step4Health.jsx'), s6: leer(P + 'Step6Documents.jsx'),
};
const PIDEN = [
  ['s3', "claves: ['relationTypes']", 'listas.parentescos'],
  ['s4', "claves: ['allergies', 'dietary', 'medical']", 'listas.salud'],
  ['s6', "claves: ['recTypesInterestedParty']", 'listas.documentos'],
];

async function medir(f) {
  const { faltaAlgunaLista } = await import('data:text/javascript;base64,' + Buffer.from(f.lib).toString('base64'));
  if (typeof faltaAlgunaLista !== 'function') throw new Error('MEDICIÓN CIEGA: el módulo no exporta faltaAlgunaLista');
  for (const [q, r, espera] of [
    ['sin respuesta', undefined, true], ['respuesta vacía', {}, true], ['una de las dos vacía', { a: [1], b: [] }, true],
    ['una que no es lista', { a: [1], b: 'x' }, true], ['las dos', { a: [1], b: [2] }, false],
  ]) if (faltaAlgunaLista(r, ['a', 'b']) !== espera) return `${q}: se esperaba ${espera}`;

  const i = f.api.indexOf('export function fetchLookups(');
  if (i < 0) throw new Error('MEDICIÓN CIEGA: api.js ya no tiene fetchLookups');
  const cuerpo = f.api.slice(i, f.api.indexOf('\n}\n', i) + 3).replace('export ', '');
  let viajes = 0, contesta = () => ({ v: viajes });
  const pedir = new Function('_clave', '_lookupsCache', '_lookupsFlight', 'gasCall', cuerpo + 'return fetchLookups;')(
    (l) => l, {}, {}, async () => { viajes++; return contesta(); });
  await pedir('es'); await pedir('es');
  if (viajes !== 1) return 'pedir dos veces lo mismo viaja dos veces';
  if ((await pedir('es', { deNuevo: true })).v !== 2) return 'volver a intentarlo no va a la red';
  contesta = () => { throw new Error('caído'); };
  await pedir('es', { deNuevo: true }).catch(() => {});
  if ((await pedir('es')).v !== 2) return 'un reintento fallido se lleva la copia buena';

  for (const [k, claves, texto] of PIDEN) {
    if (!f[k].includes(claves)) return `el paso ${k} no pide ${claves}`;
    if (!f[k].includes(`<AvisoListasNoCargadas listas={listas} texto={t('${texto}')}`)) return `el paso ${k} no pinta su aviso`;
    if (f[k].indexOf('<AvisoListasNoCargadas') > f[k].lastIndexOf('<fieldset') && f[k].includes('<fieldset')) return `en ${k} el aviso está dentro del bloque que se apaga`;
  }
  for (const l of ['es', 'en']) {
    const tr = JSON.parse(leer(`frontend/public/locales/${l}/translation.json`));
    for (const k of [...PIDEN.map((x) => x[2]), 'listas.reintentar', 'listas.cargando']) if (!tr[k]) return `falta ${k} en ${l}`;
  }
  return null;
}
const con = (k, a, b) => ({ ...BUENO, [k]: BUENO[k].replace(a, b) });
const ROTURAS = [
  ['una lista vacía cuenta como llegada', con('lib', ' && respuesta[c].length > 0', '')],
  ['el reintento se sirve de la copia', con('api', ' && !deNuevo', '')],
  ['el paso 3 deja de decirlo', con('s3', '<AvisoListasNoCargadas listas', '<Otra listas')],
  ['el paso 4 olvida las alergias', con('s4', "claves: ['allergies', ", 'claves: [')],
  ['el paso 6 deja de pedir los tipos por la pieza', con('s6', "claves: ['recTypes", "claves: ['otros")],
];

let rojo = null;
try {
  rojo = await medir(BUENO);
  if (!rojo) for (const [q, f] of ROTURAS) {
    if (Object.keys(BUENO).every((k) => f[k] === BUENO[k])) { rojo = `MEDICIÓN CIEGA: la rotura «${q}» no encuentra su ancla`; break; }
    const c = await medir(f);
    console.log(`${c ? '✓' : '✗'} rotura «${q}»${c ? ' ⇒ ' + c : ''}`);
    if (!c) { rojo = `la rotura «${q}» no se caza`; break; }
  }
  if (!rojo) for (const [k, n] of [['lib', 'faltaAlgunaLista'], ['api', 'fetchLookups']]) {
    const ciega = await medir({ ...BUENO, [k]: BUENO[k].split(n).join('renombrada') }).catch((e) => e.message);
    if (!/^MEDICIÓN CIEGA/.test(String(ciega))) rojo = `renombrar ${n} no sale MEDICIÓN CIEGA`;
  }
} catch (e) { rojo = e.message; }
console.log(rojo ? `VEREDICTO: ROJO — ${rojo}` : 'VEREDICTO: VERDE — 18 afirmaciones');
process.exit(rojo ? 1 : 0);
