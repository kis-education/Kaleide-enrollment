#!/usr/bin/env node
/**
 * «CONTINUAR» LLEVA A LO QUE FALTA.
 *
 * Con algo sin rellenar, el motivo salía arriba y la casilla quedaba fuera de la vista (en un teléfono, varias
 * pantallas más abajo); en los vínculos el botón salía apagado sin decir por qué.
 *
 * Ejecuta `frontend/src/lib/llevarALoQueFalta.js` REAL con una página de mentira. Afirma: se va a la primera
 * casilla señalada en el orden de la pantalla · lo que no se ve no cuenta · el error del paso es solo el
 * respaldo · lo pedido por su nombre manda si está · el cursor entra en la casilla, también si lo señalado es
 * su caja · sin nada señalado no se mueve nada. Por líneas: que los pasos 2, 3, 5, 7 y el marco de 8-10 la
 * pidan, y que el botón del paso 3 no vuelva a apagarse. En pantalla lo mide el recorrido del mismo nombre.
 *
 * LÍMITE: no mide que se vea (eso lo mide el recorrido) ni el paso 1, cuyo botón sigue apagado sin programa.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'frontend', 'src')
const leer = (f) => readFileSync(join(SRC, f), 'utf8')
const fuente = leer('lib/llevarALoQueFalta.js')
const P = { p1: 'pages/steps/Step1Email.jsx', p2: 'pages/steps/Step2Persons.jsx', p3: 'pages/steps/Step3Relations.jsx', p5: 'pages/steps/Step5Questions.jsx',
  p7: 'pages/steps/Step7Review.jsx', p9: 'pages/steps/Step9Gdpr.jsx', marco: 'components/StepShell.jsx' }
const pantallas = Object.fromEntries(Object.entries(P).map(([k, f]) => [k, leer(f)]))
let afirmaciones = 0

/** Un elemento: `casa` es la lista de selectores simples que cumple; `dentro`, la casilla que lleva. */
function el(nombre, casa, { visible = true, casilla = false, dentro = null } = {}) {
  return { nombre, casa, apuntes: [], getClientRects: () => (visible ? [1] : []), matches: () => casilla,
    querySelector: () => dentro, scrollIntoView() { this.apuntes.push('ver') },
    focus(o) { this.apuntes.push(o && o.preventScroll ? 'cursor' : 'cursor-y-salta') } }
}
const pagina = (els) => ({ querySelectorAll: (s) => { const pide = s.split(',').map(x => x.trim()); return els.filter(e => pide.includes(e.casa)) } })

async function comprobar(texto) {
  const malas = []
  const M = await import('data:text/javascript;base64,' + Buffer.from(texto + `\n//${Math.random()}`).toString('base64'))
  if (typeof M.llevarALoQueFalta !== 'function') return ['MEDICIÓN CIEGA: ya no existe llevarALoQueFalta']
  const es = (que, hay, espero) => { afirmaciones++; if (hay !== espero) malas.push(`${que}: esperaba «${espero}» y sale «${hay}»`) }
  const va = async (els, preferido) => {
    globalThis.document = pagina(els)
    M.llevarALoQueFalta(preferido)
    await new Promise(r => setTimeout(r, 75))
    const todos = els.concat(els.map(e => e.querySelector()).filter(Boolean))
    return todos.filter(e => e.apuntes.length).map(e => `${e.nombre}:${e.apuntes.join('+')}`).join(' ')
  }
  const MAL = '[aria-invalid="true"]', FALTA = '[data-falta="true"]', PIE = '[data-e2e="error-del-paso"]'
  const c = { casilla: true }
  es('la primera señalada', await va([el('a', 'otra', c), el('b', MAL, c), el('d', MAL, c)]), 'b:ver+cursor')
  es('la que no se ve no cuenta', await va([el('a', MAL, { ...c, visible: false }), el('b', FALTA, c)]), 'b:ver+cursor')
  es('el error del pie, solo si no hay casilla', await va([el('pie', PIE), el('b', MAL, c)]), 'b:ver+cursor')
  es('sin casilla, el error del pie', await va([el('pie', PIE)]), 'pie:ver')
  es('lo pedido manda', await va([el('b', MAL, c), el('x', '#x')], '#x'), 'x:ver')
  es('lo pedido que no está no estorba', await va([el('b', MAL, c)], '#x'), 'b:ver+cursor')
  es('dentro de su caja, el cursor en la casilla',
    await va([el('caja', '[data-e2e="obligatoria-sin-contestar"]', { dentro: el('dentro', '', c) })]), 'caja:ver dentro:cursor')
  es('la respuesta larga también', await va([el('larga', '[data-e2e="pasa-del-tope"]')]), 'larga:ver')
  es('sin nada señalado no se mueve', await va([el('a', 'otra', c)]), '')
  return malas
}

const REGLAS = [
  ['p1', 'el paso 1 apaga el botón sin decir que falta el programa', /const queFalta = rangeMessage[\s\S]{0,120}step1\.program_missing[\s\S]{0,160}step1\.date_missing/],
  ['p2', 'el paso 2 ya no lleva a lo que señala', /const markInvalid = .*llevarALoQueFalta\(\);/],
  ['p2', 'el paso 2 ya no señala el teléfono que falta', /senalado=\{inv\('phone'\)\}/],
  ['p3', 'el paso 3 ya no dice por qué se niega', /setValidationError\(motivo\)/],
  ['p3', 'el paso 3 ya no lleva a lo que falta', /if \(relations\.length > 0 && !validationOk\) \{[\s\S]{0,600}llevarALoQueFalta\([\s\S]{0,160}?return;/],
  ['p5', 'el paso 5 ya no lleva a lo que falta', /llevarALoQueFalta\(\)/],
  ['p7', 'el paso 7 ya no señala las aceptaciones', /setSenalarCasillas\(true\);\s*llevarALoQueFalta\(\);/],
  ['p9', 'el paso 9 ya no señala la obligatoria', /aria-invalid=\{err && c\.blocking/],
  ['marco', 'los pasos 8-10 ya no llevan al error', /onNext\(e\); if \(!locked\) llevarALoQueFalta\(\)/],
  ['marco', 'el error de los pasos 8-10 no se puede encontrar', /data-e2e="error-del-paso"/],
]
function comprobarPantallas(t) {
  const malas = REGLAS.filter(([k, , re]) => !re.test(t[k])).map(([, que]) => que)
  if (/nextDisabled|disabled=\{!locked/.test(t.p3)) malas.push('el botón del paso 3 vuelve a apagarse')
  if ((t.p1.match(/nextHint=\{queFalta\}/g) || []).length !== 2) malas.push('uno de los dos botones del paso 1 se apaga sin decir qué falta')
  afirmaciones += REGLAS.length + 2
  return malas
}

const fallos = [...await comprobar(fuente), ...comprobarPantallas(pantallas)]
const propias = afirmaciones
const ROTURAS = [
  ['lo que no se ve cuenta', "el.getClientRects && el.getClientRects().length", 'true'],
  ['se olvida lo pedido', '(preferido && busca(preferido)) || ', ''],
  ['el pie gana a la casilla', 'busca(SENALADO) || busca(ERROR_DEL_PASO)', 'busca(ERROR_DEL_PASO) || busca(SENALADO)'],
  ['no se enseña', "    el.scrollIntoView({ block: 'center', behavior: 'smooth' });\n", ''],
  ['el cursor no entra', 'if (casilla) casilla.focus({ preventScroll: true });', ''],
]
const DE_PANTALLA = [
  ['el botón de abajo del paso 1 se calla', 'p1', '<StepNav hideBack onNext={handleContinue} nextDisabled={!canContinue} nextHint={queFalta} />', '<StepNav hideBack onNext={handleContinue} nextDisabled={!canContinue} />'],
  ['falta el programa y no se dice', 'p1', "t('step1.program_missing')", "''"],
  ['el paso 2 no lleva', 'p2', ' llevarALoQueFalta(); };', ' };'],
  ['el paso 3 se calla', 'p3', 'setValidationError(motivo);', ''],
  ['el botón del paso 3 se apaga', 'p3', "className=\"btn-primary-kis\"\n          onClick={handleNext}\n", "className=\"btn-primary-kis\"\n          onClick={handleNext}\n          disabled={!locked && !validationOk}\n"],
  ['el marco no lleva', 'marco', ' if (!locked) llevarALoQueFalta();', ''],
]
const unaVez = (t, a, nombre) => t.split(a).length === 2 || (fallos.push(`MEDICIÓN CIEGA: no encuentro dónde romper «${nombre}»`), false)
for (const [nombre, a, b] of ROTURAS) {
  if (unaVez(fuente, a, nombre) && !(await comprobar(fuente.replace(a, b)).catch(e => [String(e)])).length) fallos.push(`la rotura «${nombre}» no se nota`)
}
for (const [nombre, k, a, b] of DE_PANTALLA) {
  if (unaVez(pantallas[k], a, nombre) && !comprobarPantallas({ ...pantallas, [k]: pantallas[k].replace(a, b) }).length) fallos.push(`la rotura «${nombre}» no se nota`)
}
fallos.forEach(f => console.log('✗ ' + f))
console.log(fallos.length ? `VEREDICTO: ROJO — ${fallos[0]}`
  : `VEREDICTO: VERDE — ${propias} afirmaciones, ${ROTURAS.length + DE_PANTALLA.length} roturas demostradas`)
process.exit(fallos.length ? 1 : 0)
