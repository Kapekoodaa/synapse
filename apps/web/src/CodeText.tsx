import {tokenizeCode} from './codeTokens'
import './codeText.css'

export function CodeText({text, language}: {text: string; language?: string}) {
  const raw = typeof text === 'string' ? text : text == null ? '' : String(text)
  const tokens = tokenizeCode(raw, language)
  if (!tokens.some((token) => token.kind !== 'plain')) return raw
  return (
    <>
      {tokens.map((token, index) =>
        token.kind === 'plain' ? (
          token.text
        ) : (
          <span key={index} className={'code-tok code-tok-' + token.kind}>
            {token.text}
          </span>
        ),
      )}
    </>
  )
}
