export type PlanStep = {text: string; done: boolean}

// Match exact text first, including across a reorder. Preserve light edits only
// when both sides are unique. Never infer completion from a shared verb or position.
function key(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/[.,!?;:]+$/u, '').replace(/\s+the\s+/gu, ' ').replace(/\s+/gu, ' ').trim()
}

export function preservePlanSteps(previous: readonly PlanStep[], next: readonly string[]): PlanStep[] {
  const old = new Map(previous.map(s => [s.text, s.done]))
  const removed = previous.filter(s => !next.includes(s.text))
  const added = next.filter(text => !old.has(text)).map(key)
  return next.map(text => {
    if (old.has(text)) return {text, done: old.get(text)!}
    const normalized = key(text)
    const matches = removed.filter(s => key(s.text) === normalized)
    const unique = normalized && matches.length === 1 && added.filter(k => k === normalized).length === 1
    return {text, done: !!unique && matches[0].done}
  })
}
