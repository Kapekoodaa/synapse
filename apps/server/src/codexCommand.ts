import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { isNodeEntry, resolveCli } from './cli'

export function configuredCodex(): string {
  return process.env.SYNAPSE_CODEX || 'codex'
}

export function spawnCodexAppServer(
  cwd: string,
  stdio: SpawnOptions['stdio'],
): ChildProcess {
  const cli = resolveCli(configuredCodex())
  if (!cli) throw new Error('Install Codex and sign in first.')
  const node = isNodeEntry(cli)
  const file = node ? process.execPath : cli
  const args = node ? [cli, 'app-server'] : ['app-server']
  return spawn(file, args, { cwd, stdio, detached: process.platform !== 'win32', shell: false, windowsHide: true })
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
