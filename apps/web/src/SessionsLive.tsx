import type { Session } from '../../../packages/shared/src/model'
import { active, names } from '../../../packages/shared/src/model'
import { ProviderIcon } from './icons'

const TAIL = 360
const LINES = 4

type SessionsLiveProps = {
  sessions: Session[]
  streams: Record<string, string>
  onOpen: (id: string) => void
}

function visibleTail(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  const recent = lines.slice(-LINES).join('\n')
  if (recent.length <= TAIL) return recent
  return recent.slice(recent.length - TAIL)
}

export function SessionsLive({ sessions, streams, onOpen }: SessionsLiveProps) {
  const live = sessions.filter(active).slice().sort((a, b) => {
    const waiting = Number(b.status === 'waiting') - Number(a.status === 'waiting')
    return waiting !== 0 ? waiting : b.updated - a.updated
  })
  if (live.length === 0) return null

  return (
    <section className="run-grid" aria-label="Active sessions">
      <ul className="run-grid-list">
        {live.map((session) => {
          const body = visibleTail(streams[session.id] ?? '')
          const waiting = session.status === 'waiting'
          return (
            <li key={session.id}>
              <button
                type="button"
                className={waiting ? 'run-grid-card waiting' : 'run-grid-card'}
                title={session.title}
                onClick={() => onOpen(session.id)}
              >
                <span className="run-grid-top">
                  <span className="run-grid-icon" aria-hidden="true">
                    <ProviderIcon provider={session.provider} size={18} />
                  </span>
                  <span className="run-grid-title">{session.title}</span>
                </span>
                <span className="run-grid-meta">
                  <span className="run-grid-provider">{names[session.provider]}</span>
                  <span className={`run-grid-status ${session.status}`}>{session.status}</span>
                </span>
                {waiting ? <span className="run-grid-approval">Approval needed</span> : null}
                {body.length > 0 ? <span className="run-grid-body">{body}</span> : null}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
