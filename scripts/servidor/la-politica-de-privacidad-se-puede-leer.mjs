#!/usr/bin/env node
/**
 * LA POLÍTICA DE PRIVACIDAD DEL COLEGIO SE PUEDE LEER EN EL ASISTENTE — control que EJECUTA las piezas.
 *
 * QUÉ PROTEGE: que la portada y el pie enseñen la que el colegio tiene en vigor y no un texto nuestro; que el
 * servidor la pida al KMS con el cupo de los catálogos y solo con el idioma (nunca un documento ni un colegio
 * que diga el navegador); que «no se pudo leer» no se cuente como «no la ha publicado» ni se recuerde; y que
 * el documento se pinte aislado: marco sin scripts, sin nada de fuera.
 *
 * Ejecuta `textoDePrivacidad_` (backend/Code.js), `pedirLaPoliticaDePrivacidad` (api.js) y `paginaDeLectura`
 * REALES con dobles; el marco y los textos, por líneas. ⚠️ No abre la pantalla: eso lo mide el recorrido
 * `la-politica-de-privacidad-se-puede-leer` del muro, y qué documento es, el arnés gemelo del KMS
 * (`la-politica-de-privacidad-se-lee-en-el-asistente`).
 * Lleva sus roturas dentro; un renombrado sale MEDICIÓN CIEGA. Última línea: `VEREDICTO: …`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const leer = (r) => fs.readFileSync(path.join(RAIZ, r), 'utf8');
const BUENO = {
  servidor: leer('backend/Code.js'), api: leer('frontend/src/api.js'),
  pagina: leer('frontend/src/lib/paginaDeLectura.js'), marco: leer('frontend/src/components/PoliticaDePrivacidad.jsx'),
};
const ciega = (m) => { throw new Error('MEDICIÓN CIEGA: ' + m); };
const funcion = (fuente, firma) => {
  const i = fuente.indexOf(firma);
  if (i < 0) ciega(`ya no existe «${firma}»`);
  return fuente.slice(i, fuente.indexOf('\n}\n', i) + 3);
};

let afirmaciones = 0;
async function medir(f) {
  // El servidor.
  const hecho = [];
  const srv = new Function('_checkPublicCatalogRateLimit_', 'kmsProxy_', funcion(f.servidor, 'function textoDePrivacidad_(') + 'return textoDePrivacidad_;')(
    (que) => hecho.push('cupo:' + que), (accion, cuerpo) => { hecho.push([accion, JSON.stringify(cuerpo)].join(' ')); return 'lo del KMS'; });
  afirmaciones++; if (srv({ language: 'en', document_id: 'x', school_id: 'y' }) !== 'lo del KMS') return 'el servidor no devuelve lo que contesta el KMS';
  afirmaciones++; if (hecho.join('|') !== 'cupo:privacidad|enr.textoDePrivacidad {"language":"en"}') return 'al KMS le llega otra cosa, o sin cupo: ' + hecho.join('|');
  srv(null);
  afirmaciones++; if (!f.servidor.includes("case 'textoDePrivacidad':    result = textoDePrivacidad_(payload);")) return 'la acción no está en la puerta pública';

  // El navegador.
  let contesta, viajes = 0;
  const pedir = new Function('_politicaCache', '_clave', 'gasCall',
    funcion(f.api, 'export async function pedirLaPoliticaDePrivacidad(').replace('export ', '') + 'return pedirLaPoliticaDePrivacidad;')(
    {}, (l) => l, async () => { viajes++; return contesta; });
  contesta = { leible: false, publicada: false };
  afirmaciones++; if (await pedir('es').then(() => true, () => false)) return '«no se pudo leer» se cuenta como «no la ha publicado»';
  contesta = { leible: true, publicada: false };
  afirmaciones++; if ((await pedir('es')).publicada !== false) return 'sin publicar no llega como tal';
  contesta = { leible: true, publicada: true, html: 'A' };
  afirmaciones++; if ((await pedir('es')).html !== 'A') return 'lo «sin publicar» se queda recordado: no se ve cuando el colegio la publica';
  await pedir('es');
  afirmaciones++; if (viajes !== 3) return 'volver a abrirla vuelve a pedirla';
  contesta = { leible: true, publicada: true, html: 'B' };
  afirmaciones++; if ((await pedir('en')).html !== 'B') return 'un idioma enseña la del otro';

  // Lo que se pinta.
  const { paginaDeLectura } = await import('data:text/javascript;base64,' + Buffer.from(f.pagina).toString('base64'));
  if (typeof paginaDeLectura !== 'function') ciega('el módulo no exporta paginaDeLectura');
  const pagina = paginaDeLectura('<p>Texto</p>');
  afirmaciones++; if (!pagina.includes('<p>Texto</p>')) return 'la página no lleva el documento';
  afirmaciones++; if (!/Content-Security-Policy" content="default-src 'none'/.test(pagina)) return 'la página deja cargar cosas de fuera';
  const sandbox = (f.marco.match(/sandbox="([^"]*)"/) || [])[1];
  afirmaciones++; if (sandbox == null) return 'el documento se pinta sin aislar';
  afirmaciones++; if (/allow-scripts|allow-same-origin/.test(sandbox)) return 'el marco deja correr scripts o tocar esta página';
  afirmaciones++; if (/dangerouslySetInnerHTML/.test(f.marco)) return 'el documento se pinta dentro de esta página';
  afirmaciones++; if (!f.marco.includes('srcDoc={paginaDeLectura(estado.html)}')) return 'el marco no pinta el documento del colegio';
  for (const l of ['es', 'en']) {
    const tr = JSON.parse(leer(`frontend/public/locales/${l}/translation.json`));
    for (const k of ['legal.privacy_cargando', 'legal.privacy_sin_publicar', 'legal.privacy_fallo', 'common.close']) { afirmaciones++; if (!tr[k]) return `falta ${k} en ${l}`; }
  }
  return '';
}

const ROTURAS = [
  ['el navegador elige el documento', 'servidor', "kmsProxy_('enr.textoDePrivacidad', { language: idioma || null })", "kmsProxy_('enr.textoDePrivacidad', { language: idioma || null, document_id: p && p.document_id })"],
  ['sin cupo', 'servidor', "  _checkPublicCatalogRateLimit_('privacidad', idioma);\n", ''],
  ['fuera de la puerta', 'servidor', "      case 'textoDePrivacidad':    result = textoDePrivacidad_(payload);    break;\n", ''],
  ['una avería es «no publicada»', 'api', "  if (r.leible !== true) throw new Error('la política de privacidad no se pudo leer');\n", ''],
  ['se recuerda «sin publicar»', 'api', 'if (r.publicada) _politicaCache[key] = r;', '_politicaCache[key] = r;'],
  ['el marco corre scripts', 'marco', 'sandbox="allow-popups ', 'sandbox="allow-scripts allow-popups '],
  ['la página carga de fuera', 'pagina', "default-src 'none'", 'default-src *'],
];

let salida = 1;
try {
  const e = await medir(BUENO);
  const n = afirmaciones;
  if (e) console.log('VEREDICTO: ROJO — ' + e);
  else {
    const calladas = [];
    for (const [que, k, a, b] of ROTURAS) {
      if (!BUENO[k].includes(a)) ciega(`la rotura «${que}» no encuentra su línea`);
      if (!await medir({ ...BUENO, [k]: BUENO[k].replace(a, b) })) calladas.push(que);
    }
    const sinNada = await medir({ ...BUENO, servidor: BUENO.servidor.replace('function textoDePrivacidad_(', 'function otra_(') }).then(() => '', (x) => x.message);
    if (!sinNada.startsWith('MEDICIÓN CIEGA')) calladas.push('un renombrado');
    if (calladas.length) console.log('VEREDICTO: ROJO — roturas que no se ven: ' + calladas.join(' · '));
    else { console.log(`  ✓ ${ROTURAS.length} roturas vistas · 1 medición ciega vista`); console.log(`VEREDICTO: VERDE — ${n} afirmaciones`); salida = 0; }
  }
} catch (x) { console.log('VEREDICTO: ROJO — ' + x.message); }
process.exit(salida);
