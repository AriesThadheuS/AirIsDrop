import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { BiometricProvider } from './context/BiometricContext.jsx'
import './index.css'
import App from './App.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <BiometricProvider>
        <App />
      </BiometricProvider>
    </BrowserRouter>
  </StrictMode>,
)
