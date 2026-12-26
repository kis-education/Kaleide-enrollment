#!/usr/bin/env node
/**
 * SI LA COMPROBACIÓN DE GOOGLE NO LLEGA, SE DICE — control que EJECUTA el cargador.
 *
 * QUÉ PROTEGE: que un tutor con un bloqueador (o una red que corta google.com) no se quede en «Enviando…»
 * para siempre en el paso 7, ni lea en la portada «te hemos enviado un enlace» cuando el servidor va a
 * rechazar la petición por venir sin token. El token se consigue, o se lanza `RECAPTCHA_NO_DISPONIBLE` en un
 * tiempo acotado, y volver a intentarlo pide el guion de nuevo.
 *
 * Ejecuta `frontend/src/lib/recaptcha.js` REAL con un navegador de mentira; que las tres pantallas lo piden y
 * lo dicen, por líneas (la batería compila sin clave de Google, así que ahí no se puede ver).
 * Y ejecuta `hayTutoresQueNoVeo` (`lib/tutoresDeLaSolicitud.js`), el criterio con el que el paso 3 decide si
 * puede exigir la custodia; la pantalla la mide el recorrido `segundo-tutor-sin-custodia`.
 * Lleva sus roturas dentro; un renombrado sale MEDICIÓN CIEGA. Última línea: `VEREDICTO: …`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const leer = (r) => fs.readFileSync(path.join(RAIZ, 'frontend', r), 'utf8');
const BUENO = {
  lib: leer('src/lib/recaptcha.js'), tutores: leer('src/lib/tutoresDeLaSolicitud.js'),
  portada: leer('src/pages/LandingPage.jsx'), alta: leer('src/pages/ConsentPage.jsx'),
  repaso: leer('src/pages/steps/Step7Review.jsx'), vinculos: leer('src/pages/steps/Step3Relations.jsx'),
  es: leer('public/locales/es/translation.json'), en: leer('public/locales/en/translation.json'),
};
const MS = 60;
let afirmaciones = 0;

let serie = 0;
const montar = (fuente) => import('data:text/javascript;base64,' + Buffer.from(`${fuente}\n// ${++serie}`).toString('base64'));

/** Un navegador con lo justo: guiones que cargan, fallan o callan, según `que`. */
function navegador(que) {
  const pedidos = [];
  const puestos = new Map();
  const pieza = (rc) => ({ ready: (f) => { if (!rc.readyMudo) f(); }, execute: rc.execute });
  globalThis.window = {};
  globalThis.document = {
    createElement: () => ({ remove() { puestos.delete(this.id); } }),
    getElementById: (id) => puestos.get(id) || null,
    head: { appendChild(s) {
      pedidos.push(s.src); puestos.set(s.id, s);
      const toca = que[Math.min(pedidos.length, que.length) - 1];
      setTimeout(() => {
        if (toca === 'falla') s.onerror();
        else if (toca !== 'calla') { globalThis.window.grecaptcha = pieza(toca); s.onload(); }
      }, 1);
    } },
  };
  return pedidos;
}
const vale = { execute: async (_k, o) => `t-${o.action}` };
const pedir = (m, accion = 'submit') => Promise.race([
  m.tokenDeRecaptcha('clave', accion, MS).then((t) => t, (e) => `! ${e.code}`),
  new Promise((si) => setTimeout(() => si('COLGADO'), MS * 4)),
]);

async function medir(f) {
  const ok = (cond, texto) => { afirmaciones++; if (!cond) throw new Error(texto); };
  const NO = '! RECAPTCHA_NO_DISPONIBLE';
  let m = await montar(f.lib);
  if (typeof m.tokenDeRecaptcha !== 'function' || typeof m.cargarRecaptcha !== 'function') throw new Error('MEDICIÓN CIEGA: el módulo no exporta sus dos piezas');

  let pedidos = navegador([vale]);
  await m.cargarRecaptcha('clave', MS);
  ok(await pedir(m, 'init_application') === 't-init_application', 'con Google en marcha no da token');
  await pedir(m);
  ok(pedidos.length === 1, `el guion se pide ${pedidos.length} veces`);

  m = await montar(f.lib); pedidos = navegador(['falla', vale]);
  ok(await pedir(m) === NO, 'un guion bloqueado no se dice');
  ok(await pedir(m) === 't-submit' && pedidos.length === 2, 'volver a intentarlo no pide el guion de nuevo');

  m = await montar(f.lib); navegador(['calla']);
  ok(await pedir(m) === NO, 'un guion que no contesta deja la pantalla esperando');
  m = await montar(f.lib); pedidos = navegador([{ ...vale, readyMudo: true }, vale]);
  ok(await pedir(m) === NO, 'la segunda mitad que no llega deja la pantalla esperando');
  ok(await pedir(m) === 't-submit' && pedidos.length === 2, 'con la pieza a medias, volver a intentarlo no la pide de nuevo');
  for (const [q, execute] of [['calla', () => new Promise(() => {})], ['lanza', async () => { throw null; }], ['da un token vacío', async () => '']]) {
    m = await montar(f.lib); navegador([{ execute }]);
    ok(await pedir(m) === NO, `cuando Google ${q} no se dice`);
  }

  for (const k of ['portada', 'alta', 'repaso']) {
    ok(f[k].includes('await tokenDeRecaptcha(RECAPTCHA_SITE_KEY,'), `${k}: no pide el token a la pieza única`);
    ok(f[k].includes("t('error.recaptcha_no_disponible')"), `${k}: no lo dice`);
    ok(!/grecaptcha/.test(f[k]), `${k}: vuelve a tener su propio cargador`);
  }
  const rama = f.portada.slice(f.portada.indexOf("e.code === 'RECAPTCHA_NO_DISPONIBLE'")).split('return;')[0];
  ok(rama.includes('setSent(false)') && rama.includes('setSubmitting(false)'), 'portada: sigue diciendo que el correo ha salido');

  const { hayTutoresQueNoVeo } = await montar(f.tutores);
  if (typeof hayTutoresQueNoVeo !== 'function') throw new Error('MEDICIÓN CIEGA: ya no existe hayTutoresQueNoVeo');
  const yo = { person_id: 'a', person_type_id: 'guardian' }, nuevo = { _uid: 'x', person_type_id: 'guardian' }, hijo = { person_id: 'h', person_type_id: 'applicant' };
  const otro = [{ person_id: 'b', display_name: 'B' }];
  for (const [q, dato, personas, espera] of [
    ['un solo tutor', { guardians_total_count: 1, otrosPagadores: [] }, [yo, hijo], false],
    ['alta nueva con dos', {}, [yo, nuevo, hijo], false],
    ['hay otro que no se ve', { guardians_total_count: 2 }, [yo, hijo], true],
    ['hay otro, y acabo de añadir un tercero', { guardians_total_count: 2, otrosPagadores: otro }, [yo, nuevo, hijo], true],
    ['estaba solo y acabo de añadir a otro', { guardians_total_count: 1, otrosPagadores: [] }, [yo, nuevo, hijo], false],
  ]) ok(hayTutoresQueNoVeo(dato, personas) === espera, `tutores que no veo · ${q}: se esperaba ${espera}`);
  ok(f.vinculos.includes('const faltaCustodia = uncoveredApplicants.length > 0 && !puedeSerDelOtroTutor;')
    && f.vinculos.includes('const validationOk = !faltaCustodia &&'), 'el paso 3 no decide con ese criterio');

  for (const l of ['es', 'en']) for (const k of ['error.recaptcha_no_disponible', 'step3.custodia_del_otro_tutor'])
    ok(!!JSON.parse(f[l])[k], `falta el texto ${k} en ${l}`);
}

const ROTURAS = [
  ['sin escuchar el fallo del guion', 'lib', "    s.onerror = () => no(noDisponible('el guion no se pudo cargar'));\n", "    s.onerror = () => {};\n    ms = 1e6;\n"],
  ['el intento fallido se recuerda', 'lib', 'if (enVuelo === mia) enVuelo = null;', ''],
  ['la pieza a medias se queda puesta', 'lib', 'window.grecaptcha = undefined;', ''],
  ['el token sin tope', 'lib', "await conTope(Promise.resolve(rc.execute(siteKey, { action: accion })), ms, 'no contesta')", 'await rc.execute(siteKey, { action: accion })'],
  ['un token vacío pasa', 'lib', "if (!token) throw noDisponible('dio un token vacío');", ''],
  ['la portada sigue diciendo que ha salido', 'portada', '        setSent(false);\n', ''],
  ['la custodia se exige sin ver al otro', 'vinculos', ' && !puedeSerDelOtroTutor;', ';'],
  ['contar tutores con el número a secas', 'tutores', 'return otros.some(o => o && o.person_id && !ids.has(o.person_id))\n    || ', 'return '],
];

const fallos = [];
try { await medir(BUENO); } catch (e) { fallos.push(e.message); }
const deVerdad = afirmaciones;
for (const [q, k, a, b] of ROTURAS) {
  if (!BUENO[k].includes(a)) { fallos.push(`MEDICIÓN CIEGA: la rotura «${q}» ya no encuentra lo que rompe`); continue; }
  let cazada = '';
  try { await medir({ ...BUENO, [k]: BUENO[k].replace(a, b) }); } catch (e) { cazada = e.message; }
  if (!cazada || /MEDICIÓN CIEGA/.test(cazada)) fallos.push(`la rotura «${q}» no se caza (${cazada || 'sale en verde'})`);
  else console.log(`  rotura cazada · ${q} → ${cazada}`);
}
console.log(fallos.length ? `VEREDICTO: ROJO — ${fallos.join(' · ')}` : `VEREDICTO: VERDE — ${deVerdad} afirmaciones, ${ROTURAS.length} roturas cazadas`);
process.exit(fallos.length ? 1 : 0);
