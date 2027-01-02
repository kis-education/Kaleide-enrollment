import './lib/almacenDeLaPagina.js'   // v3106 — ⛔ el PRIMERO: con el almacenamiento bloqueado, lo demás no arranca
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import i18n from './i18n'
import 'bootstrap/dist/css/bootstrap.min.css'
import './theme.css'
import App from './App.jsx'
import { protegerDeLaRueda } from './lib/ruedaEnUnNumero.js'
import { leerLaComaComoDecimal } from './lib/comaEnUnNumero.js'
import { limpiarLoPegado } from './lib/textoPegado.js'
import { apagarElCorrector } from './lib/correctorDelTelefono.js'
import { aguantarLaTraduccion, decirElIdioma } from './lib/paginaTraducida.js'

protegerDeLaRueda(document)   // v3100 — la rueda del ratón no cambia un número escrito
apagarElCorrector(window)   // v3158 — el corrector del teléfono no cambia un nombre ni un documento
leerLaComaComoDecimal(window)   // v3110 — una coma en una casilla de número es el decimal
limpiarLoPegado(window)   // v3108 — lo pegado llega sin caracteres que no se ven
aguantarLaTraduccion(window)   // v3102 — traducir la página con el navegador no la rompe
decirElIdioma(document, i18n)

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <HashRouter>
      <App />
    </HashRouter>
  </StrictMode>,
)
