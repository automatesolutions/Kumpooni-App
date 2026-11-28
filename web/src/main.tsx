import React from 'react'
import ReactDOM from 'react-dom/client'
import './styles/tokens.css'
import './styles/base.css'
import './styles/components.css'
import './styles/repair.css'
import './styles/nearby.css'
import './styles/business.css'
import './styles/workspace.css'
import './styles/seal.css'
import './styles/talk.css'
import {App} from './App'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
