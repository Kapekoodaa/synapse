import { creationBrief, type RoadmapStep } from '../../../packages/shared/src/roadmap'

const stop = new Set(
  'with that this from into should tests test user make improve implement change update project file code existing add use and the'.split(
    ' ',
  ),
)
function words(text: string) {
  return [
    ...new Set(
      text
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .match(/[\p{L}\p{N}]{3,}/gu),
    ),
  ]
    .filter((w) => !stop.has(w))
    .slice(0, 40)
}

// Keep the index local. Rank identifiers and path segments, never read file bodies.
export function projectIndex(files: string[]) {
  return files
    .filter(
      (p) =>
        p.length <= 180 &&
        /^[\w./-]+$/.test(p) &&
        !p.split('/').some((s) => !s || s.startsWith('.')) &&
        !/(?:secret|private|password|credential|token[._-]|id_rsa)/i.test(p) &&
        /\.(?:[cm]?[jt]sx?|rs|go|py|rb|css|scss|vue|svelte|java|kt|swift|cpp|hpp|c|h|html|md)$/i.test(p),
    )
    .map((path) => ({ path, terms: new Set(words(path)), name: new Set(words(path.split('/').at(-1)!)) }))
}
export function tuneStep(
  step: RoadmapStep,
  goal: string,
  index: ReturnType<typeof projectIndex>,
): RoadmapStep {
  const text = step.text.trim() || goal.trim()
  const scope = text + ' ' + goal
  const complex =
    /\b(migrat\w*|refactor\w*|concurren\w*|auth\w*|orchestrat\w*|across|database|regression|end.to.end|security|api|protocol)\b/i.test(
      scope,
    )
  const terms = words(text)
  const ranked = index
    .map(({ path, terms: parts, name }) => ({
      path,
      score:
        (text.includes(path) ? 100 : 0) +
        terms.reduce((n, w) => n + (name.has(w) ? 4 : parts.has(w) ? 1 : 0), 0),
    }))
    .filter((f) => f.score > 0)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
  const focus = ranked.slice(0, 4).map((f) => f.path)
  const tests = step.tests || complex || /\b(separate test|test builder|test suite)\b/i.test(scope)
  const direct =
    !complex && (!tests || /\btest builder\b/i.test(text)) && (terms.length >= 2 || !!focus.length)
  return { ...step, text, tests, direct, focus: focus.length ? focus : undefined, guided: true }
}

export function projectSummary(files: string[]) {
  const tools = [
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'Yarn'],
    ['package-lock.json', 'npm'],
    ['Cargo.toml', 'Rust'],
    ['tsconfig.json', 'TypeScript'],
    ['go.mod', 'Go'],
    ['pyproject.toml', 'Python'],
    ['playwright.config.ts', 'Playwright'],
    ['vitest.config.ts', 'Vitest'],
  ]
  return tools
    .filter(([file]) => files.some((p) => p === file || p.endsWith('/' + file)))
    .map(([, label]) => label)
}

// Suggest paths only when the step identifies an existing file or two distinctive
// words in its basename. Never read file contents or reopen dismissed suggestions.
export function suggestPaths(step: RoadmapStep, index: ReturnType<typeof projectIndex>): RoadmapStep {
  if (step.guided !== undefined || step.focus || step.direct !== undefined || creationBrief(step.text)) return step
  const terms = words(step.text)
  const focus = index.filter(({path,name}) =>
    step.text.includes(path) || terms.filter(w => name.has(w)).length >= 2
  ).slice(0, 3).map(item => item.path)
  return focus.length ? {...step, focus, guided:true, direct:false} : step
}
