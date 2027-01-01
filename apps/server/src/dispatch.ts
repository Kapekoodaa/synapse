import { EventEmitter, once } from 'node:events'
import { permitsSourcePath } from '../../../packages/shared/src/sourcePath'
import { runGit } from './teamWorktrees'

// Search only the pinned commit for public declarations. Expose a short list
// of source paths, never the matching lines or working-tree content.
export async function definitionHints(root: string, commit: string, text: string, signal: AbortSignal) {
  if (!/^[a-f0-9]{40,64}$/.test(commit)) return []
  const terms = [
    ...new Set(
      (text.match(/\b[A-Za-z][A-Za-z0-9_]{3,48}\b/g) ?? []).map((word) =>
        word.toLowerCase().replace(/s$/, ''),
      ),
    ),
  ].slice(0, 40)
  if (!terms.length) return []
  const pattern =
    '^(export|pub) (interface|type|struct|enum|class|trait) (' + terms.join('|') + ')([^a-zA-Z0-9_]|$)'
  const result = await runGit(root, ['grep', '-IlziE', '-e', pattern, commit, '--'], 32000, 2500, signal)
  signal.throwIfAborted()
  if (!result.ok) return []
  return result.out
    .split('\0')
    .filter((line) => line.startsWith(commit + ':'))
    .map((line) => line.slice(commit.length + 1))
    .filter(
      (path) =>
        /^[\w./-]{1,180}$/.test(path) &&
        /\.(?:tsx?|rs)$/.test(path) &&
        !/secret|password|credential|private|token[._-]/i.test(path) &&
        permitsSourcePath(path, process.platform === 'win32'),
    )
    .slice(0, 4)
}

// Grok reports usage after the turn. Reserve estimated capacity synchronously
// before launching each process so parallel workers cannot all claim the tail.
export class TurnReservations {
  private held = new Map<string, number>()
  private changes = new EventEmitter().setMaxListeners(16)

  async reserve(group: string, balance: () => number, ceiling: number, role: string, signal: AbortSignal) {
    for (;;) {
      const remaining = balance()
      signal.throwIfAborted()
      try {
        return this.acquire(group, remaining, ceiling, role)
      } catch (error) {
        if (!this.held.get(group)) throw error
        await once(this.changes, group, { signal })
      }
    }
  }

  acquire(group: string, remaining: number, ceiling: number, role: string) {
    const held = this.held.get(group) ?? 0
    const available = remaining - held
    const unit = Math.min(16000, Math.floor(ceiling / 16))
    const units = role === 'Lead' || role === 'Verifier' ? 1 : role === 'Reviewer' ? 2 : 3
    const cost = units * unit
    // Keep room for a final summary after review, and both after writing.
    const reserve = role === 'Reviewer' ? unit : units === 3 ? 3 * unit : 0
    if (available < cost + reserve)
      throw new Error(
        'Insufficient token headroom for ' +
          role +
          ' and remaining checks. Review usage and raise the total budget before resuming.',
      )
    this.held.set(group, held + cost)
    let released = false
    return {
      available: available - reserve,
      release: () => {
        if (released) return
        released = true
        const rest = (this.held.get(group) ?? 0) - cost
        if (rest > 0) this.held.set(group, rest)
        else this.held.delete(group)
        this.changes.emit(group)
      },
    }
  }
}
