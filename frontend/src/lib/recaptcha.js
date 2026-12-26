/**
 * LA COMPROBACIÓN DE SEGURIDAD DE GOOGLE, en un solo sitio: cargarla y pedirle un token.
 *
 * El guion viene de fuera, y puede no llegar (un bloqueador, la red de un trabajo, un corte). Antes nadie
 * lo contaba: el envío del paso 7 esperaba para siempre en «Enviando…», y la portada decía «te hemos
 * enviado un enlace» cuando el servidor iba a rechazar la petición sin token.
 *
 * Aquí se espera un tiempo acotado y, si no hay token, se LANZA con `code = 'RECAPTCHA_NO_DISPONIBLE'`.
 * El guion que falló se retira, para que volver a intentarlo lo pida de nuevo.
 * ⛔ No afloja la verja: quien decide sigue siendo el servidor, y sin token rechaza.
 */
const ID_GUION = 'recaptcha-script';
export const TOPE_RECAPTCHA_MS = 15000;

let enVuelo = null;

function noDisponible(motivo) {
  const e = new Error(`reCAPTCHA no disponible: ${motivo}`);
  e.code = 'RECAPTCHA_NO_DISPONIBLE';
  return e;
}

/** Rechaza si `promesa` no contesta a tiempo. */
function conTope(promesa, ms, motivo) {
  let reloj;
  const tope = new Promise((_, no) => { reloj = setTimeout(() => no(noDisponible(motivo)), ms); });
  return Promise.race([promesa, tope]).finally(() => clearTimeout(reloj));
}

/** Pide el guion, una vez. Se puede llamar al abrir la página para tenerlo listo. */
export function cargarRecaptcha(siteKey, ms = TOPE_RECAPTCHA_MS) {
  if (enVuelo) return enVuelo;
  const llegada = new Promise((si, no) => {
    const listo = () => (window.grecaptcha && window.grecaptcha.ready
      ? window.grecaptcha.ready(() => si(window.grecaptcha))
      : no(noDisponible('el guion llegó sin la pieza')));
    if (window.grecaptcha && window.grecaptcha.ready) { listo(); return; }
    const s = document.createElement('script');
    s.id = ID_GUION;
    s.src = `https://www.google.com/recaptcha/api.js?render=${siteKey}`;
    s.onload = listo;
    s.onerror = () => no(noDisponible('el guion no se pudo cargar'));
    document.head.appendChild(s);
  });
  const mia = conTope(llegada, ms, 'el guion tarda demasiado').catch((e) => {
    if (enVuelo === mia) enVuelo = null;
    const s = document.getElementById(ID_GUION);
    if (s) s.remove();
    // El guion pudo llegar y su segunda mitad no: con la pieza a medias puesta, reintentar no pediría nada.
    window.grecaptcha = undefined;
    throw e;
  });
  enVuelo = mia;
  return mia;
}

/** Un token para `accion`. Lanza `RECAPTCHA_NO_DISPONIBLE` si no se puede tener. */
export async function tokenDeRecaptcha(siteKey, accion, ms = TOPE_RECAPTCHA_MS) {
  const rc = await cargarRecaptcha(siteKey, ms);
  let token;
  try {
    token = await conTope(Promise.resolve(rc.execute(siteKey, { action: accion })), ms, 'no contesta');
  } catch (e) {
    throw e && e.code === 'RECAPTCHA_NO_DISPONIBLE' ? e : noDisponible('no dio token');
  }
  if (!token) throw noDisponible('dio un token vacío');
  return token;
}
