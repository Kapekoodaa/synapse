import {createRoot} from 'react-dom/client'
import '@fontsource-variable/geist/index.css'
import '@fontsource-variable/inter/index.css'
import '@fontsource-variable/jetbrains-mono/index.css'
import './app.css'
import './detail.css'
import './graph.css'
import App from './App'
createRoot(document.getElementById('root')!).render(<App/>)
