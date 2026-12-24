import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist/index.css'
import '@fontsource-variable/inter/index.css'
import '@fontsource-variable/jetbrains-mono/index.css'
import './app.css'
import './detail.css'
import './graph.css'
import App from './App'
import './workspace.css'
import './motion.css'
import { api } from './api'
import { createComposers, installComposers } from './composerDrafts'

async function start() {
  const warning = document.createElement('div')
  warning.className = 'composer-warning'
  warning.setAttribute('role', 'alert')
  const warn = () => {
    warning.textContent =
      'Draft not synced. Copy your text before closing. Check the connection or other windows.'
    document.body.append(warning)
  }
  try {
    const rows = await api<{ key: string; version: string; value: string }[]>('composers')
    const drafts = createComposers(
      rows,
      (key, version, value) => {
        const body = { key, version, value }
        return api('composers', body, { keepalive: new Blob([JSON.stringify(body)]).size < 60000 })
      },
      warn,
      () => warning.remove(),
    )
    installComposers(drafts)
    window.addEventListener('online', drafts.retry)
    window.addEventListener('pagehide', drafts.retry)
  } catch {
    warn()
  }
  createRoot(document.getElementById('root')!).render(<App />)
}
void start()
