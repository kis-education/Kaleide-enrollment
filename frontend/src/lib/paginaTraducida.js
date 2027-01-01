// TRADUCIR LA PÁGINA CON EL NAVEGADOR NO LA ROMPE — para todas las pantallas, sin que ninguna se acuerde
// (drenaje `:08` v3102).
// El traductor de Chrome QUITA cada texto y pone en su sitio un `<font>` con la traducción. React sigue
// teniendo en la mano el texto quitado, y entonces:
//   · al quitar ese trozo, o al poner algo delante, el navegador lanza y la pantalla se queda en blanco;
//   · al cambiar ese texto —un importe, un contador— escribe en el que ya no está: se sigue leyendo el VIEJO.
// Aquí se apunta qué `<font>` sustituyó a qué texto, y esas operaciones se hacen sobre él.
// ⛔ Sin página traducida todo es el navegador de siempre, errores incluidos: un fallo nuestro no se tapa.
// ⛔ Y no se arregla con `translate="no"`: dejaría sin leer a quien necesita traducirla.
// La misma pieza vive en los dos repositorios (`kis-app` y `Kaleide-enrollment`, `frontend/src/lib/`).
// Red: `scripts/servidor/traducir-la-pagina-no-la-rompe.mjs`, en cada uno.

/** @param {Window} ventana */
export function aguantarLaTraduccion(ventana) {
  const { Node, Text, MutationObserver, document: doc } = ventana
  const { removeChild, insertBefore, appendChild } = Node.prototype
  const valor = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeValue')
  const sustituto = new WeakMap()   // texto quitado → el <font> que ocupa su sitio
  const ocupados = new WeakSet()
  let traducida = false

  const libre = (n) => !!n && n.nodeName === 'FONT' && !ocupados.has(n)
  new MutationObserver((cambios) => {
    for (const c of cambios) {
      for (const texto of c.removedNodes) {
        if (texto.nodeType !== 3 || texto.parentNode) continue
        const font = [...c.addedNodes, c.previousSibling, c.nextSibling].find(libre)
        if (!font) continue
        traducida = true
        ocupados.add(font)
        sustituto.set(texto, font)
      }
    }
  }).observe(doc.documentElement, { childList: true, subtree: true })

  /** El `<font>` que hoy ocupa el sitio de `n` dentro de `padre` (o en cualquier sitio, sin `padre`). */
  const enSuSitio = (n, padre) => {
    const font = sustituto.get(n)
    return font && font.parentNode && (!padre || font.parentNode === padre) ? font : null
  }
  /** El texto original va a volver a la página: su traducción sobra. */
  const retirarSuTraduccion = (n) => {
    const font = traducida && n && !n.parentNode && enSuSitio(n)
    if (font) removeChild.call(font.parentNode, font)
  }

  Node.prototype.removeChild = function (hijo) {
    if (!traducida || !hijo || hijo.parentNode === this) return removeChild.call(this, hijo)
    const font = enSuSitio(hijo, this)
    if (font) removeChild.call(this, font)
    else if (hijo.parentNode && this.contains(hijo)) removeChild.call(hijo.parentNode, hijo)
    return hijo
  }
  Node.prototype.insertBefore = function (nuevo, delante) {
    if (traducida && delante && delante.parentNode !== this) {
      let sitio = enSuSitio(delante, this)
      if (!sitio && this.contains(delante)) for (sitio = delante; sitio.parentNode !== this;) sitio = sitio.parentNode
      delante = sitio
    }
    retirarSuTraduccion(nuevo)
    return insertBefore.call(this, nuevo, delante)
  }
  Node.prototype.appendChild = function (nuevo) {
    retirarSuTraduccion(nuevo)
    return appendChild.call(this, nuevo)
  }
  // Un texto que cambia vuelve a su sitio con lo nuevo; el traductor lo vuelve a traducir desde ahí.
  Object.defineProperty(Text.prototype, 'nodeValue', {
    configurable: true,
    enumerable: valor.enumerable,
    get: valor.get,
    set(v) {
      const font = traducida && !this.parentNode && enSuSitio(this)
      if (font) font.parentNode.replaceChild(this, font)
      valor.set.call(this, v)
    },
  })
}

/** La página dice en qué idioma está de verdad: es lo que mira el navegador para ofrecer traducirla. */
export function decirElIdioma(doc, i18n) {
  const decir = () => {
    const idioma = String(i18n.resolvedLanguage || i18n.language || '').split('-')[0]
    if (idioma) doc.documentElement.lang = idioma
  }
  decir()
  i18n.on('languageChanged', decir)
}
