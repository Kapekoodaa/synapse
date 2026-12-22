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
  return spawn(file, args, { cwd, stdio, shell: false, windowsHide: true })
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

export async function stopCodexProcess(child: ChildProcess, graceMs = 0): Promise<void> {
  try { child.stdin?.end() } catch { /* stdin may already be closed */ }
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  const closed = watchCodexClose(child)
  if (graceMs <= 0) {
    try { child.kill() } catch { /* already exited */ }
  }
  await new Promise<void>(resolve => {
    const kill = graceMs > 0
      ? setTimeout(() => { try { child.kill('SIGTERM') } catch { /* already exited */ } }, graceMs)
      : undefined
    const deadline = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* already exited */ }
      resolve()
    }, 3000)
    const done = () => { if (kill) clearTimeout(kill); clearTimeout(deadline); resolve() }
    void closed.then(done)
  })
}
