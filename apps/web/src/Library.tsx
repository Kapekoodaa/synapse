import {useEffect, useId, useMemo, useRef, useState, type KeyboardEvent} from 'react'
import {ChevronDown, ChevronRight, Plus} from 'lucide-react'
import type {Kind, Note} from '../../../packages/shared/src/model'
import {NodeIcon} from './icons'
import {
  LIBRARY_ROW,
  allScopeLabel,
  clampIndex,
  collectFolders,
  emptyLibraryLabel,
  filterLibrary,
  flattenFolders,
  folderAncestors,
  indexLibrary,
  kindLabel,
  libraryPreview,
  newLabel,
  parentFolder,
  shouldVirtualize,
  visibleWindow,
  type LibrarySort,
  type TaskFilter,
} from './libraryIndex'
import './library.css'

export function Library({kind, notes, onOpen, onNew}: {
  kind: Kind
  notes: Note[]
  onOpen: (id: string) => void
  onNew: () => void
}) {
  const searchId = useId()
  const sortId = useId()
  const statusId = useId()
  const foldersId = useId()
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [folder, setFolder] = useState('')
  const [sort, setSort] = useState<LibrarySort>('recent')
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('all')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [active, setActive] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewHeight, setViewHeight] = useState(0)
  const [foldersOpen, setFoldersOpen] = useState(false)
  const followFocus = useRef(false)

  const label = kindLabel(kind)
  const createLabel = newLabel(kind)
  const indexed = useMemo(() => indexLibrary(notes, kind), [notes, kind])
  const kindNotes = useMemo(() => indexed.map(entry => entry.note), [indexed])
  const folders = useMemo(() => collectFolders(kindNotes), [kindNotes])
  const folderNodes = useMemo(() => flattenFolders(folders, expanded), [folders, expanded])
  const hits = useMemo(
    () => filterLibrary(indexed, {folder, query, taskFilter, sort}),
    [indexed, folder, query, taskFilter, sort],
  )
  const searching = query.trim().length > 0
  const virtual = shouldVirtualize(hits.length)
  const windowed = virtual
    ? visibleWindow(hits.length, scrollTop, viewHeight, LIBRARY_ROW)
    : {start: 0, end: hits.length, padTop: 0, padBottom: 0}
  const visibleHits = hits.slice(windowed.start, windowed.end)
  const activeIndex = clampIndex(active, hits.length)
  const scoped = folder.length > 0 || searching || (kind === 'task' && taskFilter !== 'all')

  useEffect(() => {
    setQuery('')
    setFolder('')
    setSort('recent')
    setTaskFilter('all')
    setExpanded(new Set())
    setActive(0)
    setScrollTop(0)
    setFoldersOpen(false)
    if (listRef.current) listRef.current.scrollTop = 0
  }, [kind])

  useEffect(() => {
    if (folder && !folders.includes(folder)) setFolder('')
  }, [folder, folders])

  useEffect(() => {
    setActive(current => clampIndex(current, hits.length))
  }, [hits.length])

  useEffect(() => {
    const node = listRef.current
    if (!node) return
    const measure = (): void => setViewHeight(node.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!virtual) return
    const node = listRef.current
    if (!node) return
    const top = activeIndex * LIBRARY_ROW
    const bottom = top + LIBRARY_ROW
    if (top < node.scrollTop) node.scrollTop = top
    else if (bottom > node.scrollTop + node.clientHeight) node.scrollTop = bottom - node.clientHeight
  }, [activeIndex, virtual])

  useEffect(() => {
    if (!followFocus.current) return
    const root = listRef.current
    if (!root) return
    const row = root.querySelectorAll<HTMLButtonElement>('button.list-row')[activeIndex - windowed.start]
    if (!row) return
    followFocus.current = false
    row.focus()
  }, [activeIndex, windowed.start, hits])

  function chooseFolder(next: string): void {
    setFolder(next)
    setActive(0)
    setScrollTop(0)
    if (listRef.current) listRef.current.scrollTop = 0
    if (next) {
      setExpanded(current => {
        const copy = new Set(current)
        for (const ancestor of folderAncestors(next)) copy.add(ancestor)
        return copy
      })
    }
  }

  function toggleFolder(path: string): void {
    setExpanded(current => {
      const copy = new Set(current)
      if (copy.has(path)) copy.delete(path)
      else copy.add(path)
      return copy
    })
  }

  function moveActive(delta: number): void {
    if (hits.length === 0) return
    followFocus.current = true
    setActive(current => clampIndex(current + delta, hits.length))
  }

  function openActive(): void {
    const hit = hits[activeIndex]
    if (hit) onOpen(hit.note.id)
  }

  function onSearchKey(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Escape' && query) {
      event.preventDefault()
      setQuery('')
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      followFocus.current = true
      setActive(0)
      const row = listRef.current?.querySelector<HTMLButtonElement>('button.list-row')
      if (row) row.focus()
      else listRef.current?.focus()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      openActive()
    }
  }

  function focusActiveRow(): void {
    followFocus.current = true
    const root = listRef.current
    const row = root?.querySelectorAll<HTMLButtonElement>('button.list-row')[activeIndex - windowed.start]
    if (row) {
      followFocus.current = false
      row.focus()
    }
  }

  function onListKey(event: KeyboardEvent<HTMLDivElement>): void {
    const fromList = event.target === event.currentTarget
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (fromList) focusActiveRow()
      else moveActive(1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (fromList) focusActiveRow()
      else moveActive(-1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      followFocus.current = true
      setActive(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      followFocus.current = true
      setActive(Math.max(0, hits.length - 1))
    } else if (event.key === 'Enter' || event.key === ' ') {
      if (!fromList) return
      event.preventDefault()
      openActive()
    }
  }

  function onPaneKey(event: KeyboardEvent<HTMLDivElement>): void {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      searchRef.current?.focus()
      searchRef.current?.select()
    }
  }

  const crumbs = folder ? ['', ...folderAncestors(folder)] : ['']

  return (
    <div className="list-pane library" data-kind={kind} onKeyDown={onPaneKey}>
      <div className="list-head row">
        <h2>{label}</h2>
        <span className="spacer" />
        <button className="btn sm library-new" type="button" onClick={onNew}>
          <Plus size={14} aria-hidden="true" />
          {createLabel}
        </button>
      </div>

      <div className="library-toolbar">
        <div className="library-search">
          <label htmlFor={searchId}>Search {label.toLowerCase()}</label>
          <input
            ref={searchRef}
            id={searchId}
            type="search"
            value={query}
            autoComplete="off"
            spellCheck={false}
            placeholder="Title, path, or body"
            onChange={event => {
              setQuery(event.target.value)
              setActive(0)
              setScrollTop(0)
              if (listRef.current) listRef.current.scrollTop = 0
            }}
            onKeyDown={onSearchKey}
          />
        </div>
        <div className="library-sort">
          <label htmlFor={sortId}>Sort</label>
          <select
            id={sortId}
            value={sort}
            onChange={event => {
              setSort(event.target.value as LibrarySort)
              setActive(0)
              setScrollTop(0)
              if (listRef.current) listRef.current.scrollTop = 0
            }}
          >
            <option value="recent">Recent</option>
            <option value="name">Name</option>
          </select>
        </div>
        {kind === 'task' && (
          <div className="library-status">
            <label htmlFor={statusId}>Status</label>
            <select
              id={statusId}
              value={taskFilter}
              onChange={event => {
                setTaskFilter(event.target.value as TaskFilter)
                setActive(0)
                setScrollTop(0)
                if (listRef.current) listRef.current.scrollTop = 0
              }}
            >
              <option value="all">All tasks</option>
              <option value="open">Open</option>
              <option value="done">Done</option>
            </select>
          </div>
        )}
      </div>

      {folders.length > 0 && (
        <nav className="library-crumbs" aria-label="Folder path">
          {crumbs.map((crumb, index) => {
            const name = crumb ? crumb.slice(crumb.lastIndexOf('/') + 1) : allScopeLabel(kind)
            const current = crumb === folder
            return (
              <span key={crumb || 'all'} className="library-crumb">
                {index > 0 && <span className="library-crumb-sep" aria-hidden="true">/</span>}
                {current ? (
                  <span aria-current="true">{name}</span>
                ) : (
                  <button type="button" onClick={() => chooseFolder(crumb)}>{name}</button>
                )}
              </span>
            )
          })}
        </nav>
      )}

      <div className={folders.length > 0 ? 'library-body has-folders' : 'library-body'}>
        {folders.length > 0 && (
          <nav className={foldersOpen ? 'library-folders open' : 'library-folders'} aria-label="Folders">
            <button
              className="library-folders-toggle"
              type="button"
              aria-expanded={foldersOpen}
              aria-controls={foldersId}
              onClick={() => setFoldersOpen(open => !open)}
            >
              {foldersOpen
                ? <ChevronDown size={14} aria-hidden="true" />
                : <ChevronRight size={14} aria-hidden="true" />}
              Folders
            </button>
            <div id={foldersId} className="library-folder-list scroll">
              <button
                type="button"
                className={folder === '' ? 'library-folder on' : 'library-folder'}
                aria-current={folder === '' ? 'true' : undefined}
                onClick={() => chooseFolder('')}
              >
                {allScopeLabel(kind)}
              </button>
              {folderNodes.map(node => (
                <div
                  key={node.path}
                  className="library-folder-row"
                  style={{paddingLeft: 8 + node.depth * 12}}
                >
                  {node.hasChildren ? (
                    <button
                      type="button"
                      className="library-folder-twist"
                      aria-expanded={expanded.has(node.path)}
                      aria-label={`${expanded.has(node.path) ? 'Collapse' : 'Expand'} ${node.name}`}
                      onClick={() => toggleFolder(node.path)}
                    >
                      {expanded.has(node.path)
                        ? <ChevronDown size={14} aria-hidden="true" />
                        : <ChevronRight size={14} aria-hidden="true" />}
                    </button>
                  ) : (
                    <span className="library-folder-twist spacer-twist" aria-hidden="true" />
                  )}
                  <button
                    type="button"
                    className={folder === node.path ? 'library-folder on' : 'library-folder'}
                    aria-current={folder === node.path ? 'true' : undefined}
                    onClick={() => chooseFolder(node.path)}
                    onKeyDown={event => {
                      if (event.key === 'ArrowRight' && node.hasChildren) {
                        event.preventDefault()
                        setExpanded(current => new Set(current).add(node.path))
                      } else if (event.key === 'ArrowLeft') {
                        event.preventDefault()
                        if (expanded.has(node.path)) toggleFolder(node.path)
                        else if (parentFolder(node.path)) chooseFolder(parentFolder(node.path))
                      }
                    }}
                  >
                    {node.name}
                  </button>
                </div>
              ))}
            </div>
          </nav>
        )}

        <div
          ref={listRef}
          className={virtual ? 'library-notes scroll virtual' : 'library-notes scroll'}
          tabIndex={0}
          aria-label={label}
          onKeyDown={onListKey}
          onScroll={event => setScrollTop(event.currentTarget.scrollTop)}
        >
          {kindNotes.length === 0 && <div className="empty">{emptyLibraryLabel(kind)}</div>}
          {kindNotes.length > 0 && hits.length === 0 && (
            <div className="empty" role="status">
              {scoped ? `No matching ${label.toLowerCase()}` : emptyLibraryLabel(kind)}
            </div>
          )}
          {windowed.padTop > 0 && <div className="library-pad" style={{height: windowed.padTop}} aria-hidden="true" />}
          {visibleHits.map((hit, offset) => {
            const index = windowed.start + offset
            const note = hit.note
            const selected = index === activeIndex
            const slash = Math.max(note.path.lastIndexOf('/'),note.path.lastIndexOf('\\')) + 1
            const fileName = note.path.slice(slash)
            const matchesTitle = fileName.slice(0,-3) === note.title
            const preview = hit.excerpt || (matchesTitle ? libraryPreview(note) : note.title)
            return (
              <button
                key={note.id}
                type="button"
                title={note.path}
                className={[
                  'list-row',
                  note.done ? 'done' : '',
                  selected ? 'active' : '',
                ].filter(Boolean).join(' ')}
                aria-current={selected ? 'true' : undefined}
                onClick={() => onOpen(note.id)}
                onFocus={() => setActive(index)}
              >
                <span className="library-row-icon" aria-hidden="true">
                  <NodeIcon
                    node={{id: note.id, kind: note.kind, title: note.title, point: {x: 0, y: 0}, projectId: note.projectId}}
                    size={16}
                  />
                </span>
                <span className="library-row-text">
                  <span className="library-row-title">
                    {slash > 0 && <span className="library-dir">{note.path.slice(0,slash)}</span>}
                    <span className="library-stem">{fileName.slice(0,-3)}</span>
                    <span className="library-ext">{fileName.slice(-3)}</span>
                  </span>
                  {preview && <span className={searching ? 'library-row-excerpt' : 'library-row-preview'}>{preview}</span>}
                </span>
                <span className="spacer" />
                {note.kind === 'task' && (
                  <span className="muted library-row-status">{note.done ? 'Done' : 'Open'}</span>
                )}
              </button>
            )
          })}
          {windowed.padBottom > 0 && <div className="library-pad" style={{height: windowed.padBottom}} aria-hidden="true" />}
        </div>
      </div>
    </div>
  )
}
