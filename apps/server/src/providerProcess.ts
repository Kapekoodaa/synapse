import {execFile, type ChildProcess} from 'node:child_process'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null

function waitForExit(child: ChildProcess, ms: number) {
  if (exited(child)) return Promise.resolve()
  return new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer)
      child.off('exit', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    child.once('exit', finish)
  })
}

// Only call for a process we spawned with detached:true on POSIX. A tool can
// outlive its provider, so wait on the process group, including after leader exit.
async function stopGroup(pid: number) {
  const signal = (value: NodeJS.Signals | 0) => {
    try { return process.kill(-pid, value) } catch { return false }
  }
  if (!signal('SIGTERM')) return
  const deadline = performance.now() + 1500
  while (signal(0)) {
    if (performance.now() >= deadline) {
      signal('SIGKILL')
      // Allow pending exits to settle. Unreaped zombies can keep the group
      // visible under a container init, even though no commands can run.
      for (let i = 0; i < 10 && signal(0); i++) await delay(20)
      return
    }
    await delay(30)
  }
}

async function stopWindowsTree(pid: number) {
  const root = process.env.SystemRoot
  if (!root || !/^[a-z]:[\\/]/i.test(root)) return
  // Resolve the system executable directly, never through the project's PATH.
  await new Promise<void>(resolve => {
    execFile(join(root, 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'],
      {windowsHide: true, shell: false, timeout: 2500}, () => resolve())
  })
}

export async function stopProviderProcess(child: ChildProcess, graceMs = 0): Promise<void> {
  const pid = child.pid
  if (!pid || pid < 2 || pid === process.pid) return
  if (graceMs > 0) {
    // Successful Codex turns can close their own server cleanly. On Stop, keep
    // stdin open until taskkill has located the tree through the live parent.
    try { child.stdin?.end() } catch { /* pipe already closed */ }
    await waitForExit(child, graceMs)
    if (exited(child)) return
  }
  if (process.platform !== 'win32') await stopGroup(pid)
  else if (!exited(child)) await stopWindowsTree(pid)
  if (!exited(child)) {
    try { child.kill('SIGKILL') } catch { /* process already exited */ }
    await waitForExit(child, 750)
  }
}
