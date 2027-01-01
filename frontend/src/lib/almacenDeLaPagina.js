// LA APLICACIÓN ARRANCA AUNQUE EL NAVEGADOR NO DEJE GUARDAR NADA (drenaje `:08` v3106).
// En una ventana de incógnito, o con las cookies de terceros bloqueadas —y el KMS corre dentro de un
// marco de Google, así que para el navegador ES un tercero—, `localStorage` y `sessionStorage` no salen
// vacíos: LANZAN solo con nombrarlos. Una línea que no lo esperase dejaba a la persona fuera.
// Aquí se comprueba UNA vez, antes que nada, y si no se puede se pone en su sitio uno de MEMORIA con la
// misma forma: todo funciona y se olvida al cerrar o recargar la página.
// ⛔ Uno que se lee pero está LLENO no se cambia: lo que guarda sigue siendo bueno.
// ⛔ Va el PRIMER import de cada arranque, y se ejecuta al importarse: los demás módulos ya lo leen.
// El KMS lleva el suyo: `kis-app frontend/src/lib/almacenDeLaPagina.js`.
// Red: `scripts/servidor/el-asistente-arranca-sin-almacenamiento-del-navegador.mjs`.

function almacenDeMemoria_() {
  const m = new Map()
  return {
    get length() { return m.size },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
    setItem: (k, v) => { m.set(String(k), String(v)) },
    removeItem: (k) => { m.delete(String(k)) },
    clear: () => { m.clear() },
  }
}

function sirve_(ventana, nombre) {
  let a
  try {
    a = ventana[nombre]
    if (a.length > 0) return true
  } catch { return false }
  try {
    a.setItem('__prueba', '1')
    a.removeItem('__prueba')
    return true
  } catch { return false }
}

/** @param {Window} ventana @returns {string[]} los que se han tenido que poner de memoria */
export function asegurarElAlmacen(ventana) {
  return ['localStorage', 'sessionStorage'].filter((nombre) => {
    if (sirve_(ventana, nombre)) return false
    try {
      Object.defineProperty(ventana, nombre, { value: almacenDeMemoria_(), configurable: true })
      return true
    } catch { return false }
  })
}

asegurarElAlmacen(window)
