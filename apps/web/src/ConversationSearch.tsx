import {useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent} from 'react'
import {ChevronDown, ChevronUp, Search, X} from 'lucide-react'
import type {Entry} from '../../../packages/shared/src/model'
import {
  conversationFindAction,
  conversationFindStatus,
  conversationMatchPosition,
  findSearchableMatches,
  retainConversationMatch,
  sameSearchableConversation,
  searchableConversation,
  stepConversationMatch,
  type SearchableEntry,
} from './findMessages'
import './conversationSearch.css'

export function ConversationSearch({
  entries,
  onMatch,
  onClose,
}: {
  entries: Entry[] | readonly Entry[]
  onMatch: (entryId: number | null) => void
  onClose: () => void
}) {
  const inputId = useId()
  const statusId = useId()
  const rootRef = useRef<HTMLFormElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const onMatchRef = useRef(onMatch)
  const onCloseRef = useRef(onClose)
  const searchableRef = useRef<SearchableEntry[]>([])
  const matchCache = useRef<{query: string; source: SearchableEntry[]; matches: number[]}>({
    query: '',
    source: searchableRef.current,
    matches: [],
  })
  const reported = useRef<number | null | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [anchorId, setAnchorId] = useState<number | null>(null)

  onMatchRef.current = onMatch
  onCloseRef.current = onClose

  const nextSearchable = searchableConversation(entries)
  if (!sameSearchableConversation(searchableRef.current, nextSearchable)) {
    searchableRef.current = nextSearchable
  }
  const searchable = searchableRef.current
  if (matchCache.current.query !== query || matchCache.current.source !== searchable) {
    matchCache.current = {
      query,
      source: searchable,
      matches: findSearchableMatches(searchable, query),
    }
  }
  const matches = matchCache.current.matches
  const currentId = query ? retainConversationMatch(matches, anchorId) : null
  const position = conversationMatchPosition(matches, currentId)
  const status = conversationFindStatus(query, position.current, position.total)
  const canStep = matches.length > 0

  useLayoutEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  useLayoutEffect(() => {
    if (reported.current === currentId) return
    reported.current = currentId
    onMatchRef.current(currentId)
  }, [currentId])

  useLayoutEffect(() => {
    return () => {
      onMatchRef.current(null)
    }
  }, [])

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (event.isComposing || event.keyCode === 229) return
      const root = rootRef.current
      const target = event.target
      if (!root || !(target instanceof Node) || !root.contains(target)) return
      event.preventDefault()
      event.stopPropagation()
      onCloseRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  function updateQuery(next: string) {
    setQuery(next)
    setAnchorId(null)
  }

  function step(direction: 1 | -1) {
    const next = stepConversationMatch(matches, currentId, direction)
    setAnchorId(next)
  }

  function clearQuery() {
    updateQuery('')
    inputRef.current?.focus()
  }

  function close() {
    onCloseRef.current()
  }

  function onFormKey(event: KeyboardEvent<HTMLFormElement>) {
    const action = conversationFindAction({
      key: event.key,
      shiftKey: event.shiftKey,
      isComposing: event.nativeEvent.isComposing,
      keyCode: event.nativeEvent.keyCode,
    })
    if (!action) return
    if (action === 'close') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (event.target !== inputRef.current) return
    event.preventDefault()
    step(action === 'next' ? 1 : -1)
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
  }

  return (
    <form
      ref={rootRef}
      className="conversation-search"
      role="search"
      aria-label="Find in session"
      onKeyDown={onFormKey}
      onSubmit={onSubmit}
    >
      <label className="conversation-search-label" htmlFor={inputId}>
        Find in session
      </label>
      <div className="conversation-search-field">
        <Search size={14} aria-hidden="true" />
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          inputMode="search"
          value={query}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="Find in messages"
          aria-describedby={statusId}
          onChange={event => updateQuery(event.target.value)}
        />
        {query ? (
          <button type="button" className="icon conversation-search-clear" aria-label="Clear query" title="Clear query" onClick={clearQuery}>
            <X size={14} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <div id={statusId} className="conversation-search-status" role="status">
        {query ? (
          <>
            <span className="conversation-search-count" aria-hidden="true">
              {matches.length === 0 ? 'No matches' : `${position.current} / ${position.total}`}
            </span>
            <span className="conversation-search-sr">{status}</span>
          </>
        ) : null}
      </div>
      <div className="conversation-search-nav">
        <button
          type="button"
          className="icon"
          aria-label="Previous match"
          title="Previous match"
          disabled={!canStep}
          onClick={() => step(-1)}
        >
          <ChevronUp size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon"
          aria-label="Next match"
          title="Next match"
          disabled={!canStep}
          onClick={() => step(1)}
        >
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      </div>
      <button type="button" className="btn ghost sm conversation-search-close" onClick={close}>
        Close
      </button>
    </form>
  )
}
