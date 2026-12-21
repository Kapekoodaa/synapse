import {useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode} from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  Brain,
  CheckSquare,
  FileDiff,
  FileText,
  Link2,
  MessagesSquare,
  Orbit,
  PanelLeft,
  Play,
  Plus,
  Search,
  Settings,
  X,
} from 'lucide-react'
import {
  active,
  names,
  providers,
  type Entry,
  type Kind,
  type Note,
  type Point,
  type Project,
  type Provider,
  type Session,
  type Snapshot,
} from '../../../packages/shared/src/model'
import {api, ApiError, token} from './api'
import {Changes} from './Changes'
import {Graph} from './Graph'
import {Inspector} from './Inspector'
import {labels, NodeIcon, ProviderIcon} from './icons'
import {network, type Vertex} from './network'
import {NotePane} from './NotePane'
import {ProjectForm} from './ProjectForm'
import {RunForm} from './RunForm'
import {LinkSession} from './LinkSession'
import {SessionsLive} from './SessionsLive'
import {SessionPane} from './SessionPane'

type View = 'universe' | 'notes' | 'tasks' | 'memory' | 'sessions' | 'changes'
type Toast = {id: number; message: string}
type Hit = {id: string; title: string; kind: string; hint: string}

const views: {id: View; label: string; icon: typeof Orbit}[] = [
  {id: 'universe', label: 'Universe', icon: Orbit},
  {id: 'notes', label: 'Notes', icon: FileText},
  {id: 'tasks', label: 'Tasks', icon: CheckSquare},
  {id: 'memory', label: 'Memory', icon: Brain},
  {id: 'sessions', label: 'Sessions', icon: MessagesSquare},
  {id: 'changes', label: 'Changes', icon: FileDiff},
]
const blankProject: Project = {id: '', name: '', root: '', vault: '', description: '', remote: '', remotePath: ''}
const entryTypes: Entry['type'][] = ['user', 'agent', 'tool', 'info', 'approval', 'error', 'diff']

const store = {
  get(key: string) {
    try { return localStorage.getItem(key) ?? '' } catch { return '' }
  },
  set(key: string, value: string) {
    try { localStorage.setItem(key, value) } catch { /* ignore quota */ }
  },
}

function isView(value: string): value is View {
  return views.some(v => v.id === value)
}

function kindView(kind: Kind): View {
  return kind === 'task' ? 'tasks' : kind === 'memory' ? 'memory' : 'notes'
}

function viewLabel(view: View) {
  return views.find(v => v.id === view)?.label ?? 'Universe'
}

function withMd(path: string) {
  const next = path.trim().replace(/\\/g, '/')
  return next.toLowerCase().endsWith('.md') ? next : next + '.md'
}

function failMessage(err: unknown) {
  if (err instanceof ApiError || err instanceof Error) return err.message
  return 'Request failed'
}

function isEntry(value: unknown): value is Entry {
  if (!value || typeof value !== 'object') return false
  const e = value as Record<string, unknown>
  return typeof e.id === 'number'
    && typeof e.sessionId === 'string'
    && typeof e.time === 'number'
    && typeof e.text === 'string'
    && typeof e.type === 'string'
    && entryTypes.includes(e.type as Entry['type'])
}

function parseSignal(raw: string): {type: 'update'} | {type: 'event'; entry: Entry} | {type: 'stream'; sessionId: string; text: string} | null {
  try {
    const data: unknown = JSON.parse(raw)
    if (!data || typeof data !== 'object') return null
    const rec = data as Record<string, unknown>
    if (rec.type === 'update') return {type: 'update'}
    if (rec.type === 'stream' && typeof rec.sessionId === 'string' && typeof rec.text === 'string') {
      return {type: 'stream', sessionId: rec.sessionId, text: rec.text}
    }
    if (rec.type === 'event' && isEntry(rec.entry)) return {type: 'event', entry: rec.entry}
    return null
  } catch {
    return null
  }
}

function memoryPath(body: string) {
  const line = body.trim().split('\n')[0]?.replace(/^#+\s*/, '').slice(0, 42) || 'Memory'
  const slug = line.replace(/[^\w\- ]+/g, '').trim() || 'Memory'
  return `Memory/${slug} ${Date.now()}.md`
}

function defaultProvider(installed: Record<Provider, boolean>, remote: boolean): Provider {
  return providers.find(p => installed[p] && !(remote && p !== 'opencode')) ?? 'codex'
}

function Modal({open, title, onOpenChange, children, wide}: {
  open: boolean
  title: string
  onOpenChange: (open: boolean) => void
  children: ReactNode
  wide?: boolean
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className={wide ? 'dialog wide' : 'dialog'} aria-describedby={undefined}>
          <div className="dialog-head row">
            <Dialog.Title>{title}</Dialog.Title>
            <span className="spacer" />
            <Dialog.Close className="icon" aria-label="Close"><X size={16} /></Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export default function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [projectId, setProjectId] = useState(() => store.get('synapse.project'))
  const [view, setView] = useState<View>(() => {
    const saved = store.get('synapse.view')
    return isView(saved) ? saved : 'universe'
  })
  const [openId, setOpenId] = useState(() => store.get('synapse.open'))
  const [selected, setSelected] = useState('')
  const [sidebar, setSidebar] = useState(true)
  const [inspector, setInspector] = useState(true)
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 900)
  const [live, setLive] = useState(false)
  const [events, setEvents] = useState<Entry[]>([])
  const [, updateGrid] = useState(0)
  const streams = useRef(new Map<string,string>())
  const [stream,setStream]=useState({sessionId:'',text:''})
  const pendingLayout=useRef(0)
  const layoutQueue=useRef(Promise.resolve())
  const [focusPath,setFocusPath]=useState<string>()
  const [inbox,setInbox]=useState(false)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [palette, setPalette] = useState(false)
  const [query, setQuery] = useState('')
  const [hit, setHit] = useState(0)
  const [noteOpen, setNoteOpen] = useState(false)
  const [notePath, setNotePath] = useState('Untitled.md')
  const [noteKind, setNoteKind] = useState<Kind>('note')
  const [noteBody, setNoteBody] = useState('')
  const [linkOpen, setLinkOpen] = useState(false)
  const [runOpen, setRunOpen] = useState(false)
  const [runProvider, setRunProvider] = useState<Provider>('codex')
  const [runContext, setRunContext] = useState<string[]>([])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [projectOpen, setProjectOpen] = useState(false)
  const [editing, setEditing] = useState<Project | undefined>(undefined)
  const [reduceMotion, setReduceMotion] = useState(() => store.get('synapse.motion') === '1')
  const [noGlow, setNoGlow] = useState(() => store.get('synapse.glow') === '1')
  const [busyNote, setBusyNote] = useState(false)

  const initialized = useRef(false)
  const [backup,setBackup] = useState('')
  const [backingUp,setBackingUp] = useState(false)
  const refreshSeq = useRef(0)
  const eventSeq = useRef(0)
  const toastSeq = useRef(0)
  const openRef = useRef(openId)
  const viewRef = useRef(view)
  const statusRef = useRef<Record<string, string>>({})
  const streamClock = useRef(0)
  const streamGen = useRef(new Map<string, number>())
  const fetchStreamClock = useRef(0)
  const searchRef = useRef<HTMLInputElement>(null)

  openRef.current = openId
  viewRef.current = view

  const onError = useCallback((message: string) => {
    const id = ++toastSeq.current
    setToasts(list => [...list, {id, message}])
    window.setTimeout(() => setToasts(list => list.filter(t => t.id !== id)), 4200)
  }, [])

  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current
    const started = streamClock.current
    try {
      const next = await api<Snapshot>('workspace')
      if (seq !== refreshSeq.current) return
      fetchStreamClock.current = started
      if (!initialized.current) {
        initialized.current=true
        const saved=next.preferences
        if (saved && next.projects.some(p=>p.id===saved.projectId)) {
          setProjectId(saved.projectId)
          setView(saved.view)
          setOpenId(saved.openId)
          setSelected(saved.selected)
          setReduceMotion(saved.reduceMotion)
          setNoGlow(saved.noGlow)
          setInspector(saved.inspector)
        }
      }
      const keepPositions = pendingLayout.current > 0
      setSnapshot(cur => keepPositions && cur ? {...next, positions: cur.positions} : next)
    } catch (err) {
      if (seq !== refreshSeq.current) return
      onError(failMessage(err))
    }
  }, [onError])

  const project = snapshot?.projects.find(p => p.id === projectId) ?? snapshot?.projects[0]
  const unavailable = Boolean(project && snapshot?.unavailable?.includes(project.id))
  const projectNotes = useMemo(
    () => snapshot && project ? snapshot.notes.filter(n => n.projectId === project.id) : [],
    [snapshot, project],
  )
  const projectSessions = useMemo(
    () => snapshot && project ? snapshot.sessions.filter(s => s.projectId === project.id) : [],
    [snapshot, project],
  )
  const graph = useMemo(() => {
    if (!snapshot || !project) return {nodes: [] as Vertex[], edges: []}
    return network(project, snapshot.notes, snapshot.sessions, snapshot.positions)
  }, [snapshot, project])
  const activeIds = useMemo(() => projectSessions.filter(active).map(s => s.id), [projectSessions])
  const approvals = snapshot?.sessions.filter(s=>s.status==='waiting')??[]
  const selectedNode = graph.nodes.find(n => n.id === selected) ?? graph.nodes.find(n => n.id === project?.id)
  const openNote = projectNotes.find(n => n.id === openId)
  const openSession = projectSessions.find(s => s.id === openId)

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const onResize = () => {
      const next = window.innerWidth <= 900
      setNarrow(next)
      if (next) { setSidebar(false); setInspector(false) }
    }
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    let closed = false
    let socket: WebSocket | null = null
    let timer = 0
    let delay = 800
    let syncTimer = 0
    let gridFrame = 0

    const connect = () => {
      if (closed) return
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const url = `${proto}//${location.host}/api/live`
      socket = token ? new WebSocket(url, token) : new WebSocket(url)
      const bumpGrid = () => {
        if (viewRef.current==='sessions' && !openRef.current && !gridFrame) {
          gridFrame = window.requestAnimationFrame(() => {
            gridFrame = 0
            updateGrid(n => n + 1)
          })
        }
      }
      socket.onopen = () => {
        delay = 800
        setLive(true)
        // The socket replays every live turn (empty for one with no output).
        // Keep the last frame until that replay or the refreshed snapshot arrives.
      }
      socket.onclose = () => {
        setLive(false)
        if (closed) return
        timer = window.setTimeout(connect, delay)
        delay = Math.min(delay * 2, 12000)
      }
      socket.onerror = () => socket?.close()
      socket.onmessage = event => {
        const signal = parseSignal(String(event.data))
        if (!signal) return
        if (signal.type === 'update') {
          // A single provider response can generate several metadata updates.
          // Keep the text stream immediate and coalesce full workspace reads.
          if (!syncTimer) syncTimer = window.setTimeout(() => {
            syncTimer = 0
            if (closed) return
            void refresh()
            const id = openRef.current
            if (viewRef.current === 'sessions' && id) void loadEvents(id)
          }, 100)
          return
        }
        if (signal.type === 'stream') {
          // Keep streams that arrive before the workspace snapshot shows the session.
          streamClock.current += 1
          streamGen.current.set(signal.sessionId, streamClock.current)
          if (signal.text) streams.current.set(signal.sessionId,signal.text)
          else streams.current.delete(signal.sessionId)
          bumpGrid()
          if (openRef.current===signal.sessionId && viewRef.current==='sessions')setStream({sessionId:signal.sessionId,text:signal.text})
          return
        }
        if (signal.entry.sessionId === openRef.current) {
          setEvents(cur => cur.some(e => e.id === signal.entry.id) ? cur : [...cur, signal.entry])
        }
      }
    }

    connect()
    return () => {
      closed = true
      window.clearTimeout(timer)
      window.clearTimeout(syncTimer)
      window.cancelAnimationFrame(gridFrame)
      socket?.close()
    }
  }, [refresh])

  useEffect(() => {
    if (!snapshot) return
    for (const session of snapshot.sessions) {
      const prev = statusRef.current[session.id]
      const gen = streamGen.current.get(session.id) ?? 0
      // A stream that arrived after this workspace read started may belong to a newer turn.
      if (!active(session) && gen <= fetchStreamClock.current && (prev!==session.status || streams.current.has(session.id))) {
        streams.current.delete(session.id)
        streamGen.current.delete(session.id)
        if (openRef.current===session.id)setStream({sessionId:'',text:''})
      }
      statusRef.current[session.id] = session.status
    }
    if (project && project.id !== projectId) setProjectId(project.id)
    if (openId) {
      const note = snapshot.notes.find(n => n.id === openId)
      const session = snapshot.sessions.find(s => s.id === openId)
      if (!note && !session) setOpenId('')
    }
    if (selected && !graph.nodes.some(n => n.id === selected) && project) setSelected(project.id)
    if (!selected && project) setSelected(project.id)
  }, [snapshot, project, projectId, openId, selected, graph.nodes])

  const prefQueue = useRef(Promise.resolve())
  useEffect(() => {
    if (!initialized.current || !projectId || project?.id !== projectId) return
    const prefs={projectId,view,openId,selected,reduceMotion,noGlow,inspector}
    prefQueue.current=prefQueue.current.then(()=>api('preferences',prefs)).catch(()=>{})
  },[projectId,view,openId,selected,reduceMotion,noGlow,inspector])

  useEffect(() => {
    if (project) store.set('synapse.project', project.id)
    store.set('synapse.view', view)
    store.set('synapse.open', openId)
  }, [project, view, openId])

  useEffect(() => {
    store.set('synapse.motion', reduceMotion ? '1' : '0')
    store.set('synapse.glow', noGlow ? '1' : '0')
  }, [reduceMotion, noGlow])

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette(v => !v)
        setQuery('')
        setHit(0)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (palette) window.setTimeout(() => searchRef.current?.focus(), 20)
  }, [palette])

  async function loadEvents(sessionId: string) {
    const seq = ++eventSeq.current
    try {
      const list = await api<Entry[]>('events/' + sessionId)
      if (seq !== eventSeq.current || openRef.current !== sessionId) return
      // HTTP history may predate a newer websocket entry for this session.
      const last = list.at(-1)?.id ?? 0
      setEvents(cur => [...list, ...cur.filter(entry => entry.sessionId === sessionId && entry.id > last)])
    } catch (err) {
      if (seq !== eventSeq.current) return
      onError(failMessage(err))
    }
  }

  useEffect(() => {
    if (view !== 'sessions' || !openSession) {
      setEvents([])
      return
    }
    setEvents([])
    setStream({sessionId:openSession.id,text:active(openSession)?(streams.current.get(openSession.id)??''):''})
    void loadEvents(openSession.id)
  }, [view, openSession?.id])

  const hits = useMemo(() => {
    if (!palette || !snapshot || !project) return [] as Hit[]
    const q = query.trim().toLowerCase()
    const out: Hit[] = []
    for (const node of graph.nodes) {
      if (out.length >= 40) break
      if (!q || node.title.toLowerCase().includes(q) || labels[node.kind].toLowerCase().includes(q)) {
        out.push({id: node.id, title: node.title, kind: labels[node.kind], hint: node.filePath ?? node.kind})
      }
    }
    for (const note of projectNotes) {
      if (out.length >= 40) break
      if (q && note.body.toLowerCase().includes(q) && !out.some(h => h.id === note.id)) {
        out.push({id: note.id, title: note.title, kind: labels[note.kind], hint: note.path})
      }
    }
    return out.slice(0, 40)
  }, [palette, snapshot, project, graph.nodes, projectNotes, query])

  useEffect(()=>{
    if (palette) document.getElementById('quick-'+hit)?.scrollIntoView({block:'nearest'})
  },[palette,hit])
  function go(next: View, id = '') {
    if(id) setSelected(id)
    setFocusPath(undefined)
    setView(next)
    setOpenId(id)
    if (narrow) setSidebar(false)
  }

  function openFile(path:string) {
    go('changes')
    setFocusPath(path)
  }

  function openNode(id: string) {
    if (!snapshot || !project) return
    const file=graph.nodes.find(n=>n.id===id)?.filePath
    if(file){openFile(file);return}
    const note = snapshot.notes.find(n => n.id === id)
    if (note) {
      go(kindView(note.kind), note.id)
      return
    }
    const session = snapshot.sessions.find(s => s.id === id)
    if (session) {
      go('sessions', session.id)
      return
    }
    if (id === project.id) {
      setSelected(id)
      setInspector(true)
      go('universe')
      return
    }
    const agent = providers.find(p => id === `${project.id}:${p}`)
    if (agent) launch(agent)
  }

  function selectNode(id: string) {
    setSelected(id)
    setInspector(true)
  }

  function launch(provider?: Provider, context: string[] = []) {
    if (!project || !snapshot) return
    if(unavailable){ onError("Reconnect this project before running an agent."); return }
    setRunProvider(provider ?? defaultProvider(snapshot.providers, Boolean(project.remote)))
    setRunContext(context)
    setRunOpen(true)
  }

  function startNote(kind: Kind = view === 'tasks' ? 'task' : view === 'memory' ? 'memory' : 'note') {
    setNoteKind(kind)
    setNotePath(kind === 'task' ? 'Tasks/Untitled.md' : kind === 'memory' ? 'Memory/Untitled.md' : 'Untitled.md')
    setNoteBody('')
    setNoteOpen(true)
  }

  async function createNote(e: FormEvent) {
    e.preventDefault()
    if (!project || busyNote) return
    const path = withMd(notePath)
    if (!path || path === '.md') return
    setBusyNote(true)
    try {
      const note = await api<Note>('notes', {projectId: project.id, path, body: noteBody, kind: noteKind})
      refreshSeq.current++
      setSnapshot(cur => cur ? {...cur, notes: [...cur.notes.filter(n => n.id !== note.id), note]} : cur)
      setNoteOpen(false)
      go(kindView(note.kind), note.id)
    } catch (err) {
      onError(failMessage(err))
    } finally {
      setBusyNote(false)
    }
  }

  async function saveMemory(body: string) {
    if (!project || !openSession) return
    try {
      const note = await api<Note>('notes', {
        projectId: project.id,
        path: memoryPath(body),
        body,
        kind: 'memory',
        source: openSession.id,
      })
      refreshSeq.current++
      setSnapshot(cur => cur ? {...cur, notes: [...cur.notes.filter(n => n.id !== note.id), note]} : cur)
      go('memory', note.id)
    } catch (err) {
      onError(failMessage(err))
    }
  }

  // Serialize pointer releases and resets. A late workspace response must not
  // move a node back to its old position while a save is still in flight.
  function saveLayout(path: string, value: Point | Record<string, never>) {
    refreshSeq.current++
    pendingLayout.current++
    layoutQueue.current = layoutQueue.current.then(async () => {
      try {
        await api(path, value)
      } catch (err) {
        onError(failMessage(err))
      } finally {
        if (--pendingLayout.current === 0) void refresh()
      }
    })
  }

  function moveNode(id: string, point: Point) {
    setSnapshot(cur => cur ? {...cur, positions: {...cur.positions, [id]: point}} : cur)
    saveLayout('position/' + id, point)
  }

  function resetGraph() {
    if (!project) return
    setSnapshot(cur => {
      if (!cur) return cur
      const positions = {...cur.positions}
      for (const node of graph.nodes) delete positions[node.id]
      return {...cur, positions}
    })
    saveLayout('reset/' + project.id, {})
  }

  function showSession(session: Session) {
    refreshSeq.current++
    setSnapshot(cur => cur && !cur.sessions.some(s => s.id === session.id)
      ? {...cur, sessions: [...cur.sessions, session]} : cur)
    void refresh()
    setLinkOpen(false)
    setRunOpen(false)
    setProjectId(session.projectId)
    go('sessions', session.id)
  }

  function switchProject(id: string) {
    setProjectId(id)
    setSelected(id)
    setOpenId('')
    setInspector(true)
    go('universe')
  }

  function onPaletteKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHit(i => Math.min(i + 1, Math.max(hits.length - 1, 0)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHit(i => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = hits[hit]
      if (item) {
        setPalette(false)
        openNode(item.id)
      }
    }
  }

  const crumb = openNote?.title || openSession?.title || viewLabel(view)
  const appClass = ['app', sidebar ? '' : 'sidebar-collapsed', narrow ? 'narrow' : '', reduceMotion ? 'reduce-motion' : '', noGlow ? 'no-glow' : ''].filter(Boolean).join(' ')

  return (
    <div className={appClass}>
      <aside className={sidebar ? 'sidebar' : 'sidebar collapsed'}>
        <div className="sidebar-head row">
          <img className="brand-mark" src="/mark.svg" alt="" width={22} height={22} />
          {sidebar && <strong className="brand-name">Synapse</strong>}
          <span className="spacer" />
          <button className="icon" aria-label={sidebar ? 'Collapse sidebar' : 'Expand sidebar'} title={sidebar ? 'Collapse sidebar' : 'Expand sidebar'} onClick={() => setSidebar(v => !v)}>
            <PanelLeft size={16} />
          </button>
        </div>

        {sidebar && (
          <>
            <div className="project-switch">
              <select aria-label="Project" value={project?.id ?? ''} onChange={e => switchProject(e.target.value)} disabled={!snapshot?.projects.length}>
                {!snapshot?.projects.length && <option value="">No projects</option>}
                {snapshot?.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <button className="icon" title="Add project" aria-label="Add project" onClick={() => { setEditing(undefined); setProjectOpen(true) }}><Plus size={16} /></button>
            </div>

            <button className="quick-find" onClick={() => { setPalette(true); setQuery(''); setHit(0) }}>
              <Search size={14} />
              <span>Quick find</span>
              <span className="spacer" />
              <kbd>Ctrl K</kbd>
            </button>

            <nav className="nav">
              {views.map(item => {
                const Icon = item.icon
                return (
                  <button key={item.id} aria-current={view === item.id ? 'page' : undefined} className={view === item.id ? 'nav-item active' : 'nav-item'} onClick={() => go(item.id)}>
                    <Icon size={16} />
                    <span>{item.label}</span>
                  </button>
                )
              })}
            </nav>

            <div className="agents-label eyebrow">Agents</div>
            <div className="agents">
              {providers.map(p => (
                <button key={p} className="agent-row" onClick={() => launch(p)} disabled={!project}>
                  <ProviderIcon provider={p} size={16} />
                  <span>{names[p]}</span>
                  <span className="spacer" />
                  <span className={snapshot?.providers[p] ? 'agent-installed' : 'agent-missing'} title={snapshot?.providers[p] ? 'CLI installed · sign-in checked when you run' : 'CLI not installed'} aria-label={snapshot?.providers[p] ? 'Installed' : 'Missing'} />
                </button>
              ))}
            </div>
          </>
        )}

        {!sidebar && !narrow && <nav className="nav compact-nav">
          <button title="Quick find" aria-label="Quick find" className="nav-item" onClick={()=>{setHit(0);setQuery('');setPalette(true)}}><Search size={16}/></button>
          {views.map(item=>{
            const Icon=item.icon
            return <button key={item.id} title={item.label} aria-label={item.label} aria-current={view===item.id?'page':undefined} className={view===item.id?'nav-item active':'nav-item'} onClick={()=>go(item.id)}><Icon size={16}/></button>
          })}
        </nav>}
        <div className="sidebar-foot">
          <button aria-label="Settings" className="nav-item" onClick={() => setSettingsOpen(true)}>
            <Settings size={16} />
            {sidebar && <span>Settings</span>}
          </button>
          <div className={live ? 'conn live' : 'conn'}>
            <span className="conn-dot" />
            {sidebar && <span>{live ? 'Connected' : 'Reconnecting'}</span>}
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          {narrow && !sidebar && (
            <button className="icon" title="Open sidebar" aria-label="Open sidebar" onClick={() => setSidebar(true)}><PanelLeft size={16} /></button>
          )}
          <div className="topbar-crumb">
            <span>{project?.name ?? 'Synapse'}</span>
            <span className="crumb-sep">/</span>
            <span>{crumb}</span>
          </div>
          <span className="spacer" />
          {approvals.length>0 && <button className="btn sm waiting-inbox" onClick={()=>setInbox(true)}>{approvals.length} awaiting approval</button>}
          {view === 'universe' && !inspector && (
            <button className="btn ghost sm" onClick={() => setInspector(true)}>Inspector</button>
          )}
          <button className="btn sm" disabled={!project || unavailable} onClick={() => startNote()}><Plus size={14} />New note</button>
          <button className="btn primary" disabled={!project || unavailable} onClick={() => launch()}><Play size={14} />Run agent</button>
        </header>

        {unavailable && project && <div className="storage-warning" role="alert">
          <span>The notes folder is unavailable. Reconnect it to edit or send notes.</span>
          <button className="btn sm" onClick={()=>void api('projects/'+project.id+'/refresh',{}).then(refresh).catch(e=>onError(failMessage(e)))}>Refresh</button>
        </div>}
        <div className={view === 'universe' ? 'content universe' : 'content'}>
          {!snapshot && <div className="empty">Loading workspace…</div>}
          {snapshot && !project && (
            <div className="empty">
              Add a project to begin.
              <div className="row" style={{justifyContent: 'center', marginTop: 12}}>
                <button className="btn primary" onClick={() => { setEditing(undefined); setProjectOpen(true) }}>Add project</button>
              </div>
            </div>
          )}

          {snapshot && project && view === 'universe' && (
            <div className="universe-body">
              <div className="canvas">
                    <Graph
                      key={project.id}
                      nodes={graph.nodes}
                      edges={graph.edges}
                      selected={selectedNode?.id ?? project.id}
                      onSelect={selectNode}
                      onOpen={openNode}
                      onMove={(id, point) => void moveNode(id, point)}
                      onReset={() => void resetGraph()}
                      activeIds={activeIds}
                      noGlow={noGlow}
                      reduceMotion={reduceMotion}
                    />
              </div>

              {inspector && selectedNode && (
                <aside className="inspector-dock">
                  <Inspector
                    node={selectedNode}
                    nodes={graph.nodes}
                    edges={graph.edges}
                    project={project}
                    notes={projectNotes}
                    sessions={projectSessions}
                    onSelect={selectNode}
                    onOpen={openNode}
                    onClose={() => setInspector(false)}
                    onEdit={() => {
                      if (selectedNode.kind === 'project') {
                        setEditing(project)
                        setProjectOpen(true)
                      } else openNode(selectedNode.id)
                    }}
                    onRun={(provider, context) => launch(provider, context ?? (selectedNode.kind === 'note' || selectedNode.kind === 'task' || selectedNode.kind === 'memory' ? [selectedNode.id] : []))}
                  />
                </aside>
              )}
            </div>
          )}

          {snapshot && project && (view === 'notes' || view === 'tasks' || view === 'memory') && (
            openNote && kindView(openNote.kind) === view ? (
              <NotePane key={openNote.id}
                note={openNote}
                notes={projectNotes}
                onOpen={openNode}
                onSaved={(next, copy) => {
                  refreshSeq.current++
                  setSnapshot(cur => cur ? {...cur, notes: [...cur.notes.filter(n => n.id !== next.id), next]} : cur)
                  if (openRef.current === openNote.id && (copy || next.kind !== openNote.kind)) go(kindView(next.kind), next.id)
                }}
                onGone={() => go(view)}
                onError={onError}
                onRun={ids => launch(undefined, ids)}
              />
            ) : (
              <div className="list-pane scroll">
                <div className="list-head row">
                  <div>
                    <div className="eyebrow">{viewLabel(view)}</div>
                    <h2>{viewLabel(view)}</h2>
                  </div>
                  <span className="spacer" />
                  <button className="btn sm" onClick={() => startNote(view === 'tasks' ? 'task' : view === 'memory' ? 'memory' : 'note')}>
                    <Plus size={14} />New {view === 'tasks' ? 'task' : view === 'memory' ? 'memory' : 'note'}
                  </button>
                </div>
                {projectNotes.filter(n => n.kind === (view === 'tasks' ? 'task' : view === 'memory' ? 'memory' : 'note')).length === 0 && (
                  <div className="empty">No {view} yet</div>
                )}
                {projectNotes
                  .filter(n => n.kind === (view === 'tasks' ? 'task' : view === 'memory' ? 'memory' : 'note'))
                  .slice()
                  .sort((a, b) => b.updated - a.updated)
                  .map(note => (
                    <button key={note.id} className={note.done ? 'list-row done' : 'list-row'} onClick={() => go(view, note.id)}>
                      <NodeIcon node={{id: note.id, kind: note.kind, title: note.title, point: {x: 0, y: 0}, projectId: note.projectId}} size={16} />
                      <span>{note.title}</span>
                      <span className="muted">{note.path}</span>
                      <span className="spacer" />
                      {note.kind === 'task' && <span className="muted">{note.done ? 'Done' : 'Open'}</span>}
                    </button>
                  ))}
              </div>
            )
          )}

          {snapshot && project && view === 'sessions' && (
            openSession ? (
              <SessionPane key={openSession.id}
                session={openSession}
                events={events.filter(entry => entry.sessionId === openSession.id)}
                stream={active(openSession) && stream.sessionId === openSession.id ? stream.text : ''}
                onFile={openFile}
                notes={projectNotes}
                onError={onError}
                onMemory={body => void saveMemory(body)}
                onOpen={openNode}
              />
            ) : (
              <div className="list-pane scroll">
                <div className="list-head row">
                  <div>
                    <div className="eyebrow">Sessions</div>
                    <h2>Sessions</h2>
                  </div>
                  <span className="spacer" />
                  <button className="btn sm" onClick={() => setLinkOpen(true)}><Link2 size={14} />Link session</button>
                  <button className="btn primary sm" onClick={() => launch()}><Play size={14} />Run agent</button>
                </div>
                <SessionsLive sessions={projectSessions} streams={Object.fromEntries(streams.current)}
                  onOpen={id => go('sessions', id)} />
                {projectSessions.length === 0 && <div className="empty">No sessions yet</div>}
                {projectSessions.filter(session => !active(session)).sort((a, b) => b.updated - a.updated).map(session => (
                  <button key={session.id} className="list-row" onClick={() => go('sessions', session.id)}>
                    <ProviderIcon provider={session.provider} size={16} />
                    <span>{session.title}</span>
                    <span className="muted">{names[session.provider]}</span>
                    <span className="spacer" />
                    <span className={'session-state ' + session.status}>{session.status}</span>
                  </button>
                ))}
              </div>
            )
          )}

          {snapshot && project && view === 'changes' && <Changes key={project.id} project={project} sessions={projectSessions} focusPath={focusPath} onError={onError} />}
        </div>
      </div>

      <div className="toast-stack">
        {toasts.map(toast => (
          <div key={toast.id} className="toast error" role="status">
            <span>{toast.message}</span>
            <button className="icon" aria-label="Dismiss" onClick={() => setToasts(list => list.filter(t => t.id !== toast.id))}><X size={14} /></button>
          </div>
        ))}
      </div>

      <Modal open={inbox} title="Pending approvals" onOpenChange={setInbox}>
        {approvals.length===0 && <div className="empty">No requests waiting</div>}
        {approvals.map(s=><button key={s.id} className="list-row" onClick={()=>{
          setInbox(false)
          setProjectId(s.projectId)
          go('sessions',s.id)
        }}>
          <ProviderIcon provider={s.provider}/><span>{s.title}</span><span className="spacer"/>
          <span className="muted">{snapshot?.projects.find(p=>p.id===s.projectId)?.name}</span>
        </button>)}
      </Modal>
      <Modal open={palette} title="Quick find" onOpenChange={setPalette} wide>
        <input
          ref={searchRef}
          className="palette-input"
          aria-label="Quick find"
          role="combobox"
          aria-expanded={palette}
          aria-controls="quick-results"
          aria-activedescendant={hits.length?'quick-'+hit:undefined}
          value={query}
          placeholder="Search notes, tasks, memory, sessions…"
          onChange={e => { setQuery(e.target.value); setHit(0) }}
          onKeyDown={onPaletteKey}
        />
        <div className="palette-list scroll" role="listbox" id="quick-results">
          {hits.length === 0 && <div className="empty">No matches</div>}
          {hits.map((item, i) => (
            <button
              key={item.id}
              role="option" aria-selected={i===hit} id={'quick-'+i}
              className={i === hit ? 'palette-item active' : 'palette-item'}
              onMouseEnter={() => setHit(i)}
              onClick={() => { setPalette(false); openNode(item.id) }}
            >
              <span>{item.title}</span>
              <span className="spacer" />
              <span className="muted">{item.hint}</span>
            </button>
          ))}
        </div>
      </Modal>

      <Modal open={noteOpen} title="New note" onOpenChange={setNoteOpen}>
        <form className="form" onSubmit={e => void createNote(e)}>
          <label className="field">
            Path
            <input value={notePath} onChange={e => setNotePath(e.target.value)} autoComplete="off" />
          </label>
          <label className="field">
            Kind
            <select value={noteKind} onChange={e => setNoteKind(e.target.value as Kind)}>
              <option value="note">note</option>
              <option value="task">task</option>
              <option value="memory">memory</option>
            </select>
          </label>
          <label className="field">
            Body
            <textarea value={noteBody} onChange={e => setNoteBody(e.target.value)} rows={6} />
          </label>
          <div className="row">
            <span className="spacer" />
            <button className="btn primary" type="submit" disabled={busyNote || !notePath.trim()}>Create</button>
          </div>
        </form>
      </Modal>

      <Modal open={linkOpen} title="Link session" onOpenChange={setLinkOpen}>
        {linkOpen && project && snapshot && (
          <LinkSession key={project.id} project={project} installed={snapshot.providers}
            onLinked={showSession} onError={onError} />
        )}
      </Modal>

      <Modal open={runOpen} title="Run agent" onOpenChange={setRunOpen} wide>
        {project && snapshot && (
          <RunForm
            project={project}
            notes={projectNotes}
            installed={snapshot.providers}
            initialProvider={runProvider}
            initialContext={runContext}
            onStart={showSession}
            onError={onError}
          />
        )}
      </Modal>

      <Modal open={settingsOpen} title="Settings" onOpenChange={setSettingsOpen}>
        <div className="form">
          <label className="row">
            <input type="checkbox" checked={reduceMotion} onChange={e => setReduceMotion(e.target.checked)} />
            Reduced motion
          </label>
          <label className="row">
            <input type="checkbox" checked={noGlow} onChange={e => setNoGlow(e.target.checked)} />
            Disable glows
          </label>
          {project && (
            <div className="settings-paths">
              <div className="eyebrow">Data paths</div>
              <div className="path-row"><span className="muted">Root</span><span>{project.root}</span></div>
              <div className="path-row"><span className="muted">Vault</span><span>{project.vault}</span></div>
              {project.remote && <div className="path-row"><span className="muted">Remote</span><span>{project.remote}</span></div>}
              {project.remotePath && <div className="path-row"><span className="muted">Remote path</span><span>{project.remotePath}</span></div>}
              <button className="btn sm" onClick={() => { setSettingsOpen(false); setEditing(project); setProjectOpen(true) }}>Edit project</button>
            </div>
          )}
          <div className="settings-backup">
            <div className="eyebrow">Profile backup</div>
            <p className="muted">Copies Markdown, saved drafts, graph positions, and session history to a private local folder. Code repositories and provider credentials are excluded.</p>
            <button type="button" className="btn sm" disabled={backingUp} onClick={async()=>{
              setBackingUp(true)
              setBackup('')
              try { setBackup((await api<{path:string}>('backup',{})).path) }
              catch(e){ onError(failMessage(e)) }
              finally{ setBackingUp(false) }
            }}>{backingUp ? 'Saving…' : 'Create backup'}</button>
            {backup && <p className="backup-path" role="status">Saved to {backup}</p>}
          </div>
          {snapshot?.warnings.length ? (
            <div>
              <div className="eyebrow">Warnings</div>
              {snapshot.warnings.slice(0,20).map((w,i) => <div key={i} className="muted">{w}</div>)}
            </div>
          ) : null}
        </div>
      </Modal>

      <Modal open={projectOpen} title={editing?.id ? 'Edit project' : 'Add project'} onOpenChange={setProjectOpen}>
        <ProjectForm
          project={editing ?? blankProject}
          onSave={saved => {
            setProjectOpen(false)
            setEditing(undefined)
            if (saved.id) switchProject(saved.id)
            void refresh()
          }}
          onError={onError}
        />
      </Modal>
    </div>
  )
}
