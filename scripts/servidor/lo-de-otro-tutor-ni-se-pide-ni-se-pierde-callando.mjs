#!/usr/bin/env node
/**
 * LO DE OTRO TUTOR NI SE PIDE NI SE PIERDE EN SILENCIO (drenaje `:08` v2877, ① admisión).
 *
 * El servidor descarta lo que un tutor escribe por otro (DL-E49 §2). Dos cosas lo hacían invisible:
 *   · el paso 3 OBLIGABA a declarar el parentesco y la custodia del otro tutor, que se tiraban siempre;
 *   · el aviso de que un cambio suyo no se guardó no salía nunca: `lib/rechazos.js` leía una clave que el
 *     KMS no manda, y el doble de la batería llevaba la misma clave inventada.
 *
 * EJECUTA `lib/tutoresDeLaSolicitud.js`, `lib/rechazos.js` y la `buildInitialRelations` REAL del paso 3.
 * En pantalla lo mide el recorrido `familia-monoparental-explicita`. ⚠️ Que el KMS mande la clave
 * `cambios_de_otro_tutor_no_guardados` lo ejecuta su arnés
 * `kis-app scripts/servidor/un-tutor-declarado-solo-con-su-correo-se-guarda.mjs`, no éste.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const F = {
  tutores: 'frontend/src/lib/tutoresDeLaSolicitud.js', rechazos: 'frontend/src/lib/rechazos.js',
  paso3: 'frontend/src/pages/steps/Step3Relations.jsx', paso2: 'frontend/src/pages/steps/Step2Persons.jsx',
  doble: 'frontend/e2e/mock-backend.mjs',
}
const HOY = Object.fromEntries(Object.entries(F).map(([k, r]) => [k, fs.readFileSync(path.join(RAIZ, r), 'utf8')]))
class Ciega extends Error {}
const modulo = (src, nombres) => {
  try { return new Function(src.replace(/^export /gm, '') + `\nreturn { ${nombres.join(', ')} };`)() }
  catch (e) { throw new Ciega(`no se pueden ejecutar ${nombres.join(', ')}: ${e.message}`) }
}

function medir(f) {
  const fallos = []
  const ok = (n, si, d) => { if (!si) fallos.push(`${n}${d ? ' — ' + d : ''}`) }
  const { tutorQueOpera } = modulo(f.tutores, ['tutorQueOpera'])
  const { codigoDelDescarte, claveDelRechazoDefinitivo } = modulo(f.rechazos, ['codigoDelDescarte', 'claveDelRechazoDefinitivo'])
  const i = f.paso3.indexOf('function parseBool('), j = f.paso3.indexOf('\nexport default function')
  if (i < 0 || j < i) throw new Ciega('el paso 3 cambió de forma')
  let vinculos
  try { vinculos = new Function('tutorQueOpera', f.paso3.slice(i, j) + '\nreturn buildInitialRelations;')(tutorQueOpera) }
  catch (e) { throw new Ciega('buildInitialRelations: ' + e.message) }

  const g = (id) => ({ person_id: id, person_type_id: 'guardian' }), a = (id) => ({ person_id: id, person_type_id: 'applicant' })
  const dos = vinculos([a('n1'), g('yo'), g('otro'), a('n2')], [])
  ok('1 · un vínculo por alumno, y son de quien rellena', dos.filter(r => r._kind === 'ga').map(r => r.person_id_a + r.person_id_b).join() === 'yon1,yon2', JSON.stringify(dos))
  ok('2 · el de los hermanos se sigue pidiendo', dos.filter(r => r._kind === 'aa').length === 1)
  const vuelta = vinculos([g('yo'), a('n1')], [{ from_person_id: 'yo', to_person_id: 'n1', relation_type_id: 'madre', is_custodial: 'TRUE' }])
  ok('3 · lo ya guardado vuelve', vuelta.length === 1 && vuelta[0].relation_type_id === 'madre' && vuelta[0].is_custodial === true, JSON.stringify(vuelta))
  ok('4 · sin tutores no se inventa nada', vinculos([a('n1')], []).length === 0 && tutorQueOpera(null) === null)
  ok('5 · el paso 2 mira a la misma persona', f.paso2.includes('const yo = tutorQueOpera(personas);'))

  const cod = codigoDelDescarte({ fichas_de_otro_tutor_rechazadas: 1, cambios_de_otro_tutor_no_guardados: 1 })
  ok('6 · un cambio de otro tutor que no se guardó se dice', cod === 'FICHAS_DE_OTRO_TUTOR_RECHAZADAS' && !!claveDelRechazoDefinitivo(cod), String(cod))
  ok('7 · la ficha ajena que solo viaja de vuelta no avisa', codigoDelDescarte({ fichas_de_otro_tutor_rechazadas: 2, cambios_de_otro_tutor_no_guardados: 0 }) === undefined)
  ok('8 · el doble de la batería manda la misma clave', f.doble.includes('cambios_de_otro_tutor_no_guardados: 1'))
  return fallos
}

const ROTURAS = [
  ['vuelve a pedir el del otro tutor', 'paso3', '(yo ? [yo] : [])', "persons.filter(p => p.person_type_id === 'guardian')", '1 ·'],
  ['quien rellena pasa a ser el último', 'tutores', '(personas || []).find(', '[...(personas || [])].reverse().find(', '1 ·'],
  ['se pierde el de los hermanos', 'paso3', 'return [...ga, ...aa];', 'return ga;', '2 ·'],
  ['vuelve la clave que el KMS no manda', 'rechazos', 'descartes.cambios_de_otro_tutor_no_guardados', 'descartes.fichas_de_otro_tutor_rechazadas_n', '6 ·'],
  ['avisa por toda ficha ajena', 'rechazos', 'descartes.cambios_de_otro_tutor_no_guardados', 'descartes.fichas_de_otro_tutor_rechazadas', '7 ·'],
]
try {
  const hoy = medir(HOY)
  let n = hoy.length
  hoy.forEach(x => console.log('  ✗ ' + x))
  if (!n) console.log('  ✓ las 8 afirmaciones pasan')
  for (const [et, k, x, y, esperado] of ROTURAS) {
    if (HOY[k].split(x).length !== 2) throw new Ciega(`la rotura «${et}» no encuentra su línea`)
    const ok = medir({ ...HOY, [k]: HOY[k].replace(x, () => y) }).some(m => m.startsWith(esperado))
    console.log(`  ${ok ? '✓ rotura demostrada' : '✗ rotura NO detectada'} — ${et}`)
    if (!ok) n++
  }
  let ciega = false
  try { medir({ ...HOY, tutores: HOY.tutores.replace('function tutorQueOpera', 'function otroNombre') }) } catch (e) { ciega = e instanceof Ciega }
  console.log(`  ${ciega ? '✓' : '✗'} renombrar la pieza sale MEDICIÓN CIEGA`)
  if (!ciega) n++
  console.log(n ? `VEREDICTO: ROJO — ${n} fallo(s)` : 'VEREDICTO: VERDE')
  process.exit(n ? 1 : 0)
} catch (e) {
  console.log('VEREDICTO: ROJO — ' + (e instanceof Ciega ? 'MEDICIÓN CIEGA: ' : '') + e.message)
  process.exit(1)
}
