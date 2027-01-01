#!/usr/bin/env node
/**
 * EL ASISTENTE ARRANCA SIN ALMACENAMIENTO DEL NAVEGADOR (drenaje `:08` v3106)
 *
 * Lo que pasaba: con el almacenamiento del navegador bloqueado (incógnito, cookies de terceros),
 * `localStorage` LANZA solo con nombrarlo, y una línea que no lo esperaba podía cortar lo
 * que se estaba haciendo; cambiar de idioma lanzaba un error. Y lo que se recuerda entre pantallas se perdía.
 *
 * Qué protege: `frontend/src/lib/almacenDeLaPagina.js`, el PRIMER import de cada arranque: si no se
 * puede usar, pone en su sitio uno de memoria; si se puede, no toca nada.
 *
 * Roturas demostradas: no comprobar que se lee · no poner el de memoria · cambiar uno lleno que se lee ·
 * no ejecutarse al importarse · no ser el primer import. Un renombre sale MEDICIÓN CIEGA.
 *
 * Límite: lo ejecuta con ventanas de mentira. Que Chromium con las cookies bloqueadas se comporta así, y
 * que la aplicación arranca, se midió a mano con el paquete compilado el 2027-01-01.
 *
 * Solo lee el repositorio.   node scripts/servidor/el-asistente-arranca-sin-almacenamiento-del-navegador.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const LIB = 'frontend/src/lib/almacenDeLaPagina.js'
const ARRANQUES = ['frontend/src/main.jsx']
const NOMBRES = ['localStorage', 'sessionStorage']
const lee = (f) => fs.readFileSync(path.join(RAIZ, f), 'utf8')

class Ciega extends Error {}

/** Importa el módulo REAL sobre una ventana de mentira: lo que hace, lo hace al importarse. */
function importar(src, ventana) {
  if (!/export function asegurarElAlmacen\(/.test(src)) throw new Ciega(`${LIB} ya no exporta asegurarElAlmacen`)
  new Function('window', src.replace('export function', 'function'))(ventana)
  return ventana
}

const bloqueada = () => {
  const v = {}
  for (const n of NOMBRES) Object.defineProperty(v, n, { configurable: true, get() { throw new Error('SecurityError') } })
  return v
}
const almacen = (datos, lleno) => ({
  datos,
  get length() { return Object.keys(datos).length },
  getItem: (k) => datos[k] ?? null,
  setItem: (k, v) => { if (lleno) throw new Error('QuotaExceededError'); datos[k] = v },
  removeItem: (k) => { delete datos[k] },
})

function medir(src, arranques) {
  const fallos = []
  let n = 0
  const ok = (cond, texto) => { n++; if (!cond) fallos.push(texto) }

  const b = importar(src, bloqueada())
  for (const nombre of NOMBRES) {
    let a
    try { a = b[nombre]; a.getItem('x') } catch { ok(false, `con el navegador bloqueado, ${nombre} sigue lanzando`); continue }
    ok(a.getItem('x') === null, `${nombre} de memoria: lo que no está no es null`)
    a.setItem('x', true); a.setItem('y', 2)
    ok(a.getItem('x') === 'true' && a.length === 2 && a.key(1) === 'y', `${nombre} de memoria no se comporta como el del navegador`)
    a.removeItem('x')
    ok(a.getItem('x') === null && a.length === 1, `${nombre} de memoria no sabe quitar`)
    a.clear()
    ok(a.length === 0, `${nombre} de memoria no sabe vaciarse`)
  }

  const sinSitio = { localStorage: almacen({}, true), sessionStorage: almacen({}, true) }
  importar(src, sinSitio)
  let guardo = true
  try { sinSitio.localStorage.setItem('x', '1') } catch { guardo = false }
  ok(guardo, 'un almacenamiento vacío que no deja escribir se queda puesto')

  for (const [caso, lleno, datos] of [['normal', false, { k: 'v' }], ['normal y vacío', false, {}], ['lleno', true, { k: 'v' }]]) {
    const l = almacen({ ...datos }, lleno)
    const v = importar(src, { localStorage: l, sessionStorage: almacen({}, false) })
    ok(v.localStorage === l, `cambia un almacenamiento ${caso} que sí se lee`)
    ok(JSON.stringify(l.datos) === JSON.stringify(datos), `deja algo escrito en un almacenamiento ${caso}`)
  }

  for (const f of ARRANQUES) {
    const primero = (arranques[f].match(/^import .*$/m) || [''])[0]
    ok(/lib\/almacenDeLaPagina\.js'/.test(primero), `${f}: no es el primer import`)
  }
  return { fallos, n }
}

function cambia(texto, de, a) {
  if (texto.split(de).length !== 2) throw new Ciega(`el ancla «${de}» no aparece una vez`)
  return texto.replace(de, () => a)
}

try {
  const src = lee(LIB)
  const arranques = Object.fromEntries(ARRANQUES.map((f) => [f, lee(f)]))
  const { fallos, n } = medir(src, arranques)
  fallos.forEach((f) => console.log(`  ✗ ${f}`))

  const ROTURAS = [
    ['no comprobar que se lee', () => medir(cambia(src, "if (sirve_(ventana, nombre)) return false", 'return false'), arranques), /sigue lanzando/],
    ['no poner el de memoria', () => medir(cambia(src, 'value: almacenDeMemoria_()', 'value: null'), arranques), /sigue lanzando/],
    ['cambiar uno lleno que se lee', () => medir(cambia(src, 'if (a.length > 0) return true', ''), arranques), /almacenamiento lleno/],
    ['no ejecutarse al importarse', () => medir(cambia(src, '\nasegurarElAlmacen(window)', ''), arranques), /sigue lanzando/],
    ...ARRANQUES.map((f) => [`no ser el primer import de ${f}`,
      () => medir(src, { ...arranques, [f]: `import x from 'react'\n${arranques[f]}` }), /no es el primer import/]),
  ]
  const mudas = []
  for (const [nombre, f, re] of ROTURAS) {
    const caza = f().fallos.some((x) => re.test(x))
    console.log(`  ${caza ? '✓' : '✗'} rotura: ${nombre}`)
    if (!caza) mudas.push(nombre)
  }
  let ciega = false
  try { medir(src.replace('export function asegurarElAlmacen', 'export function otra'), arranques) } catch (e) { ciega = e instanceof Ciega }
  if (!ciega) mudas.push('un renombre no sale MEDICIÓN CIEGA')

  const mal = [...fallos, ...mudas.map((m) => `rotura que no se caza: ${m}`)]
  console.log(mal.length ? `VEREDICTO: ROJO — ${mal[0]}` : `VEREDICTO: VERDE — ${n} afirmaciones y ${ROTURAS.length + 1} roturas demostradas`)
  process.exit(mal.length ? 1 : 0)
} catch (e) {
  console.log(`VEREDICTO: ROJO — ${e instanceof Ciega ? 'MEDICIÓN CIEGA: ' : ''}${e.message}`)
  process.exit(1)
}
