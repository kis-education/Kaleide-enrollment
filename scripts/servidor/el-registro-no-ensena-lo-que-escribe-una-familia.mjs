#!/usr/bin/env node
/**
 * EL REGISTRO NO ENSEÑA LO QUE ESCRIBE UNA FAMILIA — control que EJECUTA `frontend/src/logger.js`.
 *
 * `node scripts/servidor/el-registro-no-ensena-lo-que-escribe-una-familia.mjs [fuente.js]`
 * Sin red, sin navegador, sin `npm ci`. Última línea: `VEREDICTO: VERDE — N afirmaciones` / `ROJO — <motivo>`.
 *
 * QUÉ PROTEGE: **que ningún dato que teclea un tutor salga con su valor en el registro del asistente**
 * —ni en el panel flotante, que en producción se ve por defecto, ni en la consola—, y que lo técnico
 * (qué acción, cuánto tardó, qué código de error) siga saliendo, que es para lo que existe.
 *
 * POR QUÉ EXISTE (drenaje `:38` v2816, KAL-11). El registro recibe las respuestas enteras del servidor
 * y cada paso entero, y solo tapaba una LISTA de nombres de campo. Medido ejecutándolo: salían en claro
 * el segundo nombre, el sexo, una nota de salud, las respuestas del cuestionario y el nombre de pila
 * (el aviso de «paso sucio» lo mete como `{ key: 'first_name', cur: 'Ana' }`). Hoy es al revés: sale
 * solo lo DECLARADO técnico y lo demás sale como forma.
 *
 * CÓMO MIDE. Importa el `logger.js` REAL, le pasa una familia SINTÉTICA cuyos valores empiezan por `ZZ`
 * por los mismos caminos que usa el producto, y busca `ZZ` en lo que guarda y en lo que escribe en la
 * consola. Los números y los sí/no se comprueban aparte. Los nombres de campo del tutor/alumno se LEEN
 * de `emptyPerson` (Step2Persons.jsx), así que un campo nuevo de esa ficha entra solo.
 *
 * LÍMITE, dicho: `message`/`error`/`stack` salen con su texto (solo se tapan correos e identificadores):
 * son lo que dice el error, y sin ellos el registro no sirve. No mide el registro del KMS.
 *
 * ⛔ Roturas demostradas: volver a dejar pasar lo no declarado · declarar técnico un campo de la familia
 * · dejar salir el código de un solo uso · dejar el identificador entero en el nombre de un campo ·
 * no tapar un token sin guiones. Un renombrado sale «MEDICIÓN CIEGA».
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(AQUI, '..', '..', 'frontend', 'src');
const REAL = path.join(SRC, 'logger.js');
const FUENTE = process.argv[2] ? path.resolve(process.argv[2]) : REAL;

let total = 0;
const fallos = [];
function afirmar(nombre, condicion, porque) {
  total++;
  if (!condicion) fallos.push(`${nombre}${porque ? ' — ' + porque : ''}`);
}

/** Los campos de la ficha de una persona, leídos de la pantalla que los recoge. */
function camposDeLaPersona() {
  const s = fs.readFileSync(path.join(SRC, 'pages', 'steps', 'Step2Persons.jsx'), 'utf8');
  const out = [];
  for (const f of ['emptyPerson', 'emptyPhone', 'emptySchool']) {
    const m = s.match(new RegExp(`const ${f} = \\([^)]*\\) => \\(\\{([\\s\\S]*?)\\n\\}\\);`));
    if (!m) throw new Error(`MEDICIÓN CIEGA: no encuentro ${f} en Step2Persons.jsx`);
    for (const k of m[1].matchAll(/^ {2}([a-z_]+):\s*''/gmi)) out.push(k[1]);
  }
  if (out.length < 15) throw new Error(`MEDICIÓN CIEGA: solo ${out.length} campos de texto leídos de la ficha`);
  return out;
}

const Q = '11111111-2222-4333-8444-555555555555';
const P = '99999999-8888-4777-8666-555555555555';

async function medir(fuente) {
  const mod = await import(pathToFileURL(fuente).href + '?t=' + Date.now() + Math.random());
  for (const f of ['info', 'warn', 'debug', 'success', 'error', 'entries']) {
    if (!mod[f]) throw new Error(`MEDICIÓN CIEGA: logger.js no exporta ${f}`);
  }
  const dicho = [];
  const suyos = {};
  for (const m of ['log', 'warn', 'error', 'debug']) { suyos[m] = console[m]; console[m] = (...a) => dicho.push(JSON.stringify(a)); }
  const salida = (fn) => {
    mod.entries.length = 0; dicho.length = 0;
    fn();
    if (!mod.entries.length || !dicho.length) throw new Error('MEDICIÓN CIEGA: el registro no apuntó nada');
    return mod.entries.map(e => `${e.message}\n${e.data || ''}`).join('\n') + dicho.join('\n');
  };
  let r;
  try {
    const persona = Object.fromEntries(camposDeLaPersona().map(k => [k, 'ZZ' + k]));
    persona.person_type_id = 'guardian';
    const familia = [{ ...persona, person_id: P, phones: [{ number: 'ZZ600' }], languages: ['ZZes'], edad_en_meses: 734 }];
    r = {
      paso:      salida(() => mod.debug('updateStep: persons', familia)),
      respuesta: salida(() => mod.success('✓ hydrateSession OK', { persons_full: familia, state_code: 'AP', server_ms: 1234 })),
      sucio:     salida(() => mod.warn('[dirty] step=persons', { diffs: [{ idx: 0, key: 'first_name', cur: 'ZZAna', base: 'ZZAnna' }], cur_length: 2 })),
      salud:     salida(() => mod.info('Step4: onNext health', [{ person_id: P, notes: 'ZZasma', toma_medicacion: true }])),
      preguntas: salida(() => mod.info('Step5', { [`${Q}__${P}`]: 'ZZrespuesta', n_responses: 1 })),
      suelto:    salida(() => mod.info('x', 'ZZsuelto')),
      codigo:    salida(() => mod.info('→ GAS verifyEmail', { code: '482913' })),
      error:     salida(() => mod.error('gasCall saveStep: server returned ok=false', { error: 'No se pudo a@b.es', code: 'STEPUP_REQUIRED', status: 200, resume_token: Q })),
      ruta:      salida(() => mod.info(`navigate → /sign/${'ab12cd34'.repeat(4)}`)),
      vacio:     salida(() => mod.debug('v', { first_name: '', last_name: null })),
    };
  } finally { Object.assign(console, suyos); }

  for (const k of ['paso', 'respuesta', 'sucio', 'salud', 'preguntas', 'suelto']) {
    const visto = r[k].match(/ZZ\w+/g);
    afirmar(`nada de lo que escribe la familia sale (${k})`, !visto, visto && `sale «${[...new Set(visto)].join(', ')}»`);
  }
  afirmar('un número que no es técnico sale como forma', !r.paso.includes('734') && r.paso.includes('[NUM]'));
  afirmar('un sí/no de salud sale como forma', /"toma_medicacion": "\[BOOL\]"/.test(r.salud));
  afirmar('el código de un solo uso no sale', !r.codigo.includes('482913'));
  afirmar('el identificador no sale entero en el nombre de un campo', !r.preguntas.includes(Q) && !r.preguntas.includes(P));
  afirmar('un token sin guiones no sale en la ruta', !r.ruta.includes('ab12cd34ab12cd34'));
  afirmar('un token de enlace no sale entero', !r.error.includes(Q));

  afirmar('se ve qué campos había y cuánto medían', /"first_name": "\[TXT \d+\]"/.test(r.paso));
  afirmar('se ve qué campo cambió', r.sucio.includes('"key": "first_name"') && r.sucio.includes('"cur_length": 2'));
  afirmar('lo vacío se ve vacío', r.vacio.includes('"first_name": ""') && r.vacio.includes('"last_name": null'));
  afirmar('lo técnico sigue saliendo', r.respuesta.includes('"state_code": "AP"') && r.respuesta.includes('"server_ms": 1234'));
  afirmar('el tipo de persona sigue saliendo', r.paso.includes('"person_type_id": "guardian"'));
  afirmar('un error sigue diciendo su código y su texto, sin el correo',
    r.error.includes('STEPUP_REQUIRED') && r.error.includes('No se pudo [EMAIL]') && r.error.includes('"status": 200'));
}

async function enRojo(nombre, mutar) {
  const src = fs.readFileSync(REAL, 'utf8');
  const roto = mutar(src);
  if (roto === src) { fallos.push(`MEDICIÓN CIEGA: la rotura «${nombre}» no cambió el fuente`); return; }
  const tmp = path.join(os.tmpdir(), `logger-roto-${process.pid}-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(tmp, roto);
  const antes = fallos.length, antesTotal = total;
  try { await medir(tmp); } finally { fs.unlinkSync(tmp); }
  const cazada = fallos.length > antes;
  fallos.length = antes;
  total = antesTotal + 1;
  if (!cazada) fallos.push(`la rotura «${nombre}» NO puso el control en rojo`);
}

try {
  let fuente = FUENTE;
  let copia = null;
  if (!fuente.endsWith('.mjs')) {          // Node lee `.js` según el package.json vecino; la copia lo fija.
    copia = path.join(os.tmpdir(), `logger-${process.pid}.mjs`);
    fs.copyFileSync(fuente, copia);
    fuente = copia;
  }
  try { await medir(fuente); } finally { if (copia) fs.unlinkSync(copia); }
  if (!process.argv[2]) {
    await enRojo('lo no declarado vuelve a salir', s => s.replace("return `[TXT ${value.length}]`;\n  if (typeof value === 'number')", "return redact(value);\n  if (typeof value === 'number')"));
    await enRojo('un campo de la familia se declara técnico', s => s.replace('  _dbg _uid', '  middle_name _dbg _uid'));
    await enRojo('el código de un solo uso sale', s => s.replace('SOLO_CIFRAS_RE.test(value)', 'false'));
    await enRojo('el nombre del campo lleva el identificador entero', s => s.replace('out[claveSegura(k)]', 'out[k]'));
    await enRojo('un token sin guiones sale', s => s.replace(".replace(HEX32_RE, '[UUID]')", ''));
    await enRojo('lo técnico deja de salir', s => s.replace('const tecnica = ', 'const tecnica = false && '));
  }
} catch (e) {
  fallos.push('el control no pudo medir: ' + e.message);
} finally {
  console.log(fallos.length
    ? `VEREDICTO: ROJO — ${fallos.join(' | ')}`
    : `VEREDICTO: VERDE — ${total} afirmaciones: el registro del asistente dice qué pasó sin decir lo que escribió la familia`);
  process.exitCode = fallos.length ? 1 : 0;
}
