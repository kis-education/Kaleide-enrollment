/**
 * LOS GUARDADOS QUE NO HAN ENTRADO — cuáles son, cómo se llaman y cuáles se vuelven a mandar.
 *
 * La cola recordaba UNO, el último, y lo olvidaba en cuanto otro paso se guardaba bien: fallaba
 * «Personas», entraba «Vínculos» y la pantalla decía «Todos los cambios guardados». Aquí se recuerdan
 * todos, en su orden, hasta que entran.
 *
 * `clave` dice QUÉ se guarda (un paso, o un paso de un hijo). Cada guardado manda el dato entero, así
 * que uno nuevo con la misma clave SUSTITUYE al que falló: reenviar el viejo después pisaría lo último
 * que escribió el tutor. Por eso cada envío lleva su turno, y un turno pasado ya no se recuerda.
 *
 * `acto` es lo que solo hace un tutor pulsando (enviar la solicitud): no se vuelve a mandar solo
 * cuando se guarda otra cosa, y no deja la pantalla diciendo que falta un paso por guardar.
 */
export function crearGuardadosFallidos() {
  let fallidos = [];
  let sinClave = 0;
  const turnos = {};
  const esElUltimo = (envio) => turnos[envio.clave] === envio.turno;
  return {
    /** Sale un guardado: se queda con el turno de su clave y sustituye al que hubiera fallado. */
    sale({ fn, clave, que, independiente, acto }) {
      const k = clave || `suelto-${++sinClave}`;
      turnos[k] = (turnos[k] || 0) + 1;
      fallidos = fallidos.filter(f => f.clave !== k);
      return { fn, clave: k, que: que || '', independiente: !!independiente, acto: !!acto, turno: turnos[k] };
    },
    /** Lo que falló con esta clave ya no hace falta: sale otro más nuevo. */
    olvida(clave) { fallidos = fallidos.filter(f => f.clave !== clave); },
    /** No entró. Devuelve `false` si ya salió otro más nuevo de lo mismo, que es el que cuenta. */
    falla(envio) {
      if (!esElUltimo(envio)) return false;
      if (!fallidos.includes(envio)) fallidos.push(envio);
      return true;
    },
    /** Los que hay que volver a mandar, en su orden, y deja de recordarlos: si no entran, vuelven. */
    saca({ conActos }) {
      const fuera = fallidos.filter(f => conActos || !f.acto);
      fallidos = fallidos.filter(f => !fuera.includes(f));
      return fuera;
    },
    /** ¿Queda algún dato sin guardar? */
    hay: () => fallidos.some(f => !f.acto),
    /** Sus nombres en llano, sin repetir: «Personas, Salud». */
    nombres: () => [...new Set(fallidos.map(f => f.que).filter(Boolean))].join(', '),
    vaciar() { fallidos = []; },
  };
}
