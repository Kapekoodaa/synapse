import {useMemo, type ReactNode} from 'react'
import {CodeBlock} from './CodeBlock'
import {parseMessage, type Block, type Inline} from './messageBlocks'
import './messageBody.css'

export {copyPlainText} from './clipboard'

export function MessageBody({text}: {text: string}) {
  const blocks = useMemo(() => parseMessage(text), [text])
  return (
    <div className="message-body">
      {blocks.map((block, i) => (
        <BlockView key={i} block={block} />
      ))}
    </div>
  )
}

function BlockView({block}: {block: Block}) {
  if (block.type === 'heading') {
    const Tag = ('h' + block.level) as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
    return <Tag className="message-body-h">{renderInline(block.children)}</Tag>
  }
  if (block.type === 'list') {
    const items = block.items.map((item, i) => <li key={i}>{renderInline(item)}</li>)
    return block.ordered ? (
      <ol className="message-body-list" start={block.start}>
        {items}
      </ol>
    ) : (
      <ul className="message-body-list">{items}</ul>
    )
  }
  if (block.type === 'code') return <CodeBlock language={block.language} text={block.text} variant="message-body" />
  if (block.type === 'quote') return <blockquote className="message-body-quote">{renderInline(block.children)}</blockquote>
  if (block.type === 'rule') return <hr className="message-body-rule" />
  return <p className="message-body-p">{renderInline(block.children)}</p>
}

function renderInline(nodes: Inline[]): ReactNode {
  return nodes.map((node, i) => {
    if (node.type === 'code') return <code key={i} className="message-body-inline">{node.text}</code>
    if (node.type === 'strong') return <strong key={i}>{renderInline(node.children)}</strong>
    return <span key={i}>{node.text}</span>
  })
}
