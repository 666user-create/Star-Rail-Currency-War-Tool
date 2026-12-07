import React from 'react'
import { createRoot } from 'react-dom/client'
import { createWebApi } from './webApi'
import '../panel/styles.css'
import App from './App'
import './web.css'

window.api = createWebApi()

const root = createRoot(document.getElementById('root')!)
root.render(<App />)
