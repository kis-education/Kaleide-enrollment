import { useEffect, useState } from 'react'

const ESPERA_MS = 700

/** ¿Se ha dejado de escribir ya? Lo piden los avisos de bajo una casilla, para no hablar a media palabra. */
export function useYaQuieto(valor) {
  const [quieto, setQuieto] = useState(valor)
  useEffect(() => {
    const reloj = setTimeout(() => setQuieto(valor), ESPERA_MS)
    return () => clearTimeout(reloj)
  }, [valor])
  return quieto === valor
}
