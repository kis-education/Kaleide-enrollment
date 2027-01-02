/**
 * EL «ATRÁS» DEL MÓVIL O DEL NAVEGADOR VUELVE UN PASO, NO ECHA DE LA SOLICITUD.
 *
 * Los once pasos viven en UNA sola dirección, así que para el navegador no había nada a lo que volver:
 * el gesto de atrás en el paso 5 sacaba al tutor del asistente, y volver a entrar pide otro código.
 *
 * Aquí se le da al navegador UNA entrada por paso (`kisPaso` en `history.state`, la dirección no cambia:
 * ni un dato ni un secreto en ella, KAL-7), y el gesto pide EL MISMO «Atrás» que pinta cada paso
 * (`publicarLaVuelta`, desde `StepNav`): es el que guarda lo escrito.
 *
 * ⛔ El paso en el que se está lo decide el asistente, nunca el navegador: «adelante» no avanza, porque
 * se saltaría lo que ese paso exige.
 */
const CLAVE = 'kisPaso';

/** De qué paso es una entrada del navegador, o `null` si no es nuestra. */
export const pasoDeLaEntrada = (estado) => (Number.isInteger(estado?.[CLAVE]) ? estado[CLAVE] : null);

/**
 * Deja las entradas del navegador como el paso en el que está el asistente.
 * @returns {boolean} `true` si ha pedido moverse: el navegador contestará con un `popstate` que es NUESTRO.
 */
export function igualarLasEntradas(historial, paso) {
  let aqui = pasoDeLaEntrada(historial.state);
  if (aqui === null) {
    aqui = 0;
    historial.replaceState({ ...historial.state, [CLAVE]: 0 }, '');
  }
  if (aqui > paso) { historial.go(paso - aqui); return true; }
  while (aqui < paso) {
    aqui += 1;
    historial.pushState({ ...historial.state, [CLAVE]: aqui }, '');
  }
  return false;
}

// El «Atrás» que pinta el paso abierto. Solo hay un paso en pantalla.
let vuelta = null;
/** Lo publica `StepNav`. Devuelve cómo retirarlo. */
export function publicarLaVuelta(fn) {
  vuelta = fn;
  return () => { if (vuelta === fn) vuelta = null; };
}
/** El «Atrás» del paso abierto, o `null` si ese paso no lo ha publicado. */
export const laVueltaDelPaso = () => vuelta;

/**
 * Lo enchufa. `leer()` dice cómo está el asistente AHORA: `{ paso, volver }`, o `null` si en pantalla no
 * hay ningún paso (la verja del código, una carga): ahí el gesto hace lo de siempre.
 * @returns {{ igualar: Function, soltar: Function }}
 */
export function atenderElAtras(ventana, leer) {
  const { history: historial } = ventana;
  let esperando = false;   // un `popstate` que hemos pedido nosotros
  const restauraba = historial.scrollRestoration;
  historial.scrollRestoration = 'manual';   // cada paso empieza arriba, como con el botón

  const igualar = () => {
    const ahora = leer();
    if (ahora && !esperando) esperando = igualarLasEntradas(historial, ahora.paso);
  };
  const alMoverse = (e) => {
    if (esperando) { esperando = false; igualar(); return; }
    const destino = pasoDeLaEntrada(e.state);
    const ahora = leer();
    if (destino === null || !ahora) return;
    if (destino < ahora.paso) ahora.volver();
    // Tras `volver` el paso cambia y se iguala solo; esto cubre «adelante» y un «Atrás» que no se mueve.
    ventana.setTimeout(igualar, 0);
  };
  ventana.addEventListener('popstate', alMoverse);
  return {
    igualar,
    soltar: () => {
      ventana.removeEventListener('popstate', alMoverse);
      historial.scrollRestoration = restauraba;
    },
  };
}
