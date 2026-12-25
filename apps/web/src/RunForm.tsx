import {memoryIndex, recall} from './projectMemory'
import {ProjectPlan} from './WorkspaceTools'
import {Sparkles} from 'lucide-react'
import {command} from '../../../packages/shared/src/brief'
import {lazy,Suspense} from 'react'
import './engineer.css'
import {composerStore} from './composerDrafts'
import {useEffect, useId, useLayoutEffect, type ReactNode, useImperativeHandle, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type Ref} from 'react'
import * as Popover from '@radix-ui/react-popover'
import {ArrowUp, ArrowUpLeft, ArrowUpRight, Check, CheckSquare, ChevronDown, ChevronRight, Eye, FileDiff, FileText, Folder, GitBranch, LoaderCircle, NotebookText, Paperclip, Pencil, Search, Server, ShieldCheck, UsersRound, Waypoints, X} from 'lucide-react'
import {ProviderIcon} from './icons'
import type {Assignment, Kind, Note, Project, Provider, Session, WorkerDraft} from '../../../packages/shared/src/model'
import {names, providers} from '../../../packages/shared/src/model'
import {attach, MAX_INPUT, references} from '../../../packages/shared/src/context'
import {api, ApiError} from './api'
import {assignmentIssue, initialWorkers, MAX_BRIEF, MAX_ROLE, MAX_TEAM_INPUT, MAX_WORKERS, MIN_WORKERS} from '../../../packages/shared/src/team'
import {TeamSetup} from './TeamSetup'
import {MilestoneSetup, defaults} from './MilestoneSetup'
import {Flag} from 'lucide-react'
import './runForm.css'

const PromptEngineer=lazy(()=>import('./PromptEngineer').then(m=>({default:m.PromptEngineer})))
const MAX_PROMPT = 40000
const MAX_NOTES = 50
const kinds: Array<Kind | 'all'> = ['all', 'note', 'task', 'memory']
const kindLabels = {all: 'All', note: 'Notes', task: 'Tasks', memory: 'Memories'} as const

export type RunDraft = {
  prompt: string
  selected: string[]
  provider?: Provider
  openCodeModel: string
  workers?: WorkerDraft[]
  milestone?: true
}

export type RunFormControl = {chooseProvider: (provider: Provider) => void; focus: () => void}

export type RunFormProps = {
  ref?: Ref<RunFormControl>
  project: Project
  notes: Note[]
  sessions?: Session[]
  originalRequest?: string
  canRunChecks?: boolean
  installed: Record<Provider, boolean>
  initialProvider?: Provider
  initialTeam?: {workers:WorkerDraft[]; model:string}
  handoffId?: string
  initialContext: string[]
  onStart: (s: Session) => void
  onError: (s: string) => void
  onChooseFile?: (insert: (snippet: string) => void) => void
  onSetup: () => void
  onExploreSample?: () => void
  onDraftStart?: () => void
  initialPrompt?: string
}

function offered(provider: Provider, installed: Record<Provider, boolean>, remote: boolean) {
  return remote ? provider === 'opencode' : installed[provider]
}

function failMessage(err: unknown) {
  if (err instanceof ApiError || err instanceof Error) return err.message
  return 'Request failed'
}

function isProvider(value: unknown): value is Provider {
  return value === 'codex' || value === 'grok' || value === 'opencode'
}

export function runDraftKey(projectId: string) {
  return 'synapse.run-draft.' + projectId
}

export function initialNotes(selected: string[], requested: string[], notes: Note[]) {
  const valid = new Set(notes.map(note => note.id))
  return [...new Set([...selected, ...requested])].filter(id => valid.has(id))
}

function workerDraft({role,brief,provider}:WorkerDraft):WorkerDraft {
  return {role,brief,...(provider && isProvider(provider) ? {provider} : {})}
}

export function parseRunDraft(raw: string | null): RunDraft | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<RunDraft> & {writable?: unknown}
    if (typeof value.prompt !== 'string' || value.prompt.length > MAX_PROMPT) return null
    if (!Array.isArray(value.selected) || value.selected.length > MAX_NOTES) return null
    if (!value.selected.every(id => typeof id === 'string' && id.length > 0 && id.length <= 128)) return null
    if (value.provider !== undefined && !isProvider(value.provider)) return null
    if (typeof value.openCodeModel !== 'string' || value.openCodeModel.length > 128) return null
    const workers = value.workers
    const hasTeam = Array.isArray(workers) && workers.length >= MIN_WORKERS && workers.length <= MAX_WORKERS &&
      workers.every(w => w && typeof w.role === 'string' && w.role.length <= MAX_ROLE &&
        typeof w.brief === 'string' && w.brief.length <= MAX_BRIEF)
    return {
      ...(value.milestone === true ? {milestone:true} : hasTeam ? {workers: workers.map(workerDraft)} : {}),
      prompt: value.prompt,
      selected: [...new Set(value.selected)],
      provider: value.provider,
      openCodeModel: value.openCodeModel
    }
  } catch {
    return null
  }
}

export function readRunDraft(projectId: string): RunDraft | null {
  try {
    return parseRunDraft(composerStore().getItem(runDraftKey(projectId)))
  } catch {
    return null
  }
}

export function writeRunDraft(projectId: string, draft: RunDraft | null) {
  try {
    if (!draft || (!draft.milestone && !draft.workers && !draft.prompt.trim() && draft.selected.length === 0 && !draft.openCodeModel.trim())) {
      composerStore().removeItem(runDraftKey(projectId))
      return
    }
    composerStore().setItem(runDraftKey(projectId), JSON.stringify({
      prompt: draft.prompt.slice(0, MAX_PROMPT),
      selected: draft.selected.slice(0, MAX_NOTES),
      provider: draft.provider,
      openCodeModel: draft.openCodeModel.slice(0, 128),
      workers: draft.workers?.map(workerDraft),
      milestone: draft.milestone
    }))
  } catch {
    /* private mode or quota */
  }
}

export function filterContextNotes(notes: Note[], query: string, kind: Kind | 'all') {
  const q = query.trim().toLowerCase()
  return notes.filter(note => {
    if (kind !== 'all' && note.kind !== kind) return false
    if (!q) return true
    return note.title.toLowerCase().includes(q)
      || note.path.toLowerCase().includes(q)
      || note.kind.toLowerCase().includes(q)
  })
}

export function appendCodeExcerpt(prompt: string, snippet: string, notes: Note[]) {
  const excerpt = snippet.replace(/^\uFEFF/, '').trim()
  if (!excerpt) return {prompt, rejected: ''}
  const next = prompt.trim() ? prompt.replace(/\s+$/, '') + '\n\n' + excerpt : excerpt
  if (next.length > MAX_PROMPT || attach(next.trim(), notes).length > MAX_INPUT) {
    return {prompt, rejected: 'Use up to 40,000 prompt characters, 50 notes and 80,000 characters in total.'}
  }
  return {prompt: next, rejected: ''}
}

export function isSendShortcut(event: {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey?: boolean
  shiftKey?: boolean
  isComposing?: boolean
  keyCode?: number
}) {
  if (event.isComposing || event.keyCode === 229) return false
  if (event.key !== 'Enter' || event.altKey || event.shiftKey) return false
  return event.ctrlKey || event.metaKey
}

function permissionCopy(provider: Provider | undefined, writable: boolean, remote: boolean) {
  if (!provider) return 'Choose an installed provider before running.'
  if (writable) {
    if (provider === 'codex') return 'Let Codex edit files in this workspace.'
    return 'Use the CLI’s configured permissions for edits.'
  }
  if (provider === 'codex') return 'Inspect project files without requesting edits.'
  if (remote) return 'Remote OpenCode starts in plan mode. Plan mode can still read project files.'
  return 'Explore project files and plan changes.'
}

type Menu = 'agent' | 'access' | 'notes' | 'preview' | 'location'
type Options = {
  label: string
  shown: boolean
  onShow: (open:boolean)=>void
  trigger: ReactNode
  children: ReactNode
  align?: 'start'|'end'|'center'
  anchor?: React.RefObject<HTMLTextAreaElement | null>
  className?: string
  disabled?: boolean
  title?: string
}

function Option({label, shown, onShow, trigger, children, align='start', anchor, className='', disabled, title}: Options) {
  const button = useRef<HTMLButtonElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const wasOpen = useRef(false)
  useLayoutEffect(() => {
    const active = document.activeElement
    // Restore immediately on Escape, Done and option clicks. Waiting for the
    // exit animation can steal focus from the next keystroke or another menu.
    if (wasOpen.current && !shown && (active === document.body || content.current?.contains(active))) {
      button.current?.focus({preventScroll:true})
    }
    // Radix may reuse the mounted portal during a quick reopen. Its mount
    // autofocus event does not fire again in that case.
    if (shown && !wasOpen.current && active === button.current) {
      content.current?.querySelector<HTMLInputElement>('input[type=search]')?.focus({preventScroll:true})
    }
    wasOpen.current = shown
  }, [shown])

  function leaveOnTab(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
    const controls = event.currentTarget.querySelectorAll<HTMLElement>('button:enabled,input:enabled,[tabindex="0"]')
    const edge = controls[event.shiftKey ? 0 : controls.length - 1] ?? event.currentTarget
    if (document.activeElement !== edge) return
    // Continue native Tab order from the trigger instead of looping in the portal.
    button.current?.focus({preventScroll:true})
    onShow(false)
  }
  return <Popover.Root open={shown} onOpenChange={onShow}>
    {anchor && <Popover.Anchor virtualRef={anchor}/>}
    <Popover.Trigger ref={button} className={'compose-option ' + className} disabled={disabled}
      aria-label={label} title={title ?? label} type="button">{trigger}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content ref={content} className={'composer-popover scroll ' + className} aria-label={label} inert={!shown}
        align={align} side={anchor ? 'top' : 'bottom'} sideOffset={7} collisionPadding={14}
        onKeyDown={leaveOnTab}
        onEscapeKeyDown={()=>button.current?.focus({preventScroll:true})}
        onCloseAutoFocus={event=>event.preventDefault()}
        onOpenAutoFocus={event => {
          const root = event.currentTarget
          if (!(root instanceof HTMLElement)) return
          const current = root.querySelector<HTMLElement>('[aria-pressed=true]:not(.run-form-kind), input:checked:not(.note-check), input[type=search]')
          if (current) { event.preventDefault(); current.focus() }
        }}>
        {children}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}

const modelLabel = (provider: Provider, openCodeModel: string) => provider === 'grok'
  ? 'Grok 4.7 · Extra High' : provider === 'opencode' && openCodeModel.trim() ? openCodeModel.trim() : 'Default model'

function useBranch(project: Project) {
  const [branch, setBranch] = useState('')
  useEffect(() => {
    if (project.remote) return
    let stopped = false
    let reading = false
    async function read() {
      if (reading || document.hidden) return
      reading = true
      try {
        const {branch} = await api<{branch: string|null}>('git/' + project.id + '/branch')
        if (!stopped) setBranch(branch ?? '')
      } catch {
        if (!stopped) setBranch('')
      } finally { reading = false }
    }
    void read()
    window.addEventListener('focus', read)
    return () => { stopped = true; window.removeEventListener('focus', read) }
  }, [project.id, project.remote])
  return branch
}

export function RunForm({
  ref,
  project,
  handoffId,
  sessions,
  originalRequest,
  notes,
  installed,
  canRunChecks,
  initialProvider,
  initialContext,
  onStart,
  onError,
  onChooseFile,
  onSetup,
  onExploreSample,
  onDraftStart,
  initialPrompt,
  initialTeam
}: RunFormProps) {
  const remote = Boolean(project.remote)
  const available = useMemo(
    () => providers.filter(p => offered(p, installed, remote)),
    [installed, remote]
  )
  const projectNotes = useMemo(
    () => notes.filter(n => n.projectId === project.id),
    [notes, project.id]
  )
  const draftId = handoffId ? project.id + ':handoff:' + handoffId : project.id
  const [restored] = useState(() => readRunDraft(draftId))
  const uid = useId()
  const promptId = uid + 'prompt'
  const promptHelpId = uid + 'prompt-help'
  const modelId = uid + 'model'
  const filterId = uid + 'filter'
  const previewId = uid + 'preview'
  const errorId = uid + 'error'
  const limitId = uid + 'limit'
  const promptRef = useRef<HTMLTextAreaElement>(null)
  const submitting = useRef(false)
  const attachmentsRef = useRef<Note[]>([])
  const latestPrompt = useRef('')
  const [provider, setProvider] = useState<Provider>(() => {
    const preferred = initialProvider ?? restored?.provider
    return preferred && available.includes(preferred) ? preferred : (available[0] ?? 'codex')
  })
  const current = available.includes(provider) ? provider : available[0]
  const [openCodeModel, setOpenCodeModel] = useState(restored?.openCodeModel ?? initialTeam?.model ?? '')
  const [prompt, setPrompt] = useState(restored?.prompt ?? initialPrompt ?? '')
  const [engineer,setEngineer]=useState(false)
  const reviewed=useRef<string|undefined>(undefined)
  const [selected, setSelected] = useState(() =>
    initialNotes(restored?.selected ?? [], handoffId && restored ? [] : initialContext, projectNotes)
  )
  const [kind, setKind] = useState<Kind | 'all'>('all')
  const [query, setQuery] = useState('')
  const [writeFor, setWriteFor] = useState<Provider>()
  const [mode, setMode] = useState<'solo'|'team'|'milestone'>(remote ? 'solo' :
    restored?.milestone ? 'milestone' : (restored?.workers ?? initialTeam) ? 'team' : 'solo')
  const [allowEdits, setAllowEdits] = useState(false)
  const [autoRepair, setAutoRepair] = useState(false)
  const [limits,setLimits] = useState(defaults)
  const [workers, setWorkers] = useState<Assignment[]>(() =>
    (restored?.workers ?? initialTeam?.workers)?.map(w => ({...w, writable: false})) ?? initialWorkers()
  )
  const team = mode !== 'solo' && !remote
  const milestone = mode === 'milestone' && !remote
  const customTeam = team && !milestone
  const mixed = workers.some(w=>w.provider && w.provider!==current)
  const teamError = customTeam ? assignmentIssue(workers) || (workers.some(w=>w.provider && !installed[w.provider])
    ? 'Choose an installed provider for every worker.' : '') : ''
  const writable = !team && !!current && writeFor === current
  function resetPermissions() {
    setAllowEdits(false)
    setAutoRepair(false)
    setLimits(defaults)
    setWriteFor(undefined)
    setWorkers(prev => prev.some(w => w.writable) ? prev.map(w => ({...w, writable: false})) : prev)
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [draftRestored, setDraftRestored] = useState(() => Boolean(restored && (restored.prompt.trim() || restored.selected.length || restored.workers)))

  const memories = useMemo(()=>memoryIndex(projectNotes,sessions??[],project.id),[projectNotes,sessions,project.id])
  const suggestions = useMemo(()=>recall(memories,prompt,selected),[memories,prompt,selected])
  const original = originalRequest ? 'Original request\n'+originalRequest.slice(0,6000)+(originalRequest.length>6000?'\n[Excerpt ends here]':'') : ''
  const attachments = useMemo(() => projectNotes.filter(n => selected.includes(n.id)), [projectNotes, selected])
  attachmentsRef.current = attachments
  latestPrompt.current = prompt
  const context = attachments.map(n => n.id)
  const preview = useMemo(() => attach(prompt.trim(), attachments), [prompt, attachments])
  const tooLarge = preview.length > (team ? MAX_TEAM_INPUT : MAX_INPUT) || prompt.length > MAX_PROMPT || context.length > MAX_NOTES
  const model = current === 'grok' ? 'grok-4.7' : current === 'opencode' ? openCodeModel.trim() : ''
  const location = remote ? project.remote + ':' + project.remotePath : project.root
  const visibleNotes = useMemo(() => filterContextNotes(projectNotes, query, kind), [projectNotes, query, kind])
  const canAttach = Boolean(onChooseFile) && !remote
  const canSend = Boolean(current && prompt.trim() && !tooLarge && !teamError && !busy && (!milestone || allowEdits))
  const describedBy = [promptHelpId, tooLarge ? limitId : '', error ? errorId : ''].filter(Boolean).join(' ')

  const [menu, setMenu] = useState<Menu>()
  const branch = useBranch(project)
  const isFullPage = Boolean(ref)
  const hasDraft = Boolean(prompt || context.length || writable || team || menu || openCodeModel)
  useEffect(() => {
    if (hasDraft) onDraftStart?.()
  }, [hasDraft, onDraftStart])
  const accessLabel = writable ? 'Write requested' : current === 'codex' ? 'Read only' : 'Plan mode'
  const taskCount = useMemo(() => projectNotes.filter(note => note.kind === 'task' && !note.done).length, [projectNotes])
  const openMenu = (id: Menu) => (open: boolean) => setMenu(previous => open ? id : previous === id ? undefined : previous)

  useLayoutEffect(() => {
    const field = promptRef.current
    if (!field) return
    field.style.height = 'auto'
    field.style.height = field.scrollHeight + 'px'
  }, [prompt])

  function fillSuggestion(text: string) {
    if (latestPrompt.current.trim() || busy) return
    setPrompt(text)
    requestAnimationFrame(() => {
      promptRef.current?.focus()
      promptRef.current?.setSelectionRange(text.length, text.length)
    })
  }

  function pickProvider(next: Provider) {
    if (next === 'opencode') {
      if (current !== next) resetPermissions()
      setProvider(next)
      requestAnimationFrame(() => document.getElementById(modelId)?.focus())
      return
    }
    chooseProvider(next)
  }

  function chooseProvider(next: Provider) {
    if (submitting.current || !available.includes(next)) return
    if (next !== current) resetPermissions()
    setProvider(next)
    setMenu(undefined)
    requestAnimationFrame(() => promptRef.current?.focus())
  }

  useImperativeHandle(ref, () => ({chooseProvider, focus: () => promptRef.current?.focus()}))

  useEffect(() => {
    if (current !== provider) {
      resetPermissions()
      if (current) setProvider(current)
    }
  }, [provider, current])

  useEffect(() => {
    setSelected(prev => prev.filter(id => projectNotes.some(n => n.id === id)))
  }, [projectNotes])

  useEffect(() => {
    // Never truncate an existing draft when adding a note would exceed a limit.
    if (selected.length > MAX_NOTES || prompt.length > MAX_PROMPT || openCodeModel.length > 128) return
    writeRunDraft(draftId, {
      prompt,
      selected,
      provider: current,
      openCodeModel,
      workers: customTeam ? workers : undefined,
      milestone: milestone || undefined,
    })
  }, [draftId, prompt, selected, current, openCodeModel, workers, customTeam, milestone])

  function toggle(id: string) {
    setSelected(prev => {
      if (prev.includes(id)) return prev.filter(x => x !== id)
      if (prev.length >= MAX_NOTES) return prev
      return [...prev, id]
    })
  }

  function discardDraft() {
    writeRunDraft(draftId, null)
    setPrompt(initialPrompt ?? '')
    setSelected(initialNotes([], initialContext, projectNotes))
    setOpenCodeModel(initialTeam?.model ?? '')
    setDraftRestored(false)
    setMode(initialTeam && !remote ? 'team' : 'solo')
    resetPermissions()
    setWorkers(initialTeam?.workers.map(w => ({...w, writable: false})) ?? initialWorkers())
    setWriteFor(undefined)
    promptRef.current?.focus()
  }

  function attachCode() {
    if (busy || !canAttach || !onChooseFile) return
    onDraftStart?.()
    onChooseFile(snippet => {
      const result = appendCodeExcerpt(latestPrompt.current, snippet, attachmentsRef.current)
      setError(result.rejected || '')
      if (!result.rejected) setPrompt(result.prompt)
      requestAnimationFrame(() => promptRef.current?.focus())
    })
  }

  async function start() {
    if(engineer)return
    if(command(prompt)&&reviewed.current!==prompt){setEngineer(true);return}
    if (submitting.current || !canSend || !current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const session = await api<Session>(milestone ? 'milestones' : team ? 'teams' : 'sessions', {
        projectId: project.id,
        context,
        expected: references(attachments),
        prompt: prompt.trim(),
        model,
        provider: current,
        ...(milestone ? {allowEdits, autoRepair,
          ...(canRunChecks && limits.runChecks && {runChecks:true}),
          ...(limits.parallelTests && {parallelTests:true}),
          ...(autoRepair && limits.repairLimit>1 && {repairLimit:limits.repairLimit}),
          ...(limits.runtimeMinutes && {runtimeMinutes:limits.runtimeMinutes}),
          ...(limits.tokenBudget && {tokenBudget:limits.tokenBudget}),
          ...(current==='grok' && limits.retryLimit && {retryLimit:limits.retryLimit})} : team ? {workers} : {writable})
      })
      const pending = readRunDraft(draftId)
      if (pending?.prompt === prompt && pending.provider === current &&
          !!pending.milestone === milestone &&
          JSON.stringify(pending.workers) === JSON.stringify(customTeam ? workers.map(workerDraft) : undefined) &&
          pending.openCodeModel === openCodeModel && JSON.stringify(pending.selected) === JSON.stringify(selected)) {
        writeRunDraft(draftId, null)
      }
      onStart(session)
    } catch (err) {
      const message = failMessage(err)
      setError(message)
      onError(message)
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!menu) void start()
  }

  function onSendKey(e: KeyboardEvent<HTMLElement>) {
    if (menu || !e.currentTarget.contains(e.target as Node)) return
    if (!isSendShortcut({
      key: e.key,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      isComposing: e.nativeEvent.isComposing,
      keyCode: e.nativeEvent.keyCode
    })) return
    e.preventDefault()
    void start()
  }

  return (
    <>
    {engineer&&<Suspense fallback={<span role="status">Opening prompt review…</span>}><PromptEngineer project={project.id} prompt={prompt} provider={current} model={model}
      notes={attachments} sessions={sessions??[]} remote={remote} team={customTeam} close={()=>setEngineer(false)}
      accept={(text,roles,single)=>{
        reviewed.current=text
        resetPermissions()
        if(roles){setWorkers(roles);setMode('team')}
        else if(single)setMode('solo')
        setPrompt(text)
        setEngineer(false)
        requestAnimationFrame(()=>{
          promptRef.current?.focus()
          promptRef.current?.setSelectionRange(0,0)
          if(promptRef.current)promptRef.current.scrollTop=0
        })
      }}/></Suspense>}
    <form className="run-form" onSubmit={onSubmit} onKeyDown={onSendKey} aria-busy={busy}>
      {draftRestored && (
        <div className="run-form-draft">
          <span>{initialTeam ? 'Team draft restored' : handoffId ? 'Unsent handoff restored' : 'Draft restored'}</span>
          <button type="button" className="run-form-discard" disabled={busy} onClick={discardDraft}>
            {initialTeam ? 'Reset team' : handoffId ? 'Reset handoff' : 'Discard draft'}
          </button>
        </div>
      )}
      {original && !prompt.includes(original) && <details className="recall-card">
        <summary>Review original request</summary>
        <pre className="scroll">{original}</pre>
        <button type="button" className="btn sm" disabled={busy || prompt.length+original.length+2>MAX_PROMPT}
          onClick={()=>setPrompt(original+'\n\n'+prompt)}>Include original request</button>
      </details>}
      {suggestions.length>0 && <details className="recall-card">
        <summary>Related memories · {suggestions.length}</summary>
        {suggestions.map(({note,matches,changed})=><div key={note.id}>
          <strong>{note.title}</strong> · matches {matches.slice(0,3).join(', ')}
          {changed && <p>Review first: a newer session reported changes to {changed}.</p>}
          <pre className="scroll">{note.body}</pre>
          <button type="button" className="btn sm" disabled={busy || selected.length>=MAX_NOTES || preview.length+note.body.length>MAX_INPUT}
            onClick={()=>toggle(note.id)}>Attach memory</button>
        </div>)}
      </details>}
      <div className="brief-tools">
      <ProjectPlan key={project.id} project={project.id} notes={projectNotes} selected={selected} disabled={busy} attach={toggle}
        onMilestone={!remote && current ? text=>{
          const next = [prompt,text].filter(Boolean).join('\n\n')
          if (next.length>MAX_PROMPT){setError('Shorten the prompt before inserting this milestone.');return}
          resetPermissions()
          setMode('milestone')
          setPrompt(next)
          promptRef.current?.focus()
        } : undefined}
        insert={text=>{
          const next=[prompt,text].filter(Boolean).join('\n\n')
          if(next.length>MAX_PROMPT){setError('Shorten the prompt before inserting this goal.');return}
          setPrompt(next);promptRef.current?.focus()
        }}/>
      <button type="button" className="engineer-trigger" aria-label="Prompt Engineer" title="Review your prompt and suggest assignments" disabled={busy} onClick={()=>setEngineer(true)}>
        <Sparkles size={14} aria-hidden/><span>Prompt Engineer</span>
      </button>
      </div>
      <div className="run-composer">
        {attachments.length > 0 && (
          <ul className="run-form-chips scroll" aria-label="Selected context">
            {attachments.map(note => (
              <li key={note.id} className="run-form-chip" title={note.path}>
                <FileText size={13} aria-hidden/>
                <span>{note.title || note.path}</span>
                <button type="button" aria-label={'Remove ' + (note.title || note.path)} disabled={busy}
                  onClick={() => toggle(note.id)}><X size={13} aria-hidden/></button>
              </li>
            ))}
          </ul>
        )}
        <textarea
          ref={promptRef}
          id={promptId}
          className="run-form-prompt scroll"
          aria-label="Prompt"
          value={prompt}
          onChange={e => setPrompt(e.target.value)}
          rows={2}
          required
          disabled={busy}
          autoFocus={isFullPage}
          placeholder={milestone ? "What should the team build and how will you know it works?" : team ? "What should the team work on?" : "Ask about code or request edits…"}
          aria-describedby={describedBy}
          aria-invalid={tooLarge || undefined}
        />
        <div className="compose-controls">
          <div className="compose-inputs">
            {canAttach && <button className="compose-option attach-option" type="button" disabled={busy}
              aria-label="Attach code" title="Attach code from a tracked file" onClick={attachCode}>
              <Paperclip size={17} aria-hidden/><span>Code</span>
            </button>}
            <Option label={'Context notes ('+context.length+')'} title="Add notes, tasks or memories" className="notes-option"
              disabled={busy} shown={menu === 'notes'} onShow={openMenu('notes')} anchor={promptRef}
              trigger={<><NotebookText size={16} aria-hidden/><span>Notes</span>{context.length>0 && <b>{context.length}</b>}</>}>
              <div className="context-search">
                <div className="run-form-filter">
                  <Search size={15} aria-hidden/>
                  <input id={filterId} type="search" aria-label="Filter context" value={query}
                    onChange={e=>setQuery(e.target.value)} placeholder="Filter by title or path…" autoComplete="off"/>
                </div>
                <Popover.Close type="button" className="icon" aria-label="Close context"><X size={15}/></Popover.Close>
              </div>
              <div className="run-form-kinds" role="group" aria-label="Context kind">
                {kinds.map(value => (
                  <button key={value} type="button" className="run-form-kind" aria-pressed={kind===value}
                    onClick={()=>setKind(value)}>{kindLabels[value]}</button>
                ))}
              </div>
              <div className="run-form-list scroll" role="group" aria-label="Notes, tasks, and memories">
                {visibleNotes.length === 0 && <p className="run-form-help">{projectNotes.length
                  ? 'No matching notes, tasks, or memories.' : 'No notes in this project.'}</p>}
                {visibleNotes.slice(0,100).map(note => (
                  <label key={note.id} className="run-form-option" title={note.title ? note.title+' · '+note.path : note.path}>
                    <input type="checkbox" className="note-check" checked={selected.includes(note.id)}
                      disabled={busy || (!selected.includes(note.id) && selected.length >= MAX_NOTES)}
                      onChange={() => toggle(note.id)}/>
                    <span><strong>{note.title || note.path}</strong><small>{note.path}</small></span>
                    <small>{note.kind==='task' && note.done ? 'Done' : note.kind}</small>
                  </label>
                ))}
                {visibleNotes.length > 100 && <p className="run-form-help">Showing 100 of {visibleNotes.length}. Refine the filter to see more.</p>}
              </div>
              <div className="composer-popover-foot">
                <span role="status">{context.length} / {MAX_NOTES} selected · Sent in full</span>
                <Popover.Close className="btn sm" type="button">Done</Popover.Close>
              </div>
            </Option>
          </div>
          <div className="compose-options">
            {current && <>
              <Option label={'Agent · '+names[current]+(current==='grok'?' (Grok 4.7)':'')} className="agent-option" align="end"
                title={names[current] + ' · ' + modelLabel(current,openCodeModel)}
                disabled={busy} shown={menu === 'agent'} onShow={openMenu('agent')}
                trigger={<><ProviderIcon provider={current} size={16}/>
                  <span>{current==='grok'?'Grok 4.7':names[current]}</span>
                  <ChevronDown size={13} aria-hidden/></>}>
                <div className="composer-popover-head"><strong>Agent</strong></div>
                <div role="group" aria-label="Provider">
                  {available.map(p => (
                    <button className="agent-choice" key={p} type="button" aria-pressed={p === current}
                      disabled={busy} onClick={() => pickProvider(p)}>
                      <ProviderIcon provider={p} size={18}/>
                      <span><strong>{names[p]}</strong><small>{modelLabel(p,openCodeModel)}</small></span>
                      {p===current && <Check size={16} aria-hidden/>}
                    </button>
                  ))}
                </div>
                {current==='opencode' && <label className="run-form-model" htmlFor={modelId}>
                  Model
                  <input id={modelId} value={openCodeModel} onChange={e => setOpenCodeModel(e.target.value)}
                    placeholder="provider/model" maxLength={128} autoComplete="off" disabled={busy}
                    onKeyDown={e=>{if(e.key==='Enter' && !e.nativeEvent.isComposing){e.preventDefault();chooseProvider('opencode')}}}/>
                </label>}
                <div className="composer-popover-foot">
                  <span>{remote?'Remote projects use OpenCode.':'Installed CLIs for this project'}</span>
                  <Popover.Close type="button" className="btn sm">Done</Popover.Close>
                </div>
              </Option>
              {!team && <Option label={'Permissions · '+accessLabel} className={'access-option'+(writable?' write':'')} align="end"
                disabled={busy} shown={menu === 'access'} onShow={openMenu('access')}
                trigger={<>{writable ? <Pencil size={15} aria-hidden/> : <ShieldCheck size={16} aria-hidden/>}
                  <span>{accessLabel}</span><ChevronDown size={13} aria-hidden/></>}>
                <div className="composer-popover-head"><strong>Permissions</strong></div>
                <div role="group" aria-label="Agent permissions">
                  {[false,true].map(write=><button type="button" key={String(write)} className="agent-choice"
                    aria-pressed={write===writable} onClick={()=>{
                      setWriteFor(write ? current : undefined)
                      setMenu(undefined)
                    }}>
                    {write ? <Pencil size={16} aria-hidden/> : <ShieldCheck size={17} aria-hidden/>}
                    <span><strong>{write?'Request write access':current==='codex'?'Read only':'Plan mode'}</strong>
                    <small>{permissionCopy(current,write,remote)}</small></span>
                    {write===writable && <Check size={16} aria-hidden/>}
                  </button>)}
                </div>
              </Option>}
            </>}
            {!team && <button type="submit" className="run-form-send" disabled={!canSend} aria-label={busy?'Starting…':'Run'}
              title="Run agent (Ctrl+Enter)" aria-keyshortcuts="Control+Enter Meta+Enter">
              {busy ? <LoaderCircle size={18} aria-hidden/> : <ArrowUp size={19} strokeWidth={2.25} aria-hidden/>}
            </button>}
          </div>
        </div>
      </div>
      <div className="composer-foot">
        <Option label={(remote?'Remote':'Local')+(branch?' '+branch:'')+' · Working directory'} title={location} className="location-option" disabled={busy}
          shown={menu === 'location'} onShow={openMenu('location')}
          trigger={<>{remote?<Server size={15} aria-hidden/>:<Folder size={15} aria-hidden/>}
            <span>{remote?'Remote':'Local'}</span>
            {branch && <><GitBranch size={14} aria-hidden/><span className="compose-branch"> {branch}</span></>}
            <ChevronDown size={13} aria-hidden/></>}>
          <div className="run-form-location">
            <strong>Working directory</strong>
            <code>{location}</code>
            {branch && <p><GitBranch size={14} aria-hidden/>{branch}</p>}
          </div>
        </Option>
        {current && !remote && <button type="button" className="compose-option team-option"
          aria-pressed={customTeam} aria-label="Team" disabled={busy}
          title={customTeam ? 'Switch to a single agent' : 'Assign parallel workers and a lead'}
          onClick={() => {
            resetPermissions()
            setMode(customTeam ? 'solo' : 'team')
            setMenu(undefined)
            setError('')
          }}>
          <UsersRound size={15} aria-hidden/><span>Team</span>
        </button>}
        {current && !remote && <button type="button" className="compose-option team-option milestone-option"
          aria-pressed={milestone} aria-label="Milestone" disabled={busy}
          title={milestone ? 'Switch to a single agent' : 'Let a team plan, implement and review a milestone'}
          onClick={()=>{
            resetPermissions()
            setMode(milestone ? 'solo' : 'milestone')
            setMenu(undefined)
            setError('')
          }}>
          <Flag size={15} aria-hidden/><span>Milestone</span>
        </button>}
        <span className="spacer"/>
        {prompt.length >= MAX_PROMPT*.8 && <span className="run-form-count">{prompt.length.toLocaleString()} / {MAX_PROMPT.toLocaleString()}</span>}
        <Option label={team ? "Shared prompt preview" : "Full prompt preview"} className="preview-option" align="end" disabled={busy}
          shown={menu === 'preview'} onShow={openMenu('preview')}
          trigger={<><Eye size={15} aria-hidden/><span>Preview</span></>}>
          <div className="composer-popover-head">
            <strong>{team ? 'Shared prompt preview' : 'Full prompt preview'}</strong>
            <small>{preview.length.toLocaleString()} characters</small>
            <Popover.Close type="button" className="icon" aria-label="Close preview"><X size={15}/></Popover.Close>
          </div>
          <pre id={previewId} tabIndex={0} className="run-form-preview scroll">{preview || 'Write a prompt or attach a note to preview it here.'}</pre>
        </Option>
        <span className="run-form-hint" id={promptHelpId}><kbd>Ctrl</kbd><kbd>Enter</kbd> to run</span>
      </div>
      {customTeam && current && <TeamSetup workers={workers} onChange={setWorkers} provider={current} installed={installed} disabled={busy}/>}
      {milestone && current && <MilestoneSetup canRunChecks={canRunChecks} provider={current} allowed={allowEdits} repair={autoRepair}
        limits={limits} setLimits={setLimits} onAllow={setAllowEdits} onRepair={setAutoRepair} disabled={busy}/>}
      {teamError && <p className="run-form-error" role="alert">{teamError}</p>}
      {writable && current && <p className="compose-warning" role="status">{names[current]} can request edits in this project.</p>}
      {!current && <div className="agent-unavailable">
        <span>No coding agent detected. You can still prepare a draft.</span>
        <button type="button" className="btn sm" onClick={onSetup}>Set up agents</button>
      </div>}
      {tooLarge && <p className="run-form-error" id={limitId} role="alert">
        Use up to 40,000 prompt characters, 50 notes and {team ? '60,000' : '80,000'} characters in total.
      </p>}
      {error && <p className="run-form-error" id={errorId} role="alert">{error}</p>}
      {team && current && <div className="team-submit">
        <span>{milestone ? 'Plan for ' : 'Up to '}{milestone ? 5 + Number(limits.parallelTests) + (autoRepair ? limits.repairLimit*2 : 0)
          + (current==='grok' ? limits.retryLimit * (limits.parallelTests ? 5 : 4) : 0) : workers.length + 1} {customTeam && mixed ? 'turns · Lead: '+names[current] : names[current]+' turns'}{milestone && ' + extra review turns if needed'}</span>
        <button type="submit" className="btn primary" disabled={!canSend}
          title={milestone ? 'Run milestone (Ctrl+Enter)' : 'Run team (Ctrl+Enter)'} aria-keyshortcuts="Control+Enter Meta+Enter">
          {busy ? <LoaderCircle size={16} aria-hidden/> : <ArrowUp size={16} strokeWidth={2.2} aria-hidden/>}
          {busy ? 'Starting…' : milestone ? 'Run milestone' : 'Run team'}
        </button>
      </div>}
      {isFullPage && !team && !prompt.trim() && context.length===0 && (current || onExploreSample) && (
        <div className="composer-suggestions" role="group" aria-label="Prompt starters">
          {onExploreSample ? (
            <button type="button" disabled={busy} onClick={onExploreSample}><Waypoints size={17} aria-hidden/>Explore sample map<ArrowUpRight size={16} aria-hidden/></button>
          ) : <>
            <button type="button" disabled={busy} onClick={()=>fillSuggestion(
              'Review the current changes. Start with correctness issues and missing tests. Include file paths and line numbers for each finding.'
            )}><FileDiff size={16} aria-hidden/>Review changes<ArrowUpLeft size={16} aria-hidden/></button>
            <button type="button" disabled={busy} onClick={()=>fillSuggestion(
              'Explain how this codebase is structured. Trace one request from its entry point to the result and link the key files.'
            )}><Waypoints size={17} aria-hidden/>Explain codebase<ArrowUpLeft size={16} aria-hidden/></button>
          </>}
          {taskCount>0 && <button type="button" disabled={busy} onClick={()=>{
            setKind('task'); setQuery(''); setMenu('notes')
          }}><CheckSquare size={16} aria-hidden/>Start from a task<small aria-hidden>{taskCount} open</small><ChevronRight size={16} aria-hidden/></button>}
        </div>
      )}
    </form>
    </>
  )
}
