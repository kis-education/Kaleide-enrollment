/**
 * Un documento del colegio (HTML que el KMS ya saneó) envuelto como página completa para un marco aislado:
 * nada carga nada de fuera y no corre ningún script. Mismo criterio que el lector del portal
 * (`kis-app frontend/src/worlds/portal/documents/documentacionDelColegio.js`).
 */
export const CSP_DEL_LECTOR = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

const ESTILO = `
  html,body{margin:0;padding:0;background:#fff;color:#1f2937}
  body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:15px;line-height:1.6;padding:16px 20px;overflow-wrap:anywhere}
  h1,h2,h3,h4{line-height:1.25;margin:1.2em 0 .5em}
  img{max-width:100%;height:auto}
  table{border-collapse:collapse;max-width:100%}
  td,th{border:1px solid #d1d5db;padding:4px 8px;vertical-align:top}
  a{color:#0f766e}
`;

export function paginaDeLectura(html) {
  return '<!doctype html><html><head><meta charset="utf-8">'
    + `<meta http-equiv="Content-Security-Policy" content="${CSP_DEL_LECTOR}">`
    + '<meta name="referrer" content="no-referrer"><base target="_blank">'
    + `<style>${ESTILO}</style></head><body>${String(html == null ? '' : html)}</body></html>`;
}
