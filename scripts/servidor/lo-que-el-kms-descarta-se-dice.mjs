#!/usr/bin/env node
/**
 * LO QUE EL KMS DESCARTA DE UN GUARDADO SE LE DICE A QUIEN ESCRIBE, Y SOLO ESO.
 *
 * Qué protege (drenaje `:38` v2876): `codigoDelDescarte` preguntaba por `fichas_de_otro_tutor_rechazadas_n`,
 * que el KMS no manda ⇒ cambiar el correo de otro tutor que ya rellenó su ficha no se guardaba y el
 * aviso, ya escrito, no salía nunca. El doble de la batería llevaba la misma clave inventada y por eso salía en verde.
 *
 * Ejecuta `frontend/src/lib/rechazos.js` REAL con las claves tal como las escribe el KMS
 * (`kis-app kms-server/enr/wizard-gateway.gs`). ⚠️ No puede leer el otro repositorio: si allí se renombra
 * una clave, la lista de aquí hay que moverla con ella.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const leer = (r) => fs.readFileSync(path.join(RAIZ, r), 'utf8');
const FUENTE = leer('frontend/src/lib/rechazos.js');
const DOBLE = leer('frontend/e2e/mock-backend.mjs');
const TEXTOS = ['es', 'en'].map((l) => [l, JSON.parse(leer(`frontend/public/locales/${l}/translation.json`))]);

const CLAVES = {
  cambios_de_otro_tutor_no_guardados: 1, rechazadas_por_quien_puede_contestar: 2,
  rechazadas_por_formato_no_declarado: 1, neae_vaciado_no_declarado: 1,
  skipped_no_context: true, skipped_no_initiator: true,
};

async function medir(fuente) {
  const m = await import('data:text/javascript;base64,' + Buffer.from(fuente).toString('base64'));
  if (typeof m.codigoDelDescarte !== 'function') throw new Error('MEDICIÓN CIEGA: no existe codigoDelDescarte');
  const malas = [];
  const vistos = new Set();
  for (const [clave, valor] of Object.entries(CLAVES)) {
    const codigo = m.codigoDelDescarte({ persons: 2, [clave]: valor });
    const texto = m.claveDelRechazoDefinitivo(codigo);
    if (!codigo || !texto) { malas.push(`${clave} no se dice`); continue; }
    vistos.add(codigo);
    for (const [l, t] of TEXTOS) if (!t[texto]) malas.push(`${clave}: falta su texto en ${l}`);
    if (m.codigoDelDescarte({ [clave]: typeof valor === 'number' ? 0 : false })) malas.push(`${clave} a cero avisa`);
  }
  if (vistos.size !== Object.keys(CLAVES).length && !malas.length) malas.push('dos descartes comparten aviso');
  // Un KMS anterior a esa clave cuenta toda ficha ajena que viaja, cambiada o no: eso no se avisa.
  if (m.codigoDelDescarte({ persons: 2, fichas_de_otro_tutor_rechazadas: 1 })) malas.push('avisa sin que nadie cambiara nada');
  if (m.codigoDelDescarte({ persons: 2 }) || m.codigoDelDescarte(null)) malas.push('avisa de un guardado entero');
  return malas;
}

let fallos = 0, dichas = 0;
const decir = (ok, t) => { dichas++; console.log(`  ${ok ? '✓' : '✗'} ${t}`); if (!ok) fallos++; };
try {
  const hoy = await medir(FUENTE);
  decir(!hoy.length, hoy.length ? hoy.join(' · ') : 'los seis descartes se dicen, con su texto en los dos idiomas, y nada más');
  const sinDoble = Object.keys(CLAVES).filter((c) => !new RegExp(`\\b${c}:`).test(DOBLE));
  decir(!sinDoble.length, sinDoble.length ? `el doble de la batería no manda: ${sinDoble.join(', ')}` : 'el doble de la batería manda las mismas claves');
  for (const [et, a, b, esperado] of [
    ['vuelve la clave que nadie manda', 'descartes.cambios_de_otro_tutor_no_guardados', 'descartes.fichas_de_otro_tutor_rechazadas_n', 'no se dice'],
    ['se mira el recuento de fichas que viajan', 'descartes.cambios_de_otro_tutor_no_guardados', 'descartes.fichas_de_otro_tutor_rechazadas', 'sin que nadie cambiara'],
    ['un descarte del cuestionario se calla', 'descartes.skipped_no_context === true', 'false', 'skipped_no_context no se dice'],
  ]) {
    if (FUENTE.split(a).length !== 2) throw new Error(`MEDICIÓN CIEGA: la rotura «${et}» no encuentra su línea`);
    const malas = await medir(FUENTE.replace(a, b));
    decir(malas.some((x) => x.includes(esperado)), `rotura demostrada — ${et}`);
  }
  let ciega = false;
  try { await medir(FUENTE.replace('function codigoDelDescarte(', 'function otraCosa(')); } catch (e) { ciega = /MEDICIÓN CIEGA/.test(e.message); }
  decir(ciega, 'rotura demostrada — renombrar la función sale MEDICIÓN CIEGA');
  console.log(fallos ? `\nVEREDICTO: ROJO — ${fallos} afirmación(es) fallan` : `\nVEREDICTO: VERDE — ${dichas} afirmaciones`);
} catch (e) {
  fallos++;
  console.log(`\nVEREDICTO: ROJO — ${e.message}`);
}
process.exit(fallos ? 1 : 0);
