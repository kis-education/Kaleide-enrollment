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

export function porQueNoSeSube(archivo, { faltaElTipo = false, cuantos = 1 } = {}) {
  if (cuantos > 1) return 'error.file_one_at_a_time';
  if (!esDeUnTipoAdmitido(archivo)) return 'error.file_type';
  if (!archivo.size) return 'error.file_empty';
  if (archivo.size > TOPE_DEL_ARCHIVO) return 'error.file_too_large';
  // 18.bis.35 — con dos o más tipos el KMS rechaza la subida que no dice cuál.
  return faltaElTipo ? 'doc.type_required' : '';
}
