#!/usr/bin/env node
/**
 * QUÉ PROTEGE: que quien tiene guardada la página de ANTES de una publicación no se quede con la
 * pantalla en BLANCO: la página vieja pide un programa que ya no existe (drenaje `:08` v3130).
 *
 * Saca de `frontend/index.html` el trozo que la protege y lo EJECUTA con un navegador de mentira: el
 * programa no llega, y se mira si recarga, si lo dice, o si se queda en vueltas.
 *
 * ⛔ QUÉ NO AFIRMA: que un navegador de verdad avise de que el programa no llegó, ni cuánto tiempo
 * guarda la página GitHub Pages. Lo primero lo mide el recorrido
 * `la-pagina-vieja-no-se-queda-en-blanco` de la batería.
 *
 *   node scripts/servidor/la-pagina-vieja-no-se-queda-en-blanco.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PAGINA = 'frontend/index.html'
class Ciega extends Error {}
const VIEJO = 'https://x.invalid/assets/viejo-AAAA1111.js'
const conPrograma = (n) => `<html><script type="module" crossorigin src="/assets/${n}"></script></html>`

/** Un navegador de mentira con la página vieja abierta por un enlace. */
function navegador(codigo, { contesta, estado = null, ahora = 1_000_000, conRaiz = true }) {
  const nodo = (tag) => ({ tag, hijos: [], style: {}, attrs: {}, textContent: '',
    get firstChild() { return this.hijos[0] || null },
    setAttribute(k, v) { this.attrs[k] = v },
    appendChild(h) { this.hijos.push(h); return h } })
  const raiz = nodo('div')
  const alCargar = []
  const v = { recargas: 0, pedidos: [], raiz, hayRaiz: conRaiz, oyentes: [] }
  const history = { state: estado, replaceState(s, _t, url) { this.state = s; v.urlNueva = url } }
  const ctx = {
    document: { getElementById: () => (v.hayRaiz ? raiz : null), createElement: nodo,
      addEventListener: (q, f) => { if (q === 'DOMContentLoaded') alCargar.push(f) } },
    location: { href: 'https://x.invalid/?a=1#/resume/SECRETO', reload() { v.recargas++ } },
    history, Date: { now: () => ahora }, String,
    fetch: (url, o) => { v.pedidos.push({ url, o }); return contesta() },
  }
  ctx.window = { addEventListener: (q, f, captura) => { if (q === 'error' && captura === true) v.oyentes.push(f) } }
  vm.runInNewContext(codigo, ctx)
  v.falla = async (target) => { v.oyentes.forEach((f) => f({ target })); for (let i = 0; i < 8; i++) await null }
  v.termina = () => { v.hayRaiz = true; alCargar.forEach((f) => f()) }
  v.estado = () => history.state
  v.texto = () => JSON.stringify(raiz)
  return v
}
const PROGRAMA = { tagName: 'SCRIPT', type: 'module', src: VIEJO }
const responde = (html, ok = true) => () => Promise.resolve({ ok, text: () => Promise.resolve(html) })

async function medir(conComentarios) {
  const html = conComentarios.replace(/<!--[\s\S]*?-->/g, '')
  const fallos = []
  let n = 0
  const ok = (cond, que) => { n++; if (!cond) fallos.push(que) }

  const trozos = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].filter((m) => m[1].includes('recargaPorVieja'))
  if (trozos.length !== 1) throw new Ciega(`${PAGINA} no tiene el trozo que protege la página vieja`)
  const codigo = trozos[0][1]
  ok(trozos[0].index < html.indexOf('</head>'), 'el trozo no va en la cabecera: el programa falla antes de que nadie escuche')

  const nueva = responde(conPrograma('nuevo-BBBB2222.js'))
  let v = navegador(codigo, { contesta: nueva })
  await v.falla(PROGRAMA)
  ok(v.recargas === 1, 'con una versión nueva publicada la página vieja no se recarga: pantalla en blanco')
  ok(!v.raiz.firstChild, 'dice que no se pudo cargar cuando ya está recargando')
  ok(v.pedidos[0] && v.pedidos[0].o && v.pedidos[0].o.cache === 'reload', 'vuelve a pedir la página guardada, no la de verdad')
  ok(v.pedidos.every((p) => !p.url.includes('SECRETO')), 'el enlace del tutor sale en la petición')
  ok(v.urlNueva === undefined, 'cambia la dirección: el enlace se perdería al recargar')

  const marca = v.estado()
  v = navegador(codigo, { contesta: nueva, estado: marca, ahora: 1_005_000 })
  await v.falla(PROGRAMA)
  ok(v.recargas === 0, 'recarga una y otra vez sin parar')
  ok(/No se ha podido/.test(v.texto()) && /could not be loaded/.test(v.texto()), 'al no poder recargar se queda en blanco sin decirlo')
  v = navegador(codigo, { contesta: nueva, estado: marca, ahora: 9_000_000 })
  await v.falla(PROGRAMA)
  ok(v.recargas === 1, 'una recarga antigua impide la de la publicación siguiente')
  v = navegador(codigo, { contesta: nueva, estado: { idx: 3 } })
  await v.falla(PROGRAMA)
  ok(v.estado().idx === 3, 'pierde lo que la página tenía apuntado en su historial')

  for (const [que, contesta] of [
    ['sin conexión', () => Promise.reject(new Error('red'))],
    ['con la misma versión', responde(conPrograma('viejo-AAAA1111.js'))],
    ['con una página de error', responde(conPrograma('nuevo-BBBB2222.js'), false)],
    ['con una página que no es ésta', responde('<html>wifi del hotel</html>')],
  ]) {
    v = navegador(codigo, { contesta })
    await v.falla(PROGRAMA)
    ok(v.recargas === 0, `${que} recarga sin que vaya a servir de nada`)
    const boton = v.raiz.firstChild && v.raiz.firstChild.hijos.find((h) => h.tag === 'button')
    ok(!!boton, `${que} se queda en blanco sin botón para volver a intentarlo`)
    if (boton) { boton.onclick(); ok(v.recargas === 1, `${que} el botón no vuelve a intentarlo`) }
  }

  v = navegador(codigo, { contesta: () => Promise.reject(new Error('red')), conRaiz: false })
  await v.falla(PROGRAMA)
  v.termina()
  ok(!!v.raiz.firstChild, 'si el programa falla antes de que la página acabe de llegar, no se dice nada')

  for (const ajeno of [{ tagName: 'SCRIPT', type: '', src: 'https://otro.invalid/a.js' }, { tagName: 'IMG', src: 'x' }, {}]) {
    v = navegador(codigo, { contesta: nueva })
    await v.falla(ajeno)
    ok(v.recargas === 0 && !v.pedidos.length, `recarga por algo que no es el programa (${ajeno.tagName || 'un error del código'})`)
  }
  return { fallos, n }
}

const cambia = (txt, de, a) => {
  if (!txt.includes(de)) throw new Ciega(`no encuentro el trozo que se rompe a propósito: ${de}`)
  return txt.replace(de, a)
}

try {
  const html = readFileSync(join(RAIZ, PAGINA), 'utf8')
  const { fallos, n } = await medir(html)
  fallos.forEach((f) => console.log(`✗ ${f}`))
  const roturas = [
    ['no escucha al programa', "s.type !== 'module'", 'true', /pantalla en blanco/],
    ['pide la página guardada', "{ cache: 'reload' }", '{}', /no la de verdad/],
    ['recarga sin límite', '< 60000) return true', '< 60000) return false', /sin parar/],
    ['recarga aunque no haya otra', 'hayOtra && !yaSeRecargo()', '!yaSeRecargo()', /no vaya a servir|sin que vaya/],
    ['calla si no hay red', '.catch(decirlo)', '.catch(function () {})', /sin conexión se queda/],
    ['manda el enlace', "location.href.split('#')[0]", 'location.href', /sale en la petición/],
    ['recarga por cualquier script', "s.type !== 'module'", 'false', /no es el programa/],
  ]
  for (const [nombre, de, a, re] of roturas) {
    const visto = (await medir(cambia(html, de, a))).fallos.some((x) => re.test(x))
    console.log(`${visto ? '✓' : '✗'} rotura «${nombre}»`)
    if (!visto) fallos.push(`la rotura «${nombre}» pasa sin que se note`)
  }
  let ciega = false
  try { await medir(html.replaceAll('recargaPorVieja', 'otroNombre')) } catch (e) { ciega = e instanceof Ciega }
  console.log(`${ciega ? '✓' : '✗'} quitarlo de la página sale MEDICIÓN CIEGA`)
  if (!ciega) fallos.push('quitarlo de la página no sale MEDICIÓN CIEGA')

  if (fallos.length) { console.log(`VEREDICTO: ROJO — ${fallos[0]}`); process.exitCode = 1 }
  else console.log(`VEREDICTO: VERDE — ${n} afirmaciones y ${roturas.length + 1} roturas demostradas`)
} catch (e) {
  console.log(`VEREDICTO: ROJO — ${e instanceof Ciega ? 'MEDICIÓN CIEGA: ' : ''}${e.message}`)
  process.exitCode = 1
}
