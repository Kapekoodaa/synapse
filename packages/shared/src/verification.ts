export const tools = {
  typescript: 'TypeScript + changed Vitest and Playwright files',
  eslint: 'ESLint on changed source files',
  vite: 'Vite production build',
  playwright: 'Playwright tests',
  python: 'Python · pytest',
  rustFmt: 'Rust · cargo fmt --check',
  rustBuild: 'Rust · cargo build offline',
  rustClippy: 'Rust · Clippy offline (deny warnings)',
  rust: 'Rust · cargo test offline',
  visual: 'Visual check · Vite and Chromium',
  custom: 'Custom check',
}
export type Verification = keyof typeof tools
export type VisualEvidence = {
  width: number
  height: number
  errors: number
  pageErrors?: number
  overflowPx?: number
  rules?: string[]
  overflow: boolean
  violations: number | null
  image: string
}

export function frameSummary(frame: VisualEvidence) {
  const { errors, pageErrors, violations, rules, overflow, overflowPx } = frame
  const issues: string[] = []
  const count = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's')
  if (errors) {
    if (pageErrors === undefined) issues.push(count(errors, 'browser error'))
    else {
      if (pageErrors) issues.push(count(pageErrors, 'JS exception'))
      if (errors > pageErrors) issues.push(count(errors - pageErrors, 'console error'))
    }
  }
  if (overflow) issues.push('Horizontal overflow' + (overflowPx ? ' by ' + overflowPx + 'px' : ''))
  if (violations) {
    issues.push(
      count(violations, 'serious or critical axe rule') +
        (rules?.length ? ' (' + rules.join(', ') + ')' : ''),
    )
  }
  if (!issues.length) issues.push('No issues detected')
  if (violations === null) issues.push('axe unavailable')
  return issues.join(' · ')
}
