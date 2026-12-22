import {useMemo, type ReactNode} from 'react'
import {CodeBlock} from './CodeBlock'
import type {Note} from '../../../packages/shared/src/model'
import {parseLinks} from '../../../packages/shared/src/links'
import {indexNotes} from '../../../packages/shared/src/noteIndex'
import {
  parsePreview,
  parsePreviewInlines,
  resolveWikiTarget,
  wikiStatusLabel,
  type Block,
  type Inline,
  type WikiResolution,
} from './notePreviewBlocks'
import './notePreview.css'

export function NotePreview({body, note, notes, onOpen, onUnresolved}: {
  body: string
  note: Note
  notes: Note[]
  onOpen: (id: string) => void
  onUnresolved?: (target: string, status: 'missing' | 'ambiguous') => void
}) {
  const blocks = useMemo(() => parsePreview(body), [body])
  const links = useMemo(() => parseLinks(body), [body])
  const index = useMemo(() => indexNotes(notes), [notes])
  if (!body.trim()) {
    return <div className="note-preview-empty">This note is empty.</div>
  }
  return (
    <article className="note-preview-body">
      {blocks.map((block, i) => (
        <BlockView
          key={i}
          block={block}
          body={body}
          links={links}
          resolve={target => resolveWikiTarget(index, target, note)}
          onOpen={onOpen}
          onUnresolved={onUnresolved}
        />
      ))}
    </article>
  )
}

function BlockView({block, body, links, resolve, onOpen, onUnresolved}: {
  block: Block
  body: string
  links: ReturnType<typeof parseLinks>
  resolve: (target: string) => WikiResolution
  onOpen: (id: string) => void
  onUnresolved?: (target: string, status: 'missing' | 'ambiguous') => void
}) {
  const inlines = (start: number, end: number) => renderInlines(parsePreviewInlines(body, start, end, links), resolve, onOpen, onUnresolved)
  if (block.type === 'heading') {
    const Tag = headingTag(block.level)
    return <Tag className={'note-preview-h note-preview-h' + block.level}>{inlines(block.start, block.end)}</Tag>
  }
  if (block.type === 'list') {
    const items = block.items.map((item, i) => (
      <li key={i} className={item.task ? 'note-preview-task' : undefined}>
        {item.task && (
          <input
            type="checkbox"
            checked={item.checked}
            disabled
            aria-label={item.checked ? 'Completed task' : 'Open task'}
          />
        )}
        <span>{inlines(item.start, item.end)}</span>
      </li>
    ))
    return block.ordered
      ? <ol className="note-preview-list" start={block.start}>{items}</ol>
      : <ul className={'note-preview-list' + (block.items.some(item => item.task) ? ' is-tasks' : '')}>{items}</ul>
  }
  if (block.type === 'code') {
    return <CodeBlock language={block.language} text={block.text} variant="note-preview" />
  }
  if (block.type === 'quote') {
    return (
      <blockquote className="note-preview-quote">
        {block.parts.map((part, i) => (
          <span key={i}>
            {i > 0 ? '\n' : null}
            {inlines(part.start, part.end)}
          </span>
        ))}
      </blockquote>
    )
  }
  if (block.type === 'rule') return <hr className="note-preview-rule" />
  return <p className="note-preview-p">{inlines(block.start, block.end)}</p>
}

function headingTag(level: 1 | 2 | 3 | 4 | 5 | 6): 'h3' | 'h4' | 'h5' | 'h6' {
  if (level <= 1) return 'h3'
  if (level === 2) return 'h4'
  if (level === 3) return 'h5'
  return 'h6'
}

function renderInlines(
  nodes: Inline[],
  resolve: (target: string) => WikiResolution,
  onOpen: (id: string) => void,
  onUnresolved?: (target: string, status: 'missing' | 'ambiguous') => void,
): ReactNode {
  return nodes.map((node, i) => {
    if (node.type === 'code') return <code key={i} className="note-preview-inline">{node.text}</code>
    if (node.type === 'wiki') {
      const hit = resolve(node.target)
      if (hit.status === 'resolved') {
        return (
          <button
            key={i}
            type="button"
            className="note-preview-wiki"
            onClick={() => onOpen(hit.note.id)}
          >
            {node.label}
          </button>
        )
      }
      const status = wikiStatusLabel(hit.status)
      return (
        <button
          key={i}
          type="button"
          className={'note-preview-wiki is-' + hit.status}
          aria-label={node.label + ', ' + status}
          onClick={() => onUnresolved?.(node.target, hit.status)}
        >
          {node.label}
          <span className="note-preview-wiki-status">{status}</span>
        </button>
      )
    }
    return <span key={i}>{node.text}</span>
  })
}
