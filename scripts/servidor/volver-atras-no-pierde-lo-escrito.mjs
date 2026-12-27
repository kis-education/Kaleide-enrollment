#!/usr/bin/env node
/**
 * VOLVER ATRÁS, O IRSE DE LA PÁGINA, NO PIERDE LO ESCRITO (drenaje `:38` v2872).
 *
 * En los pasos 2-5 «Atrás» no mandaba nada: si después se cerraba la página, lo escrito se perdía. Al irse
 * de la página solo salía el paso de personas, y con la forma de la PANTALLA: sin la nacionalidad, el
 * documento de identidad ni un teléfono recién escrito, que ahí son campos sueltos.
 * Aquí se EJECUTA `frontend/src/lib/loTecleado.js` y se comprueba, por líneas, que cada paso lo publica y
 * que las dos salidas lo piden. En pantalla lo mide `volver-atras-no-pierde-lo-escrito` de la batería.
 *
 * LÍMITES: los pasos 8 a 10 no publican borrador; y cerrar el navegador de golpe depende de que le dé
 * tiempo a sacar la petición (no hay respuesta que esperar).
 */
import { readFileSync } from 'node:fs'

const RAIZ = new URL('../../', import.meta.url)
const LIB = 'frontend/src/lib/loTecleado.js'
const PAGINA = 'frontend/src/pages/WizardPage.jsx'
const CTX = 'frontend/src/context/WizardContext.jsx'
const P2 = 'frontend/src/pages/steps/Step2Persons.jsx'
const P3 = 'frontend/src/pages/steps/Step3Relations.jsx'
const P4 = 'frontend/src/pages/steps/Step4Health.jsx'
const P5 = 'frontend/src/pages/steps/Step5Questions.jsx'
const FUENTES = Object.fromEntries([LIB, PAGINA, CTX, P2, P3, P4, P5].map(r => [r, readFileSync(new URL(r, RAIZ), 'utf8')]))

async function medir(f) {
  const fallos = []; let n = 0
  const ok = (que, cond, visto) => { n++; if (!cond) fallos.push(`${que} (${JSON.stringify(visto)})`) }
  let L
  try { L = await import('data:text/javascript;base64,' + Buffer.from(f[LIB]).toString('base64')) } catch (e) { return { ciega: e.message } }
  for (const pieza of ['personasAMedias', 'vinculosAGuardar', 'vinculosAMedias']) {
    if (typeof L[pieza] !== 'function') return { ciega: `no existe ${pieza} en ${LIB}` }
  }

  const mala = (p) => /^00/.test(p.date_of_birth || '')
  const ana = { person_id: 'a', first_name: 'A', date_of_birth: '2019-01-02', nationalities: [{ nationality_id: 'x' }] }
  ok('personas: sin ningún nombre no se manda nada', L.personasAMedias([{ first_name: ' ' }, {}], [], mala) === null, null)
  ok('personas: lo escrito sale entero', JSON.stringify(L.personasAMedias([ana, { ...ana, person_id: 'b' }], [], mala)) === JSON.stringify([ana, { ...ana, person_id: 'b' }]), null)
  ok('personas: quien aún no tiene nombre espera a «Continuar»', JSON.stringify(L.personasAMedias([ana, { person_id: 'b', first_name: ' ', emails: [{ email_address: 'a@b.co' }] }], [], mala)) === JSON.stringify([ana]), null)
  const aMedias = (antes) => L.personasAMedias([{ ...ana, date_of_birth: '0020-09-01' }], antes, mala)[0].date_of_birth
  ok('personas: un año a medias deja la fecha buena que hubiera', aMedias([ana]) === '2019-01-02', aMedias([ana]))
  ok('personas: y si no la había, ninguna', aMedias([]) === '' && aMedias([{ ...ana, date_of_birth: '0011-01-01' }]) === '', null)

  const v = L.vinculosAMedias([{ relation_id: '2', relation_type_id: 't', _kind: 'k' }, { relation_id: '3' }, { relation_id: '1', relation_type_id: 't', _RowNumber: 4 }])
  ok('vínculos: solo los que ya dicen el parentesco, limpios y en orden', JSON.stringify(v) === '[{"relation_id":"1","relation_type_id":"t"},{"relation_id":"2","relation_type_id":"t"}]', v)
  ok('vínculos: sin ninguno no se manda nada', L.vinculosAMedias([{ relation_id: '3' }]) === null && L.vinculosAMedias() === null, null)
  ok('vínculos: «Continuar» los manda todos', L.vinculosAGuardar([{ relation_id: '3' }]).length === 1, null)

  const linea = (que, r, re) => ok(que, re.test(f[r]), r)
  linea('«Atrás» manda lo escrito antes de soltar el paso', PAGINA, /mandarLoTecleado\(\);[^\n]*\n\s+setCurrentStep\(prevStep\)/)
  linea('irse de la página también', PAGINA, /visibilityState === 'hidden'\) mandarLoTecleado\(\)/)
  linea('por la cola de siempre', PAGINA, /encolarGuardadoDelPaso\(borrador\.stepKey, borrador\.data/)
  linea('la huella es la de lo último que salió, por donde saliera', PAGINA, /if \(needsSave\) \{\s+ultimaDescargaRef\.current = huellaDelPaso_\(stepKey, data\);/)
  linea('un guardado que aterriza no deshace lo escrito mientras volaba', PAGINA, /updateStep\('persons', \(ahora\) => \(ahora\?\.length \? ahora : data\)/)
  linea('dos envíos del cuestionario no se cruzan', CTX, /\(colasPropiasRef\.current\[envio\.clave\] \|\| Promise\.resolve\(\)\)\.then/)
  linea('el paso 2 sale con la forma del servidor', P2, /personasAMedias\(aGuardar\(\), stepData\.persons, nacimientoImposible_\)/)
  linea('y rescata el teléfono de la pantalla', P2, /const aGuardar = \(\) => rescatarTelefonosDeLaPantalla\([^\n]+\.map\(transformPersonForSave\)/)
  linea('el paso 3 publica los vínculos', P3, /locked \? null : vinculosAMedias\(relations\)/)
  linea('el paso 4, la salud solo si se tocó, y el apoyo educativo', P4, /saludTocada\.current\.size\s+\? \{ stepKey: 'health', data: healthAEnviar_\(\), ademas: persistNeae \}\s+: \{ ademas: persistNeae \}/)
  linea('el paso 5, lo contestado que no haya salido', P5, /if \(sinMandar\.current\) guardarLoContestado\(\)/)
  linea('y deja de estar pendiente al salir', P5, /const guardarLoContestado = \(\) => \{\s+sinMandar\.current = false;/)
  for (const [paso, r] of [['2', P2], ['3', P3], ['4', P4], ['5', P5]]) {
    linea(`el paso ${paso} registra su borrador`, r, /registrarBorradorDelPaso\(\(\) => borradorRef\.current\(\)\)/)
    ok(`el paso ${paso}, cerrado, no manda nada`, /locked\) return null|locked \? null/.test(f[r]), r)
  }
  const guarda = [LIB, PAGINA].filter(r => /(?:session|local)Storage\.setItem|sendBeacon\(/.test(f[r]))
  ok('nada de esto se guarda en el navegador', !guarda.length, guarda)
  return { fallos, n }
}

const cierra = (v) => { console.log(`VEREDICTO: ${v}`); process.exit(v.startsWith('VERDE') ? 0 : 1) }
const base = await medir(FUENTES)
if (base.ciega) cierra(`ROJO — MEDICIÓN CIEGA: ${base.ciega}`)
if (base.fallos.length) cierra(`ROJO — ${base.fallos.join(' · ')}`)

const ROTURAS = [
  ['mandar fichas en blanco', LIB, "String(p.first_name || '').trim()", 'true', 'sin ningún nombre'],
  ['guardar el año a medias', LIB, 'if (!fechaImposible(p)) return p;', 'return p;', 'un año a medias'],
  ['borrar la fecha que había', LIB, "buena ? antes.date_of_birth : ''", "''", 'un año a medias'],
  ['mandar vínculos sin parentesco', LIB, 'r && r.relation_type_id', 'r', 'solo los que ya dicen'],
  ['mandar campos de la pantalla', LIB, 'return limpio;', 'return r;', 'limpios y en orden'],
  ['mandar a quien aún no tiene nombre', LIB, 'return conNombre.map(p => {', 'return personas.map(p => {', 'espera a «Continuar»'],
  ['que «Atrás» no mande', PAGINA, 'mandarLoTecleado();   // antes', '// antes', '«Atrás» manda'],
  ['que irse no mande', PAGINA, "=== 'hidden') mandarLoTecleado();", "=== 'hidden') return;", 'irse de la página'],
  ['no mandar la forma del servidor', P2, 'personasAMedias(aGuardar(),', 'personasAMedias(persons,', 'forma del servidor'],
  ['mandar la salud sin tocar', P4, 'return saludTocada.current.size\n', 'return true\n', 'solo si se tocó'],
  ['cruzar los envíos', CTX, '(colasPropiasRef.current[envio.clave] || Promise.resolve())', 'Promise.resolve()', 'no se cruzan'],
  ['no soltar lo contestado', P5, 'if (sinMandar.current) guardarLoContestado();', '', 'lo contestado'],
]
for (const [que, r, de, a, debe] of ROTURAS) {
  if (FUENTES[r].split(de).length !== 2) cierra(`ROJO — MEDICIÓN CIEGA: la rotura «${que}» no encuentra qué romper`)
  const x = await medir({ ...FUENTES, [r]: FUENTES[r].replace(de, () => a) })
  if (x.ciega || !x.fallos.some(t => t.includes(debe))) cierra(`ROJO — la rotura «${que}» no se ve: ${JSON.stringify(x)}`)
}
const renombrada = await medir({ ...FUENTES, [LIB]: FUENTES[LIB].replaceAll('personasAMedias', 'otroNombre') })
if (!renombrada.ciega) cierra('ROJO — un renombre no sale como MEDICIÓN CIEGA')
cierra(`VERDE — ${base.n} afirmaciones, ${ROTURAS.length} roturas vistas y 1 medición ciega vista`)
