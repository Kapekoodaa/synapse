import type { Assignment, Provider } from './model'

export const modes = ['Auto', 'Enhance', 'Plan first', 'Just build it', 'Goal', 'Direct'] as const
export type Mode = (typeof modes)[number]
export const manual = `Infer the intended outcome. For safe, reversible details, state a reasonable assumption and proceed. Preserve unrelated work, existing conventions, facts and commitments.
Ask up to three short questions only for conflicting instructions, a missing core decision or a risky action. Get approval before deleting data, changing business terms, publishing, sending messages or making irreversible changes.
Finish the requested work without placeholders. Report the outcome, changes, assumptions, checks actually run and anything still blocked. Never claim an unverified result.`

export function command(text: string): { mode: Mode; request: string } | null {
  const match = /^\s*(plan first|upgrade my prompt|just build it)(?:\s*[:—,-]\s*|\s+|$)/i.exec(text)
  if (!match) return null
  const mode = match[1].toLowerCase()
  return {
    mode: mode === 'plan first' ? 'Plan first' : mode === 'upgrade my prompt' ? 'Enhance' : 'Just build it',
    request: text.slice(match[0].length).trim(),
  }
}

const domains = [
  {
    matches:
      /\b(ui|ux|front[ -]?end|layout|css|dashboard|screen|responsive|accessibility|visual|page|design)\b/i,
    role: 'Frontend',
    brief: 'Review hierarchy, spacing and interaction states. Keep keyboard access and small windows usable.',
    check: 'Inspect wide and compact layouts and verify keyboard navigation.',
  },
  {
    matches: /\b(backend|back-end|api|server|endpoint|database|schema|migration|sqlite|storage)\b/i,
    role: 'Backend',
    brief: 'Trace data flow and existing contracts. Check validation, persistence and error handling.',
    check: 'Test a successful request, invalid input and a failure path.',
  },
  {
    matches: /\b(speed|performance|slow|latency|memory leak|faster|optimi[sz]e)\b/i,
    role: 'Performance',
    brief: 'Find the bottleneck and compare the same workload before and after the change.',
    check: 'Record comparable baseline and final measurements.',
  },
  {
    matches: /\b(documentation|readme|tutorial|guide|copywriting|docs)\b/i,
    role: 'Documentation',
    brief: 'Check terminology and examples against the actual behavior. Preserve factual details.',
    check: 'Verify examples and instructions against the intended workflow.',
  },
  {
    matches: /\b(auth|permissions?|login|security|privacy|credentials?)\b/i,
    role: 'Access review',
    brief: 'Check authorization boundaries and handling of sensitive data. Use disposable fixtures.',
    check: 'Verify permitted and denied cases without exposing credentials.',
  },
]
export const checklistHeading = '## Acceptance checks'
export function readChecks(text: string) {
  const index = text.lastIndexOf('\n' + checklistHeading + '\n')
  if (index < 0) return []
  const lines = text
    .slice(index + checklistHeading.length + 2)
    .trim()
    .split('\n')
  if (lines.length > 12 || lines.some((s) => !/^-\s+\S/.test(s) || s.length > 402)) return []
  return [...new Set(lines.map((s) => s.slice(2).trim()))]
}

export function analyze(text: string) {
  const request = command(text)?.request ?? text.trim()
  const question =
    /^(?:what|why|how|where|when|who|is|are|should|could we|do you|tell me|explain|brainstorm|compare|suggest|advise|evaluate)\b/i.test(
      request,
    )
  const draft = /^(?:write|draft|compose|outline|generate|create a (?:draft|plan|brief))\b/i.test(request)
  const intent = question ? 'Question' : draft ? 'Draft' : 'Execution'
  const topics = domains.filter((d) => d.matches.test(request))
  const complex =
    topics.length > 1 ||
    request.length > 240 ||
    /\b(and then|refactor|migrate|end.to.end|across|multiple|redesign)\b/i.test(request)
  const checks = question
    ? ['Answer each question with relevant evidence.', 'Distinguish verified facts from assumptions.']
    : draft
      ? [
          'Deliver a complete draft in the requested format.',
          'Check claims and preserve supplied constraints.',
        ]
      : [...topics.map((t) => t.check), 'Verify the requested outcome and report any remaining gaps.']
  const tasks = question
    ? [{ role: 'Research', brief: 'Find relevant evidence and cite the source of each conclusion.' }]
    : draft
      ? [{ role: 'Author', brief: 'Prepare the draft in the requested voice and format.' }]
      : topics.length
        ? topics.slice(0, 3)
        : [
            {
              role: 'Implementation',
              brief: 'Identify the smallest change that meets the request and its edge cases.',
            },
          ]
  const workers: Assignment[] = [
    ...tasks,
    {
      role: 'Verification',
      brief: question
        ? 'Check conclusions for missing evidence or conflicting assumptions.'
        : 'Evaluate the acceptance checks independently. Report failures, gaps and what you could actually verify.',
    },
  ].map(({ role, brief }) => ({ role, brief, writable: false }))
  return { request, intent, complex, workers, checks }
}

export function generate(text: string, mode: Mode, profile: string, provider: Provider | undefined) {
  const info = analyze(text)
  if (mode === 'Direct') return command(text)?.request ?? text
  if (mode === 'Auto' && !info.complex && !command(text)) return text
  const question = info.intent === 'Question'
  const instruction =
    mode === 'Plan first'
      ? 'Return only a plan: goal, assumptions, steps and verification. Wait for explicit approval. Do not edit files or execute the plan.'
      : question
        ? 'Answer the question with trade-offs and a recommendation. Do not modify anything.'
        : info.intent === 'Draft'
          ? 'Deliver a complete, usable first version for review. Do not publish it.'
          : mode === 'Just build it'
            ? 'Implement the requested outcome using safe defaults. Stop at permission boundaries.'
            : mode === 'Goal'
              ? 'Work through the goal in milestones. At each stopping point record progress, evidence and the next unfinished step.'
              : 'Complete the requested change within its stated scope. Separate optional improvements from required work.'
  const context =
    provider === 'codex'
      ? 'Check repository instructions and relevant tests first.'
      : provider === 'grok'
        ? 'Compare alternatives and flag unsupported assumptions.'
        : provider === 'opencode'
          ? 'Respect project instructions and leave a concise handoff for unfinished work.'
          : ''
  const checks =
    mode === 'Plan first'
      ? [
          'Identify the goal, assumptions and proposed steps.',
          'Describe how each outcome would be verified without making changes.',
        ]
      : info.checks
  return [
    info.request,
    '## Approach\n' + instruction,
    context,
    profile.trim(),
    checklistHeading + '\n' + checks.map((c) => '- ' + c).join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n')
}
