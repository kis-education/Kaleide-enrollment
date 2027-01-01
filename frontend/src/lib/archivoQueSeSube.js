/**
 * ¿SE PUEDE SUBIR ESTE ARCHIVO? — el único sitio del asistente que lo decide antes de gastar el viaje.
 *
 * El `accept` de la casilla es una sugerencia: arrastrar un archivo se la salta, y muchos móviles
 * ofrecen todos los archivos igualmente. Devuelve la CLAVE del texto que explica por qué no, o ''.
 */
export const TOPE_DEL_ARCHIVO = 10 * 1024 * 1024;
const TIPOS = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'];
const EXTENSION = /\.(pdf|jpe?g|png)$/i;

/** Manda el tipo que declara el navegador; sin él (o si es genérico), la terminación del nombre. */
function esDeUnTipoAdmitido(archivo) {
  const tipo = String(archivo.type || '').toLowerCase();
  if (tipo && tipo !== 'application/octet-stream') return TIPOS.includes(tipo);
  return EXTENSION.test(String(archivo.name || ''));
}

export function porQueNoSeSube(archivo, { faltaElTipo = false, cuantos = 1, sePuedeReducir = false } = {}) {
  if (cuantos > 1) return 'error.file_one_at_a_time';
  if (!esDeUnTipoAdmitido(archivo)) return 'error.file_type';
  if (!archivo.size) return 'error.file_empty';
  // El tope mira lo que se SUBE: la foto de un móvil que al reducirla va a caber no se rechaza aquí.
  if (archivo.size > TOPE_DEL_ARCHIVO && !sePuedeReducir) return 'error.file_too_large';
  // 18.bis.35 — con dos o más tipos el KMS rechaza la subida que no dice cuál.
  return faltaElTipo ? 'doc.type_required' : '';
}

/** Lo que se sabe explicar cuando el envío del archivo falla, por el código que manda el servidor. */
const SUBIDA_FALLIDA = {
  DOCUMENTO_NO_REGISTRADO: 'doc.upload_failed.not_registered',
  DOCUMENTO_SIN_VINCULAR:  'doc.upload_failed.not_linked',
  DOCUMENTO_SIN_DUENO:     'doc.upload_failed.no_owner',
  DOCUMENTO_SIN_CONTENIDO: 'doc.upload_failed.no_content',
  NOT_EDITABLE:            'doc.upload_failed.locked',
  UNSUPPORTED_MIME:        'error.file_type',
  MIME_MAGIC_MISMATCH:     'error.file_type',
  FILE_TOO_LARGE:          'error.file_too_large',
};

/**
 * Qué se le dice a la familia cuando su archivo no se subió. ⛔ NUNCA el mensaje del servidor: es
 * técnico y en inglés. Un código que no se conoce (el colegio no contesta, falta configurar algo)
 * dice lo que de verdad sirve: ahora no se puede, y la solicitud se puede enviar sin él.
 */
export function porQueNoSeSubio(e) {
  const codigo = e && e.code;
  if (codigo && Object.prototype.hasOwnProperty.call(SUBIDA_FALLIDA, codigo)) return SUBIDA_FALLIDA[codigo];
  return e && e.transporte ? 'doc.upload_failed.no_answer' : 'doc.upload_failed.not_now';
}
