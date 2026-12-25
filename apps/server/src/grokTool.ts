const LABELS: Record<string, string> = {
  read: 'read',
  write: 'write',
  edit: 'edit',
  grep: 'grep',
  glob: 'glob',
  shell: 'shell',
  bash: 'shell',
  applypatch: 'apply patch',
}

const CALL_KEYS: Record<string, string> = {
  readToolCall: 'read',
  writeToolCall: 'write',
  editToolCall: 'edit',
  grepToolCall: 'grep',
  globToolCall: 'glob',
  shellToolCall: 'shell',
  bashToolCall: 'shell',
  applyPatchToolCall: 'apply patch',
}

function rec(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fromName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const key = value.trim().toLowerCase()
  return Object.hasOwn(LABELS,key) ? LABELS[key] : undefined
}

export function grokToolLabel(event: Record<string, unknown>): string {
  if (!rec(event)) return 'tool'
  const named = fromName(event.name) ?? fromName(event.tool_name)
  if (named) return named
  const call = event.tool_call
  if (!rec(call)) return 'tool'
  const fn = rec(call.function) ? fromName(call.function.name) : undefined
  if (fn) return fn
  for (const key of Object.keys(CALL_KEYS)) {
    if (Object.hasOwn(call,key)) return CALL_KEYS[key]
  }
  return 'tool'
}
