#!/usr/bin/env node
/**
 * SI UN ARCHIVO NO SE PUEDE SUBIR, SE DICE — control que EJECUTA el criterio (paso 6 del asistente).
 *
 * QUÉ PROTEGE: que un archivo demasiado grande, vacío, de un tipo no admitido, arrastrado con otro o sin
 * decir qué es se rechace con su texto, y que ese texto se PINTE: hasta el 2026-12-26 dependía de un
 * estado que esos rechazos no ponían, y la familia elegía su archivo y no pasaba nada. También que la
 * casilla se vacíe (elegir otra vez el MISMO archivo no dispara nada si no) y que tras «sin contenido»
 * se acuñe marca nueva, o el servidor devolvería la ficha vacía como si fuera el archivo. Y que cuando
 * falla el ENVÍO se diga en llano —nunca «KMS proxy HTTP 401…»— y que se puede seguir sin él.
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
const cargar = (src) => import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));

const MB = 1024 * 1024;
const f = (name, type, size = 1000) => ({ name, type, size });
const CASOS = [
  ['un PDF', f('a.pdf', 'application/pdf'), {}, ''], ['un JPG', f('a.JPG', 'image/jpeg'), {}, ''], ['un PNG', f('a.png', 'image/png'), {}, ''],
  ['un PDF sin tipo declarado', f('a.PDF', ''), {}, ''], ['uno genérico', f('a.jpeg', 'application/octet-stream'), {}, ''],
  ['una foto sin terminación (Android)', f('12345', 'image/jpeg'), {}, ''],
  ['un Word', f('a.docx', 'application/msword'), {}, 'error.file_type'], ['un HEIC', f('a.heic', 'image/heic'), {}, 'error.file_type'],
  ['sin tipo ni terminación', f('a', ''), {}, 'error.file_type'], ['un disfrazado', f('a.pdf', 'text/html'), {}, 'error.file_type'],
  ['10 MB justos', f('a.pdf', 'application/pdf', 10 * MB), {}, ''], ['uno más', f('a.pdf', 'application/pdf', 10 * MB + 1), {}, 'error.file_too_large'],
  ['una foto de 18 MB que se puede reducir', f('a.jpg', 'image/jpeg', 18 * MB), { sePuedeReducir: true }, ''],
  ['la misma sin decir qué es', f('a.jpg', 'image/jpeg', 18 * MB), { sePuedeReducir: true, faltaElTipo: true }, 'doc.type_required'],
  ['una de 18 MB que no se puede reducir', f('a.jpg', 'image/jpeg', 18 * MB), { sePuedeReducir: false }, 'error.file_too_large'],
  ['vacío', f('a.pdf', 'application/pdf', 0), {}, 'error.file_empty'],
  ['sin decir qué es', f('a.pdf', 'application/pdf'), { faltaElTipo: true }, 'doc.type_required'],
  ['dos a la vez', f('a.pdf', 'application/pdf'), { cuantos: 2 }, 'error.file_one_at_a_time'],
];
// El envío falló: lo que manda el servidor es técnico y en inglés, y no se pinta nunca.
const crudo = (code, mas) => ({ code, message: 'KMS proxy HTTP 401: x', ...mas });
const FALLOS = [
  ...['KMS_HTTP_ERROR', 'KMS_BAD_RESPONSE', 'KMS_NETWORK_ERROR', 'KMS_NOT_CONFIGURED', 'PUERTA_SIN_TESTIGO', 'ALGO_NUEVO', 'toString', undefined]
    .map((c) => [crudo(c), 'doc.upload_failed.not_now']),
  [crudo(undefined, { transporte: true }), 'doc.upload_failed.no_answer'],
  [crudo('DOCUMENTO_SIN_CONTENIDO'), 'doc.upload_failed.no_content'], [crudo('DOCUMENTO_SIN_DUENO'), 'doc.upload_failed.no_owner'],
  [crudo('DOCUMENTO_SIN_VINCULAR'), 'doc.upload_failed.not_linked'], [crudo('DOCUMENTO_NO_REGISTRADO'), 'doc.upload_failed.not_registered'],
  [crudo('NOT_EDITABLE'), 'doc.upload_failed.locked'], [crudo('FILE_TOO_LARGE'), 'error.file_too_large'], [crudo('MIME_MAGIC_MISMATCH'), 'error.file_type'],
];
const EN_LA_PANTALLA = [
  ['vuelve a pintarse el mensaje del servidor', 'setErr(t(porQueNoSeSubio(e)));'],
  ['el aviso vuelve a depender del estado', "{err && status !== 'uploading' && ("],
  ['la casilla deja de vaciarse', "e.target.value = ''; handleFile(f);"],
  ['el paso deja de preguntarlo', 'porQueNoSeSube(file, { cuantos, faltaElTipo, sePuedeReducir })'],
  ['la foto de un móvil se rechaza sin intentar reducirla', 'const sePuedeReducir = cabeOSePuedeReducir(file, TOPE_DEL_ARCHIVO,'],
  ['se manda lo que ni reducido cabe', "if (opt.archivo.size > TOPE_DEL_ARCHIVO) throw Object.assign(new Error('demasiado grande'), { code: 'FILE_TOO_LARGE' });"],
  ['sin contenido conserva la marca', "if (e?.code === 'DOCUMENTO_SIN_CONTENIDO') marcaDeEsteArchivo.current = '';"],
  ['subir un archivo vuelve a pintar dos filas', 'r.id === rowId ? { ...r, upload_token: info.token } : r'],
  ['la fila que falló fuera del paso calla', 'row.en_vuelo && !row.file_id && !sigueSubiendo'],
];
async function medir(lib, paso, textos = TEXTOS) {
  const { porQueNoSeSube: fn, porQueNoSeSubio: fallo } = await cargar(lib);
  if (typeof fn !== 'function') throw new Error('MEDICIÓN CIEGA: el módulo no exporta porQueNoSeSube');
  if (typeof fallo !== 'function') throw new Error('MEDICIÓN CIEGA: el módulo no exporta porQueNoSeSubio');
  for (const [e, espera] of FALLOS) if (fallo(e) !== espera) return `un fallo ${e.code || 'sin código'}: se esperaba «${espera}» y sale «${fallo(e)}»`;
  for (const [q, a, o, espera] of CASOS) if (fn(a, o) !== espera) return `${q}: se esperaba «${espera}» y sale «${fn(a, o)}»`;
  for (const [q, ancla] of EN_LA_PANTALLA) if (!paso.includes(ancla)) return q;
  const claves = [...new Set([...lib.matchAll(/'((?:error|doc)\.[a-z_.]+)'/g), ...paso.matchAll(/'(doc\.upload_failed\.[a-z_]+)'/g)].map((m) => m[1]))];
  if (claves.length < 13) throw new Error(`MEDICIÓN CIEGA: solo se leen ${claves.length} textos`);
  for (const [l, t] of textos) for (const k of claves) if (!t[k]) return `falta ${k} en ${l}`;
  return null;
}
const ROTURAS = [
  ['el tope sube', LIB.replace('10 * 1024', '20 * 1024'), PASO],
  ['la foto que se puede reducir se rechaza', LIB.replace(' && !sePuedeReducir', ''), PASO],
  ['no se mira el tipo', LIB.replace("return TIPOS.includes(tipo)", 'return true'), PASO],
  ['un vacío pasa', LIB.replace('if (!archivo.size)', 'if (false)'), PASO],
  ['dos a la vez pasan', LIB.replace('cuantos > 1', 'false'), PASO],
  ['no se exige el tipo de documento', LIB.replace("faltaElTipo ? 'doc.type_required'", "false ? 'doc.type_required'"), PASO],
  ['un código desconocido deja de tener texto', LIB.replace(": 'doc.upload_failed.not_now'", ": ''"), PASO],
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
console.log(rojo ? `VEREDICTO: ROJO — ${rojo}` : `VEREDICTO: VERDE — ${CASOS.length + FALLOS.length + EN_LA_PANTALLA.length} afirmaciones, ${ROTURAS.length} roturas`);
process.exit(rojo ? 1 : 0);
