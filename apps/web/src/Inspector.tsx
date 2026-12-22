import { ChevronRight, ExternalLink, Pencil, Play, RotateCcw, X } from 'lucide-react'
import { names, providers, type Note, type Project, type Provider, type Session } from '../../../packages/shared/src/model'
import type { Edge, Vertex } from './network'
import { NodeIcon, colors, labels } from './icons'

const GROUPS: { title: string; kind: Vertex['kind'] }[] = [
  { title: 'Notes', kind: 'note' },
  { title: 'Tasks', kind: 'task' },
  { title: 'Memory', kind: 'memory' },
  { title: 'Sessions', kind: 'session' },
  { title: 'Changed files', kind:'file' },
  { title: 'Agents', kind: 'agent' },
]

function preview(text: string): string {
  const plain = text.replace(/\s+/g, ' ').trim()
  if (plain.length <= 280) return plain
  return `${plain.slice(0, 280).trimEnd()}…`
}

function stamp(value: number): string {
  return new Date(value).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function providerOf(id: string, projectId: string): Provider | undefined {
  return providers.find((provider) => id === `${projectId}:${provider}`)
}

function byTitle(a: Vertex, b: Vertex): number {
  return a.title.localeCompare(b.title) || a.id.localeCompare(b.id)
}

function linked(id: string, nodes: Vertex[], edges: Edge[], match: (edge: Edge) => boolean): Vertex[] {
  const ids = new Set<string>()
  for (const edge of edges) {
    if (!match(edge)) continue
    if (edge.from === id) ids.add(edge.to)
    else if (edge.to === id) ids.add(edge.from)
  }
  return nodes.filter((node) => ids.has(node.id)).sort(byTitle)
}

function ItemRow({ item, onSelect }: { item: Vertex; onSelect: (id: string) => void }) {
  return (
    <button type="button" className="inspector-link" onClick={() => onSelect(item.id)}>
      <span className="inspector-swatch" style={{ color: colors[item.kind], background: `${colors[item.kind]}24` }}>
        <NodeIcon node={item} size={16} />
      </span>
      <span className="inspector-link-name">{item.title}</span>
      <ChevronRight size={16} strokeWidth={2} />
    </button>
  )
}

function Meta({ label, value }: { label: string; value: string }) {
  if (!value) return null
  return (
    <div className="inspector-meta-row">
      <span className="muted">{label}</span>
      <span>{value}</span>
    </div>
  )
}

function Section({ title, items, onSelect }: { title: string; items: Vertex[]; onSelect: (id: string) => void }) {
  if (items.length === 0) return null
  return (
    <section className="inspector-section">
      <div className="inspector-section-head">
        <span className="eyebrow">{title}</span>
        <span className="muted">{items.length}</span>
      </div>
      {items.slice(0, 40).map((item) => (
        <ItemRow key={item.id} item={item} onSelect={onSelect} />
      ))}
      {items.length > 40 && <p className="muted">Showing the first 40. Use Quick find for more.</p>}
    </section>
  )
}

export function Inspector({
  node,
  nodes,
  edges,
  project,
  notes,
  sessions,
  onSelect,
  onOpen,
  onClose,
  onEdit,
  onRun,
  onSource,
}: {
  node: Vertex
  nodes: Vertex[]
  edges: Edge[]
  project: Project
  notes: Note[]
  sessions: Session[]
  onSelect: (id: string) => void
  onOpen: (id: string) => void
  onClose: () => void
  onEdit: () => void
  onSource?: (path: string) => void
  onRun: (provider?: Provider, context?: string[]) => void
}) {
  const note = notes.find((item) => item.id === node.id)
  const session = sessions.find((item) => item.id === node.id)
  const provider = node.kind === 'agent' ? providerOf(node.id, project.id) : session?.provider
  const projectNotes = notes.filter((item) => item.projectId === project.id)
  const projectSessions = sessions.filter((item) => item.projectId === project.id)
  const outgoing = linked(node.id, nodes, edges, (edge) => edge.kind === 'wiki' && edge.from === node.id)
  const backlinks = linked(node.id, nodes, edges, (edge) => edge.kind === 'wiki' && edge.to === node.id)
  const related = linked(
    node.id,
    nodes,
    edges,
    (edge) => edge.kind !== 'wiki' && (edge.from === node.id || edge.to === node.id),
  )
  const agentSessions =
    node.kind === 'agent'
      ? nodes.filter((item) => item.kind === 'session' && projectSessions.some((entry) => entry.id === item.id && `${project.id}:${entry.provider}` === node.id)).sort(byTitle)
      : []
  const body = node.kind === 'project' ? project.description : note?.body ?? ''
  const title = node.kind === 'project' ? project.name : note?.title ?? session?.title ?? node.title

  return (
    <aside className="inspector">
      <header className="inspector-head row">
        <h2>Inspector</h2>
        <span className="spacer" />
        <button type="button" className="icon" aria-label="Close inspector" onClick={onClose}>
          <X size={18} strokeWidth={2} />
        </button>
      </header>
      <div className="inspector-body scroll">
        <div className="inspector-identity">
          <span className="inspector-swatch" style={{ color: colors[node.kind], background: `${colors[node.kind]}24` }}>
            <NodeIcon node={node} size={18} />
          </span>
          <div className="inspector-heading">
            <div className="inspector-title">{title}</div>
            <div className="muted">{labels[node.kind]}</div>
          </div>
          {node.kind === 'project' ? (
            <button type="button" className="icon" aria-label="Edit project" onClick={onEdit}>
              <Pencil size={18} strokeWidth={2} />
            </button>
          ) : null}
        </div>
        {body ? <p className="inspector-preview">{preview(body)}</p> : null}
        {node.kind === 'project' && project.remote ? (
          <div className="inspector-meta"><Meta label="Remote" value={project.remote} /></div>
        ) : null}
        {note ? (
          <div className="inspector-meta">
            <Meta label="Path" value={note.path} />
            <Meta label="Updated" value={stamp(note.updated)} />
            {note.kind === 'task' && note.done !== undefined ? <Meta label="Task" value={note.done ? 'Done' : 'Open'} /> : null}
          </div>
        ) : null}
        {session ? (
          <div className="inspector-meta">
            <Meta label="Provider" value={names[session.provider]} />
            <Meta label="Model" value={session.model} />
            <Meta label="Status" value={session.status} />
            <Meta label="Updated" value={stamp(session.updated)} />
            {!project.remote && session.location === project.root ? (
              <div className="inspector-meta-row">
                <span className="muted">Location</span>
                <details className="inspector-directory">
                  <summary title={session.location}>Project root</summary>
                  <span>{session.location}</span>
                </details>
              </div>
            ) : <Meta label="Location" value={session.location} />}
          </div>
        ) : null}
        {node.kind === 'agent' && provider ? (
          <div className="inspector-meta">
            <Meta label="Provider" value={names[provider]} />
            <Meta label="Sessions" value={String(agentSessions.length)} />
          </div>
        ) : null}
        {node.filePath && <div className="inspector-meta"><Meta label="File" value={node.filePath} /></div>}
        <div className="inspector-actions row">
          {node.filePath && <button className="btn sm" type="button" onClick={()=>onOpen(node.id)}>View changes</button>}
          {node.filePath && onSource && <button className="btn sm" type="button" onClick={()=>onSource(node.filePath!)}>Open source</button>}
          {note ? (
            <button type="button" className="btn ghost sm" onClick={() => onOpen(note.id)}>
              <ExternalLink size={16} strokeWidth={2} />
              Open
            </button>
          ) : null}
          {session ? (
            <button type="button" className="btn ghost sm" onClick={() => onOpen(session.id)}>
              <RotateCcw size={16} strokeWidth={2} />
              Resume
            </button>
          ) : null}
          {note ? (
            <button type="button" className="btn ghost sm" onClick={() => onRun(undefined, [note.id])}>
              <Play size={16} strokeWidth={2} />
              Launch with context
            </button>
          ) : null}
          {session ? (
            <button type="button" className="btn ghost sm" onClick={() => onRun(session.provider, session.context)}>
              <Play size={16} strokeWidth={2} />
              Launch with context
            </button>
          ) : null}
          {node.kind === 'agent' && provider ? (
            <button type="button" className="btn primary sm" onClick={() => onRun(provider)}>
              <Play size={16} strokeWidth={2} />
              Launch
            </button>
          ) : null}
        </div>
        {node.kind === 'project' ? (
          <>
            <div className="inspector-stats">
              <div>
                <strong>{projectNotes.filter((item) => item.kind === 'note').length}</strong>
                <span className="muted">Notes</span>
              </div>
              <div>
                <strong>{projectNotes.filter((item) => item.kind === 'task').length}</strong>
                <span className="muted">Tasks</span>
              </div>
              <div>
                <strong>{projectNotes.filter((item) => item.kind === 'memory').length}</strong>
                <span className="muted">Memory</span>
              </div>
              <div>
                <strong>{projectSessions.length}</strong>
                <span className="muted">Sessions</span>
              </div>
            </div>
            {GROUPS.map((group) => (
              <Section
                key={group.kind}
                title={group.title}
                items={nodes.filter((item) => item.kind === group.kind).sort(byTitle)}
                onSelect={onSelect}
              />
            ))}
          </>
        ) : null}
        {note ? (
          <>
            <Section title="Links" items={outgoing} onSelect={onSelect} />
            <Section title="Backlinks" items={backlinks} onSelect={onSelect} />
            <Section title="Related" items={related} onSelect={onSelect} />
          </>
        ) : null}
        {session && <>
          <Section title="Context" items={related.filter(v=>session.context.includes(v.id))} onSelect={onSelect} />
          <Section title="Reported edits" items={related.filter(v=>v.kind==='file')} onSelect={onSelect} />
          <Section title="Memories" items={related.filter(v=>notes.some(n=>n.id===v.id && n.source===node.id))} onSelect={onSelect} />
        </>}
        {node.kind==='file' && <Section title="Reported by" items={related.filter(v=>v.kind==='session')} onSelect={onSelect} />}
        {node.kind === 'agent' ? <Section title="Sessions" items={agentSessions} onSelect={onSelect} /> : null}
      </div>
    </aside>
  )
}
