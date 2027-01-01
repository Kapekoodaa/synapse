import type { runHistoryStats } from './runHistoryStats'

export function runReport(stats: ReturnType<typeof runHistoryStats>): string {
  const seconds = Math.round(stats.elapsed / 1000)
  const lines = [
    '## Run history',
    '',
    `${stats.completed}/${stats.total} steps`,
    `${stats.attempts} ${stats.attempts === 1 ? 'attempt' : 'attempts'}`,
    `${stats.tokens} reported tokens`,
    `${seconds}s runtime`,
    `${stats.repairs} ${stats.repairs === 1 ? 'repair' : 'repairs'}`,
    `${stats.clarifications} ${stats.clarifications === 1 ? 'clarification' : 'clarifications'}`,
    `${stats.approved} approved ${stats.approved === 1 ? 'review' : 'reviews'}`,
  ]

  if (stats.missing > 0) {
    lines.push(`Incomplete · ${stats.missing} missing team records`)
  }

  return lines.map((line, i) => (i > 1 ? '- ' + line : line)).join('\n')
}
