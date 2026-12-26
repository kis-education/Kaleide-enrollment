#!/usr/bin/env node
/**
 * UNA LISTA DEL COLEGIO QUE NO LLEGA SE DICE Y SE PUEDE VOLVER A PEDIR — control que EJECUTA el criterio.
 *
 * QUÉ PROTEGE: que los pasos 3 (parentescos), 4 (alergias, dieta, condiciones) y 6 (tipos de documento) no
 * callen que su lista no cargó, ni el 2 (género, idiomas) ni el apoyo educativo del 4; que el reintento vaya
 * a la red (también el de los programas, en el 1); y que una respuesta en la que el KMS DICE que alguna lista
 * no se pudo leer (`listas_no_leidas`) se use pero no se guarde: la siguiente petición vuelve a la red.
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
  s1: leer(P + 'Step1Email.jsx'), s2: leer(P + 'Step2Persons.jsx'), s3: leer(P + 'Step3Relations.jsx'), s4: leer(P + 'Step4Health.jsx'), s6: leer(P + 'Step6Documents.jsx'),
};
const PIDEN = [
  ['s2', "claves: ['genderValues', 'languages']", "t('listas.personas')", 'listas.personas'],
  ['s3', "claves: ['relationTypes']", "t('listas.parentescos')", 'listas.parentescos'],
  ['s4', "claves: ['allergies', 'dietary', 'medical', 'neaeCategories', 'neaeSupportTypes', 'neaeScopes', 'neaeDiagnosisStatuses']",
    "t(falta('allergies', 'dietary', 'medical') ? 'listas.salud' : 'listas.apoyo')", 'listas.salud'],
  ['s6', "claves: ['recTypesInterestedParty']", "t('listas.documentos')", 'listas.documentos'],
];

async function medir(f) {
  const { listasQueFaltan, vinoAMedias } = await import('data:text/javascript;base64,' + Buffer.from(f.lib).toString('base64'));
  if (typeof listasQueFaltan !== 'function' || typeof vinoAMedias !== 'function') throw new Error('MEDICIÓN CIEGA: el módulo no exporta sus dos piezas');
  for (const [q, r, espera] of [
    ['sin respuesta', undefined, 'a,b'], ['respuesta vacía', {}, 'a,b'], ['una de las dos vacía', { a: [1], b: [] }, 'b'],
    ['una que no es lista', { a: [1], b: 'x' }, 'b'], ['las dos', { a: [1], b: [2] }, ''],
  ]) if (listasQueFaltan(r, ['a', 'b']).join() !== espera) return `${q}: se esperaba «${espera}»`;
  for (const [r, espera] of [[undefined, false], [{}, false], [{ listas_no_leidas: [] }, false], [{ listas_no_leidas: ['a'] }, true]])
    if (vinoAMedias(r) !== espera) return `vinoAMedias(${JSON.stringify(r)}): se esperaba ${espera}`;

  const i = f.api.indexOf('export function fetchLookups(');
  if (i < 0) throw new Error('MEDICIÓN CIEGA: api.js ya no tiene fetchLookups');
  const cuerpo = f.api.slice(i, f.api.indexOf('\n}\n', i) + 3).replace('export ', '');
  let viajes = 0, contesta = () => ({ v: viajes });
  const s = f.api.indexOf('export function primeLookups(');
  if (s < 0) throw new Error('MEDICIÓN CIEGA: api.js ya no tiene primeLookups');
  const siembra = f.api.slice(s, f.api.indexOf('\n}\n', s) + 3).replace('export ', '');
  const montar = () => new Function('_clave', '_lookupsCache', '_lookupsFlight', 'gasCall', 'vinoAMedias',
    cuerpo + siembra + 'return { fetchLookups, primeLookups };')(
    (l) => l, {}, {}, async () => { viajes++; return contesta(); }, vinoAMedias);
  const pedir = montar().fetchLookups;
  await pedir('es'); await pedir('es');
  if (viajes !== 1) return 'pedir dos veces lo mismo viaja dos veces';
  if ((await pedir('es', { deNuevo: true })).v !== 2) return 'volver a intentarlo no va a la red';
  contesta = () => { throw new Error('caído'); };
  await pedir('es', { deNuevo: true }).catch(() => {});
  if ((await pedir('es')).v !== 2) return 'un reintento fallido se lleva la copia buena';
  // Una respuesta con listas sin leer se entrega y no se guarda, ni pedida ni sembrada.
  const otra = montar(); viajes = 0;
  contesta = () => ({ v: viajes, listas_no_leidas: ['allergies'] });
  if ((await otra.fetchLookups('es')).v !== 1) return 'una respuesta a medias no se entrega';
  contesta = () => ({ v: viajes, listas_no_leidas: [] });
  if ((await otra.fetchLookups('es')).v !== 2) return 'una respuesta a medias se queda guardada';
  const sembrada = montar(); viajes = 0;
  sembrada.primeLookups({ v: 'vieja', listas_no_leidas: ['programs'] }, 'es');
  if ((await sembrada.fetchLookups('es')).v !== 1) return 'la hidratación siembra una respuesta a medias';
  if (!f.s1.includes('fetchLookups(i18n.language, opciones)') || !f.s1.includes('cargarProgramas({ deNuevo: true })'))
    return 'volver a pedir los programas no va a la red';

  for (const [k, claves, pinta] of PIDEN) {
    if (!f[k].includes(claves)) return `el paso ${k} no pide ${claves}`;
    if (!f[k].replace(/\s+/g, ' ').includes(`<AvisoListasNoCargadas listas={listas} texto={${pinta}}`)) return `el paso ${k} no pinta su aviso`;
    if (f[k].indexOf('<AvisoListasNoCargadas') > f[k].lastIndexOf('<fieldset') && f[k].includes('<fieldset')) return `en ${k} el aviso está dentro del bloque que se apaga`;
  }
  for (const l of ['es', 'en']) {
    const tr = JSON.parse(leer(`frontend/public/locales/${l}/translation.json`));
    for (const k of [...PIDEN.map((x) => x[3]), 'listas.apoyo', 'listas.reintentar', 'listas.cargando']) if (!tr[k]) return `falta ${k} en ${l}`;
  }
  return null;
}
const con = (k, a, b) => ({ ...BUENO, [k]: BUENO[k].replace(a, b) });
const ROTURAS = [
  ['una lista vacía cuenta como llegada', con('lib', ' && respuesta[c].length > 0', '')],
  ['el reintento se sirve de la copia', con('api', ' && !deNuevo', '')],
  ['el paso 3 deja de decirlo', con('s3', '<AvisoListasNoCargadas listas', '<Otra listas')],
  ['el paso 4 olvida las alergias', con('s4', "claves: ['allergies', ", 'claves: [')],
  ['el paso 2 deja de decirlo', con('s2', '<AvisoListasNoCargadas listas', '<Otra listas')],
  ['el paso 4 olvida el apoyo educativo', con('s4', "'neaeScopes', ", '')],
  ['una respuesta a medias se guarda', con('lib', ' && respuesta.listas_no_leidas.length > 0', ' && false')],
  ['la hidratación la siembra', con('api', 'if (vinoAMedias(lookups)) return;', '')],
  ['el reintento de los programas se sirve de la copia', con('s1', '{ deNuevo: true }', '')],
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
  if (!rojo) for (const [k, n] of [['lib', 'listasQueFaltan'], ['lib', 'vinoAMedias'], ['api', 'fetchLookups'], ['api', 'primeLookups']]) {
    const ciega = await medir({ ...BUENO, [k]: BUENO[k].split(n).join('renombrada') }).catch((e) => e.message);
    if (!/^MEDICIÓN CIEGA/.test(String(ciega))) rojo = `renombrar ${n} no sale MEDICIÓN CIEGA`;
  }
} catch (e) { rojo = e.message; }
console.log(rojo ? `VEREDICTO: ROJO — ${rojo}` : 'VEREDICTO: VERDE — 30 afirmaciones');
process.exit(rojo ? 1 : 0);
