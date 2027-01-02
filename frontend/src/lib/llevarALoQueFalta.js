// «CONTINUAR» SE NIEGA Y HAY QUE VER POR QUÉ: lleva la pantalla a la primera casilla señalada.
//
// El motivo se dice arriba del todo; la casilla puede estar varias pantallas más abajo (o más arriba), y en
// un teléfono no se veía ninguna relación entre las dos. ⛔ UN SOLO SITIO: un paso nuevo SEÑALA su casilla
// (`aria-invalid="true"` o `data-falta="true"`) y llama aquí; no escribe su propio desplazamiento.
// Red: `scripts/servidor/continuar-lleva-a-lo-que-falta.mjs` y el recorrido del mismo nombre.

/** Cómo se reconoce lo señalado. El error del paso (`StepShell`) es el respaldo: solo si no hay casilla. */
export const SENALADO = '[aria-invalid="true"], [data-falta="true"], [data-e2e="obligatoria-sin-contestar"], [data-e2e="pasa-del-tope"]';
export const ERROR_DEL_PASO = '[data-e2e="error-del-paso"]';
const SE_PUEDE_ENFOCAR = 'input, select, textarea, button';

const seVe_ = (el) => !!(el && el.getClientRects && el.getClientRects().length);

/** Lo primero que hay que enseñar, en el orden de la pantalla; `null` si no hay nada señalado. */
export function loQueHayQueEnsenar(raiz, preferido) {
  const busca = (s) => [...raiz.querySelectorAll(s)].find(seVe_) || null;
  return (preferido && busca(preferido)) || busca(SENALADO) || busca(ERROR_DEL_PASO);
}

/**
 * Se llama justo después de rechazar el paso. Espera a que se pinte la señal; sin nada señalado no hace
 * nada, así que llamarla de más no mueve la pantalla.
 */
export function llevarALoQueFalta(preferido) {
  setTimeout(() => {
    const el = loQueHayQueEnsenar(document, preferido);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const casilla = el.matches(SE_PUEDE_ENFOCAR) ? el : el.querySelector(SE_PUEDE_ENFOCAR);
    if (casilla) casilla.focus({ preventScroll: true });
  }, 60);
}
