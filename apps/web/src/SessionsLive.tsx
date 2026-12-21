import type { Session } from '../../../packages/shared/src/model'
import { active, names } from '../../../packages/shared/src/model'
import { ProviderIcon } from './icons'

const TAIL = 360

type SessionsLiveProps = {
  sessions: Session[]
  streams: Record<string, string>
  onOpen: (id: string) => void
}

function visibleTail(text: string): string {
  if (text.length <= TAIL) return text
  return text.slice(text.length - TAIL)
}

export function SessionsLive({ sessions, streams, onOpen }: SessionsLiveProps) {
  const live = sessions.filter(active)
  if (live.length === 0) return null

  return (
    <section className="run-grid" aria-label="Active sessions">
      <ul className="run-grid-list">
        {live.map((session) => {
          const body = visibleTail(streams[session.id] ?? '')
          const waiting = session.status === 'waiting'
          return (
            <li key={session.id}>
              <button type="button" className="run-grid-card" onClick={() => onOpen(session.id)}>
                <span className="run-grid-top">
                  <ProviderIcon provider={session.provider} size={16} />
                  <span className="run-grid-title">{session.title}</span>
                </span>
                <span className="run-grid-meta">
                  <span className="run-grid-provider">{names[session.provider]}</span>
                  <span className={`run-grid-status ${session.status}`}>{session.status}</span>
                  {waiting ? <span className="run-grid-approval">Approval needed</span> : null}
                </span>
                {body.length > 0 ? <span className="run-grid-body">{body}</span> : null}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
