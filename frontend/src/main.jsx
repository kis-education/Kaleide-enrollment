import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import './i18n'
import 'bootstrap/dist/css/bootstrap.min.css'
import './theme.css'
import App from './App.jsx'
import { protegerDeLaRueda } from './lib/ruedaEnUnNumero.js'

protegerDeLaRueda(document)   // v3100 — la rueda del ratón no cambia un número escrito

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <HashRouter>
      <App />
    </HashRouter>
  </StrictMode>,
)
