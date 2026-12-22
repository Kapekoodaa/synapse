import {memo, useMemo, useState, type ReactNode} from 'react'
import {ArrowUpRight, FileCode2, FileDiff, FileText, ListOrdered} from 'lucide-react'
import {changeStats, fileBaseName} from './changeStats'
import {diffChunks} from './diffChunks'
import {Counts, DiffView} from './DiffView'
import './turnDiff.css'

type Props = {text:string; onFile?:(path:string)=>void; worktree:boolean; copy:ReactNode}

// Keep the provider's recorded diff separate from the current checkout.
export const TurnDiff = memo(function TurnDiff({text,onFile,worktree,copy}:Props){
  const [picked,setPicked]=useState('')
  const [raw,setRaw]=useState(false)
  const files=useMemo(()=>text.startsWith('diff --git ')?diffChunks(text):null,[text])
  const paths=useMemo(()=>files?[...files.keys()]:[],[files])
  const selected=paths.includes(picked)?picked:paths[0]
  const shown=selected ? files?.get(selected) ?? text : text
  const stats=useMemo(()=>changeStats(shown),[shown])
  if(!selected)return <><div className="row">Recorded diff<span className="spacer"/>{copy}</div>
    <pre className="session-diff" tabIndex={0} aria-label="Recorded diff">{text}</pre></>
  return <section className="turn-diff" aria-label="Recorded changes">
    <div className="turn-diff-head row">
      <div className="turn-diff-paths scroll row" role="group" aria-label="Files in this diff">
        {paths.map(path=><button type="button" className="turn-diff-path" key={path} title={path}
          aria-label={path} aria-pressed={path===selected} onClick={()=>setPicked(path)}>
          <FileCode2 size={15} aria-hidden/><span>{fileBaseName(path)}</span>
        </button>)}
      </div>
      <Counts stats={stats}/>
      {copy}
      <button className="icon" type="button" aria-pressed={raw} onClick={()=>setRaw(v=>!v)}
        aria-label="Show raw diff" title={raw?'Show line numbers':'Show raw diff'}>
        <span className="icon-swap" data-swapped={raw} aria-hidden><FileText size={16}/><ListOrdered size={16}/></span>
      </button>
    </div>
    {raw ? <pre className="session-diff" tabIndex={0} aria-label={'Recorded diff for '+selected}>{shown}</pre> :
      <DiffView key={selected} diff={shown} label={'Recorded diff for '+selected} compact/>}
    <footer className="row">
      <FileDiff size={14}/><span title={selected}><bdi dir="ltr">{selected}</bdi></span>
      {onFile&&<button type="button" className="btn ghost sm"
        title={worktree ? "Review this path in the worker’s worktree" : "Review the current local Git changes for this path"}
        onClick={()=>onFile(selected)}>{worktree ? 'Worktree' : 'Local changes'}<ArrowUpRight size={14} aria-hidden/></button>}
    </footer>
  </section>
})
