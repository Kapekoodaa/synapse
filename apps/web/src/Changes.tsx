import {useEffect, useMemo, useRef, useState, type KeyboardEvent} from 'react'
import {Check, Copy, ChevronDown, ChevronLeft, ChevronRight, FileCode2, FolderGit2, GitBranch, RefreshCw} from 'lucide-react'
import type {Project, Session} from '../../../packages/shared/src/model'
import type {GitFile, GitInfo} from '../../server/src/git'
import {api, ApiError} from './api'
import {copyPlainText} from './clipboard'
import {
  canInspectTrackedFile,
  changeStats,
  fileBaseName,
  fileDirName,
  fileStatusLabel,
  isUntrackedStatus,
  type ChangeCount,
} from './changeStats'
import {diffChunks} from './diffChunks'
import {Counts, DiffView} from './DiffView'

type ApplyInfo = {localEdits?:boolean; applyRevision?: string | null; applyMessage?: string; inProject?: boolean; undoRevision?:string;
  verdict?: 'approved'|'changes'|'unverified'|'stale'}

function observedFiles(session: Session) {
  return session.changedFiles ?? []
}

function fileDomId(scope: string, index: number) {
  return `changes-${scope}-${index}`
}

export function Changes({
  project,
  onError,
  focusPath,
  sessions,
  worker,
  projectBusy = false,
  onProjectChanges,
  onInspectFile,
}: {
  project: Project
  onError: (message: string) => void
  focusPath?: string
  sessions?: Session[]
  worker?: Session
  projectBusy?: boolean
  onProjectChanges?: () => void
  onInspectFile?: (path: string) => void
}) {
  const [git, setGit] = useState<GitInfo | null>(null)
  const [review, setReview] = useState<ApplyInfo>({})
  const [applying, setApplying] = useState(false)
  const [lastApplied,setLastApplied]=useState<string>()
  const [ready, setReady] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  const [picked, setPicked] = useState(focusPath ?? '')
  const filesRef = useRef<HTMLDivElement>(null)

  useEffect(() => { setPicked(focusPath ?? '') }, [focusPath])
  useEffect(() => {
    let live = true
    setLoading(true)
    setError('')
    const path = worker ? 'sessions/' + worker.id + '/changes' : 'git/' + project.id
    api<{git: GitInfo | null} & ApplyInfo>(path).then(({git, ...review}) => {
      if (!live) return
      setReview(review)
      setGit(git)
      setReady(true)
      setLoading(false)
    }).catch(err => {
      if (!live) return
      const message = err instanceof ApiError ? err.message : 'Failed to load git status'
      setGit(null)
      setError(message)
      onError(message)
      setLoading(false)
    })
    return () => { live = false }
  }, [project.id, worker?.id, worker?.updated, tick, onError])

  const parsed = useMemo(() => git ? diffChunks(git.diff) : null, [git])
  const selected = picked
  const reports = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const session of sessions ?? []) {
      if (session.projectId !== project.id || session.team?.base) continue
      for (const path of observedFiles(session)) {
        const titles = map.get(path) ?? []
        if (!titles.includes(session.title)) titles.push(session.title)
        map.set(path, titles)
      }
    }
    return map
  }, [sessions, project.id])
  const observed = useMemo(() => {
    const present = new Set(git?.files.map(file => file.path))
    return [...reports].filter(([path])=>!present.has(path))
  }, [reports, git])
  const statsByPath = useMemo(() => {
    const map = new Map<string, ChangeCount | null>()
    if (!parsed) return map
    for (const [path, chunk] of parsed) map.set(path, changeStats(chunk))
    return map
  }, [parsed])
  const selectedFile = git?.files.find(file => file.path === selected)
  const piece = parsed && selected ? parsed.get(selected) : undefined
  const untracked = !!selectedFile && isUntrackedStatus(selectedFile.status) && !(worker && piece)
  const allLabel = worker ? 'All worker changes' : 'All local changes'
  const shown = piece ?? git?.diff ?? ''
  const selectedStats = selected && piece ? statsByPath.get(selected) : (shown ? changeStats(shown) : null)
  const navPaths = useMemo(() => {
    const paths = git?.files.map(file => file.path) ?? []
    for (const [path] of observed) paths.push(path)
    return paths
  }, [git, observed])
  const inspectable = Boolean(onInspectFile && selected && canInspectTrackedFile(selected, selectedFile?.status))

  const pathDetail = [
    selected && fileDirName(selected),
    selectedFile && fileStatusLabel(selectedFile.status),
    selectedFile?.from && 'from ' + selectedFile.from,
  ].filter(Boolean).join(' · ')
  const pick = (path: string) => setPicked(path)
  const refresh = () => setTick(n => n + 1)
  const showAll = () => setPicked('')
  const move = (delta: number, current = selected) => {
    if (!navPaths.length) return
    const selectedIndex = current ? navPaths.indexOf(current) : -1
    const next = selectedIndex < 0
      ? (delta > 0 ? 0 : navPaths.length - 1)
      : (selectedIndex + delta + navPaths.length) % navPaths.length
    const path = navPaths[next]
    if (!path) return
    setPicked(path)
    const restoreFocus = Boolean(filesRef.current?.contains(document.activeElement))
    window.requestAnimationFrame(() => {
      const fileIndex = git?.files.findIndex(file => file.path === path) ?? -1
      const observeIndex = observed.findIndex(([item]) => item === path)
      const id = fileIndex >= 0 ? fileDomId('file', fileIndex) : observeIndex >= 0 ? fileDomId('observe', observeIndex) : ''
      const node = id ? document.getElementById(id) : null
      if (restoreFocus) node?.focus()
      node?.scrollIntoView({block: 'nearest'})
    })
  }

  useEffect(() => {
    if (!selected) return
    const fileIndex = git?.files.findIndex(file => file.path === selected) ?? -1
    const observeIndex = observed.findIndex(([path]) => path === selected)
    const id = fileIndex >= 0 ? fileDomId('file', fileIndex) : observeIndex >= 0 ? fileDomId('observe', observeIndex) : ''
    document.getElementById(id)?.scrollIntoView({block: 'nearest'})
  }, [selected, git, observed])

  function onFileKey(event: KeyboardEvent<HTMLButtonElement>, path: string) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      if (event.key === 'Home') {
        const first = navPaths[0]
        if (first) {
          setPicked(first)
          document.getElementById(fileDomId(git?.files[0]?.path === first ? 'file' : 'observe', 0))?.focus()
        }
        return
      }
      if (event.key === 'End') {
        const last = navPaths[navPaths.length - 1]
        if (!last) return
        setPicked(last)
        const fileIndex = git?.files.findIndex(file => file.path === last) ?? -1
        const observeIndex = observed.findIndex(([item]) => item === last)
        const id = fileIndex >= 0 ? fileDomId('file', fileIndex) : fileDomId('observe', Math.max(observeIndex, 0))
        document.getElementById(id)?.focus()
        return
      }
      move(event.key === 'ArrowDown' ? 1 : -1, path)
      return
    }
    if (event.key === 'Enter' || event.key === ' ') pick(path)
  }

  function onPaneKey(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape' && selected && !document.querySelector('[role="dialog"],[aria-modal="true"]')) {
      event.preventDefault()
      showAll()
    }
  }

  const firstLoad = loading && !ready

  return (
    <section className={worker ? 'changes worker-changes' : 'changes'} aria-labelledby="changes-title" onKeyDown={onPaneKey}>
      <div className="changes-head">
        <h2 id="changes-title">Changes</h2>
        {git ? (
          <span className="changes-branch" title={git.branch}>
            <GitBranch size={14} aria-hidden="true" />
            <strong>{git.branch}</strong>
          </span>
        ) : null}
        <span className="spacer" />
        {selected ? (
          <button className="changes-show-all" type="button" title="Reset" onClick={showAll}>Show all</button>
        ) : null}
        <button
          className="changes-refresh"
          type="button"
          title="Refresh"
          aria-label="Refresh"
          disabled={loading || applying}
          onClick={refresh}
        >
          <RefreshCw size={14} aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>
      <details className="changes-root">
        <summary title={worker?.location ?? project.root}>
          <FolderGit2 size={14} aria-hidden="true" />
          <span>{project.name}</span>
          <span>{worker ? 'Separate worktree' : git ? 'Local repository' : 'Local folder'}</span>
          <ChevronDown size={13} aria-hidden="true" />
        </summary>
        <code>{worker?.location ?? project.root}</code>
        {worker ? <p>Compared with commit {worker.team?.base?.slice(0, 10)}. The worktree remains here after you apply a patch.</p> :
          <p>Untracked files are listed by name only. File preview reads the Git index and excludes unstaged edits.</p>}
        {project.remote && <p>Remote changes and other checkouts are excluded.</p>}
      </details>
      {firstLoad ? <p className="changes-status" role="status">Loading git status…</p> : null}
      {loading && ready ? <p className="changes-status" role="status">Refreshing git status…</p> : null}
      {error ? <p className="changes-error error" role="alert">{error}</p> : null}
      {error ? (
        <button className="changes-action" type="button" onClick={refresh}>Retry</button>
      ) : null}
      {!loading && !error && ready && !git ? <div className="changes-empty empty">This folder is not a Git repository, or Git is unavailable.</div> : null}
      {git && !error && !firstLoad ? (
        !git.files.length && !git.diff && !observed.length && !git.truncated ? (
          <div className="changes-empty empty">{worker ? 'No changes from the base commit.' : 'Working tree clean.'}</div>
        ) : (
          <>
            <div className="changes-body">
              <div className="changes-files scroll" ref={filesRef} role="region" aria-label="Changed files">
                <h3 className="changes-group">Working tree <span>{git.files.length}</span></h3>
                {git.files.length ? git.files.map((file, index) => (
                  <FileButton
                    key={file.status + '\0' + file.path + '\0' + (file.from ?? '')}
                    id={fileDomId('file', index)}
                    file={file}
                    reportedBy={reports.get(file.path)}
                    selected={selected === file.path}
                    stats={!worker && isUntrackedStatus(file.status) ? null : statsByPath.get(file.path)}
                    onPick={pick}
                    onKeyDown={onFileKey}
                  />
                )) : <p className="changes-note">{git.truncated ? 'File list incomplete.' : 'Working tree clean.'}</p>}
                {observed.length > 0 ? (
                  <>
                    <h3 className="changes-group">Other files from sessions <span>{observed.length}</span></h3>
                    {observed.map(([path, titles], index) => (
                      <button
                        key={path}
                        id={fileDomId('observe', index)}
                        type="button"
                        className="changes-observe row"
                        aria-pressed={selected === path}
                        title={path}
                        onClick={() => pick(path)}
                        onKeyDown={event => onFileKey(event, path)}
                      >
                        <span className="changes-observe-text">
                          <span className="changes-observe-path">{fileBaseName(path)}</span>
                          <span className="changes-observe-sessions muted">{[fileDirName(path),titles.join(', ')].filter(Boolean).join(' · ')}</span>
                        </span>
                      </button>
                    ))}
                  </>
                ) : null}
              </div>
              <div className="changes-review">
                <div className="changes-toolbar">
                  <div className="changes-path">
                    {selected ? (
                      <>
                        <strong title={selected}>{fileBaseName(selected)}</strong>
                        {pathDetail && <span className="changes-path-detail muted" title={pathDetail}>{pathDetail}</span>}
                      </>
                    ) : (
                      <strong>{allLabel}</strong>
                    )}
                    <Counts stats={untracked ? null : selectedStats} />
                  </div>
                  <div className="changes-nav">
                    <button type="button" onClick={() => move(-1)} disabled={!navPaths.length} title="Previous file" aria-label="Previous file">
                      <ChevronLeft size={14} aria-hidden="true" />
                      <span>Previous</span>
                    </button>
                    <button type="button" onClick={() => move(1)} disabled={!navPaths.length} title="Next file" aria-label="Next file">
                      <span>Next</span>
                      <ChevronRight size={14} aria-hidden="true" />
                    </button>
                    {inspectable && onInspectFile ? (
                      <button
                        className="changes-action"
                        type="button"
                        title="Preview index copy. Unstaged edits are excluded."
                        aria-label="Preview index copy"
                        onClick={() => onInspectFile(selected)}
                      >
                        <FileCode2 size={14} aria-hidden="true"/>
                        <span>Preview index copy</span>
                      </button>
                    ) : null}
                  </div>
                </div>
                {untracked ? <p className="changes-banner">{worker ? 'This file is excluded from the preview. Copy the worktree path to inspect it locally.' : 'Only the name of this untracked file is available. Stage it in Git to review its contents.'}</p> : null}
                {selected && !untracked && parsed === null ? <p className="changes-banner">Could not split the diff by path, including quoted Unicode names. Showing {allLabel.toLowerCase()}.</p> : null}
                {selected && !untracked && parsed && !piece ? <p className="changes-banner">No path-specific diff for {selected}. Showing {allLabel.toLowerCase()}.</p> : null}
                {!untracked && shown ? (
                  <DiffView key={selected} diff={shown} compact={!!piece} label={selected && piece ? `Diff for ${selected}` : allLabel} />
                ) : !untracked ? (
                  <p className="changes-note">{worker ? 'No text preview available.' : 'No tracked changes to display. Untracked files are listed by name only.'}</p>
                ) : null}
                {git.truncated ? <p className="changes-banner" role="status">{worker ? 'Partial preview. Large, binary or unsupported files may be omitted.' : 'Git output was truncated.'}</p> : null}
              </div>
            </div>
            {worker && <WorkerPatch key={worker.id + review.applyRevision} session={worker} project={project} git={git}
              review={review} projectBusy={projectBusy} justApplied={lastApplied===worker.id}
              refreshReview={applied=>{setLastApplied(applied?worker.id:undefined);refresh()}}
              loading={loading} applying={applying} setApplying={setApplying} onProjectChanges={onProjectChanges}/>}
          </>
        )
      ) : null}
    </section>
  )
}

function WorkerPatch({session, project, git, review, projectBusy, loading, applying, setApplying, onProjectChanges,refreshReview,justApplied}: {
  refreshReview:(applied:boolean)=>void
  justApplied:boolean
  session: Session
  project: Project
  git: GitInfo
  review: ApplyInfo
  projectBusy: boolean
  loading: boolean
  applying: boolean
  setApplying: (busy: boolean) => void
  onProjectChanges?: () => void
}) {
  const [confirm, setConfirm] = useState(false)
  const done=!!review.inProject
  const [copied, setCopied] = useState('')
  const [error, setError] = useState('')
  const {applyMessage, inProject} = review
  const revision=done?review.undoRevision:review.applyRevision
  const action = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const wasConfirming = useRef(false)
  useEffect(() => {
    if (confirm) cancel.current?.focus()
    else if (wasConfirming.current) action.current?.focus()
    wasConfirming.current = confirm
  }, [confirm])
  const count = git.files.length + (git.files.length === 1 ? ' file' : ' files')

  async function copy(value: string, label: string) {
    setError('')
    if (await copyPlainText(value)) setCopied(label)
    else setError('Could not access the clipboard.')
  }
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(''), 1800)
    return () => clearTimeout(timer)
  }, [copied])

  async function apply() {
    if (applying || !revision || loading || projectBusy) return
    setApplying(true)
    setError('')
    try {
      await api('sessions/' + session.id + (done?'/undo':'/apply'), {revision})
      refreshReview(!done)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not apply this patch.')
    } finally {
      setApplying(false)
      setConfirm(false)
    }
  }

  return <div className="worker-patch">
    {review.verdict && !confirm && !inProject && <span className="muted">{{
      approved:'Reviewer approved this patch',
      changes:'Reviewer requested changes',
      unverified:'No verified review',
      stale:'Patch changed since review',
    }[review.verdict]}</span>}
    {error && <div role="alert" className="error">{error}</div>}
    {review.localEdits && <span className="muted">These files also have local edits. Applying the patch will keep them unstaged.</span>}
    {inProject && !confirm ? <>
      <span role="status"><Check size={15} aria-hidden/>{justApplied ? 'Applied ' + count + ' to ' + project.name + ' · Unstaged' : applyMessage}</span>
      {onProjectChanges && <button ref={action} className="btn sm" onClick={onProjectChanges}>Review project</button>}
      {revision && <button className="btn sm" disabled={loading||applying||projectBusy} onClick={()=>setConfirm(true)}>Undo patch</button>}
    </> : confirm ? <>
      <span>{projectBusy ? 'Wait for project sessions to finish.' :
        done ? 'Undo this patch in '+project.name+'? The worker checkout will be kept.' :
        'Apply ' + count + ' to ' + project.name + '? Changes stay unstaged and use the project’s Git line endings.'}</span>
      <button ref={cancel} className="btn ghost sm" onClick={() => setConfirm(false)} disabled={applying}>Cancel</button>
      <button className="btn primary sm" disabled={loading || applying || projectBusy} onClick={() => void apply()}>
        {done ? (applying?'Undoing…':'Confirm undo') : applying ? 'Applying…' : 'Apply to project'}
      </button>
    </> : <>
      <button className="btn ghost sm" onClick={() => void copy(session.location, 'path')}>
        <Copy size={14} aria-hidden/>{copied === 'path' ? 'Path copied' : 'Copy path'}
      </button>
      {git.diff && !git.truncated && <button className="btn ghost sm" disabled={loading} onClick={() => void copy(git.diff, 'patch')}>
        <Copy size={14} aria-hidden/>{copied === 'patch' ? 'Patch copied' : 'Copy patch'}
      </button>}
      {revision && projectBusy && <span>Wait for project sessions to finish before applying.</span>}
      {revision ? <button ref={action} className="btn primary sm" disabled={loading || projectBusy} onClick={() => {setError(''); setConfirm(true)}}>
        Apply {count}
      </button> : <span>{applyMessage || 'Review in Git to bring these changes into the project.'}</span>}
    </>}
  </div>
}

function FileButton({
  id,
  file,
  reportedBy,
  selected,
  stats,
  onPick,
  onKeyDown,
}: {
  id: string
  file: GitFile
  reportedBy?: string[]
  selected: boolean
  stats: ChangeCount | null | undefined
  onPick: (path: string) => void
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, path: string) => void
}) {
  const untracked = isUntrackedStatus(file.status)
  const dir = fileDirName(file.path)
  return (
    <button
      id={id}
      type="button"
      className="changes-file row"
      aria-pressed={selected}
      title={[file.path, file.from && 'From '+file.from, reportedBy?.join(', ')].filter(Boolean).join('\n')}
      onClick={() => onPick(file.path)}
      onKeyDown={event => onKeyDown(event, file.path)}
    >
      <code aria-hidden="true">{file.status}</code>
      <span className="changes-file-text">
        <span className="changes-file-name">{fileBaseName(file.path)}</span>
        <span className="changes-file-sub muted">
          {fileStatusLabel(file.status)}
          {file.from ? ` · from ${file.from}` : ''}
          {dir && ' · '+dir}
          {reportedBy?.length ? ' · '+reportedBy.join(', ') : ''}
        </span>
      </span>
      {!untracked && <Counts stats={stats} />}
    </button>
  )
}
