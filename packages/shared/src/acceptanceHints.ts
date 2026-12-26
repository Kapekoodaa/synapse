// Fixed criteria keep provider instructions separate from user text and filenames.
const checks = [
  [
    /\b(ui|ux|frontend|layout|screen|keyboard|button|form|css|html|visual|mobile|responsive|dialog|modal|menu|toolbar|sidebar|component|interface|accessibility|viewport|page|panel|navigation)\b/i,
    'Verify keyboard navigation, focus order and the layout on a narrow screen.',
  ],
  [
    /\b(api|endpoint|rest|http|https|request|response|route|json|validation|graphql|rpc|webhook|payload)\b/i,
    'Check input validation and confirm invalid requests return useful errors.',
  ],
  [
    /\b(bug|bugfix|fix|fixed|fixes|fixing|regression|defect|hotfix|patch)\b/i,
    'Add a regression test that reproduces the failure and passes after the fix.',
  ],
] as const

export function acceptanceHints(task: string): string[] {
  const hints = checks.filter(([match]) => match.test(task)).map(([, hint]) => hint)
  return hints.length ? hints : ['Verify the change against the stated goal with a focused check.']
}
