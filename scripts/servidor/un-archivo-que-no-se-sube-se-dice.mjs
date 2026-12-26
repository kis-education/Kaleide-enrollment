#!/usr/bin/env node
/**
 * SI UN ARCHIVO NO SE PUEDE SUBIR, SE DICE — control que EJECUTA el criterio (paso 6 del asistente).
 *
 * QUÉ PROTEGE: que un archivo demasiado grande, vacío, de un tipo no admitido, arrastrado con otro o sin
 * decir qué es se rechace con su texto, y que ese texto se PINTE: hasta el 2026-12-26 dependía de un
 * estado que esos rechazos no ponían, y la familia elegía su archivo y no pasaba nada. También que la
 * casilla se vacíe (elegir otra vez el MISMO archivo no dispara nada si no) y que tras «sin contenido»
 * se acuñe marca nueva, o el servidor devolvería la ficha vacía como si fuera el archivo.
 *
 * Importa `frontend/src/lib/archivoQueSeSube.js` REAL; la pantalla se mira por líneas y la conduce el
 * recorrido `archivo-que-no-se-sube-se-dice` de la batería. Roturas dentro; un renombrado sale MEDICIÓN CIEGA.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const leer = (r) => fs.readFileSync(path.join(RAIZ, r), 'utf8');
const LIB = leer('frontend/src/lib/archivoQueSeSube.js');
const PASO = leer('frontend/src/pages/steps/Step6Documents.jsx');
const TEXTOS = ['es', 'en'].map((l) => [l, JSON.parse(leer(`frontend/public/locales/${l}/translation.json`))]);
const cargar = async (src) => (await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))).porQueNoSeSube;

const MB = 1024 * 1024;
const f = (name, type, size = 1000) => ({ name, type, size });
const CASOS = [
  ['un PDF', f('a.pdf', 'application/pdf'), {}, ''], ['un JPG', f('a.JPG', 'image/jpeg'), {}, ''], ['un PNG', f('a.png', 'image/png'), {}, ''],
  ['un PDF sin tipo declarado', f('a.PDF', ''), {}, ''], ['uno genérico', f('a.jpeg', 'application/octet-stream'), {}, ''],
  ['una foto sin terminación (Android)', f('12345', 'image/jpeg'), {}, ''],
  ['un Word', f('a.docx', 'application/msword'), {}, 'error.file_type'], ['un HEIC', f('a.heic', 'image/heic'), {}, 'error.file_type'],
  ['sin tipo ni terminación', f('a', ''), {}, 'error.file_type'], ['un disfrazado', f('a.pdf', 'text/html'), {}, 'error.file_type'],
  ['10 MB justos', f('a.pdf', 'application/pdf', 10 * MB), {}, ''], ['uno más', f('a.pdf', 'application/pdf', 10 * MB + 1), {}, 'error.file_too_large'],
  ['vacío', f('a.pdf', 'application/pdf', 0), {}, 'error.file_empty'],
  ['sin decir qué es', f('a.pdf', 'application/pdf'), { faltaElTipo: true }, 'doc.type_required'],
  ['dos a la vez', f('a.pdf', 'application/pdf'), { cuantos: 2 }, 'error.file_one_at_a_time'],
];
const EN_LA_PANTALLA = [
  ['el aviso vuelve a depender del estado', "{err && status !== 'uploading' && ("],
  ['la casilla deja de vaciarse', "e.target.value = ''; handleFile(f);"],
  ['el paso deja de preguntarlo', 'porQueNoSeSube(file, { cuantos, faltaElTipo: eligeTipo && !row.rec_type_code })'],
  ['sin contenido conserva la marca', "if (e?.code === 'DOCUMENTO_SIN_CONTENIDO') marcaDeEsteArchivo.current = '';"],
  ['subir un archivo vuelve a pintar dos filas', 'r.id === rowId ? { ...r, upload_token: info.token } : r'],
  ['la fila que falló fuera del paso calla', 'row.en_vuelo && !row.file_id && !sigueSubiendo'],
];
async function medir(lib, paso, textos = TEXTOS) {
  const fn = await cargar(lib);
  if (typeof fn !== 'function') throw new Error('MEDICIÓN CIEGA: el módulo no exporta porQueNoSeSube');
  for (const [q, a, o, espera] of CASOS) if (fn(a, o) !== espera) return `${q}: se esperaba «${espera}» y sale «${fn(a, o)}»`;
  for (const [q, ancla] of EN_LA_PANTALLA) if (!paso.includes(ancla)) return q;
  const claves = [...new Set([...lib.matchAll(/'((?:error|doc)\.[a-z_.]+)'/g), ...paso.matchAll(/'(doc\.(?:upload_failed\.[a-z_]+|view_failed))'/g)].map((m) => m[1]))];
  if (claves.length < 12) throw new Error(`MEDICIÓN CIEGA: solo se leen ${claves.length} textos`);
  for (const [l, t] of textos) for (const k of claves) if (!t[k]) return `falta ${k} en ${l}`;
  return null;
}
const ROTURAS = [
  ['el tope sube', LIB.replace('10 * 1024', '20 * 1024'), PASO],
  ['no se mira el tipo', LIB.replace("return TIPOS.includes(tipo)", 'return true'), PASO],
  ['un vacío pasa', LIB.replace('if (!archivo.size)', 'if (false)'), PASO],
  ['dos a la vez pasan', LIB.replace('cuantos > 1', 'false'), PASO],
  ['no se exige el tipo de documento', LIB.replace("faltaElTipo ? 'doc.type_required'", "false ? 'doc.type_required'"), PASO],
  ...EN_LA_PANTALLA.map(([q, ancla]) => [q, LIB, PASO.replace(ancla, 'roto')]),
  ['falta un texto', LIB, PASO, TEXTOS.map(([l, t]) => [l, { ...t, 'doc.upload_failed.no_answer': '' }])],
];

let rojo = null;
try {
  rojo = await medir(LIB, PASO);
  if (!rojo) for (const [q, l, p, t] of ROTURAS) {
    if (l === LIB && p === PASO && !t) { rojo = `MEDICIÓN CIEGA: la rotura «${q}» no encuentra su ancla`; break; }
    const c = await medir(l, p, t);
    console.log(`${c ? '✓' : '✗'} rotura «${q}»${c ? ' ⇒ ' + c : ''}`);
    if (!c) { rojo = `la rotura «${q}» no se caza`; break; }
  }
  if (!rojo) {
    const ciega = await medir(LIB.split('porQueNoSeSube').join('renombrada'), PASO).catch((e) => e.message);
    if (!/^MEDICIÓN CIEGA/.test(String(ciega))) rojo = 'un renombrado no sale MEDICIÓN CIEGA';
  }
} catch (e) { rojo = e.message; }
console.log(rojo ? `VEREDICTO: ROJO — ${rojo}` : `VEREDICTO: VERDE — ${CASOS.length + EN_LA_PANTALLA.length} afirmaciones, ${ROTURAS.length} roturas`);
process.exit(rojo ? 1 : 0);
