#!/usr/bin/env node
/**
 * UN GUARDADO QUE FALLA NO SE OLVIDA PORQUE OTRO ENTRE (drenaje `:08` v2871).
 *
 * La cola recordaba UN guardado fallido y lo olvidaba con el siguiente que entraba: fallaba «Personas»,
 * entraba «Vínculos» y la pantalla decía «Todos los cambios guardados». El apoyo educativo del paso 4 se
 * mandaba además por su cuenta y su fallo no se decía. Y el paso 7 enviaba igual, que cierra la edición.
 * Aquí se EJECUTA `frontend/src/lib/guardadosFallidos.js` y se comprueba, por líneas, que la cola y las
 * pantallas la usan. En pantalla lo mide `guardado-que-falla-no-se-olvida` de `npm run e2e:wizard`.
 *
 * LÍMITE: un guardado que el KMS acepta y falla DESPUÉS, ya enviada la solicitud, no lo ve el paso 7; lo
 * dice el aviso `guardados_sin_aterrizar` del pulso.
 */
import { readFileSync } from 'node:fs'

const RAIZ = new URL('../../', import.meta.url)
const LIB = 'frontend/src/lib/guardadosFallidos.js'
const CTX = 'frontend/src/context/WizardContext.jsx'
const PAGINA = 'frontend/src/pages/WizardPage.jsx'
const PASO4 = 'frontend/src/pages/steps/Step4Health.jsx'
const PASO7 = 'frontend/src/pages/steps/Step7Review.jsx'
const EDAD = 'frontend/src/lib/fechaDeNacimiento.js'
const FUENTES = Object.fromEntries([LIB, CTX, PAGINA, PASO4, PASO7, EDAD].map(r => [r, readFileSync(new URL(r, RAIZ), 'utf8')]))
const cargar = (t) => import('data:text/javascript;base64,' + Buffer.from(t).toString('base64'))

async function medir(f) {
  const fallos = []; let n = 0
  const ok = (que, cond, visto) => { n++; if (!cond) fallos.push(`${que} (${JSON.stringify(visto)})`) }
  let L, E
  try { L = await cargar(f[LIB]); E = await cargar(f[EDAD]) } catch (e) { return { ciega: e.message } }
  if (typeof L.crearGuardadosFallidos !== 'function') return { ciega: `no existe crearGuardadosFallidos en ${LIB}` }
  if (typeof E.edadCumplida !== 'function') return { ciega: `no existe edadCumplida en ${EDAD}` }

  const g = L.crearGuardadosFallidos()
  const personas = g.sale({ fn: 'p1', clave: 'persons', que: 'Personas' })
  const vinculos = g.sale({ fn: 'v1', clave: 'relations', que: 'Vínculos' })
  ok('mientras nada falla no queda nada', !g.hay(), g.nombres())
  g.falla(personas); g.sale({ fn: 'd1', clave: 'documents', que: 'Documentos' })
  ok('que salga otro no olvida el que falló', g.hay() && g.nombres() === 'Personas', g.nombres())
  g.falla(vinculos)
  ok('se recuerdan todos, con su nombre', g.nombres() === 'Personas, Vínculos', g.nombres())
  const fuera = g.saca({ conActos: false })
  ok('se reenvían en su orden', fuera.map(x => x.fn).join() === 'p1,v1' && !g.hay(), fuera.map(x => x.fn))

  const viejo = g.sale({ fn: 'p2', clave: 'persons', que: 'Personas' })
  g.falla(viejo)
  g.sale({ fn: 'p3', clave: 'persons', que: 'Personas' })
  ok('uno nuevo sustituye al fallido de lo mismo', !g.hay(), g.nombres())
  ok('y el viejo que falla tarde no vuelve a pisarlo', g.falla(viejo) === false && !g.hay(), g.nombres())

  g.falla(g.sale({ fn: 'e', clave: 'envio', acto: true }))
  ok('el envío que falló no sale solo ni figura como paso sin guardar', !g.hay() && !g.saca({ conActos: false }).length, null)
  ok('pero «Reintentar» sí lo manda', g.saca({ conActos: true }).map(x => x.fn).join() === 'e', null)
  const a = g.sale({ fn: 'a', que: 'X' }), b = g.sale({ fn: 'b', que: 'X' })
  g.falla(a); g.falla(b)
  ok('sin clave, dos guardados son dos, y el nombre sale una vez', g.nombres() === 'X' && g.saca({ conActos: false }).length === 2, null)
  g.falla(a); g.vaciar()
  ok('al cerrar la sesión no queda nada', !g.hay(), null)

  const ed = (nac, hoy) => { const x = E.edadCumplida(nac, hoy); return x && `${x.anos}a${x.meses}m` }
  ok('la edad cuenta cumpleaños de calendario', ed('2020-03-15', new Date(2026, 2, 15)) === '6a0m' && ed('2020-03-15', new Date(2026, 2, 14)) === '5a11m', ed('2020-03-15', new Date(2026, 2, 15)))
  ok('y a los años cumplidos les pregunta lo mismo', E.anosCumplidos('2020-03-15', new Date(2026, 2, 14)) === 5 && E.edadCumplida('', new Date()) === null, null)

  const linea = (que, r, re) => ok(que, re.test(f[r]), r)
  linea('la cola vacía no dice «todo guardado» si algo falló', CTX, /else if \(fallidos\.hay\(\)\) marcarEstadoDeGuardado_\('error'/)
  linea('lo que no entró sale antes que lo nuevo', CTX, /reenviarFallidos\(false\);\s+return encolarUno\(nuevo\)/)
  linea('cerrar la sesión lo vacía', CTX, /guardadosFallidosRef\.current\.vaciar\(\)/)
  linea('cada paso sale con su clave', PAGINA, /clave: stepKey \}/)
  linea('el apoyo educativo va por la cola', PASO4, /enqueueSave\(\(\) => saveNeae\(/)
  linea('y su fallo llega a la cola', PASO4, /revokeStepUpFresh\(\); \/\/ falta el código: que se pida\s+throw err;/)
  linea('un vaciado sin aceptar se vuelve a declarar', PASO4, /neaeSinAceptarRef\.current\.has\(pid\)/)
  linea('no se envía con algo sin guardar', PASO7, /const sinGuardar = await drenarGuardados\(\);\s+if \(sinGuardar\) \{\s+setErr\([^\n]+\n\s+setSubmitting\(false\);\s+return;/)
  linea('el envío es un acto', PASO7, /enqueueSave\(submitFactory, \{ clave: 'envio', acto: true \}\)/)
  return { fallos, n }
}

const cierra = (v) => { console.log(`VEREDICTO: ${v}`); process.exit(v.startsWith('VERDE') ? 0 : 1) }
const base = await medir(FUENTES)
if (base.ciega) cierra(`ROJO — MEDICIÓN CIEGA: ${base.ciega}`)
if (base.fallos.length) cierra(`ROJO — ${base.fallos.join(' · ')}`)

const ROTURAS = [
  ['recordar solo el último', LIB, 'fallidos.push(envio)', 'fallidos = [envio]', 'se recuerdan todos'],
  ['olvidarlos cuando sale otro', LIB, 'fallidos = fallidos.filter(f => f.clave !== k);', 'fallidos = [];', 'no olvida el que falló'],
  ['reenviar lo viejo sobre lo nuevo', LIB, 'if (!esElUltimo(envio)) return false;', '', 'no vuelve a pisarlo'],
  ['reenviar solo el envío de la solicitud', LIB, 'conActos || !f.acto', 'true', 'no sale solo'],
  ['decir que está todo guardado', CTX, "else if (fallidos.hay()) marcar", "else if (false) marcar", 'todo guardado'],
  ['mandar el apoyo educativo por su cuenta', PASO4, 'enqueueSave(() => saveNeae(', '(() => saveNeae(', 'va por la cola'],
  ['enviar igual', PASO7, 'if (sinGuardar) {', 'if (false) {', 'no se envía'],
  ['la edad por días medios', EDAD, '(ahora.getDate() < Number(f[3]) ? 1 : 0)', '0', 'cumpleaños de calendario'],
]
for (const [que, r, de, a, debe] of ROTURAS) {
  if (FUENTES[r].split(de).length !== 2) cierra(`ROJO — MEDICIÓN CIEGA: la rotura «${que}» no encuentra qué romper`)
  const x = await medir({ ...FUENTES, [r]: FUENTES[r].replace(de, () => a) })
  if (x.ciega || !x.fallos.some(t => t.includes(debe))) cierra(`ROJO — la rotura «${que}» no se ve: ${JSON.stringify(x)}`)
}
const renombrada = await medir({ ...FUENTES, [LIB]: FUENTES[LIB].replaceAll('crearGuardadosFallidos', 'otroNombre') })
if (!renombrada.ciega) cierra('ROJO — un renombre no sale como MEDICIÓN CIEGA')
cierra(`VERDE — ${base.n} afirmaciones, ${ROTURAS.length} roturas vistas y 1 medición ciega vista`)
