import {CodeText} from './CodeText'
import {copyPlainText} from './clipboard'
import {MAX_CODE_CHARS} from './codeTokens'
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {ArrowLeft, FileCode2, Waypoints} from 'lucide-react'
import {SourceMap} from './SourceMap'
import { api, ApiError } from './api'
import {
  MAX_EXCERPT_CHARS,
  MAX_EXCERPT_LINES,
  PREVIEW_LINE_CAP,
  clampRange,
  excerptBody,
  excerptLimitMessage,
  fileDir,
  fileName,
  formatExcerpt,
  looksBinary,
  normalizeRepoPath,
  parseLineInput,
  previewWindow,
  rangeFromClick,
  searchPaths,
  splitLines,
  uniquePaths,
  type LineRange,
} from './sourceExcerpt'
import './sourcePicker.css'

type FileListResponse = { files: string[]; truncated: boolean }
type FileTextResponse = { path: string; text: string }

function failMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback
}

function isFileList(data: FileListResponse): boolean {
  return Array.isArray(data.files) && data.files.every((file) => typeof file === 'string') && typeof data.truncated === 'boolean'
}

function isFileText(data: FileTextResponse): boolean {
  return typeof data.path === 'string' && typeof data.text === 'string'
}

export function SourcePicker({
  projectId,
  initialPath,
  onInsert,
}: {
  projectId: string
  initialPath?: string
  onInsert?: (snippet: string) => void
}) {
  const searchId = useId()
  const listId = useId()
  const startId = useId()
  const endId = useId()
  const previewId = useId()
  const statusId = useId()
  const warnId = useId()

  const listSeq = useRef(0)
  const fileSeq = useRef(0)
  const insertLock = useRef(false)
  const mapToggle = useRef<HTMLButtonElement>(null)
  const openedInitial = useRef('')
  const searchRef = useRef<HTMLInputElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const [showMap,setShowMap]=useState(false)
  const [trail,setTrail]=useState<{path:string;range:LineRange|null}[]>([])
  const [query, setQuery] = useState('')
  const [files, setFiles] = useState<string[]>([])
  const [truncated, setTruncated] = useState(false)
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState('')
  const [listReady, setListReady] = useState(false)
  const [loadedProject, setLoadedProject] = useState('')
  const [hit, setHit] = useState(0)
  const [reload, setReload] = useState(0)

  const [openPath, setOpenPath] = useState('')
  const [fileText, setFileText] = useState<string | null>(null)
  const [fileLoading, setFileLoading] = useState(false)
  const [fileError, setFileError] = useState('')
  const [missingInitial, setMissingInitial] = useState('')
  const [showPreview, setShowPreview] = useState(false)

  const [anchor, setAnchor] = useState(1)
  const [range, setRange] = useState<LineRange | null>(null)
  const [startDraft, setStartDraft] = useState('1')
  const [endDraft, setEndDraft] = useState('1')

  const [actionError, setActionError] = useState('')
  const [status, setStatus] = useState('')
  const copyRequest = useRef(0)
  useEffect(() => {
    setStatus('')
    return () => {copyRequest.current++}
  }, [range,openPath,showPreview])

  const lines = useMemo(() => (fileText === null ? [] : splitLines(fileText)), [fileText])
  const search = useMemo(() => searchPaths(files, query), [files, query])
  const windowRange = useMemo(() => previewWindow(lines.length, range), [lines.length, range])
  const selectedBody = range ? excerptBody(lines, range.start, range.end) : ''
  const limitMessage = range ? excerptLimitMessage(selectedBody, range.start, range.end) : null
  const canExcerpt = !!range && !fileLoading && !fileError && fileText !== null && !limitMessage && lines.length > 0

  useEffect(() => {
    searchRef.current?.focus({preventScroll:true})
    setQuery('')
    setTrail([])
    setShowMap(false)
    setFiles([])
    setTruncated(false)
    setListError('')
    setListReady(false)
    setLoadedProject('')
    setHit(0)
    openedInitial.current = ''
    setOpenPath('')
    setFileText(null)
    setFileError('')
    setMissingInitial('')
    setShowPreview(false)
    setRange(null)
    setActionError('')
    setStatus('')
    fileSeq.current += 1

    if (!projectId) {
      setListLoading(false)
      setListError('No project selected.')
      return
    }

    const seq = ++listSeq.current
    setListLoading(true)
    api<FileListResponse>('code/' + projectId)
      .then((data) => {
        if (seq !== listSeq.current) return
        if (!isFileList(data)) {
          setListError('The tracked file list was not readable.')
          setListLoading(false)
          return
        }
        setFiles(uniquePaths(data.files))
        setTruncated(data.truncated)
        setLoadedProject(projectId)
        setListReady(true)
        setListLoading(false)
      })
      .catch((err: unknown) => {
        if (seq !== listSeq.current) return
        setListError(failMessage(err, 'Failed to load tracked files.'))
        setListLoading(false)
      })

    return () => {
      listSeq.current += 1
      fileSeq.current += 1
    }
  }, [projectId, reload])

  useEffect(() => {
    setHit(0)
  }, [query, files])

  useEffect(() => {
    if (!listReady || !projectId || loadedProject !== projectId) return
    const wanted = initialPath ? normalizeRepoPath(initialPath) : ''
    if (!wanted) return
    const key = `${projectId}\0${wanted}\0${reload}`
    if (openedInitial.current === key) return
    openedInitial.current = key
    if (files.includes(wanted)) {
      void openFile(wanted, { fromInitial: true })
      return
    }
    void openFile(wanted, { fromInitial: true, allowMissing: true })
  }, [listReady, loadedProject, projectId, initialPath, files, reload])

  useEffect(() => {
    if (!range) return
    setStartDraft(String(range.start))
    setEndDraft(String(range.end))
  }, [range])

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('.sp-hit.active')
    active?.scrollIntoView({ block: 'nearest' })
  }, [hit, search.paths])

  async function openFile(path: string, options?: { fromInitial?: boolean; allowMissing?: boolean; fromMap?:boolean; returning?:LineRange|null }) {
    const wanted = normalizeRepoPath(path)
    if (!wanted || !projectId) return
    const seq = ++fileSeq.current
    if(!options?.fromMap)setTrail([])
    setShowMap(false)
    setOpenPath(wanted)
    setShowPreview(true)
    const initiator=document.activeElement
    setFileLoading(true)
    setFileError('')
    setFileText(null)
    setRange(null)
    setActionError('')
    setStatus('')
    if (!options?.fromInitial) setMissingInitial('')

    try {
      const data = await api<FileTextResponse>('code/' + projectId, { path: wanted })
      if (seq !== fileSeq.current) return
      if (!isFileText(data)) {
        setFileError('The file contents were not readable.')
        setFileLoading(false)
        return
      }
      if (looksBinary(data.text)) {
        setFileError('This file is not readable as text.')
        setFileLoading(false)
        return
      }
      const nextLines = splitLines(data.text)
      setOpenPath(normalizeRepoPath(data.path) || wanted)
      setFileText(data.text)
      setFileLoading(false)
      setMissingInitial('')
      if (nextLines.length) {
        const previous=options?.returning
        const selection=previous ? clampRange(previous.start,previous.end,nextLines.length) : null
        setAnchor(selection?.start??1)
        setRange(selection??{ start: 1, end: 1 })
      }
      if(options?.returning)setShowMap(true)
      requestAnimationFrame(()=>{
        if(seq!==fileSeq.current || (initiator!==document.activeElement && document.activeElement!==document.body))return
        if(options?.returning){mapToggle.current?.focus();return}
        const el=previewRef.current
        if(el){el.scrollTop=0;el.focus({preventScroll:true})}
      })
    } catch (err: unknown) {
      if (seq !== fileSeq.current) return
      const message = failMessage(err, 'Failed to load this file.')
      setFileLoading(false)
      if (options?.allowMissing) {
        setMissingInitial(wanted)
        setFileError('')
        setShowPreview(false)
        setOpenPath('')
        return
      }
      setFileError(message)
    }
  }

  function selectLine(line: number, extend: boolean) {
    const next = rangeFromClick(extend ? anchor : line, line, extend, lines.length)
    if (!next) return
    if (!extend) setAnchor(line)
    setRange(next)
    setActionError('')
  }

  function applyInputs() {
    const next = clampRange(
      parseLineInput(startDraft, range?.start ?? 1, lines.length),
      parseLineInput(endDraft, range?.end ?? 1, lines.length),
      lines.length,
    )
    setRange(next)
    if (next) setAnchor(next.start)
    setActionError('')
  }

  function moveHit(delta: number) {
    if (!search.paths.length) return
    setHit((current) => Math.min(search.paths.length - 1, Math.max(0, current + delta)))
  }

  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if(event.nativeEvent.isComposing)return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveHit(1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveHit(-1)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const path = search.paths[hit]
      if (path) void openFile(path)
    }
  }

  function onListKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveHit(1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveHit(-1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      setHit(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      setHit(Math.max(0, search.paths.length - 1))
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      const path = search.paths[hit]
      if (path) void openFile(path)
    }
  }

  function onGutterKey(event: KeyboardEvent<HTMLButtonElement>, line: number) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = event.key === 'ArrowDown' ? line + 1 : line - 1
      if (next < 1 || next > lines.length) return
      selectLine(next, event.shiftKey)
      const button = previewRef.current?.querySelector<HTMLButtonElement>(`[data-line="${next}"]`)
      button?.focus()
    }
  }

  async function copySelection() {
    if (!range || !canExcerpt) {
      setActionError(limitMessage ?? 'Select a line range to copy.')
      return
    }
    const request = ++copyRequest.current
    const ok = await copyPlainText(selectedBody)
    if (request !== copyRequest.current) return
    if (ok) {
      setActionError('')
      setStatus(`Copied lines ${range.start}–${range.end}.`)
    } else {
      setStatus('')
      setActionError('Could not copy to the clipboard.')
    }
  }

  function insertExcerpt() {
    if (!onInsert || insertLock.current) return
    if (!range || !canExcerpt) {
      setActionError(limitMessage ?? 'Select a line range to insert.')
      return
    }
    insertLock.current = true
    onInsert(formatExcerpt(openPath, range.start, range.end, selectedBody))
  }

  function backToFiles() {
    setShowPreview(false)
    setShowMap(false)
    setTrail([])
    setStatus('')
    queueMicrotask(() => searchRef.current?.focus())
  }

  const activeId = search.paths[hit] ? `${listId}-${hit}` : undefined
  const resultLabel = listLoading
    ? 'Loading tracked files…'
    : listError
      ? listError
      : search.paths.length
        ? `${search.matched} matching file${search.matched === 1 ? '' : 's'}`
        : query.trim()
          ? 'No matching files.'
          : 'No tracked files in the Git index.'

  return (
    <div className={`source-picker${showPreview ? ' preview-open' : ''}`}>
      <div className="sp-toolbar">
        <label className="sp-search-label" htmlFor={searchId}>
          Search files
        </label>
        <input
          ref={searchRef}
          id={searchId}
          className="sp-search"
          type="search"
          role="combobox"
          aria-expanded={search.paths.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          autoComplete="off"
          spellCheck={false}
          placeholder="Filter by path"
          value={query}
          onChange={(event) => {setQuery(event.target.value); setShowPreview(false)}}
          onKeyDown={onSearchKey}
        />
        <button className="sp-btn" type="button" onClick={() => setReload((n) => n + 1)} disabled={listLoading || !projectId}>
          Refresh
        </button>
      </div>

      <p className="sp-warn" id={warnId}>
        Index only. Unstaged and untracked files are excluded. Check for secrets before sharing.
      </p>

      {truncated ? (
        <p className="sp-note">The tracked file list is truncated. Search only covers the returned paths.</p>
      ) : null}
      {missingInitial ? (
        <p className="sp-note" role="alert">
          {missingInitial} is not available in the tracked Git index.
        </p>
      ) : null}

      <div className="sp-body">
        <div className="sp-list-pane">
          <div className="sp-pane-head">
            <span>Tracked files</span>
            <span className="sp-muted">
              {listReady
                ? query.trim()
                  ? `${search.matched} of ${files.length}`
                  : files.length
                : '—'}
            </span>
          </div>
          <div
            ref={listRef}
            id={listId}
            className="sp-list"
            role="listbox"
            tabIndex={0}
            aria-label="Tracked files"
            aria-activedescendant={activeId}
            onKeyDown={onListKey}
          >
            {!search.paths.length && (
              <div role="option" aria-selected={false} aria-disabled="true" className={'sp-empty'+(listError?' sp-error':'')}>{resultLabel}</div>
            )}
            {search.paths.map((path, index) => {
              const dir = fileDir(path)
              return (
                <button
                  key={path}
                  id={`${listId}-${index}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={path === openPath}
                  className={index === hit ? 'sp-hit active' : 'sp-hit'}
                  title={path}
                  onMouseEnter={() => setHit(index)}
                  onClick={() => {
                    setHit(index)
                    void openFile(path)
                  }}
                >
                  <span className="sp-name">{fileName(path)}</span>
                  <span className="sp-dir">{dir || 'Project root'}</span>
                </button>
              )
            })}
          </div>
          {search.more ? <p className="sp-note">Showing the first {search.paths.length} matches. Narrow the search to see more.</p> : null}
        </div>

        <div className="sp-preview-pane">
          <div className="sp-pane-head">
            <button className="sp-back" type="button" onClick={backToFiles}>
              Back to files
            </button>
            {trail.length>0&&<button type="button" className="icon" aria-label="Previous file" title={trail.at(-1)?.path} onClick={()=>{
              const previous=trail.at(-1)
              if(!previous)return
              setTrail(items=>items.slice(0,-1))
              void openFile(previous.path,{fromMap:true,returning:previous.range})
            }}><ArrowLeft size={15}/></button>}
            <span className="sp-path" title={openPath || undefined}>
              {openPath ? (
                <>
                  {fileDir(openPath) && <span className="sp-dir"><bdi dir="ltr">{fileDir(openPath)}/</bdi></span>}
                  <span className="sp-file">{fileName(openPath)}</span>
                </>
              ) : 'No file selected'}
            </span>
            <span className="sp-spacer"/>
            {openPath&&fileText!==null&&<button ref={mapToggle} className="sp-btn sp-map" type="button" onClick={()=>setShowMap(v=>!v)}>
              {showMap?<><FileCode2 size={15} aria-hidden="true"/>Code</>:<><Waypoints size={15} aria-hidden="true"/>Code map</>}
            </button>}
          </div>

          {showMap && fileText!==null ? <SourceMap key={openPath} path={openPath} text={fileText} files={files}
            onReturn={()=>{setShowMap(false);mapToggle.current?.focus()}} onSelect={path=>{
              setTrail(current=>[...current.slice(-11),{path:openPath,range}])
              const index=search.paths.indexOf(path)
              if(index>=0)setHit(index)
              void openFile(path,{fromMap:true})
            }}/> : <>

          {openPath && fileText !== null && lines.length > 0 ? (
            <div className="sp-range">
              <label htmlFor={startId}>
                Start
                <input
                  id={startId}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={lines.length}
                  value={startDraft}
                  onChange={(event) => setStartDraft(event.target.value)}
                  onBlur={applyInputs}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      applyInputs()
                    }
                  }}
                />
              </label>
              <label htmlFor={endId}>
                End
                <input
                  id={endId}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={lines.length}
                  value={endDraft}
                  onChange={(event) => setEndDraft(event.target.value)}
                  onBlur={applyInputs}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      applyInputs()
                    }
                  }}
                />
              </label>
              <span className="sp-muted">
                {range ? `Lines ${range.start}–${range.end}` : 'No range'}
              </span>
              {onInsert ? (
                <span className="sp-muted sp-limit">
                  Up to {MAX_EXCERPT_LINES} lines, {MAX_EXCERPT_CHARS.toLocaleString()} characters
                </span>
              ) : null}
              <span className="sp-spacer" />
              <button className="sp-btn" type="button" onClick={() => void copySelection()} disabled={!canExcerpt}>
                Copy selection
              </button>
              {onInsert ? (
                <button className="sp-btn sp-primary" type="button" onClick={insertExcerpt} disabled={!canExcerpt}>
                  Insert excerpt
                </button>
              ) : null}
            </div>
          ) : null}

          {limitMessage ? <p className="sp-note sp-error">{limitMessage}</p> : null}
          {actionError ? (
            <p className="sp-note sp-error" role="alert">
              {actionError}
            </p>
          ) : null}

          <div
            ref={previewRef}
            id={previewId}
            className="sp-preview"
            tabIndex={0}
            role="region"
            aria-label={openPath ? `Preview of ${openPath}` : 'File preview'}
            aria-describedby={warnId}
          >
            {!openPath && !fileLoading ? <div className="sp-empty">Select a tracked file to preview its index contents.</div> : null}
            {fileLoading ? <div className="sp-empty" role="status">Loading file…</div> : null}
            {fileError ? <div className="sp-empty sp-error" role="alert">{fileError}</div> : null}
            {!fileLoading && !fileError && fileText !== null && lines.length === 0 ? (
              <div className="sp-empty">This file is empty.</div>
            ) : null}
            {!fileLoading && !fileError && fileText !== null && windowRange
              ? lines.slice(windowRange.start - 1, windowRange.end).map((text, offset) => {
                  const line = windowRange.start + offset
                  const selected = !!range && line >= range.start && line <= range.end
                  return (
                    <div key={line} className={selected ? 'sp-line selected' : 'sp-line'}>
                      <button
                        type="button"
                        className="sp-gutter"
                        tabIndex={line===range?.end?0:-1}
                        data-line={line}
                        aria-label={`Select line ${line}`}
                        aria-pressed={selected}
                        onClick={(event) => selectLine(line, event.shiftKey)}
                        onKeyDown={(event) => onGutterKey(event, line)}
                      >
                        {line}
                      </button>
                      <code className="sp-code">{fileText.length <= MAX_CODE_CHARS ? <CodeText text={text || ' '} language={openPath}/> : text || ' '}</code>
                    </div>
                  )
                })
              : null}
          </div>
          {lines.length > PREVIEW_LINE_CAP ? (
            <p className="sp-note">
              Preview shows {PREVIEW_LINE_CAP} lines around the selection. Use Start and End to move through the rest of the file.
            </p>
          ) : null}
          </>}
        </div>
      </div>

      <div className={`sp-status${status ? ' has-status' : ''}`} id={statusId} role="status">
        {status || resultLabel}
      </div>
    </div>
  )
}
