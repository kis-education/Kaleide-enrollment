// «¿QUERÍAS DECIR ANA@GMAIL.COM?» (drenaje `:08` v3148): un correo con el dominio mal escrito (`gmial.com`,
// `hotmail.con`) tiene forma de correo, y a ese tutor no le llegaba nunca su enlace sin que nada se lo dijera.
// Devuelve el correo propuesto, o '' si no hay nada que decir.
// ⛔ ES UNA PREGUNTA, NUNCA UNA PUERTA NI UN CAMBIO SOLO: quien escribe decide.
// ⛔ Se calcula entero en el navegador: no pregunta nada ni depende de que ese correo exista (WIZ-ENUM).
// Es la cuenta del KMS, con el mismo cuerpo (`kis-app kms-server/_shared/criterios.gs`, `sys_correoQueQuisoDecir_`).
// Red: `scripts/servidor/un-correo-mal-escrito-se-dice.mjs`.
export function correoMalEscrito(valor) {
  var m = /^([^@\s]+)@([^@\s]+)$/.exec(valor === null || valor === undefined ? '' : String(valor).trim());
  if (!m) return '';
  var buenos = ['gmail.com', 'hotmail.com', 'hotmail.es', 'outlook.com', 'outlook.es', 'yahoo.com', 'yahoo.es', 'icloud.com'];
  // Existen de verdad y están a una letra de uno de los de arriba.
  var vecinos = ['mail.com', 'ymail.com', 'email.com', 'cloud.com'];
  var escrito = m[2].toLowerCase();
  // Ninguna de estas terminaciones existe: valen para cualquier dominio, también el de una empresa.
  var dominio = escrito.replace(/\.(con|cmo|ocm|vom|xom|cpm|comm|coom)$/, '.com');
  if (/^gmail\.[a-z.]{1,6}$/.test(dominio)) dominio = 'gmail.com'; // Gmail solo existe como gmail.com
  // `hotmail.se` o `yahoo.fr` existen: con el nombre bien escrito, otro país no se corrige.
  var deOtroPais = /^(hotmail|outlook|yahoo)\.(?!co$|cm$|om$)[a-z]{2}$/.test(dominio);
  if (buenos.indexOf(dominio) < 0 && vecinos.indexOf(dominio) < 0 && !deOtroPais) {
    dominio = buenos.filter(function (b) {
      var i = 0;
      while (i < b.length && b[i] === dominio[i]) i++;
      return dominio.slice(i + 1) === b.slice(i + 1)          // una letra por otra
        || dominio.slice(i) === b.slice(i + 1)                // falta una
        || dominio.slice(i + 1) === b.slice(i)                // sobra una
        || (dominio[i] === b[i + 1] && dominio[i + 1] === b[i] && dominio.slice(i + 2) === b.slice(i + 2)); // cambiadas
    })[0] || dominio;
  }
  return dominio === escrito ? '' : m[1] + '@' + dominio;
}
