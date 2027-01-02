#!/usr/bin/env node
/**
 * EL «ATRÁS» DEL MÓVIL VUELVE UN PASO, NO ECHA DE LA SOLICITUD (drenaje `:08` v3156).
 *
 * Los once pasos viven en una sola dirección y nadie atendía el gesto de atrás: en el paso 5 sacaba al
 * tutor del asistente, perdía lo escrito y volver a entrar pide otro código.
 * Se EJECUTA `frontend/src/lib/atrasDelNavegador.js` con un historial de mentira que, como el de verdad,
 * contesta tarde; y se comprueba, por líneas, quién lo pide. En pantalla lo mide el recorrido del mismo
 * nombre de la batería.
 *
 * LÍMITES: Chrome puede saltarse las entradas de una página que nadie ha tocado todavía; en cuanto el
 * tutor toca algo, no. Y «adelante» no avanza, a propósito.
 */
import { readFileSync } from 'node:fs'

const RAIZ = new URL('../../', import.meta.url)
const LIB = 'frontend/src/lib/atrasDelNavegador.js'
const PAGINA = 'frontend/src/pages/WizardPage.jsx'
const NAV = 'frontend/src/components/StepNav.jsx'
const PREGUNTA = 'frontend/src/components/ConfirmDialog.jsx'
const FUENTES = Object.fromEntries([LIB, PAGINA, NAV, PREGUNTA].map(r => [r, readFileSync(new URL(r, RAIZ), 'utf8')]))

function navegador() {
  const pila = [{ fuera: true }, { idx: 1, key: 'k' }]; let i = 1
  const tareas = []; const oyentes = []
  const moverse = (d) => tareas.push(() => {
    const a = i + d
    if (a < 0 || a >= pila.length) return
    i = a; oyentes.slice().forEach(f => f({ state: pila[i] }))
  })
  return {
    pila, ahora: () => i, gesto: moverse,
    asentar: () => { let n = 0; while (tareas.length && n++ < 60) tareas.shift()(); return n < 60 },
    ventana: {
      history: {
        scrollRestoration: 'auto',
        get state() { return pila[i] },
        replaceState: (s) => { pila[i] = s },
        pushState: (s) => { pila.length = i + 1; pila.push(s); i++ },
        go: moverse,
      },
      addEventListener: (_, f) => oyentes.push(f),
      removeEventListener: (_, f) => oyentes.splice(oyentes.indexOf(f), 1),
      setTimeout: (f) => tareas.push(f),
    },
    oyentes,
  }
}

async function medir(f) {
  const fallos = []; let n = 0
  const ok = (que, cond, visto) => { n++; if (!cond) fallos.push(`${que} (${JSON.stringify(visto)})`) }
  let L
  try { L = await import('data:text/javascript;base64,' + Buffer.from(f[LIB]).toString('base64')) } catch (e) { return { ciega: e.message } }
  for (const pieza of ['atenderElAtras', 'publicarLaVuelta', 'laVueltaDelPaso']) {
    if (typeof L[pieza] !== 'function') return { ciega: `no existe ${pieza} en ${LIB}` }
  }
  const montar = (paso, mover = true) => {
    const nav = navegador(); const e = { paso, vueltas: 0, visible: true }
    const a = L.atenderElAtras(nav.ventana, () => (e.visible ? { paso: e.paso, volver: () => { e.vueltas++; if (mover) ir(e.paso - 1) } } : null))
    const ir = (p) => { e.paso = p; a.igualar() }
    a.igualar()
    return { nav, e, a, ir, deAqui: () => nav.pila[nav.ahora()].kisPaso }
  }

  const u = montar(4)
  ok('al llegar al paso 5 hay cuatro pasos detrás', u.deAqui() === 4 && u.nav.pila.length === 6, u.nav.pila)
  ok('lo que llevaba la entrada se conserva', u.nav.pila.slice(1).every(x => x.key === 'k' && x.idx === 1), u.nav.pila)
  u.nav.gesto(-1); u.nav.asentar()
  ok('el gesto vuelve UN paso, por el «Atrás» del paso', u.e.paso === 3 && u.e.vueltas === 1 && u.deAqui() === 3, [u.e, u.deAqui()])
  u.nav.gesto(-1); u.nav.gesto(-1); u.nav.asentar()
  ok('dos gestos seguidos, dos pasos', u.e.paso === 1 && u.e.vueltas === 3 && u.deAqui() === 1, [u.e, u.deAqui()])
  u.nav.gesto(1); u.nav.asentar()
  ok('«adelante» no avanza', u.e.paso === 1 && u.e.vueltas === 3 && u.deAqui() === 1, [u.e, u.deAqui()])
  u.nav.gesto(-1); u.nav.asentar(); u.nav.gesto(-1); u.nav.asentar()
  ok('desde el primer paso sí se sale', u.e.paso === 0 && u.nav.pila[u.nav.ahora()].fuera === true, [u.e, u.nav.ahora()])

  const b = montar(5)
  b.ir(4); b.ir(3); b.nav.asentar()
  ok('dos «Atrás» de la pantalla seguidos no descolocan nada', b.e.paso === 3 && b.e.vueltas === 0 && b.deAqui() === 3, [b.e, b.deAqui()])
  b.nav.gesto(-1); b.nav.asentar()
  ok('y el gesto de después vuelve uno más', b.e.paso === 2 && b.e.vueltas === 1, b.e)
  b.ir(3); b.nav.gesto(-1); b.nav.asentar()
  ok('avanzar y volver con el gesto', b.e.paso === 2 && b.deAqui() === 2, [b.e, b.deAqui()])

  const r = montar(5)
  r.ir(4); r.ir(5); r.nav.asentar()
  ok('«Atrás» y «Continuar» muy seguidos no se toman por un gesto', r.e.paso === 5 && r.e.vueltas === 0 && r.deAqui() === 5, [r.e, r.deAqui()])

  const q = montar(3, false)
  q.nav.gesto(-1); q.nav.asentar()
  ok('con una pregunta abierta se queda en el paso y la entrada se repone', q.e.paso === 3 && q.e.vueltas === 1 && q.deAqui() === 3, [q.e, q.deAqui()])

  const v = montar(3); v.e.visible = false
  v.nav.gesto(-1); v.nav.asentar()
  ok('con la verja del código delante el paso no se mueve', v.e.paso === 3 && v.e.vueltas === 0, v.e)
  v.e.visible = true; v.a.igualar(); v.nav.asentar()
  ok('y al volver el paso se pone al día', v.deAqui() === 3, v.deAqui())
  ok('cada paso empieza arriba, y al salir se deja como estaba', v.nav.ventana.history.scrollRestoration === 'manual' && (v.a.soltar(), v.nav.ventana.history.scrollRestoration === 'auto' && !v.nav.oyentes.length), null)

  const una = () => 1, otra = () => 2
  const quitarUna = L.publicarLaVuelta(una); L.publicarLaVuelta(otra); quitarUna()
  ok('un paso que se va no se lleva la vuelta del que entra', L.laVueltaDelPaso() === otra, null)

  const linea = (que, r, re) => ok(que, re.test(f[r]), r)
  linea('cada paso publica SU «Atrás»', NAV, /hayVuelta \? publicarLaVuelta\(\(\) => volverRef\.current\(\)\)/)
  linea('el gesto pide ese «Atrás»', PAGINA, /\(laVueltaDelPaso\(\) \|\| handleBack\)\(\);/)
  linea('una pregunta abierta se cancela', PAGINA, /if \(cancelarLaPregunta\(\) \|\| cerrarLaPolitica\(\)\) return;/)
  linea('y se cancela diciendo que NO', PREGUNTA, /export function cancelarLaPregunta\(\) \{\s+if \(!responder\) return false;\s+responder\(false\);/)
  linea('las entradas se igualan al cambiar de paso', PAGINA, /atrasRef\.current\.igualar\(\); \}, \[currentStep, hayPasoEnPantalla\]\)/)
  ok('la dirección no cambia', !/(?:push|replace)State\([^)]*''\s*,/.test(f[LIB]), null)
  return { fallos, n }
}

const cierra = (v) => { console.log(`VEREDICTO: ${v}`); process.exit(v.startsWith('VERDE') ? 0 : 1) }
const base = await medir(FUENTES)
if (base.ciega) cierra(`ROJO — MEDICIÓN CIEGA: ${base.ciega}`)
if (base.fallos.length) cierra(`ROJO — ${base.fallos.join(' · ')}`)

const ROTURAS = [
  ['no dejar entradas', LIB, 'while (aqui < paso) {', 'while (false) {', 'hay cuatro pasos detrás'],
  ['perder lo de la entrada', LIB, 'pushState({ ...historial.state,', 'pushState({', 'se conserva'],
  ['que el gesto no haga nada', LIB, 'if (destino < ahora.paso) ahora.volver();', '', 'vuelve UN paso'],
  ['dejar pasar adelante', LIB, 'if (aqui > paso) { historial.go(paso - aqui); return true; }', 'if (aqui > paso) return false;', '«adelante» no avanza'],
  ['no esperar lo nuestro', LIB, 'if (esperando) { esperando = false; igualar(); return; }', 'esperando = false;', 'no se toman por un gesto'],
  ['pedir dos veces lo mismo', LIB, 'if (ahora && !esperando)', 'if (ahora)', 'no descolocan'],
  ['mover el paso tras la verja', LIB, 'if (destino === null || !ahora) return;', 'if (destino === null || !ahora) throw new Error("x");', null],
  ['no reponer la entrada', LIB, 'ventana.setTimeout(igualar, 0);', '', 'la entrada se repone'],
  ['llevarse la vuelta ajena', LIB, 'if (vuelta === fn) vuelta = null;', 'vuelta = null;', 'no se lleva la vuelta'],
  ['saltarse el «Atrás» del paso', PAGINA, '(laVueltaDelPaso() || handleBack)()', 'handleBack()', 'pide ese «Atrás»'],
  ['no cerrar la política abierta', PAGINA, ' || cerrarLaPolitica()', '', 'pregunta abierta se cancela'],
  ['no cancelar la pregunta', PAGINA, 'if (cancelarLaPregunta() || cerrarLaPolitica()) return;', '', 'pregunta abierta se cancela'],
  ['no publicar', NAV, 'publicarLaVuelta(() => volverRef.current())', 'undefined', 'publica SU'],
]
for (const [que, r, de, a, debe] of ROTURAS) {
  if (FUENTES[r].split(de).length !== 2) cierra(`ROJO — MEDICIÓN CIEGA: la rotura «${que}» no encuentra qué romper`)
  let x
  try { x = await medir({ ...FUENTES, [r]: FUENTES[r].replace(de, () => a) }) } catch (e) { x = { revienta: e.message } }
  const vista = debe === null ? !!x.revienta : (x.fallos || []).some(t => t.includes(debe))
  if (!vista) cierra(`ROJO — la rotura «${que}» no se ve: ${JSON.stringify(x)}`)
}
const renombrada = await medir({ ...FUENTES, [LIB]: FUENTES[LIB].replaceAll('atenderElAtras', 'otroNombre') })
if (!renombrada.ciega) cierra('ROJO — un renombre no sale como MEDICIÓN CIEGA')
cierra(`VERDE — ${base.n} afirmaciones, ${ROTURAS.length} roturas vistas y 1 medición ciega vista`)
