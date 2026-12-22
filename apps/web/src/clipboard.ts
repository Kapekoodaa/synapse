function captureFocusAndSelection(): () => void {
  if (typeof document === 'undefined') return () => undefined
  const active = document.activeElement
  const selection = typeof window !== 'undefined' ? window.getSelection() : null
  const ranges: Range[] = []
  if (selection) {
    for (let i = 0; i < selection.rangeCount; i += 1) {
      try {
        ranges.push(selection.getRangeAt(i).cloneRange())
      } catch {
        /* detached range */
      }
    }
  }
  return () => {
    if (selection) {
      try {
        selection.removeAllRanges()
        for (const range of ranges) selection.addRange(range)
      } catch {
        /* detached nodes */
      }
    }
    if (active instanceof HTMLElement && document.contains(active)) {
      try {
        active.focus({preventScroll: true})
      } catch {
        active.focus()
      }
    }
  }
}

export async function copyPlainText(value: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {
    /* A desktop webview may only support the synchronous fallback. */
  }
  if (typeof document === 'undefined') return false
  // Only execCommand changes selection. Never restore stale focus after an async write.
  const restore = captureFocusAndSelection()
  const field = document.createElement('textarea')
  try {
    field.value = value
    field.setAttribute('readonly', '')
    field.setAttribute('aria-hidden', 'true')
    field.tabIndex = -1
    field.style.position = 'fixed'
    field.style.left = '-9999px'
    const host = document.activeElement?.closest('[role="dialog"]') ?? document.body
    host.appendChild(field)
    field.select()
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    field.remove()
    restore()
  }
}
