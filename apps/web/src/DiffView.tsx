import {useMemo, useState} from 'react'
import {diffRows, type ChangeCount} from './changeStats'
import './changes.css'

export function Counts({stats}: {stats: ChangeCount | null | undefined}) {
  if (!stats) return null
  return (
    <span className="changes-counts" aria-label={`${stats.additions} additions, ${stats.deletions} deletions`}>
      <span className="changes-add">+{stats.additions}</span>
      <span className="changes-del">−{stats.deletions}</span>
    </span>
  )
}

export function DiffView({diff, label, compact=false}: {diff: string; label: string; compact?:boolean}) {
  const [limit, setLimit] = useState(400)
  const rows = useMemo(() => {
    const all = diffRows(diff)
    if (!compact || !all.some(row => row.kind === 'hunk')) return all
    // A selected file already has a title. Keep mode and rename metadata,
    // and never hide source lines which happen to resemble patch headers.
    return all.filter(row=>row.kind!=='meta'||!/^(diff --git |index |--- |\+\+\+ )/.test(row.text))
  }, [diff, compact])
  return (
    <div className="changes-diff scroll" tabIndex={0} role="region" aria-label={label}>
      <div className="changes-lines">
        {rows.slice(0,limit).map((row, i) => {
          if (row.kind === 'meta' || row.kind === 'hunk' || row.kind === 'note') {
            return <div key={i} className={`changes-line is-${row.kind}`}>{row.text || ' '}</div>
          }
          const sign = row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ' '
          const code = row.text.startsWith('+') || row.text.startsWith('-') || row.text.startsWith(' ')
            ? row.text.slice(1)
            : row.text
          const spoken = row.kind === 'add' ? 'Added: ' : row.kind === 'del' ? 'Removed: ' : ''
          return (
            <div key={i} className={`changes-line is-${row.kind}`}>
              <span className="changes-num" aria-hidden="true">{row.oldLine ?? ''}</span>
              <span className="changes-num" aria-hidden="true">{row.newLine ?? ''}</span>
              <span className="changes-sign" aria-hidden="true">{sign}</span>
              <span className="changes-code">{spoken ? <span className="changes-sr">{spoken}</span> : null}{code || ' '}</span>
            </div>
          )
        })}
      </div>
      {rows.length>limit&&<button type="button" className="btn sm more-diff-lines" onClick={()=>setLimit(n=>n+400)}>
        Show {Math.min(400,rows.length-limit)} more lines
      </button>}
    </div>
  )
}
