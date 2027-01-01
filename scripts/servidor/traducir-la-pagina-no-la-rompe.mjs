#!/usr/bin/env node
/**
 * TRADUCIR LA PÁGINA CON EL NAVEGADOR NO LA ROMPE (drenaje `:08` v3102)
 *
 * Lo que pasaba: el traductor de Chrome cambia cada texto por un `<font>`. La aplicación sigue teniendo
 * en la mano el texto quitado, así que al poner algo delante o quitarlo el navegador lanzaba y la
 * pantalla se quedaba EN BLANCO, y un importe o un porcentaje que cambiaba se seguía leyendo VIEJO.
 *
 * Qué protege: `frontend/src/lib/paginaTraducida.js`, montado UNA vez en cada arranque, y que la página
 * diga en qué idioma está (es lo que mira el navegador para ofrecer traducirla).
 *
 * Cómo lo mide: ejecuta la pieza REAL sobre una página de mentira en memoria que lanza como el
 * navegador cuando se le pide quitar, o poner delante de, algo que no está ahí.
 *
 * Roturas demostradas: no atender a poner delante · a quitar · a cambiar el texto · dejar la traducción
 * vieja al reponer el texto · no montarla en un arranque. Un renombre sale MEDICIÓN CIEGA.
 *
 * Límite: con React y un navegador de verdad lo mide la batería del asistente (recorridos
 * `la-pagina-traducida` y `reparto-por-hijo-no-se-pisa`). La pieza es la misma en los dos repositorios.
 *
 * Solo lee el repositorio.   node scripts/servidor/traducir-la-pagina-no-la-rompe.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const LIB = 'frontend/src/lib/paginaTraducida.js'
const ARRANQUES = ['frontend/src/main.jsx']
const lee = (f) => fs.readFileSync(path.join(RAIZ, f), 'utf8')

class Ciega extends Error {}

function cargar(src) {
  for (const f of ['aguantarLaTraduccion', 'decirElIdioma']) {
    if (!src.includes(`export function ${f}(`)) throw new Ciega(`${LIB} ya no exporta ${f}`)
  }
  return new Function(`${src.replaceAll('export function', 'function')}\nreturn { aguantarLaTraduccion, decirElIdioma }`)()
}

/** Una página en memoria, nueva cada vez: la pieza toca los prototipos. */
function pagina() {
  const avisar = []
  const noEsta = (que) => { const e = new Error(`${que}: ese nodo no es hijo de éste`); e.name = 'NotFoundError'; throw e }
  class Node {
    constructor(nodeType, nodeName) { this.nodeType = nodeType; this.nodeName = nodeName; this.parentNode = null; this.hijos = [] }
    contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false }
    get leido() { return this.nodeType === 3 ? this.data : this.hijos.map((h) => h.leido).join('') }
    get nodeValue() { return this.data ?? null }
    set nodeValue(v) { if (this.nodeType === 3) this.data = String(v) }
    removeChild(n) {
      const i = this.hijos.indexOf(n)
      if (i < 0) noEsta('removeChild')
      this.hijos.splice(i, 1); n.parentNode = null
      avisar.forEach((f) => f({ addedNodes: [], removedNodes: [n], previousSibling: this.hijos[i - 1] || null, nextSibling: this.hijos[i] || null }))
      return n
    }
    insertBefore(n, delante) {
      if (delante && !this.hijos.includes(delante)) noEsta('insertBefore')
      if (n.parentNode) Node.nativo.removeChild.call(n.parentNode, n)
      this.hijos.splice(delante ? this.hijos.indexOf(delante) : this.hijos.length, 0, n); n.parentNode = this
      const i = this.hijos.indexOf(n)
      avisar.forEach((f) => f({ addedNodes: [n], removedNodes: [], previousSibling: this.hijos[i - 1] || null, nextSibling: this.hijos[i + 1] || null }))
      return n
    }
    appendChild(n) { return Node.nativo.insertBefore.call(this, n, null) }
    replaceChild(n, viejo) {
      const i = this.hijos.indexOf(viejo)
      if (i < 0) noEsta('replaceChild')
      this.hijos[i] = n; n.parentNode = this; viejo.parentNode = null
      avisar.forEach((f) => f({ addedNodes: [n], removedNodes: [viejo], previousSibling: this.hijos[i - 1] || null, nextSibling: this.hijos[i + 1] || null }))
      return viejo
    }
  }
  Node.nativo = { removeChild: Node.prototype.removeChild, insertBefore: Node.prototype.insertBefore }
  class Text extends Node { constructor(t) { super(3, '#text'); this.data = t } }
  class MutationObserver { constructor(f) { this.f = f } observe() { avisar.push((c) => this.f([c])) } }
  const el = (nombre, ...hijos) => { const n = new Node(1, nombre); hijos.forEach((h) => Node.nativo.insertBefore.call(n, h, null)); return n }
  const texto = (t) => new Text(t)
  const traducido = (t) => el('FONT', el('FONT', texto(t)))
  return {
    ventana: { Node, Text, MutationObserver, document: { documentElement: new Node(1, 'HTML') } }, el, texto,
    /** Las dos formas de sustituir: de una vez, o poniendo la traducción y quitando después el original. */
    traducir(t, comoSeLee, deUnaVez) {
      const padre = t.parentNode, f = traducido(comoSeLee)
      if (deUnaVez) padre.replaceChild(f, t)
      else { Node.nativo.insertBefore.call(padre, f, t); Node.nativo.removeChild.call(padre, t) }
    },
  }
}

function medir(src, arranques) {
  const fallos = []
  let n = 0
  const ok = (cond, texto) => { n++; if (!cond) fallos.push(texto) }
  const intenta = (que, f) => { try { f(); return true } catch (e) { ok(false, `${que}: la pantalla se cae (${e.name})`); return false } }
  const { aguantarLaTraduccion, decirElIdioma } = cargar(src)

  for (const deUnaVez of [true, false]) {
    const p = pagina()
    aguantarLaTraduccion(p.ventana)
    const importe = p.texto('150'), resto = p.texto(' euros')
    const caja = p.el('DIV', importe, resto)
    p.traducir(importe, '150', deUnaVez); p.traducir(resto, ' eur', deUnaVez)
    if (caja.leido !== '150 eur') throw new Ciega(`la página de mentira no traduce: «${caja.leido}»`)

    if (intenta('cambiar un importe', () => { importe.nodeValue = '900' })) {
      ok(caja.leido === '900 eur', `un importe que pasa de 150 a 900 se lee «${caja.leido}»`)
    }
    const aviso = p.el('SPAN', p.texto('! '))
    if (intenta('poner un aviso delante de un texto', () => caja.insertBefore(aviso, resto))) {
      ok(/^\d+!  eur$/.test(caja.leido), `el aviso queda donde no es: «${caja.leido}»`)
    }
    if (intenta('quitar un texto', () => caja.removeChild(resto))) {
      ok(/^\d+! $/.test(caja.leido), `el texto quitado se sigue leyendo: «${caja.leido}»`)
    }
    // Quitar y volver a poner (una lista que se reordena): que no salga dos veces.
    const a = p.texto('uno '), lista = p.el('DIV', a, p.el('B', p.texto('dos')))
    p.traducir(a, 'one ', deUnaVez)
    if (intenta('mover un texto al final', () => lista.appendChild(a))) {
      ok(lista.leido === 'dosuno ', `un texto movido se lee «${lista.leido}»`)
    }
  }

  const limpia = pagina()
  aguantarLaTraduccion(limpia.ventana)
  const caja = limpia.el('DIV', limpia.texto('a'))
  for (const [que, f] of [['quitar', () => caja.removeChild(limpia.texto('b'))], ['poner delante de', () => caja.insertBefore(limpia.texto('c'), limpia.texto('b'))]]) {
    let lanzo = false
    try { f() } catch (e) { lanzo = e.name === 'NotFoundError' }
    ok(lanzo, `sin página traducida, ${que} algo que no está deja de dar error: taparía un fallo nuestro`)
  }

  const doc = { documentElement: { lang: 'en' } }
  const i18n = { resolvedLanguage: 'es-ES', on: (q, f) => { if (q === 'languageChanged') i18n.cambia = f } }
  decirElIdioma(doc, i18n)
  ok(doc.documentElement.lang === 'es', `la página en español dice que está en «${doc.documentElement.lang}»`)
  i18n.resolvedLanguage = 'en-GB'
  if (i18n.cambia) i18n.cambia()
  ok(doc.documentElement.lang === 'en', 'al cambiar de idioma la página sigue diciendo el de antes')

  for (const f of ARRANQUES) {
    ok(/^aguantarLaTraduccion\(window\)/m.test(arranques[f]), `${f} no lo monta`)
    ok(/^decirElIdioma\(document, i18n\)/m.test(arranques[f]), `${f} no dice el idioma`)
  }
  return { fallos, n }
}

const cambia = (txt, de, a) => {
  if (!txt.includes(de)) throw new Ciega(`no encuentro el trozo que se rompe a propósito: ${de}`)
  return txt.replace(de, a)
}

try {
  const src = lee(LIB)
  const arranques = Object.fromEntries(ARRANQUES.map((f) => [f, lee(f)]))
  const { fallos, n } = medir(src, arranques)
  fallos.forEach((f) => console.log(`✗ ${f}`))

  const roturas = [
    ['no atiende a poner delante', () => medir(cambia(src, 'if (traducida && delante &&', 'if (false &&'), arranques), /poner un aviso/],
    ['no atiende a quitar', () => medir(cambia(src, 'if (!traducida || !hijo ||', 'if (true ||'), arranques), /quitar un texto/],
    ['no atiende a cambiar el texto', () => medir(cambia(src, 'if (font) font.parentNode.replaceChild(this, font)', ''), arranques), /de 150 a 900/],
    ['deja la traducción vieja al reponer', () => medir(cambia(src, 'if (font) removeChild.call(font.parentNode, font)', ''), arranques), /texto movido/],
    ['tapa los fallos de una página sin traducir', () => medir(cambia(src, 'let traducida = false', 'let traducida = true'), arranques), /taparía un fallo/],
    ...ARRANQUES.map((f) => [`no se monta en ${f}`,
      () => medir(src, { ...arranques, [f]: cambia(arranques[f], '\naguantarLaTraduccion(window)', '\n') }), /no lo monta/]),
  ]
  for (const [nombre, f, re] of roturas) {
    const visto = f().fallos.some((x) => re.test(x))
    console.log(`${visto ? '✓' : '✗'} rotura «${nombre}»`)
    if (!visto) fallos.push(`la rotura «${nombre}» pasa sin que se note`)
  }
  let ciega = false
  try { medir(src.replaceAll('aguantarLaTraduccion', 'otroNombre'), arranques) } catch (e) { ciega = e instanceof Ciega }
  console.log(`${ciega ? '✓' : '✗'} un renombre sale MEDICIÓN CIEGA`)
  if (!ciega) fallos.push('un renombre no sale MEDICIÓN CIEGA')

  if (fallos.length) { console.log(`VEREDICTO: ROJO — ${fallos[0]}`); process.exit(1) }
  console.log(`VEREDICTO: VERDE — ${n} afirmaciones y ${roturas.length + 1} roturas demostradas`)
} catch (e) {
  console.log(`VEREDICTO: ROJO — ${e instanceof Ciega ? 'MEDICIÓN CIEGA: ' : ''}${e.message}`)
  process.exit(1)
}
