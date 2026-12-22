import {useEffect, useRef, useState} from 'react'
import {Check, Copy} from 'lucide-react'
import {CodeText} from './CodeText'
import {copyPlainText} from './clipboard'

const COPIED_MS = 1600

export function CodeBlock({language, text, variant}: {
  language: string
  text: string
  variant: 'message-body' | 'note-preview'
}) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const request = useRef(0)
  const timer = useRef<number | null>(null)
  const label = language || 'code'
  const copied = status === 'copied'
  const action = copied ? 'Copied' : status === 'failed' ? 'Copy failed' : 'Copy code'

  useEffect(() => {
    setStatus('idle')
    return () => {
      request.current += 1
      if (timer.current !== null) {
        window.clearTimeout(timer.current)
        timer.current = null
      }
    }
  }, [text, language])

  async function copy() {
    const id = ++request.current
    const ok = await copyPlainText(text)
    if (id !== request.current) return
    setStatus(ok ? 'copied' : 'failed')
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
    if (!ok) return
    timer.current = window.setTimeout(() => {
      if (id === request.current) setStatus('idle')
      timer.current = null
    }, COPIED_MS)
  }

  return (
    <figure className={variant + '-code'}>
      <figcaption className={variant + '-code-bar'}>
        <span className={variant + '-lang'}>{label}</span>
        <button
          type="button"
          className={variant + '-copy'}
          aria-label={action + ' ' + label}
          title={action}
          onMouseDown={event => event.preventDefault()}
          onClick={() => void copy()}
        >
          {status === 'failed' ? (
            action
          ) : (
            <>
              <span className="icon-swap" data-swapped={copied} aria-hidden>
                <Copy size={14}/>
                <Check size={14}/>
              </span>
              <span>{action}</span>
            </>
          )}
        </button>
        <span className={variant + '-live'} role="status" aria-live="polite">
          {status === 'idle' ? '' : action}
        </span>
      </figcaption>
      <pre className={variant + '-pre'} tabIndex={0} aria-label={label + ' code'}>
        <code><CodeText text={text} language={language}/></code>
      </pre>
    </figure>
  )
}
