#!/usr/bin/env node
/**
 * EL PASO 3 PIDE SOLO LO DE QUIEN RELLENA (drenaje `:08` v2877, ① admisión).
 *
 * El servidor descarta lo que un tutor escribe por otro (DL-E49 §2), y el paso 3 OBLIGABA a declarar el
 * parentesco y la custodia del otro tutor: se contestaba algo que se tiraba siempre.
 *
 * EJECUTA `lib/tutoresDeLaSolicitud.js` y la `buildInitialRelations` REAL del paso 3. En pantalla lo mide
 * el recorrido `familia-monoparental-explicita`. Que lo descartado se diga: `lo-que-el-kms-descarta-se-dice.mjs`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const F = {
  tutores: 'frontend/src/lib/tutoresDeLaSolicitud.js',
  paso3: 'frontend/src/pages/steps/Step3Relations.jsx', paso2: 'frontend/src/pages/steps/Step2Persons.jsx',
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
  return fallos
}

const ROTURAS = [
  ['vuelve a pedir el del otro tutor', 'paso3', '(yo ? [yo] : [])', "persons.filter(p => p.person_type_id === 'guardian')", '1 ·'],
  ['quien rellena pasa a ser el último', 'tutores', '(personas || []).find(', '[...(personas || [])].reverse().find(', '1 ·'],
  ['se pierde el de los hermanos', 'paso3', 'return [...ga, ...aa];', 'return ga;', '2 ·'],
]
try {
  const hoy = medir(HOY)
  let n = hoy.length
  hoy.forEach(x => console.log('  ✗ ' + x))
  if (!n) console.log('  ✓ las 5 afirmaciones pasan')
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
  console.log(n ? `VEREDICTO: ROJO — ${n} fallo(s)` : 'VEREDICTO: VERDE — 5 afirmaciones y 4 roturas demostradas')
  process.exit(n ? 1 : 0)
} catch (e) {
  console.log('VEREDICTO: ROJO — ' + (e instanceof Ciega ? 'MEDICIÓN CIEGA: ' : '') + e.message)
  process.exit(1)
}
