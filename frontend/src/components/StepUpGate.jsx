import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { gasCall } from '../api';
import * as log from '../logger';
import LangToggle from './LangToggle';
import { sinConexion, textoDelFallo } from '../lib/sinConexion';

const LOGO = 'https://raw.githubusercontent.com/kaleideschool/public/main/favicon.png';

// Espera CORTA entre peticiones de código, por RELOJ (no por el viaje del servidor).
// Sirve para no molestar y para no quemar el cupo de la familia a base de clics; no es
// una espera a que conteste nadie.
const REENVIO_ESPERA_S = 45;

// Tope de espera VISIBLE: el envío del código tarda 15-25 s (el salto wizard→KMS, que
// acuña un código y manda un correo — inherente, no se acelera desde el cliente). Pasados
// estos segundos sin respuesta, «Enviando código…» pasa a un mensaje honesto —«tu código
// puede tardar un poco»— SIN abortar la llamada de fondo (puede resolverse aún) y SIN
// pedir el código otra vez: la casilla ya está habilitada (el envío es optimista), así que
// la familia puede teclear el código que llegue. ⛔ NO acorta el tope de `api.js` (240 s),
// que lo usan todas las llamadas: el desacople entre lo que se VE y lo que tarda el viaje
// vive AQUÍ, en el gate.
const TOPE_VISIBLE_MS = 11000;

/**
 * StepUpGate — DL-E39 ENMIENDA (gate de ENTRADA, Diego 2026-06-06).
 *
 * Modelo DEFINITIVO (supersede el step-up per-campo): para ACCEDER al wizard de
 * una solicitud RECUPERADA por magic-link hacen falta DOS cosas: el magic link
 * (resume_token, ya consumido al llegar aquí) Y un OTP corto (código de 6 díg.
 * enviado al buzón del expediente). Hasta superar el gate NO se muestra NINGÚN
 * paso ni dato. Tras introducir el OTP correcto → entra al wizard completo, con
 * los datos visibles con normalidad (sin enmascarado per-campo).
 *
 * Esta pantalla:
 *   1. Al montar, envía un código fresco SOLO si shouldAutoSend=true (la PRIMERA
 *      recuperación de la sesión, req. b). En reload/re-expiración (shouldAutoSend
 *      =false) NO auto-envía — muestra el botón "enviar código" para que el usuario
 *      lo pida (req. c, Diego 2026-06-07). El backend deriva email+group del bearer
 *      token SERVER-SIDE (KAL-4) — NUNCA mandamos el email del payload.
 *   2. Input de 6 dígitos + "Verificar" (verifyEmail, {stepup:true}). En éxito
 *      invoca onVerified() → el padre marca step-up fresco (10 min) y renderiza
 *      el wizard.
 *
 * ── PEDIR EL CÓDIGO NO BLOQUEA NADA (clase #32 «fire-and-forget», 2026-08-20) ──
 * MEDIDO en el registro real de Diego (2026-08-19): `sendVerificationCode` tardó
 * **77 s** de reloj (73 s de servidor: dos viajes al KMS para resolver de quién es el
 * buzón + uno para APUNTAR el envío). Y ese viaje **no manda el correo**: solo lo
 * apunta; lo manda después un repaso que tarda de media otros ~56 s. Mientras tanto
 * `codeSent` era falso ⇒ la casilla del código DESHABILITADA, «Acceder» DESHABILITADO
 * y «reenviar» también: la familia miraba una tarjeta congelada durante minuto y pico,
 * y el código podía llegarle al buzón ANTES de que la pantalla la dejara teclearlo.
 *
 * Ahora `sendCode` **dispara y sigue**: marca «enviado» y desbloquea la casilla EN EL
 * MISMO gesto, y la petición vuela por su cuenta. Reglas que sostienen eso:
 *   · El fallo NO se traga: si la petición acaba mal, el aviso optimista se SUSTITUYE
 *     por el error real (`errorMessage`). Un «te lo hemos enviado» que era mentira se
 *     corrige en pantalla, no se queda.
 *   · Un fallo NUNCA cierra el camino de entrar: no se borra lo tecleado ni se vuelve a
 *     deshabilitar la casilla — la familia puede tener en la mano un código de un envío
 *     anterior que sigue siendo válido.
 *   · «Reenviar» se limita por RELOJ (`REENVIO_ESPERA_S`, con cuenta atrás visible),
 *     no por el viaje. Es una decisión de no molestar y de no quemar el cupo de la
 *     familia (5-8/hora server-side), NO una espera al servidor.
 *   · Lo tecleado solo se borra cuando la familia PIDE otro código a propósito
 *     (`{manual:true}`); el auto-envío al montar no borra nada.
 *
 * KAL-7 / KAL-11: nunca metemos el código/token en la URL ni logueamos el código
 * completo.
 *
 * @param {Object}   props
 * @param {Function} props.onVerified     Callback tras verificación OK.
 * @param {Object}   props.tokenPayload   Bearer token a reenviar ({ resume_token }).
 *                   El backend deriva email+group del token; NUNCA mandamos email.
 * @param {boolean}  props.shouldAutoSend Auto-enviar el código al montar (true solo
 *                   la 1ª recuperación). Default true (retrocompat).
 * @param {Function} [props.onAutoSent]   Callback tras el auto-envío (el padre marca
 *                   la sesión como "ya auto-enviada" para no repetir en reloads).
 * @param {Object}   [props.envioPrevio]  `0º.tricies.nonies` — `{at, error}` del ÚLTIMO código
 *                   pedido en esta carga de página, guardado FUERA de este componente porque
 *                   la verja se REMONTA (ver el bloque de abajo). `at` = instante del envío;
 *                   `error` = el fallo cuya instancia ya no existe para contarlo.
 * @param {Function} [props.onEnvioPedido]  Se llama al pedir un código (el padre apunta el
 *                   instante para que sobreviva al remontaje).
 * @param {Function} [props.onEnvioFallido] Se llama si esa petición acaba mal, con el texto.
 */
export default function StepUpGate({
  onVerified, tokenPayload = {}, shouldAutoSend = true, onAutoSent,
  envioPrevio = null, onEnvioPedido, onEnvioFallido,
}) {
  const { t } = useTranslation();

  // ── `0º.tricies.nonies` (2026-08-22) — LA VERJA SE REMONTA, Y ANTES LO OLVIDABA TODO ──────
  // Al entrar por el enlace, `WizardPage` monta esta verja (que auto-envía el código), y acto
  // seguido su efecto de rehidratación pone `rehydrating=true` ⇒ el padre devuelve el loader
  // neutro y ESTA instancia se DESMONTA. Cuando la hidratación vuelve (15-40 s), se monta una
  // SEGUNDA instancia con todo su estado local a cero: decía «pulsa para recibir tu código»,
  // con la casilla DESHABILITADA y el botón «Enviar» LIBRE — mientras el primer código ya iba
  // camino del buzón. La familia no tenía más remedio que pulsar para poder teclear, y ese
  // segundo envío INVALIDA al primero (el servidor guarda un solo código por buzón).
  //
  // Diego (2026-08-22): «Si acceder vía enlace automáticamente envía otp, debe informar de
  // ello.» ⇒ se conserva el auto-envío (quitarlo añadiría a TODA familia el minuto y pico que
  // tarda el envío, y ese envío ya está en marcha mientras rehidrata) y se hace que la verja
  // RECUERDE: el hecho vive en `WizardContext` y entra aquí por `envioPrevio`.
  // ⛔ La marca CADUCA con el propio código. El servidor lo guarda 10 min (`cache.put(codeKey,
  // code, 600)`), así que pasados esos 10 min decirle a la familia «introduce el código que te
  // hemos enviado» sería mentira — el que tiene ya no vale. Sin este límite, la verja que
  // reaparece tras 10 min de inactividad heredaría un «enviado» viejo en vez de pedirle que
  // pulse (req. c). Fuera de la vigencia, comportamiento EXACTO de antes de este cambio.
  const MARCA_VIGENCIA_MS = 10 * 60 * 1000;
  const vigente      = (ts) => !!ts && (Date.now() - ts) < MARCA_VIGENCIA_MS;
  const yaPedidoAt   = vigente(envioPrevio && envioPrevio.at) ? envioPrevio.at : null;
  const falloPrevio  = vigente(envioPrevio && envioPrevio.errorAt) ? (envioPrevio.error || '') : '';
  const restanteDe   = (at) => (at ? Math.max(0, REENVIO_ESPERA_S - Math.floor((Date.now() - at) / 1000)) : 0);

  const [verifying, setVerifying] = useState(false);
  const [codeSent,  setCodeSent]  = useState(!!yaPedidoAt);
  // 2026-09-13 (Diego, FIRME) — mientras la petición del código está EN VUELO, la pantalla
  // dice «enviando código…» (honesto: el envío tarda). No es fire-and-forget mudo: el envío
  // puede tardar ~50 s y decir «enviado» antes de tiempo confunde. Al volver → «enviado».
  const [enviando,  setEnviando]  = useState(false);
  const [code,      setCode]      = useState('');
  const [err,       setErr]       = useState(falloPrevio);
  const [info,      setInfo]      = useState(yaPedidoAt ? t('stepup.code_sent') : '');
  // `enCamino` — el envío sigue en vuelo pasado el tope visible, O murió en el transporte:
  // en los dos casos el código casi seguro ya salió y lo que se muestra es un mensaje suave,
  // no «Enviando código…» ni un error alarmante. Cambia el icono del aviso (reloj, no tick).
  const [enCamino,  setEnCamino]  = useState(false);
  // Segundos que faltan para poder volver a pedir el código. Cuenta atrás visible. Arranca
  // donde la dejó la instancia anterior: si no, el remontaje regalaba un botón libre y con él
  // el segundo código que pisa al primero.
  const [espera,    setEspera]    = useState(restanteDe(yaPedidoAt));
  // Evita doble envío en el StrictMode double-mount de dev y en re-renders.
  const autoSentRef = useRef(false);
  const esperaRef   = useRef(null);
  // `enVueloRef` — ¿sigue la petición del código en vuelo? Lo lee el tope visible para no
  // tocar nada si la respuesta ya volvió. `topeVisibleRef` guarda su temporizador.
  const enVueloRef     = useRef(false);
  const topeVisibleRef = useRef(null);

  const pararEspera = () => {
    if (esperaRef.current) { clearInterval(esperaRef.current); esperaRef.current = null; }
  };
  const pararTopeVisible = () => {
    if (topeVisibleRef.current) { clearTimeout(topeVisibleRef.current); topeVisibleRef.current = null; }
  };
  // `segundos` permite REANUDAR la cuenta atrás donde la dejó la instancia anterior tras el
  // remontaje; sin argumento arranca entera, como siempre.
  const arrancarEspera = (segundos = REENVIO_ESPERA_S) => {
    pararEspera();
    if (segundos <= 0) { setEspera(0); return; }
    setEspera(segundos);
    esperaRef.current = setInterval(() => {
      setEspera(s => {
        if (s <= 1) { pararEspera(); return 0; }
        return s - 1;
      });
    }, 1000);
  };
  // Al desmontar (la verja se cierra en cuanto se entra) no queda ningún temporizador vivo.
  useEffect(() => () => { pararEspera(); pararTopeVisible(); }, []);

  // ── `0º.tricies.nonies` — UN FALLO QUE LLEGA TARDE TAMBIÉN SE PINTA ────────────────────
  // El caso que faltaba: el auto-envío lo dispara la instancia 1, la petición tarda, y para
  // cuando el servidor rechaza, esa instancia YA está desmontada por la rehidratación. Su
  // `.catch` sigue corriendo (el cierre sobrevive) pero sus `setErr`/`setEspera` no pintan
  // nada — y la instancia 2, montada con «te hemos enviado un código», se quedaba diciendo
  // una mentira, con el botón en su espera, ante un código que NUNCA salió.
  // Por eso el fallo viaja por el contexto y esta instancia lo adopta cuando llega.
  const falloAplicadoRef = useRef(null);
  const errorAtActual = (envioPrevio && envioPrevio.errorAt) || null;
  useEffect(() => {
    if (!errorAtActual || falloAplicadoRef.current === errorAtActual) return;
    falloAplicadoRef.current = errorAtActual;
    if (!vigente(errorAtActual)) return;
    setInfo('');
    setErr((envioPrevio && envioPrevio.error) || t('stepup.err_generic'));
    // Sin código en vuelo no hay a quién esperar: se puede volver a pedir ya.
    pararEspera();
    setEspera(0);
    // ⛔ Lo tecleado y la casilla NO se tocan: la familia puede tener en la mano un código
    // válido de un envío anterior, y quitárselo por el fallo del último la deja fuera.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [errorAtActual]);

  const errorMessage = (e) => {
    const codeOrMsg = e?.code || e?.message || '';
    if (/TOO_MANY_ATTEMPTS/.test(codeOrMsg)) return t('stepup.err_too_many_attempts');
    if (/RATE_LIMITED/.test(codeOrMsg))      return t('stepup.err_rate_limited');
    return textoDelFallo(e, t, 'stepup.err_generic');
  };

  /**
   * Pide un código y SIGUE — no espera a que el servidor conteste para desbloquear.
   *
   * @param {Object}  [opts]
   * @param {boolean} [opts.manual] La familia lo PIDIÓ a propósito (botón). Solo
   *                  entonces se borra lo tecleado: el código anterior ya no vale y
   *                  dejar el valor viejo en pantalla confunde (Diego 2026-06-07). El
   *                  auto-envío al montar NO borra nada.
   */
  const sendCode = ({ manual = false } = {}) => {
    if (manual) setCode('');
    setErr('');
    // Sin red no sale ninguna petición: ni «enviando», ni cuenta atrás que esperar.
    if (sinConexion()) { setInfo(''); setErr(t('error.sin_conexion')); return; }
    setEnCamino(false);
    // ── EL CÓDIGO SE PIDE A DEMANDA, Y SE DICE «enviando…» MIENTRAS SALE ──────
    // Se desbloquea la casilla EN EL MISMO gesto (para que se pueda teclear cuando llegue)
    // y arranca la cuenta atrás de «reenviar» — pero el aviso dice la VERDAD: «enviando
    // código…» mientras el viaje está en vuelo, y pasa a «enviado» solo cuando el servidor
    // confirma. Mientras `enviando`, el botón de reenviar sigue bloqueado aunque la cuenta
    // atrás llegue a cero: un solo código, sin fantasma que la familia pueda invalidar.
    setEnviando(true);
    setCodeSent(true);
    setInfo(t('stepup.enviando'));
    arrancarEspera();
    // El hecho sale del componente ANTES del viaje, para que un remontaje a mitad de la
    // petición encuentre la verja con su cuenta atrás corriendo (no un botón libre).
    if (onEnvioPedido) onEnvioPedido();

    // ── TOPE DE ESPERA VISIBLE: la familia no mira «Enviando código…» más de ~11 s ───────
    // Pasado el tope, si el viaje SIGUE en vuelo, se deja de decir «Enviando…» y se pasa a un
    // mensaje suave («puede tardar un poco»). NO se aborta la llamada (puede llegar aún) ni se
    // pide otro código; la casilla sigue habilitada. El botón de reenviar lo gobierna la
    // cuenta atrás normal, que sigue corriendo: nunca un reenvío inmediato.
    enVueloRef.current = true;
    pararTopeVisible();
    topeVisibleRef.current = setTimeout(() => {
      topeVisibleRef.current = null;
      if (!enVueloRef.current) return;   // ya resolvió: no hay nada que suavizar
      setEnviando(false);
      setEnCamino(true);
      setInfo(t('stepup.codigo_en_camino'));
    }, TOPE_VISIBLE_MS);

    // NO mandamos email — el backend lo deriva del token (server-side, KAL-4).
    gasCall('sendVerificationCode', { stepup: true, ...tokenPayload })
      .then(() => {
        enVueloRef.current = false; pararTopeVisible();
        log.info('StepUpGate: código de entrada solicitado');
        setEnviando(false); setEnCamino(false); setInfo(t('stepup.code_sent'));
      })
      .catch(e => {
        enVueloRef.current = false; pararTopeVisible();
        setEnviando(false);
        // ── UN CORTE DE TRANSPORTE NO ES UN FALLO DURO (①86) ──────────────────────────
        // Google perdió/colgó la RESPUESTA, pero el código casi seguro SÍ salió (el servidor
        // lo acuña y manda el correo ANTES de que su respuesta viaje — por eso los correos
        // llegan aunque el cliente crea que falló). Tratarlo como error hace DOS daños: pinta
        // un aviso alarmante y —lo grave— LIBERA el botón de reenviar (`setEspera(0)`), y ese
        // reenvío acuña un SEGUNDO código que PISA al primero en el buzón (§0º.tricies.nonies:
        // `cache.put(codeKey, code, 600)`). Por eso: mensaje suave, casilla usable, y el
        // reenvío SIGUE gobernado por la cuenta atrás normal (NO se toca `espera`). Y NO se
        // registra como ERROR en `otpEnvioEntrada` —hoy eso pinta un error al remontar—: no se
        // llama a `onEnvioFallido`. El `at` del envío ya lo apuntó `onEnvioPedido`, así que un
        // remontaje reanuda la cuenta atrás en vez de ofrecer el botón libre.
        if (e && e.transporte === true) {
          log.warn('StepUpGate: sendVerificationCode murió en el transporte — el código puede ir en camino', { message: e.message });
          setEnCamino(true);
          setInfo(t('stepup.codigo_en_camino'));
          setErr('');
          return;
        }
        // Un error que NO es de transporte es el servidor CONTESTANDO (código incorrecto, cupo
        // agotado…): comportamiento EXACTO de antes de este cambio.
        setEnCamino(false);
        log.error('StepUpGate: sendVerificationCode failed', { message: e.message });
        // El aviso optimista era mentira: se retira y se pone el error real. Lo que NO
        // se toca es el camino de ENTRAR — ni se borra lo tecleado ni se vuelve a
        // deshabilitar la casilla: la familia puede tener en la mano un código válido
        // de un envío anterior, y quitárselo por un fallo del último intento la deja
        // fuera sin motivo.
        setInfo('');
        setErr(errorMessage(e));
        // Y sin código en vuelo no hay a quién esperar: se puede reintentar ya.
        pararEspera();
        setEspera(0);
        // `0º.tricies.nonies`: el fallo lo provoca una instancia que puede estar ya
        // DESMONTADA (el remontaje de arriba) — sin sacarlo del componente, sus `setErr` y
        // `setEspera` se pierden y la familia se queda con un «te lo hemos enviado» falso y
        // el botón bloqueado 45 s por un código que nunca salió.
        if (onEnvioFallido) onEnvioFallido(errorMessage(e));
      });
  };

  // ⛔ EL CÓDIGO NO SE AUTO-ENVÍA AL ENTRAR (Diego, 2026-09-13, FIRME). Supersede a
  // `0º.tricies.nonies`, que lo conservaba. La familia pulsa «Enviar código» a propósito ⇒
  // UN solo código, sin fantasma que invalidar. Motivo medido: con auto-envío, quien no lee
  // pulsa igual «Enviar», le llega un SEGUNDO código, el auto-enviado queda invalidado,
  // teclea el viejo → error → pide otro → bucle infinito. Sin auto-envío no hay código
  // fantasma ni estado «¿ya lo mandé?» que perder al degradar el transporte (que es justo lo
  // que se rompió la noche del 2026-09-13). KAL-4, el código de un solo uso, los cupos y la
  // anti-enumeración NO cambian: solo CUÁNDO se envía — a demanda, no automático.
  // `shouldAutoSend`/`onAutoSent` se conservan por retrocompatibilidad de la firma; ya no
  // disparan ningún envío. El PRECALENTADO (warmSession) SÍ sigue saliendo al montar: no
  // manda ningún código y deja el hydrate caliente para que, tras teclear el OTP, entre rápido.
  useEffect(() => {
    if (autoSentRef.current) return;
    autoSentRef.current = true;
    // Remontaje (rehidratación): si un código YA se pidió en esta carga, se reanuda su cuenta
    // atrás en vez de ofrecer el botón libre. No se re-envía nada.
    const restante = restanteDe(yaPedidoAt);
    if (restante > 0) arrancarEspera(restante);
    // OTP-WARM pieza A (decisión Diego 2026-06-11: "por qué no está el wizard
    // precargando datos… sólo se pone a hidratar cuando introduzco el otp"): mientras
    // el usuario teclea el código, el servidor cocina el snapshot del hydrate y lo
    // deja en la cache warm (warmSession devuelve SOLO {ok,warmed} — cero PII pre-OTP;
    // gate KAL-4 por resume_token + rate-limit server-side 120s/grupo). Fire-and-forget:
    // su fallo no afecta al flujo (el hydrate post-OTP seguiría el camino frío normal).
    gasCall('warmSession', { ...tokenPayload })
      .then(r => log.info('StepUpGate: warmSession', { warmed: !!(r && r.warmed), reason: (r && r.reason) || null }))
      .catch(e => log.warn('StepUpGate: warmSession failed (best-effort)', { message: e.message }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ⛔ `verifyEmail` NO SE REINTENTA A CIEGAS — se PREGUNTA si la ventana ya está abierta.
  //
  // El código es de UN SOLO USO: `verifyEmail_` (backend/Code.js) hace `cache.remove(codeKey)` y
  // estampa `_markStepUpFresh_` ANTES de que su respuesta viaje. Si esa respuesta muere en el
  // segundo tramo del doble salto de Apps Script (medido 2026-09-16: OCHO de ~21 llamadas, ≈38 %,
  // cinco de ellas con HTTP 404 que el asistente NO PUEDE emitir), el servidor ACERTÓ y el
  // navegador no se enteró: código gastado, marca de los 10 min puesta, y el tutor reteclea contra
  // «Verification code expired or not found».
  //
  // ⛔ Repetir `verifyEmail` con el mismo código choca contra su propio acierto Y gasta uno de los
  // CINCO intentos del cupo anti-fuerza-bruta. Por eso se PREGUNTA una vez, con `getAdmissionState`
  // —que ya devuelve `step_up_fresh` y `step_up_restante_s` (backend/Code.js:6078-6079)— pasándole
  // el MISMO `tokenPayload` (KAL-4: el expediente lo deriva el servidor del bearer, nunca del cuerpo).
  const preguntarSiLaVentanaYaEstaAbierta_ = async () => {
    const r = await gasCall('getAdmissionState', { ...tokenPayload });
    return {
      abierta: !!(r && r.step_up_fresh),
      restanteS: (r && Number(r.step_up_restante_s)) || 0,
      cierre: (r && r.step_up_cierre) || null,
    };
  };

  const verify = async () => {
    const clean = (code || '').trim();
    if (!/^\d{6}$/.test(clean)) { setErr(t('stepup.err_code_format')); return; }
    setErr(''); setInfo(''); setVerifying(true);
    try {
      await gasCall('verifyEmail', { code: clean, stepup: true, ...tokenPayload });
      log.success('StepUpGate: verificación de entrada OK');
      setCode('');
      onVerified();
    } catch (e) {
      // ⛔ SOLO cuando el fallo es de TRANSPORTE (①86: el socket murió, o llegó un estado HTTP que
      // el asistente no puede haber emitido). Un fallo que NO es de transporte —código incorrecto,
      // caducado, TOO_MANY_ATTEMPTS— es el servidor CONTESTANDO y hay que creerle: se comporta
      // EXACTAMENTE como antes de este cambio.
      if (e && e.transporte === true) {
        try {
          const v = await preguntarSiLaVentanaYaEstaAbierta_();
          if (v.abierta) {
            // El servidor SÍ acertó y se perdió la respuesta: se ENTRA por el mismo camino que el
            // acierto de hoy, con el tiempo restante que reporta el servidor. La familia no se
            // entera de nada.
            log.success('StepUpGate: la respuesta se perdió, pero la ventana ya está abierta', {
              restante_s: v.restanteS,
            });
            setCode('');
            onVerified(v.restanteS, v.cierre);
            return;
          }
          log.warn('StepUpGate: verifyEmail murió en el transporte y la ventana sigue cerrada');
        } catch (e2) {
          log.warn('StepUpGate: no se pudo comprobar si la ventana quedó abierta', {
            message: e2 && e2.message,
          });
        }
        // Ventana cerrada (o no se pudo comprobar): se dice que NO SE PUDO COMPROBAR — no que el
        // código sea incorrecto. ⛔ NO se da el código por gastado, ⛔ NO se pide otro por cuenta
        // propia y ⛔ NO se borra lo tecleado: la familia puede volver a intentarlo con el mismo.
        setInfo('');
        setErr(t('stepup.err_no_se_pudo_comprobar'));
        setVerifying(false);
        return;
      }
      log.error('StepUpGate: verifyEmail failed', { message: e.message });
      setErr(errorMessage(e));
      setVerifying(false);
    }
  };

  return (
    <div style={{
      minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: 16, background: 'var(--bg, #f8f9fa)',
    }}>
      <div className="kis-card" style={{
        maxWidth: 440, width: '100%', padding: '28px 26px', textAlign: 'center',
      }}>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 4 }}>
          <LangToggle />
        </div>
        <img src={LOGO} alt="KIS" style={{ height: 48, marginBottom: 14 }} />

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <i className="bi bi-shield-lock-fill" style={{ color: 'var(--teal-dk)', fontSize: '1.3rem' }} />
          <strong style={{ color: 'var(--teal-dk)', fontSize: '1.1rem' }}>
            {t('stepup.gate_title')}
          </strong>
        </div>
        <p style={{ color: 'var(--muted)', fontSize: '0.9rem', marginBottom: 10 }}>
          {t(codeSent ? 'stepup.gate_subtitle' : 'stepup.gate_subtitle_unsent')}
        </p>
        <p style={{ color: 'var(--muted)', fontSize: '0.8rem', marginBottom: 18 }}>
          <i className="bi bi-clock me-1" />{t('stepup.gate_duration_note')}
        </p>

        {/* OTP-TRIGGER: cuando NO se auto-envió (reload / re-expiración), invita a
            pedir el código manualmente. Se oculta en cuanto se envía uno. */}
        {!codeSent && (
          <p style={{ color: 'var(--teal-dk)', fontSize: '0.85rem', marginBottom: 16 }}>
            <i className="bi bi-envelope me-1" />{t('stepup.press_to_send')}
          </p>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center' }}>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            className="form-control"
            style={{ maxWidth: 180, letterSpacing: '0.35em', textAlign: 'center', fontWeight: 700, fontSize: '1.15rem' }}
            placeholder="••••••"
            value={code}
            disabled={!codeSent || verifying}
            /* ⛔ Sin `maxLength`: recorta lo PEGADO antes de limpiarlo, y «123 456» perdía el 6. */
            onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            onKeyDown={e => { if (e.key === 'Enter') verify(); }}
          />
          <button
            className="btn-primary-kis"
            style={{ minWidth: 180 }}
            onClick={verify}
            disabled={verifying || !codeSent || code.length !== 6}
          >
            {verifying
              ? <><span className="spinner-border spinner-border-sm me-2" />{t('stepup.verifying')}</>
              : <><i className="bi bi-box-arrow-in-right me-1" />{t('stepup.gate_enter')}</>}
          </button>
          {/* La espera es por RELOJ, no por el viaje: mientras corre la cuenta atrás el
              botón dice cuánto falta, así la familia sabe que no está roto. */}
          <button
            type="button"
            data-testid="stepup-reenviar"
            className="btn btn-link btn-sm p-0"
            style={{ fontSize: '0.85rem' }}
            onClick={() => sendCode({ manual: true })}
            disabled={espera > 0 || enviando}
          >
            {enviando
              ? t('stepup.enviando')
              : (espera > 0
                ? t('stepup.resend_in', { s: espera })
                : (codeSent ? t('stepup.resend') : t('stepup.send')))}
          </button>
        </div>

        {info && (
          <div className="mt-3" data-testid="stepup-enviado" style={{ color: 'var(--teal-dk)', fontSize: '0.84rem' }}>
            <i className={`bi ${enCamino ? 'bi-clock-history' : 'bi-check-circle'} me-1`} />{info}
          </div>
        )}
        {err && (
          <div className="field-error mt-3 p-2 rounded" data-testid="stepup-error" style={{ background: '#ffeaea', fontSize: '0.85rem' }}>
            {err}
          </div>
        )}
      </div>
    </div>
  );
}
