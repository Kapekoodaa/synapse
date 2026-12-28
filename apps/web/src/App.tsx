import {BudgetReview, budgetChoice} from './BudgetReview'
import {teamTokens} from '../../../packages/shared/src/runAllowance'
import {flushComposers} from './composerDrafts'
import type {WallListener} from './TeamView'
import {phaseLabel} from '../../../packages/shared/src/team'
import {lazy, Suspense, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode} from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  ArrowLeft,
  ArrowRight,
  Brain,
  Cable,
  Check,
  CircleAlert,
  Unplug,
  ChevronRight,
  CodeXml,
  FolderGit2,
  ChevronsUpDown,
  SquarePen,
  Keyboard,
  PanelsTopLeft,
  ListTree,
  PanelRight,
  NotebookPen,
  Repeat2,
  Waypoints,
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
  type WorkerDraft,
  type Snapshot,
  type WorkspaceResponse,
} from '../../../packages/shared/src/model'
import {canonicalNotePath} from '../../../packages/shared/src/paths'
import {api, ApiError, token} from './api'
import {Graph} from './Graph'
import {Inspector} from './Inspector'
import {NodeIcon, ProviderIcon} from './icons'
import {quickFind, type Hit} from './quickFind'
import {network, type Vertex} from './network'
import {flushPendingDrafts} from './drafts'
import {AgentSetup} from './AgentSetup'
import {ProjectForm} from './ProjectForm'
import {RunForm, type RunFormControl} from './RunForm'
import {SessionProject} from './SessionProject'
import {LinkSession} from './LinkSession'
import {Library} from './Library'
import {newLabel} from './libraryIndex'
import {RecentSessions,SessionIndex,SessionWorkspace,ManageSession} from './Workspace'
import {handoffBrief} from './sessionWorkspace'

const NotePane = lazy(() => import('./NotePane').then(module => ({default: module.NotePane})))
const Usage = lazy(()=>import('./Usage'))
const SessionPane = lazy(() => import('./SessionPane').then(module => ({default: module.SessionPane})))
const MissionControl = lazy(()=>import('./MissionControl'))
const TeamView = lazy(() => import('./TeamView').then(module => ({default: module.TeamView})))
const SourcePicker = lazy(() => import('./SourcePicker').then(module => ({default: module.SourcePicker})))
const ChangeReview = lazy(() => import('./Changes').then(module => ({default: module.Changes})))

function Changes(props: React.ComponentProps<typeof ChangeReview>) {
  return <Suspense fallback={<div className="empty" role="status">Loading changes…</div>}>
    <ChangeReview {...props}/>
  </Suspense>
}
type SourceRequest = { projectId: string; initialPath?: string; insert?: (snippet: string) => void }

type View = 'universe' | 'notes' | 'tasks' | 'memory' | 'sessions' | 'changes'
type Toast = {id: number; message: string}

const views: {id: View; label: string; icon: typeof Orbit}[] = [
  {id: 'sessions', label: 'Sessions', icon: MessagesSquare},
  {id: 'changes', label: 'Changes', icon: FileDiff},
  {id: 'universe', label: 'Project map', icon: Waypoints},
  {id: 'notes', label: 'Notes', icon: FileText},
  {id: 'tasks', label: 'Tasks', icon: CheckSquare},
  {id: 'memory', label: 'Memory', icon: Brain},
]
const entryTypes: Entry['type'][] = ['user', 'agent', 'tool', 'info', 'approval', 'error', 'diff']

const store = {
  get(key: string) {
    try { return localStorage.getItem(key) ?? '' } catch { return '' }
  },
  set(key: string, value: string) {
    try { localStorage.setItem(key, value) } catch { /* ignore quota */ }
  },
}

function ProjectPath({path}: {path: string}) {
  return <span title={path}>{path.split(/(?<=[\\/])/).map((part,i) =>
    <bdi key={i}>{i > 0 && <wbr/>}{part}</bdi>
  )}</span>
}

function starterProject(projects: Project[]) {
  const first = projects[0]
  return projects.length === 1 && first?.id === 'welcome' && first.name === 'Atlas' ? first : undefined
}

function isView(value: string): value is View {
  return views.some(v => v.id === value)
}

function kindView(kind: Kind): View {
  return kind === 'task' ? 'tasks' : kind === 'memory' ? 'memory' : 'notes'
}

function viewLabel(view: View) {
  return views.find(v => v.id === view)?.label ?? 'Project map'
}

function withMd(path: string) {
  return canonicalNotePath(path)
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

function Modal({open, title, onOpenChange, children, wide, large, onClosed}: {
  open: boolean
  title: string
  onOpenChange: (open: boolean) => void
  children: ReactNode
  wide?: boolean
  large?: boolean
  onClosed?: () => void
}) {
  const opener = useRef<HTMLElement | null>(null)
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className={large ? 'dialog large' : wide ? 'dialog wide' : 'dialog'} aria-describedby={undefined}
          onOpenAutoFocus={event => {
            opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
            if (!(event.currentTarget instanceof HTMLElement)) return
            const target = event.currentTarget.querySelector<HTMLElement>('.run-form-prompt') ??
              event.currentTarget.querySelector<HTMLElement>('input:not([type="checkbox"]):not(:disabled), textarea:not(:disabled)')
            if (target) { event.preventDefault(); target.focus() }
          }}
          onCloseAutoFocus={event => {
            event.preventDefault()
            onClosed?.()
            // An action can open another dialog, the editor, or an active composer.
            if (document.activeElement && document.activeElement !== document.body) return
            const target = opener.current
            if (target?.isConnected && target !== document.body && !target.closest('[inert]') && target.getClientRects().length) {
              target.focus({preventScroll:true})
            } else {
              document.querySelector<HTMLElement>('.dialog input, .dialog textarea, .dialog .icon, #maincontent')?.focus({preventScroll:true})
            }
          }}>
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
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 900)
  const [sidebar, setSidebar] = useState(!narrow)
  const [inspector, setInspector] = useState(!narrow)
  const [live, setLive] = useState(false)
  const [events, setEvents] = useState<Entry[]>([])
  const [, updateGrid] = useState(0)
  const [wall, setWall] = useState<boolean>()
  const wallListener = useRef<WallListener | null>(null)
  const [mission,setMission]=useState(false)
  const [resumeTotal, setResumeTotal] = useState('')
  const [resumeId, setResumeId] = useState('')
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
  // The new composer and session list share one saved route. Like prompt drafts,
  // remember which one is open in this tab only, never another window.
  const [composingFor,setComposingFor]=useState(() => {
    try { return sessionStorage.getItem('synapse.composing') ?? '' } catch { return '' }
  })
  const [compact,setCompact]=useState(()=>window.innerWidth<1160)
  const [sessionPanel,setSessionPanel]=useState(()=>store.get('synapse.sessionPanel')!=='hidden')
  const [workerReview, setWorkerReview] = useState<{id:string; path?:string} | null>(null)
  const [review,setReview]=useState<{path?:string} | null>(null)
  const [manageId,setManageId]=useState('')
  const [keysOpen,setKeysOpen]=useState(false)
  const [runPrompt, setRunPrompt] = useState('')
  const [runTeam, setRunTeam] = useState<{workers:WorkerDraft[]; model:string}>()
  const [source, setSource] = useState<SourceRequest | null>(null)
  const lastSession=useRef(new Map<string,string>())
  type Location={view:View;id:string;file?:string;compose:boolean;selected:string}
  const [history,setHistory]=useState<{back:Location[];forward:Location[]}>({back:[],forward:[]})
  const [runProvider, setRunProvider] = useState<Provider>()
  const [handoffId, setHandoffId] = useState<string>()
  const [loadedEvents, setLoadedEvents] = useState('')
  const newForm = useRef<RunFormControl>(null)
  const createdProject = useRef(false)
  const [runContext, setRunContext] = useState<string[]>([])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [setupOpen, setSetupOpen] = useState(false)
  const [projectOpen, setProjectOpen] = useState(false)
  const [editing, setEditing] = useState<Project | undefined>(undefined)
  const [reduceMotion, setReduceMotion] = useState(() => store.get('synapse.motion') === '1')
  const [noGlow, setNoGlow] = useState(() => store.get('synapse.glow') === '1')
  const [busyNote, setBusyNote] = useState(false)

  const initialized = useRef(false)
  const [backup,setBackup] = useState('')
  const [backingUp,setBackingUp] = useState(false)
  const refreshSeq = useRef(0)
  const cachedNotes = useRef<{version:string; notes:Note[]} | null>(null)
  const eventSeq = useRef(0)
  const toastSeq = useRef(0)
  const openRef = useRef(openId)
  const viewRef = useRef(view)
  const statusRef = useRef<Record<string, string>>({})
  const streamClock = useRef(0)
  const streamMeta = useRef(new Map<string, {generation:number; time:number}>())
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
      const cached = cachedNotes.current
      const response = await api<WorkspaceResponse>('workspace', undefined,
        cached ? {headers: {'x-synapse-notes-version': cached.version}} : undefined)
      if (seq !== refreshSeq.current) return
      const notes = response.notes ?? (cached?.version === response.notesVersion ? cached?.notes : undefined)
      if (!notes) {
        cachedNotes.current = null
        throw new Error('Workspace notes are out of sync. Refresh the workspace.')
      }
      cachedNotes.current = {version: response.notesVersion, notes}
      const next: Snapshot = {...response, notes}
      fetchStreamClock.current = started
      if (!initialized.current) {
        initialized.current=true
        const saved=next.preferences
        const sample=starterProject(next.projects)
        if (saved && next.projects.some(p=>p.id===saved.projectId)) {
          setProjectId(saved.projectId)
          setView(saved.view)
          setOpenId(saved.openId)
          setSelected(saved.selected)
          setReduceMotion(saved.reduceMotion)
          setNoGlow(saved.noGlow)
          setInspector(window.innerWidth>900 && saved.inspector)
        } else if (!saved && sample && !next.sessions.length && !store.get('synapse.project') && !next.unavailable?.includes(sample.id)) {
          setProjectId(sample.id)
          setView('sessions')
          setOpenId('')
          setComposingFor(sample.id)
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
  const showSample = !!snapshot && !!starterProject(snapshot.projects) && !snapshot.unavailable?.includes('welcome')
  const showWelcome = showSample && !snapshot?.sessions.length
  const unavailable = Boolean(project && snapshot?.unavailable?.includes(project.id))
  const projectNotes = useMemo(
    () => snapshot?.notes.filter(n => n.projectId === project?.id) ?? [],
    [snapshot?.notes, project?.id],
  )
  const projectSessions = useMemo(
    () => snapshot?.sessions.filter(s => s.projectId === project?.id) ?? [],
    [snapshot?.sessions, project?.id],
  )
  const needsGraph = view === 'universe' || palette
  const graph = useMemo(() => {
    if (!needsGraph || !snapshot || !project) return {nodes: [] as Vertex[], edges: []}
    return network(project, projectNotes, projectSessions, snapshot.positions)
  }, [needsGraph, snapshot?.positions, project, projectNotes, projectSessions])
  const activeIds = useMemo(() => projectSessions.filter(active).map(s => s.id), [projectSessions])
  const approvals = snapshot?.sessions.filter(s=>s.status==='waiting')??[]
  const selectedNode = graph.nodes.find(n => n.id === selected) ?? graph.nodes.find(n => n.id === project?.id)
  const openNote = projectNotes.find(n => n.id === openId)
  const openSession = projectSessions.find(s => s.id === openId)
  const reviewingWorker = workerReview && projectSessions.find(s => s.id === workerReview.id && s.team?.base)
  const managedSession = manageId ? projectSessions.find(s=>s.id===manageId) : undefined
  // Empty history can host a draft. If a session arrives from another window,
  // show it in the list unless the user has started a draft or chose New.
  const atSessions = view==='sessions' && !openId && !!project
  const composing = atSessions && composingFor===project.id
  const isNew = composing || (atSessions && !projectSessions.length && !unavailable)
  const isThread = view==='sessions' && !!openSession
  const wallOpen = isThread && openSession.team?.index === 0 && (wall ?? openSession.team.workflow === 'milestone')
  const spent = resumeId ? teamTokens(projectSessions, resumeId) : 0
  const checkpoint = resumeId && resumeId===openSession?.id && !active(openSession) ? openSession.team?.checkpoint : undefined
  const increase = checkpoint?.tokenBudget ? budgetChoice(spent,checkpoint.tokenBudget,0,resumeTotal) : undefined
  const isLibrary = view==='notes' || view==='tasks' || view==='memory'
  const newKind = view==='tasks' ? 'task' : view==='memory' ? 'memory' : 'note'
  const currentEvents = useMemo(() => events.filter(entry => entry.sessionId === openId), [events, openId])
  const canHandoff = isThread && loadedEvents === openSession.id && !active(openSession)
  const hasPanel = isThread && !wallOpen && !compact && (sessionPanel || !!review)
  const sessionTitle = isNew?'New session':openSession?.title
  useEffect(()=>{
    if (openSession)lastSession.current.set(openSession.projectId,openSession.id)
  },[openSession])

  useEffect(()=>{
    store.set('synapse.sessionPanel',sessionPanel?'shown':'hidden')
  },[sessionPanel])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const onResize = () => {
      const next = window.innerWidth <= 900
      setNarrow(next)
      const small = window.innerWidth<1160
      setCompact(small)
      if(small)setReview(null)
      if(next){setSidebar(false); setInspector(false)}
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
      const bumpGrid = (id:string) => {
        if (viewRef.current==='sessions' && (!openRef.current || wallListener.current?.ids.has(id)) && !gridFrame) {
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
        cachedNotes.current = null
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
          const changed = signal.text && streams.current.get(signal.sessionId) !== signal.text
          streamMeta.current.set(signal.sessionId, {
            generation: streamClock.current,
            time: changed ? Date.now() : streamMeta.current.get(signal.sessionId)?.time ?? 0,
          })
          if (signal.text) streams.current.set(signal.sessionId,signal.text)
          else streams.current.delete(signal.sessionId)
          bumpGrid(signal.sessionId)
          if (openRef.current===signal.sessionId && viewRef.current==='sessions')setStream({sessionId:signal.sessionId,text:signal.text})
          return
        }
        wallListener.current?.append(signal.entry)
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
      const gen = streamMeta.current.get(session.id)?.generation ?? 0
      // A stream that arrived after this workspace read started may belong to a newer turn.
      if (!active(session) && gen <= fetchStreamClock.current && (prev!==session.status || streams.current.has(session.id))) {
        streams.current.delete(session.id)
        streamMeta.current.delete(session.id)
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
    if (needsGraph && selected && !graph.nodes.some(n => n.id === selected) && project) setSelected(project.id)
    if (!selected && project) setSelected(project.id)
  }, [snapshot, project, projectId, openId, selected, needsGraph, graph.nodes])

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
    try {
      if (composingFor) sessionStorage.setItem('synapse.composing',composingFor)
      else sessionStorage.removeItem('synapse.composing')
    } catch { /* Navigation still works when storage is disabled. */ }
  }, [composingFor])

  useEffect(() => {
    store.set('synapse.motion', reduceMotion ? '1' : '0')
    store.set('synapse.glow', noGlow ? '1' : '0')
  }, [reduceMotion, noGlow])

  const onWorkspaceKey = useEffectEvent((e: globalThis.KeyboardEvent) => {
    if(e.defaultPrevented||e.isComposing)return
    const key=e.key.toLowerCase(), mod=e.ctrlKey||e.metaKey
    if(document.querySelector('.dialog,[role="alertdialog"]')){
      if(mod&&key==='k'&&palette){e.preventDefault();setPalette(false)}
      return
    }
    if(narrow&&sidebar&&key==='escape'){e.preventDefault();closeDrawer();return}
    if(review&&key==='escape'){e.preventDefault();setReview(null);return}
    if(narrow&&inspector&&view==='universe'&&key==='escape'&&!document.querySelector('.graph-filter')){
      e.preventDefault();setInspector(false);return
    }
    if(e.altKey&&!mod&&(key==='arrowleft'||key==='arrowright')){
      if((e.target as HTMLElement)?.closest('input,textarea,[contenteditable="true"]'))return
      e.preventDefault();travel(key==='arrowleft'?'back':'forward');return
    }
    if(!mod||e.altKey||!project)return
    if(key==='k'){e.preventDefault();setPalette(true);setQuery(e.shiftKey?'>':'');setHit(0)}
    if(key==='m'){e.preventDefault();view==='universe'?resumeSession():showMap()}
    if(key==='o'&& !project.remote){e.preventDefault();browseCode()}
    if(key==='/' && !e.shiftKey){e.preventDefault();setKeysOpen(true)}
    if(key==='j'&&e.shiftKey){e.preventDefault();newSession()}
  })

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => onWorkspaceKey(event)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!palette) return
    const frame=requestAnimationFrame(()=>searchRef.current?.focus())
    return ()=>cancelAnimationFrame(frame)
  }, [palette])

  function closeDrawer() {
    setSidebar(false)
    requestAnimationFrame(() => {
      if (!document.querySelector('.dialog')) document.querySelector<HTMLElement>('.topbar [aria-label="Open sidebar"]')?.focus({preventScroll:true})
    })
  }
  useEffect(()=>{
    if(!narrow || !sidebar)return
    const drawer=document.querySelector<HTMLElement>('.sidebar')
    drawer?.querySelector<HTMLElement>('button')?.focus()
    const trap=(event:globalThis.KeyboardEvent)=>{
      if(event.key!=='Tab'||!drawer||document.querySelector('.dialog'))return
      const targets=[...drawer.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled)')].filter(el=>el.getClientRects().length)
      if(!drawer.contains(document.activeElement)||document.activeElement===(event.shiftKey?targets[0]:targets.at(-1))){
        event.preventDefault()
        ;(event.shiftKey?targets.at(-1):targets[0])?.focus()
      }
    }
    window.addEventListener('keydown',trap)
    return ()=>{
      window.removeEventListener('keydown',trap)

    }
  },[narrow,sidebar])

  async function loadEvents(sessionId: string) {
    const seq = ++eventSeq.current
    try {
      const list = await api<Entry[]>('events/' + sessionId)
      if (seq !== eventSeq.current || openRef.current !== sessionId) return
      // HTTP history may predate a newer websocket entry for this session.
      setLoadedEvents(sessionId)
      const last = list.at(-1)?.id ?? 0
      setEvents(cur => [...list, ...cur.filter(entry => entry.sessionId === sessionId && entry.id > last)])
    } catch (err) {
      if (seq !== eventSeq.current) return
      onError(failMessage(err))
    }
  }

  useEffect(() => {
    setLoadedEvents('')
    if (view !== 'sessions' || !openSession) {
      setEvents([])
      return
    }
    setEvents([])
    setStream({sessionId:openSession.id,text:active(openSession)?(streams.current.get(openSession.id)??''):''})
    void loadEvents(openSession.id)
  }, [view, openSession?.id])

  const commandMode = query.trimStart().startsWith('>')
  const found=useMemo(()=>palette&&!commandMode ? quickFind(graph.nodes,projectNotes,query) : [],
    [palette,commandMode,graph.nodes,projectNotes,query])
  type Choice=Hit & {run?:()=>void}
  function commandResults():Choice[]{
    const phrase=query.trimStart().slice(1).trim().toLowerCase()
    const actions: [string,string,()=>void,boolean?][]=[
      ['New session','Ctrl Shift J',newSession,!unavailable],
      ['Mission Control','Roadmap',()=>setMission(true),!!project&&!project.remote&&!unavailable],
      ['Review Git changes','Changes',()=>go('changes')],
      ['Browse project files','Ctrl O',()=>browseCode(),!project?.remote],
      ['Open project map','Map',showMap],
      ['Show session history','Sessions',()=>go('sessions')],
      ['Manage current session','Session',()=>setManageId(openId),!!openSession],
      ['Hand off to another agent','Session',handoff,canHandoff],
      ['Link existing session','Session',()=>setLinkOpen(true)],
      ['Create note','Notes',()=>startNote('note'),!unavailable],
      ['Create task','Tasks',()=>startNote('task'),!unavailable],
      ['Create memory','Memory',()=>startNote('memory'),!unavailable],
      ['Show approvals','Agents',()=>setInbox(true)],
      ['Add project','Project',addProject],
      ['Keyboard shortcuts','Ctrl /',()=>setKeysOpen(true)],
      ['Open settings','Preferences',()=>setSettingsOpen(true)],
    ]
    return actions.filter(([title,hint,,enabled])=>enabled!==false&&(title+' '+hint).toLowerCase().includes(phrase))
      .map(([title,hint,run])=>({id:title,title,kind:'Command',hint,run}))
  }
  const hits:Choice[]=palette&&commandMode?commandResults():found
  function selectResult(item:Choice){
    setPalette(false)
    if(item.run)item.run()
    else openNode(item.id)
  }

  useEffect(()=>{
    if (palette) document.getElementById('quick-'+hit)?.scrollIntoView({block:'nearest'})
  },[palette,hit])
  const locationNow = useCallback(():Location => (
    {view, id:openId, file:focusPath, compose:composing, selected}
  ), [view, openId, focusPath, composing, selected])

  const go = useCallback((next:View, id='', options:{composeFor?:string;skipHistory?:boolean;path?:string}={}) => {
    const composeFor=options.composeFor ?? ''
    const changing=next!==view || id!==openId || !!composeFor!==composing || options.path!==focusPath
    if(!options.skipHistory&&changing){
      const previous=locationNow()
      setHistory(h=>({back:[...h.back.slice(-59),previous],forward:[]}))
    }
    setReview(null)
    if(changing)setWall(undefined)
    setResumeId('')
    if(id)setSelected(id)
    setFocusPath(options.path)
    setComposingFor(composeFor)
    setView(next);setOpenId(id)
    if(narrow)setSidebar(false)
  }, [view, openId, composing, focusPath, narrow, locationNow])

  function travel(dir:'back'|'forward'){
    const list=history[dir]
    const destination=list.findLastIndex(loc=>!loc.id||projectNotes.some(n=>n.id===loc.id)||projectSessions.some(s=>s.id===loc.id))
    if(destination<0){setHistory({...history,[dir]:[]});return}
    const loc=list[destination],opposite=dir==='back'?'forward':'back'
    setHistory({...history,[dir]:list.slice(0,destination),[opposite]:[...history[opposite],locationNow()]})
    setSelected(loc.selected)
    go(loc.view,loc.id,{composeFor:loc.compose?projectId:undefined,skipHistory:true,path:loc.file})
  }

  function focusNewPrompt(){
    // Project creation closes a modal. Focus the new field after its focus
    // trap has unmounted, without stealing focus from a subsequent dialog.
    requestAnimationFrame(()=>{
      if(!document.querySelector('[role="dialog"]'))newForm.current?.focus()
    })
  }
  function addProject(event?: MouseEvent<HTMLButtonElement>) {
    // WebKit does not normally focus buttons on a pointer click. Remember the
    // actual launcher so Escape can return to it.
    event?.currentTarget.focus({preventScroll:true})
    setEditing(undefined)
    setProjectOpen(true)
  }
  function newSession(){
    if(!project || unavailable)return
    go('sessions','',{composeFor:project.id})
    focusNewPrompt()
  }
  function showMap(){
    if(openId)setSelected(openId)
    if(narrow)setInspector(false)
    go('universe')
  }
  function resumeSession(){
    if (!project)return
    const prior=history.back.at(-1)
    if(prior?.view==='sessions' && prior.compose){newSession();return}
    const session=projectSessions.find(s=>s.id===selected) ??
      projectSessions.find(s=>s.id===lastSession.current.get(project.id)&&!s.archived)
    if(session)go('sessions',session.id)
    else if(projectSessions.some(s=>!s.archived))go('sessions')
    else newSession()
  }

  function openFile(path:string) {
    go('changes','',{path})
  }

  const inspectChanges = useCallback((path?: string) => {
    if (isThread && openSession?.team?.base) {
      if (active(openSession)) onError('Wait for this worker to finish before reviewing its changes.')
      else setWorkerReview({id: openSession.id, path})
      return
    }
    if (compact || !isThread) go('changes', '', {path})
    else setReview({path})
  }, [compact, isThread, go, openSession, onError])

  function handoff(){
    if(!openSession||!snapshot||!project||!canHandoff)return
    const next=providers.find(p=>p!==openSession.provider&&snapshot.providers[p]&&(!project.remote||p==='opencode'))
    const last = events.findLast(entry => entry.sessionId === openSession.id && (entry.type === 'user' || entry.type === 'agent'))
    launch(next,openSession.context,handoffBrief(openSession,events),openSession.id + ':' + (last?.id ?? 0))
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
    if (!narrow) setInspector(true)
  }

  function browseCode(initialPath?:string, insert?:(snippet:string)=>void) {
    if (project && !project.remote) {
      if (narrow) setSidebar(false)
      setSource({projectId:project.id,initialPath,insert})
    }
  }

  const chooseCode = project && !project.remote
    ? (insert:(snippet:string)=>void) => browseCode(undefined,insert) : undefined

  function reuseTeam() {
    if (!project || !openSession || openSession.team?.index !== 0 || !canHandoff) return
    const goal = currentEvents.find(entry => entry.type === 'user')?.text
    const workers = openSession.team.pendingAssignments ?? projectSessions
      .filter(s => s.team?.leadId === openSession.id && s.id !== openSession.id)
      .sort((a,b) => a.team!.index - b.team!.index)
      .map(s => ({role: s.team!.role, brief: s.team!.brief, provider:s.provider !== openSession.provider ? s.provider : undefined}))
    if (!goal || workers.length < 2) {
      onError('The original team setup is incomplete. Start a new session to choose new assignments.')
      return
    }
    const provider = snapshot?.providers[openSession.provider] ? openSession.provider : undefined
    const model = openSession.provider === 'opencode' ? openSession.model : ''
    launch(provider, openSession.team.initialContext ?? openSession.context, goal, 'team:' + openSession.id, {workers, model})
  }

  function launch(provider?: Provider, context: string[] = [], prompt = '', from?: string, team?: {workers:WorkerDraft[]; model:string}) {
    if (!project || !snapshot) return
    if(unavailable){ onError("Reconnect this project before running an agent."); return }
    if (provider && !(project.remote ? provider === 'opencode' : snapshot.providers[provider])) {
      if (project.remote) onError('Only OpenCode is available for remote projects.')
      else setSetupOpen(true)
      return
    }
    if (narrow) setSidebar(false)
    if (isNew && !context.length && !prompt) {
      if (provider) newForm.current?.chooseProvider(provider)
      focusNewPrompt()
      return
    }
    setRunProvider(provider)
    setRunTeam(team)
    setHandoffId(from)
    setRunPrompt(prompt)
    setRunContext(context)
    setRunOpen(true)
  }

  function startNote(kind: Kind = newKind) {
    setNoteKind(kind)
    setNotePath(kind === 'task' ? 'Tasks/Untitled.md' : kind === 'memory' ? 'Memory/Untitled.md' : 'Untitled.md')
    setNoteBody('')
    setNoteOpen(true)
  }

  const receiveNote = useCallback((note: Note) => {
    // The local response supersedes any workspace read started before the write.
    refreshSeq.current++
    cachedNotes.current = null
    setSnapshot(cur => cur ? {...cur, notes: [...cur.notes.filter(n => n.id !== note.id), note]} : cur)
  }, [])

  async function createNote(e: FormEvent) {
    e.preventDefault()
    if (!project || busyNote) return
    const path = withMd(notePath)
    if (!path || path === '.md') return
    setBusyNote(true)
    try {
      const note = await api<Note>('notes', {projectId: project.id, path, body: noteBody, kind: noteKind})
      receiveNote(note)
      setNoteOpen(false)
      go(kindView(note.kind), note.id)
    } catch (err) {
      onError(failMessage(err))
    } finally {
      setBusyNote(false)
    }
  }

  const saveMemory = useCallback(async (body: string) => {
    if (!project || !openSession) return
    try {
      const note = await api<Note>('notes', {
        projectId: project.id,
        path: memoryPath(body),
        body,
        kind: 'memory',
        source: openSession.id,
      })
      receiveNote(note)
      if (openRef.current === openSession.id) go('memory', note.id)
    } catch (err) {
      onError(failMessage(err))
    }
  }, [project?.id, openSession?.id, go, onError, receiveNote])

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
    if(project?.id!==session.projectId)setHistory({back:[],forward:[]})
    setProjectId(session.projectId)
    go('sessions',session.id,{skipHistory:session.projectId!==project?.id})
  }

  function switchProject(id: string, startSession=false) {
    setSource(null)
    setManageId('')
    setHistory({back:[],forward:[]})
    setProjectId(id)
    setSelected(id)
    setOpenId('')
    setInspector(!narrow)
    const previous=snapshot?.sessions.find(s=>s.projectId===id && s.id===lastSession.current.get(id) && !s.archived)
    if(startSession && !snapshot?.unavailable?.includes(id)){
      go('sessions','',{skipHistory:true,composeFor:id})
      focusNewPrompt()
    } else if (previous && !startSession) {
      go('sessions',previous.id,{skipHistory:true})
    } else go('universe','',{skipHistory:true})
  }

  function onPaletteKey(e: KeyboardEvent<HTMLInputElement>) {
    if(e.nativeEvent.isComposing)return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHit(i => Math.min(i + 1, Math.max(hits.length - 1, 0)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHit(i => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = hits[hit]
      if (item) selectResult(item)
    }
  }

  const crumb = sessionTitle || (isLibrary && !openNote ? 'Library' : viewLabel(view))
  useEffect(()=>{document.title=project?(openNote?.title || crumb)+' · '+project.name+' · Synapse':'Synapse'},[crumb,project?.name,openNote?.title])
  function navButton(item:typeof views[number]) {
    const active = view===item.id && !isNew && (!isThread || !sidebar)
    const Icon = item.icon
    return <button key={item.id} type="button" title={sidebar?undefined:item.label} aria-label={item.label}
      aria-current={active?'page':undefined} className={'nav-item'+(active?' active':'')}
      onClick={()=>item.id==='universe'?showMap():go(item.id)}>
      <Icon size={16}/>{sidebar && <span>{item.label}</span>}
    </button>
  }

  const missionButton=project&&!project.remote&&<button type="button" className="nav-item" title="Mission Control" aria-label="Mission Control"
    aria-haspopup="dialog" disabled={unavailable} onClick={()=>{if(narrow)setSidebar(false);setMission(true)}}>
    <ListTree size={17}/>{sidebar&&<span>Mission Control</span>}
  </button>
  const filesButton = project && !project.remote && (
    <button type="button" className="nav-item" title="Browse project files (Ctrl+O)" aria-label="Project files"
      aria-haspopup="dialog" aria-expanded={!!source} onClick={()=>browseCode()}>
      <CodeXml size={17}/>{sidebar && <span>Project files</span>}
    </button>
  )

  const appClass = ['app', sidebar ? '' : 'sidebar-collapsed', narrow ? 'narrow' : '', reduceMotion ? 'reduce-motion' : '', noGlow ? 'no-glow' : ''].filter(Boolean).join(' ')

  return (
    <div className={appClass}>
      <a className="skip-main" href="#maincontent">Skip to workspace</a>
      {narrow&&sidebar&&<div className="drawer-shade" onClick={closeDrawer}/>}
      <div className={sidebar ? 'sidebar' : 'sidebar collapsed'} aria-label="Project navigation"
        role={narrow&&sidebar?'dialog':'complementary'} aria-modal={narrow&&sidebar?true:undefined} inert={narrow&&!sidebar}>
        <div className="sidebar-head row">
          {sidebar&&<img className="brand-mark" src="/mark.svg" alt="" width={26} height={26} />}
          {sidebar && <strong className="brand-name">Synapse</strong>}
          <span className="spacer" />
          {sidebar && <button className="icon rail-search" type="button" aria-label="Quick find" title="Quick find (Ctrl+K)"
            onClick={()=>{setHit(0);setQuery('');setPalette(true)}}><Search size={17}/></button>}
          <button className="icon" aria-label={sidebar ? 'Collapse sidebar' : 'Expand sidebar'} title={sidebar ? 'Collapse sidebar' : 'Expand sidebar'} onClick={() => narrow ? closeDrawer() : setSidebar(v => !v)}>
            <PanelLeft size={16} />
          </button>
        </div>

        {sidebar && (
          <>
            <div className="project-switch">
              <FolderGit2 size={17} aria-hidden/>
              <select aria-label="Project" title={project?.name} value={project?.id ?? ''} onChange={e => switchProject(e.target.value)} disabled={!snapshot?.projects.length}>
                {!snapshot?.projects.length && <option value="">No projects</option>}
                {snapshot?.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <ChevronsUpDown size={14} aria-hidden/>
              <button className="icon add-project" title="Add project" aria-label="Add project"
                onClick={addProject}><Plus size={17} /></button>
            </div>
            <button type="button" className={'rail-new'+(isNew?' current':'')} aria-current={isNew?'page':undefined}
              title="New session (Ctrl+Shift+J)" aria-label="New session" aria-keyshortcuts="Control+Shift+J" onClick={newSession} disabled={!project||unavailable}>
              <SquarePen size={16}/>New session<span className="spacer"/><kbd aria-hidden="true" data-shortcut="Ctrl ⇧ J"/>
            </button>
            <div className="side-scroll scroll">
              <RecentSessions sessions={projectSessions} currentId={openId}
                mappedId={view==='universe'?selected:undefined}
                onOpen={id=>go('sessions',id)} onManage={s=>setManageId(s.id)}/>
              <nav className="nav" aria-label="Project tools">
                {navButton(views[0])}
                <div className="rail-caption">Project</div>
                {missionButton}{filesButton}
                {views.slice(1,3).map(navButton)}
                <div className="rail-caption">Library</div>
                {views.slice(3).map(navButton)}
              </nav>
            </div>

            <div className="agents" role="group" aria-label="Agent shortcuts">
              <button type="button" className="agents-label" title="Agent status and setup"
                onClick={()=>setSetupOpen(true)}>Agents <ChevronRight size={13} aria-hidden/></button>
              {providers.map(p => (
                <button key={p} className="agent-row" title={project?.remote
                  ? p==='opencode' ? 'OpenCode · Runs over SSH' : names[p]+' · Local projects only'
                  : names[p]+(snapshot?.providers[p]?' · CLI installed':' · Set up agents')}
                  onClick={() => launch(p)} disabled={!project || (!!project.remote && p!=='opencode')}>
                  <ProviderIcon provider={p} size={18} />
                  <span className="agent-name">{names[p]}</span>
                  {project?.remote ? (p==='opencode' && <span className="remote-agent">SSH</span>) :
                    snapshot?.providers[p] ? <Check className="agent-installed" size={14} aria-label="Installed"/> :
                      <Plus className="agent-missing" size={14} aria-label="Set up"/>}
                </button>
              ))}
            </div>
          </>
        )}

        {!sidebar && !narrow && <nav className="nav compact-nav" aria-label="Project tools">
          <button className={'nav-item'+(isNew?' active':'')} aria-current={isNew?'page':undefined} title="New session" aria-label="New session" disabled={!project||unavailable} onClick={newSession}><SquarePen size={17}/></button>
          <button title="Quick find" aria-label="Quick find" className="nav-item" onClick={()=>{setHit(0);setQuery('');setPalette(true)}}><Search size={16}/></button>
          {navButton(views[0])}
          {missionButton}{filesButton}
          {views.slice(1).map(navButton)}
        </nav>}
        <div className="sidebar-foot">
          <button aria-label="Settings" className="nav-item" onClick={() => setSettingsOpen(true)}>
            <Settings size={16} />
            {sidebar && <span>Settings</span>}
          </button>
          {sidebar&&<button type="button" className="icon keys-button" onClick={()=>setKeysOpen(true)} title="Keyboard shortcuts (Ctrl+/)" aria-label="Keyboard shortcuts"><Keyboard size={16}/></button>}
          <div className={live ? 'conn live' : 'conn'} title={live?'Connected':'Reconnecting'}>
            {live ? <Cable size={14} aria-hidden/> : <Unplug size={14} aria-hidden/>}
            {sidebar && <span>{live ? 'Connected' : 'Reconnecting'}</span>}
          </div>
        </div>
      </div>

      <main className="main" tabIndex={-1} id="maincontent" inert={narrow&&sidebar}>
        <header className="topbar">
          {narrow && !sidebar && (
            <button className="icon" title="Open sidebar" aria-label="Open sidebar" onClick={() => setSidebar(true)}><PanelLeft size={16} /></button>
          )}
          <div className="history-buttons row">
            <button className="icon" aria-label="Back" title="Back (Alt+Left)" disabled={!history.back.length} onClick={()=>travel('back')}><ArrowLeft size={16}/></button>
            <button className="icon" aria-label="Forward" title="Forward (Alt+Right)" disabled={!history.forward.length} onClick={()=>travel('forward')}><ArrowRight size={16}/></button>
          </div>
          <h1 className="topbar-crumb" title={crumb}>
            <span>{project?.name ?? 'Synapse'}</span>
            <ChevronRight className="crumb-sep" size={14} aria-hidden/>
            <span className={isThread?'session-title':undefined}>{crumb}</span>
          </h1>
          <span className="spacer" />
          {approvals.length>0 && <button className="btn sm waiting-inbox" onClick={()=>setInbox(true)}>{approvals.length} awaiting approval</button>}
          {project&&<nav className="workspace-switch" aria-label="Workspace views">
            <button type="button" aria-label="Session view" aria-pressed={view==='sessions'} title="Return to session (Ctrl+M)" onClick={()=>{if(view!=='sessions')resumeSession()}}>
              <MessagesSquare size={15}/><span>Session</span>
            </button>
            <button type="button" aria-label="Map view" aria-pressed={view==='universe'} title="Map view (Ctrl+M)" onClick={showMap}>
              <Waypoints size={16}/><span>Map</span>
            </button>
          </nav>}
          {view === 'universe' && !inspector && (
            <button className="btn ghost sm show-inspector" onClick={() => setInspector(true)}>Inspector</button>
          )}
          {isThread&&openSession.team&&<button className="btn ghost sm toggle-wall" type="button" aria-label="Agent wall"
            aria-pressed={wallOpen} title={wallOpen?'Show lead conversation':'Show all agents together'}
            onClick={()=>{
              if(openSession.team!.index)go('sessions',openSession.team!.leadId)
              setReview(null)
              setWall(!wallOpen)
            }}><PanelsTopLeft size={16}/><span>Agent wall</span></button>}
          {isThread&&openSession&&<button className="icon thread-manage" onClick={()=>setManageId(openSession.id)} aria-label="Manage session" title="Manage session"><Settings size={16}/></button>}
          {isThread&&compact&&<button className="icon" disabled={!canHandoff} onClick={handoff} aria-label="Hand off to another agent" title="Hand off to another agent"><Repeat2 size={16}/></button>}
          {isThread&&!compact&&!wallOpen&&<button type="button" className="icon" aria-label="Workspace panel" aria-pressed={hasPanel} title="Toggle workspace panel" onClick={()=>{setReview(null);setSessionPanel(!hasPanel)}}><PanelRight size={16}/></button>}
          {(!isLibrary||openNote)&&<button className="icon new-note-quick" title={newLabel(newKind)} aria-label={newLabel(newKind)} disabled={!project || unavailable}
            onClick={() => startNote()}><NotebookPen size={17}/></button>}
          {isNew ?
            <button className="icon top-link" type="button" aria-label="Link session" title="Link an existing session"
              onClick={()=>setLinkOpen(true)}><Link2 size={17}/></button> :
            !openNote&&<button className="icon run-quick" aria-label="Run agent" title={isThread?'Run agent in a separate session':'Run agent'}
              disabled={!project || unavailable} onClick={() => launch()}><Play size={16} /></button>}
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
                <button className="btn primary" onClick={addProject}><FolderGit2 size={16}/>Open your project</button>
              </div>
            </div>
          )}

          {snapshot && project && view === 'universe' && (
            <div className="universe-body">
              <div className="canvas">
                    <Graph
                      key={project.id}
                      startFocused={history.back.at(-1)?.view==='sessions' && (selectedNode?.kind==='session'||selectedNode?.kind==='agent')}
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

              {narrow && inspector && selectedNode && <div className="inspector-shade" onClick={()=>setInspector(false)}/>}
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
                    onSource={project.remote?undefined:path=>browseCode(path)}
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

          {snapshot && project && isLibrary && (
            openNote && kindView(openNote.kind) === view ? (
              <Suspense fallback={<div className="empty" role="status">Loading note…</div>}>
                <NotePane key={openNote.id}
                  note={openNote}
                  notes={projectNotes}
                  onOpen={openNode}
                  onSaved={(next, copy) => {
                    receiveNote(next)
                    if (!copy && next.path !== openNote.path) void refresh()
                    if (openRef.current === openNote.id && (copy || next.kind !== openNote.kind)) go(kindView(next.kind), next.id)
                  }}
                  onGone={() => go(view)}
                  onError={onError}
                  onRun={ids => launch(undefined, ids)}
                />
              </Suspense>
            ) : (
              <Library key={project.id+':'+view} kind={newKind}
                notes={projectNotes} onOpen={openNode} onNew={()=>startNote()}/>
            )
          )}

          {snapshot && project && view === 'sessions' && (
            openSession ? (
              <div className="thread-layout">
                <Suspense fallback={<div className="empty" role="status">Loading session…</div>}>
                  {wallOpen ? <TeamView key={openSession.id} lead={openSession} sessions={projectSessions}
                    connected={live} listener={wallListener} streams={streams.current} streamMeta={streamMeta.current} onError={onError}
                    onResume={()=>{setResumeTotal(''); if(openSession.team?.roadmap)setMission(true);else setResumeId(openSession.id)}}
                    onOpen={id=>id===openSession.id ? setWall(false) : openNode(id)}
                    onReview={id=>setWorkerReview({id})}
                  /> : <SessionPane key={openSession.id}
                    session={openSession}
                    sessions={projectSessions}
                    onReuseTeam={canHandoff && openSession.team?.index === 0 && !project.remote ? reuseTeam : undefined}
                    onReview={id => setWorkerReview({id})}
                    events={currentEvents}
                    stream={active(openSession) && stream.sessionId === openSession.id ? stream.text : ''}
                    onFile={inspectChanges}
                    onChooseFile={openSession.team?.base ? undefined : chooseCode}
                    notes={projectNotes}
                    onError={onError}
                    onMemory={saveMemory}
                    onOpen={openNode}
                  />}
                </Suspense>
                {hasPanel && (review?
                  <aside className="thread-review" aria-label="Review alongside conversation">
                    <header className="row">
                      <button className="btn ghost sm" onClick={()=>setReview(null)}><ArrowLeft size={14}/>{sessionPanel?'Workspace':'Session'}</button>
                      <span className="spacer"/>
                      <button className="btn sm" onClick={()=>go('changes','',{path:review.path})}>Full review</button>
                    </header>
                    <Changes key={project.id} project={project} sessions={projectSessions} focusPath={review.path}
                      onError={onError} onInspectFile={project.remote?undefined:path=>browseCode(path)}/>
                  </aside>:
                  <SessionWorkspace session={openSession} notes={projectNotes}
                    peers={openSession.team ? projectSessions.filter(s=>s.team?.leadId===openSession.team?.leadId && s.id!==openSession.id).sort((a,b)=>a.team!.index-b.team!.index) : []}
                    onReview={id=>setWorkerReview({id})}
                    onOpen={openNode} onMap={showMap} onFile={inspectChanges}
                    onProvider={()=>{setSelected(project.id+':'+openSession.provider);setInspector(true);go('universe')}}
                    onManage={s=>setManageId(s.id)} onClose={()=>setSessionPanel(false)}
                    onHandoff={handoff} canHandoff={canHandoff} onBrowse={project.remote || openSession.team?.base ? undefined : ()=>browseCode()}/>
                )}
              </div>
            ) : isNew ? (
              <div className="new-thread scroll">
                <div className="new-thread-inner">
                  <SessionProject project={project} projects={snapshot.projects} sample={showSample}
                    onAdd={addProject} onSelect={id=>switchProject(id,true)}/>
                  {!unavailable&&<RunForm canRunChecks={snapshot.canRunChecks} sessions={projectSessions} key={project.id} project={project} notes={projectNotes} installed={snapshot.providers}
                    ref={newForm} initialContext={[]} onExploreSample={showWelcome?showMap:undefined}
                    onDraftStart={composing?undefined:()=>setComposingFor(project.id)}
                    onSetup={()=>setSetupOpen(true)} onChooseFile={chooseCode} onStart={showSession} onError={onError}/>}
                </div>
              </div>
            ) : (
              <SessionIndex key={project.id} sessions={projectSessions} streams={Object.fromEntries(streams.current)}
                onOpen={id=>go('sessions',id)} onManage={s=>setManageId(s.id)}
                onLink={()=>setLinkOpen(true)}/>
            )
          )}

          {snapshot && project && view === 'changes' && <Changes key={project.id} project={project} sessions={projectSessions} focusPath={focusPath} onError={onError} onInspectFile={project.remote ? undefined : path=>browseCode(path)} />}
        </div>
      </main>

      <div className="toast-stack">
        {toasts.map(toast => (
          <div key={toast.id} className="toast error" role="status">
            <CircleAlert size={18} aria-hidden/><span>{toast.message}</span>
            <button className="icon" aria-label="Dismiss" onClick={() => setToasts(list => list.filter(t => t.id !== toast.id))}><X size={14} /></button>
          </div>
        ))}
      </div>

      {snapshot&&project&&mission&&<Modal open title="Mission Control" large onOpenChange={setMission}>
        <Suspense fallback={<p>Loading…</p>}>
          <MissionControl onSaveMemory={async body=>{
            const note=await api<Note>('notes',{projectId:project.id,path:memoryPath(body),body,kind:'memory'})
            receiveNote(note)
            return note.path
          }} notes={projectNotes} key={project.id} project={project.id} name={project.name} installed={snapshot.providers}
            streams={streams.current} canCheck={!!snapshot.canRunChecks} sessions={projectSessions} onOpen={id=>{setMission(false);go('sessions',id);setWall(true)}}/>
        </Suspense>
      </Modal>}
      <Modal open={!!reviewingWorker} title={'Worktree · ' + (reviewingWorker?.team?.role ?? 'Worker')} large
        onOpenChange={open => { if (!open) setWorkerReview(null) }}>
        {project && reviewingWorker && <Changes key={reviewingWorker.id} project={project}
          worker={reviewingWorker} projectBusy={projectSessions.some(active)} focusPath={workerReview?.path} onError={onError}
          onProjectChanges={() => {setWorkerReview(null); go('changes')}}/>}
      </Modal>
      <Modal open={!!managedSession} title="Manage session" onOpenChange={open=>{if(!open)setManageId('')}}>
        {managedSession&&<ManageSession key={managedSession.id} session={managedSession} onSaved={updated=>{
          setManageId('')
          setSnapshot(current=>current&&({...current,sessions:current.sessions.map(s=>s.id===updated.id?
            {...s,title:updated.title,pinned:updated.pinned,archived:updated.archived}:s)}))
          if(updated.archived && !managedSession.archived && updated.id===openId)go('sessions')
          void refresh()
        }}/>}
      </Modal>

      <Modal open={keysOpen} title="Keyboard shortcuts" onOpenChange={setKeysOpen}>
        <div className="key-list">
          {[
            ['Find a note, session or file','Ctrl K'],['Search commands','Ctrl Shift K'],
            ['New session','Ctrl Shift J'],['Browse source','Ctrl O'],['Switch session and map','Ctrl M'],
            ['Back or forward','Alt ← →'],['Save note','Ctrl S'],['Find in conversation or editor','Ctrl F'],['Start a run','Ctrl Enter'],
            ['Send follow-up','Enter'],['Insert line break','Shift Enter'],['Close dialog or stop active turn','Esc'],['Keyboard shortcuts','Ctrl /'],
          ].map(([label,keys])=><div key={label} className="row"><span>{label}</span><span className="spacer"/>{keys.split(' ').map(k=><kbd key={k}>{k}</kbd>)}</div>)}
        </div>
      </Modal>

      <Modal open={inbox} title="Pending approvals" onOpenChange={setInbox}>
        {approvals.length===0 && <div className="empty">No requests waiting</div>}
        {approvals.map(s=><button key={s.id} className="list-row" onClick={()=>{
          setInbox(false)
          if(s.projectId!==project?.id)setHistory({back:[],forward:[]})
          setProjectId(s.projectId)
          go('sessions',s.id,{skipHistory:s.projectId!==project?.id})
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
          placeholder="Search the project or type > for commands"
          onChange={e => { setQuery(e.target.value); setHit(0) }}
          onKeyDown={onPaletteKey}
        />
        <div className="palette-list scroll" role="listbox" aria-label="Quick find results" id="quick-results">
          {hits.length === 0 && <div className="empty" role="option" aria-disabled="true" aria-selected={false}>No matches</div>}
          {hits.map((item, i) => (
            <button
              key={item.id}
              role="option" aria-selected={i===hit} id={'quick-'+i}
              className={i === hit ? 'palette-item active' : 'palette-item'}
              onMouseEnter={() => setHit(i)}
              tabIndex={-1}
              onClick={() => selectResult(item)}
            >
              <span className="palette-kind">{item.kind}</span>
              <span>{item.title}</span>
              <span className="spacer" />
              {item.hint && item.hint.toLowerCase() !== item.kind.toLowerCase() && item.hint !== item.title &&
                <span className="muted">{item.hint}</span>}
            </button>
          ))}
        </div>
        <div className="palette-help row">
          <button type="button" className="btn ghost sm" onClick={()=>{setHit(0);setQuery(commandMode?'':'>');searchRef.current?.focus()}}>
            {commandMode?'Search project':'> Commands'}
          </button><span className="spacer"/><kbd>↑</kbd><kbd>↓</kbd><span>select</span><kbd>Enter</kbd><span>open</span>
        </div>
      </Modal>

      <Modal open={noteOpen} title={newLabel(noteKind)} onOpenChange={setNoteOpen}>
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

      <Modal open={runOpen && !isNew} title={runTeam ? 'Reuse team' : 'Run agent'} onOpenChange={setRunOpen} wide>
        {runPrompt && <p className="handoff-note">{runTeam
          ? 'Review the prompt, notes and assignments. All workers start with edits off.'
          : 'Review the last exchange · Reported files and checks are unverified. Edit the brief and choose what to share.'}</p>}
        {project && snapshot && (
          <RunForm canRunChecks={snapshot.canRunChecks}
            sessions={projectSessions}
            originalRequest={handoffId && !runTeam && currentEvents.filter(e=>e.type==='user').length>1 ? currentEvents.find(e=>e.type==='user')?.text : undefined}
            project={project}
            notes={projectNotes}
            installed={snapshot.providers}
            initialProvider={runProvider}
            initialTeam={runTeam}
            initialContext={runContext}
            initialPrompt={runPrompt}
            handoffId={handoffId}
            onSetup={()=>setSetupOpen(true)}
            onChooseFile={chooseCode}
            onStart={showSession}
            onError={onError}
          />
        )}
      </Modal>

      <Modal open={!!source && source.projectId === project?.id && !project?.remote} title="Project files" large
        onOpenChange={open=>{if(!open)setSource(null)}}>
        {source && <Suspense fallback={<div className="empty" role="status">Loading files…</div>}>
          <SourcePicker projectId={source.projectId} initialPath={source.initialPath}
            onInsert={source.insert ? snippet=>{
              if(project?.id!==source.projectId || project.remote)return
              setSource(null)
              source.insert?.(snippet)
            }:undefined} />
        </Suspense>}
      </Modal>

      <Modal open={settingsOpen} title="Settings" onOpenChange={setSettingsOpen}>
        <div className="form settings-form">
          <div className="settings-title">
            <div>
              <strong>Local agents</strong>
              {snapshot && <div className="muted">{providers.filter(p=>snapshot.providers[p]).length} of {providers.length} installed</div>}
            </div>
            <button type="button" className="btn sm" onClick={()=>setSetupOpen(true)}>Set up agents</button>
          </div>
          <Suspense fallback={<span>Loading usage…</span>}><Usage sessions={projectSessions}/></Suspense>
          <div className="settings-group">
            <strong>Appearance</strong>
            <label className="row">
              <input type="checkbox" checked={reduceMotion} onChange={e => setReduceMotion(e.target.checked)} />
              Reduced motion
            </label>
            <label className="row">
              <input type="checkbox" checked={noGlow} onChange={e => setNoGlow(e.target.checked)} />
              Disable glows
            </label>
          </div>
          {project && (
            <div className="settings-group">
              <div className="settings-title">
                <strong>Data paths</strong>
                <button className="btn sm" onClick={() => { setSettingsOpen(false); setEditing(project); setProjectOpen(true) }}>Edit project</button>
              </div>
              <div className="path-row"><span className="muted">Root</span><ProjectPath path={project.root}/></div>
              <div className="path-row"><span className="muted">Vault</span><ProjectPath path={project.vault}/></div>
              {project.remote && <div className="path-row"><span className="muted">Remote</span><span>{project.remote}</span></div>}
              {project.remotePath && <div className="path-row"><span className="muted">Remote path</span><span>{project.remotePath}</span></div>}
            </div>
          )}
          <div className="settings-group settings-backup">
            <div className="settings-title">
              <strong>Profile backup</strong>
              <button type="button" className="btn sm" disabled={backingUp} onClick={async()=>{
                setBackingUp(true)
                setBackup('')
                try {
                  await Promise.all([flushPendingDrafts(),flushComposers()])
                  setBackup((await api<{path:string}>('backup',{})).path)
                }
                catch(e){ onError(failMessage(e)) }
                finally{ setBackingUp(false) }
              }}>{backingUp ? 'Saving…' : 'Create backup'}</button>
            </div>
            <p className="muted">Saves Markdown, drafts, map positions and session history in a private local folder. Repositories and agent credentials are excluded.</p>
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

      {checkpoint && openSession && <Modal open title="Resume milestone" onOpenChange={open=>{if(!open)setResumeId('')}}>
        <div className="resume-milestone">
          <strong>{openSession.title}</strong>
          {checkpoint.recovery && <p>{checkpoint.recovery}</p>}
          <p>Continue from “{phaseLabel[checkpoint.step]}” with {names[openSession.provider]}. Completed assignments are kept.
            The next turns use your provider quota.</p>
          {checkpoint.runChecks && <p>Resume also authorizes isolated TypeScript checks and changed Vitest and Playwright files on the Builder patch.</p>}
          {checkpoint.parallelTests && <p>Test Builder can also edit its own worktree. The combined patch stays in Builder’s checkout.</p>}
          {!!checkpoint.retryLimit && <p>Up to {checkpoint.retryLimit} Grok continuations per agent, including earlier attempts.</p>}
          {!!checkpoint.runtimeMinutes && <p>New time allowance of {checkpoint.runtimeMinutes} minutes.</p>}
          {!!checkpoint.tokenBudget && <BudgetReview used={spent} limit={checkpoint.tokenBudget} value={resumeTotal} onChange={setResumeTotal}/>}
          <p>Builder can continue in its separate worktree. {checkpoint.autoRepair
            ? 'The original repair limit (' + (checkpoint.repairLimit ?? 1) + ') still applies.' : 'Automatic repairs are off.'} You still decide what to apply.</p>
          <div className="row">
            <button type="button" className="btn" onClick={()=>setResumeId('')}>Cancel</button>
            <button type="button" className="btn primary" disabled={increase?.valid===false} onClick={()=>{
              setResumeId('')
              void api('milestones/'+openSession.id+'/resume',{confirm:true,tokenBudget:increase?.tokenBudget}).then(()=>refresh()).catch(error=>onError(failMessage(error)))
            }}>Resume milestone</button>
          </div>
        </div>
      </Modal>}
      <Modal open={setupOpen} title="Set up agents" onOpenChange={setSetupOpen}>
        {snapshot && <AgentSetup installed={snapshot.providers} onClose={()=>setSetupOpen(false)}
          onDetected={providers=>setSnapshot(current=>current && {...current,providers})}/>}
      </Modal>
      <Modal open={projectOpen} title={editing?.id ? 'Edit project' : 'Add project'} onOpenChange={setProjectOpen}
        onClosed={() => {
          // A fast frame may have focused the prompt before the modal released its focus trap.
          if (createdProject.current && document.activeElement === document.body && !document.querySelector('[role="dialog"]')) {
            newForm.current?.focus()
          }
          createdProject.current = false
        }}>
        <ProjectForm
          canPickDirectory={snapshot?.canPickDirectory}
          project={editing}
          onSave={saved => {
            createdProject.current = !editing
            setProjectOpen(false)
            setEditing(undefined)
            // Select against a snapshot that already contains the new project.
            setSnapshot(cur => cur && ({
              ...cur, projects: cur.projects.some(p => p.id === saved.id)
                ? cur.projects.map(p => p.id === saved.id ? saved : p)
                : [...cur.projects, saved],
            }))
            if (!editing) switchProject(saved.id,true)
            void refresh()
          }}
          onError={onError}
        />
      </Modal>
    </div>
  )
}
