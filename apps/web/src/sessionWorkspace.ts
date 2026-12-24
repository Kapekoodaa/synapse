import { takeaways } from './projectMemory'
import { active, names, type Entry, type Session } from '../../../packages/shared/src/model'

export function recentGroups(sessions: Session[], limit = 8) {
  const groups: { label: string; items: Session[] }[] = [
    { label: 'Approval needed', items: [] },
    { label: 'Running', items: [] },
    { label: 'Pinned', items: [] },
    { label: 'Recent', items: [] },
  ]
  for (const session of [...sessions].sort((a, b) => b.updated - a.updated)) {
    if (session.status === 'waiting') groups[0].items.push(session)
    else if (active(session)) groups[1].items.push(session)
    else if (!session.archived) {
      if (session.pinned) groups[2].items.push(session)
      else if (groups[3].items.length < limit) groups[3].items.push(session)
    }
  }
  return groups.filter((group) => group.items.length)
}

// A handoff is a new, editable prompt. Include only visible conversation text.
// Never forward provider IDs, tool results, approval payloads, or live streams.
export function handoffPrompt(session: Session, events: Entry[]) {
  const turns = events.filter((e) => e.sessionId === session.id)
  const start = turns.findLastIndex((e) => e.type === 'user')
  const last = turns.slice(Math.max(start, 0)).findLast((e) => e.type === 'agent')
  const excerpt = (s: string) => (s.length <= 6000 ? s : s.slice(0, 6000) + '\n[Excerpt ends here]')
  return [
    'Continue work on “' + session.title + '” from ' + names[session.provider] + '.',
    start >= 0 ? 'Last request\n' + excerpt(turns[start].text) : '',
    last ? 'Last response\n' + excerpt(last.text) : '',
    'Check the current project state before making changes.',
  ]
    .filter(Boolean)
    .join('\n\n')
}

export const fileLeaf = (path: string) => path.split(/[\\/]/).at(-1) || path

// The original request is deliberately opt-in: it can contain context the
// user never meant to share with the next provider.
export function handoffBrief(session: Session, events: Entry[]) {
  const visible = events.filter(
    (e) => e.sessionId === session.id && (e.type === 'user' || e.type === 'agent'),
  )
  const last = visible.at(-1)
  const facts = takeaways(last?.type === 'agent' ? last.text : '')
  const section = (title: string, lines: string[]) =>
    lines.length ? title + '\n' + lines.map((line) => '- ' + line).join('\n') : ''
  const files = (session.changedFiles ?? [])
    .filter((p) => !/(^[/\\]|^[A-Za-z]:|[\r\n]|(?:^|[/\\])\.\.(?:[/\\]|$))/.test(p))
    .slice(0, 20)
    .map((p) => p.slice(0, 220))
  return [
    'Objective: ' + session.title.slice(0, 240),
    'Source status: ' +
      session.status +
      (session.team?.base ? ' · Separate worker checkout; changes may not be applied.' : ''),
    section('Reported files (verify against Git)', files),
    section('Decisions reported', facts.decisions),
    section('Verification reported', facts.tests),
    section('Open issues and next steps', facts.next),
    handoffPrompt(session, visible),
  ]
    .filter(Boolean)
    .join('\n\n')
}
