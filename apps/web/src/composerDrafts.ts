// A synchronous view for React backed by versioned, per-profile SQLite rows.
// Keep pending writes ordered per composer, coalescing keystrokes while a save runs.
type Row = { key: string; version: string; value: string }
type Send = (key: string, version: string, value: string | null) => Promise<{ version: string }>
export function createComposers(rows: Row[], send: Send, warn: () => void, synced: () => void = () => {}) {
  const values = new Map(rows.map((r) => [r.key, r.value]))
  const versions = new Map(rows.map((r) => [r.key, r.version]))
  const saving = new Map<string, Promise<void>>()
  const pending = new Set<string>()
  function flush(key: string) {
    if (saving.has(key)) return
    saving.set(key, drain(key))
  }
  async function drain(key: string) {
    try {
      while (pending.delete(key)) {
        const result = await send(key, versions.get(key) ?? '', values.get(key) ?? null)
        versions.set(key, result.version)
      }
    } catch {
      pending.add(key)
      warn()
    } finally {
      saving.delete(key)
      if (!saving.size && !pending.size) synced()
    }
  }
  function write(key: string, value: string | null) {
    if ((values.get(key) ?? null) === value) return
    if (value === null) values.delete(key)
    else values.set(key, value)
    pending.add(key)
    void flush(key)
  }
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => write(key, value),
    removeItem: (key: string) => write(key, null),
    retry: () => {
      for (const key of [...pending]) flush(key)
    },
    async settle() {
      for (const key of [...pending]) flush(key)
      await Promise.all(saving.values())
      if (pending.size || saving.size)
        throw new Error('Pending prompt changes could not be saved. Check other windows before backing up.')
    },
  }
}
let profile: ReturnType<typeof createComposers> | undefined
export function installComposers(store: ReturnType<typeof createComposers>) {
  profile = store
}
export function composerStore() {
  return profile ?? sessionStorage
}

export async function flushComposers() {
  if (!profile) throw new Error('Prompt storage unavailable. Copy unsaved prompts before reloading.')
  await profile.settle()
}
