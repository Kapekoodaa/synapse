import { permitsSourcePath } from '../../../packages/shared/src/sourcePath'
import type { Roadmap } from '../../../packages/shared/src/roadmap'

const LIMIT = 2000
const TITLE_LIMIT = 80
const STEP_LIMIT = 240
const FILE_LIMIT = 24
const PATH_LIMIT = 180

function collapse(value: string): string {
  return value
    .replace(/(^|\s)(?:[A-Za-z]:[\\/]|~?\/|\\\\)\S+/g, '$1[local path]')
    .replace(/\s+/g, ' ')
    .trim()
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max).trimEnd()
}

function relativeFile(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  if (value.length > PATH_LIMIT || value.startsWith('~') || !permitsSourcePath(value, false)) return
  return value
}

function verification(runChecks: boolean, checks: Roadmap['checks']): string {
  if (!runChecks) return 'Checks were not requested.'
  return checks?.trim() ? 'Synapse verified the combined patch.' : 'Check results are unavailable.'
}

function bound(markdown: string): string {
  if (markdown.length <= LIMIT) return markdown
  const cut = markdown.slice(0, LIMIT)
  const breakAt = cut.lastIndexOf('\n')
  return (breakAt > 0 ? cut.slice(0, breakAt) : cut).trimEnd()
}

export function roadmapMemory(map: Roadmap): string {
  const { status, goal, steps, runChecks, checks } = map
  if (status !== 'ready' && status !== 'applied') return ''
  if (!steps.length || !steps.every((step) => step.state === 'integrated')) return ''

  const title = clip(collapse(goal), TITLE_LIMIT) || 'Roadmap'
  const application = status === 'applied' ? 'Applied to the project.' : 'Reviewed and pending application.'
  const lines = [`# ${title}`, '', application, verification(runChecks, checks), '', '## Steps']

  for (const [index, step] of steps.entries()) {
    lines.push(`${index + 1}. ${clip(collapse(step.text), STEP_LIMIT)}`)
  }

  const files: string[] = []
  const seen = new Set<string>()
  for (const step of steps) {
    for (const file of step.files ?? []) {
      const path = relativeFile(file)
      if (!path || seen.has(path)) continue
      seen.add(path)
      files.push(path)
      if (files.length >= FILE_LIMIT) break
    }
    if (files.length >= FILE_LIMIT) break
  }

  if (files.length) {
    lines.push('', '## Files')
    for (const file of files) lines.push(`- ${file}`)
  }

  return bound(lines.join('\n'))
}
