import {useState} from 'react'
import {Check, RefreshCw} from 'lucide-react'
import {names, providers, type Provider} from '../../../packages/shared/src/model'
import {ProviderIcon} from './icons'
import {api} from './api'

type Installed = Record<Provider, boolean>

export function AgentSetup({installed, onDetected, onClose}: {
  installed: Installed
  onDetected: (value: Installed) => void
  onClose: () => void
}) {
  const [state, setState] = useState<'idle'|'checking'|'done'|'error'>('idle')

  async function check() {
    setState('checking')
    try {
      const next = await api<Installed>('providers/refresh', {})
      onDetected(next)
      setState('done')
    } catch {
      setState('error')
    }
  }

  return <div className="agent-setup">
    <p>Install any of these command-line tools and sign in from a terminal. Synapse uses your local setup. No API key is needed here.</p>
    <ul>
      {providers.map(provider=><li key={provider}>
        <ProviderIcon provider={provider} size={19}/>
        <div><strong>{names[provider]}</strong><code>{provider}</code></div>
        <span className={installed[provider]?'found':''}>
          {installed[provider] && <Check size={14} aria-hidden/>}
          {installed[provider]?'Detected':'Not found'}
        </span>
      </li>)}
    </ul>
    <p>Detection checks for the executable only. Your agent checks sign-in and usage limits when you run a task.</p>
    <details>
      <summary>Where Synapse looks</summary>
      <p>Check your PATH and the <code>.local/bin</code>, <code>.grok/bin</code> and <code>.opencode/bin</code> folders in your home directory. Restart Synapse after editing PATH.</p>
      <p>On Windows, use <code>codex.exe</code>, <code>grok.exe</code> or <code>opencode.exe</code>. Shell wrappers such as <code>.cmd</code> and <code>.ps1</code> are skipped.</p>
    </details>
    {state==='error' && <p role="alert" className="error">Couldn’t check for agents. Check your connection to Synapse and try again.</p>}
    <div className="row">
      <button type="button" className="btn sm" onClick={()=>void check()} disabled={state==='checking'}>
        <RefreshCw size={14} aria-hidden/>{state==='checking'?'Checking…':'Check again'}
      </button>
      <span role="status">{state==='done' && providers.filter(p=>installed[p]).length+' of '+providers.length+' detected'}</span>
      <span className="spacer"/>
      <button type="button" className="btn sm primary" onClick={onClose}>Done</button>
    </div>
  </div>
}
