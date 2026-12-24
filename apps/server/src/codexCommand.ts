import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { isNodeEntry, resolveCli } from './cli'
import type {Route} from './balancer'

export function configuredCodex(): string {
  return process.env.SYNAPSE_CODEX || 'codex'
}

export function spawnCodexAppServer(
  cwd: string,
  stdio: SpawnOptions['stdio'],
  route?: Route,
): ChildProcess {
  const cli = resolveCli(configuredCodex())
  if (!cli) throw new Error('Install Codex and sign in first.')
  const node = isNodeEntry(cli)
  const file = node ? process.execPath : cli
  const args = node ? [cli] : []
  const env = {...process.env}
  if (route) {
    env.CODEX_LB_API_KEY=route.key
    const settings = {name:'openai',base_url:route.base,wire_api:'responses',env_key:'CODEX_LB_API_KEY',
      'http_headers.x-codex-lb-console-session':'1',requires_openai_auth:false}
    args.push('-c','model_provider="codex_lb_console"')
    for (const [k,v] of Object.entries(settings)) args.push('-c','model_providers.codex_lb_console.'+k+'='+JSON.stringify(v))
  }
  args.push('app-server')
  return spawn(file, args, { cwd, env, stdio, detached: process.platform !== 'win32', shell: false, windowsHide: true })
}

export function watchCodexClose(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise(resolve => {
    let settled = false
    const finish = () => { if (settled) return; settled = true; resolve() }
    child.once('close', finish)
    child.once('error', finish)
  })
}
