/**
 * SIN CONEXIÓN — el ÚNICO sitio que sabe si este aparato no tiene internet y qué se dice entonces.
 *
 * `navigator.onLine` solo AFIRMA una cosa: con `false` no hay red. Con `true` puede haberla o no (una wifi
 * sin salida), así que con `true` nunca se dice «no tienes conexión»: se dice que no se pudo guardar.
 *
 * ⛔ Aquí no se guarda nada en el navegador (KAL-7) ni se alarga la ventana del código: volver la red no es
 * una persona tocando la pantalla.
 */
import { useSyncExternalStore } from 'react';

/** ¿Consta que no hay red? */
export const sinConexion = () => typeof navigator !== 'undefined' && navigator.onLine === false;

/** Llama a `cb` cada vez que la red vuelve. Devuelve cómo dejar de escuchar. */
export function alVolverLaConexion(cb) {
  window.addEventListener('online', cb);
  return () => window.removeEventListener('online', cb);
}

function alCambiar(cb) {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => { window.removeEventListener('online', cb); window.removeEventListener('offline', cb); };
}

/** `sinConexion()` para una pantalla: se repinta cuando la red se va o vuelve. */
export const useSinConexion = () => useSyncExternalStore(alCambiar, sinConexion, () => false);

/**
 * Qué se le dice a un tutor de un fallo. Un corte de red no trae texto para él, sino el del navegador
 * («Failed to fetch», «Load failed»): se dice que no hay conexión si consta, y si no el respaldo.
 */
export function textoDelFallo(e, t, respaldo) {
  if (sinConexion()) return t('error.sin_conexion');
  if (e && e.transporte === true) return t(respaldo);
  return (e && e.message) || t(respaldo);
}
