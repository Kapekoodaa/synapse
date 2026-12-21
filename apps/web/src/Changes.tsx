import {useEffect,useMemo,useState} from 'react'
import {FolderGit2,GitBranch,RefreshCw} from 'lucide-react'
import type {Project,Session} from '../../../packages/shared/src/model'
import type {GitInfo} from '../../server/src/git'
import {api,ApiError} from './api'

function tone(line:string){
  if(line.startsWith('+')&&!line.startsWith('+++'))return 'rgba(63,185,80,.16)'
  if(line.startsWith('-')&&!line.startsWith('---'))return 'rgba(248,81,73,.16)'
}
function quotedEnd(text:string,start:number){
  for(let i=start+1;i<text.length;i++){if(text[i]==='\\'){i++;continue}if(text[i]==='"')return i}
  return -1
}
function decodeQuoted(raw:string){
  if(raw.length<2||raw[0]!=='"'||raw[raw.length-1]!=='"')return null
  const bytes:number[]=[]
  for(let i=1;i<raw.length-1;i++){
    if(raw[i]!=='\\'){bytes.push(raw.charCodeAt(i));continue}
    const n=raw[++i]
    if(!n)return null
    if(n>='0'&&n<='7'){
      let oct=n
      if(raw[i+1]>='0'&&raw[i+1]<='7')oct+=raw[++i]
      if(raw[i+1]>='0'&&raw[i+1]<='7')oct+=raw[++i]
      bytes.push(parseInt(oct,8));continue
    }
    const map:Record<string,number>={n:10,t:9,r:13,'"':34,'\\':92,a:7,b:8,f:12,v:11}
    if(map[n]===undefined)return null
    bytes.push(map[n])
  }
  try{return new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(bytes))}catch{return null}
}
function sidePath(value:string){return value.startsWith('a/')||value.startsWith('b/')?value.slice(2):value}
function headerPath(line:string){
  if(!line.startsWith('diff --git '))return null
  const rest=line.slice(11)
  if(rest[0]==='"'){
    const endA=quotedEnd(rest,0)
    if(endA<0)return null
    const after=rest.slice(endA+1).trimStart()
    if(after[0]!=='"')return null
    const endB=quotedEnd(after,0)
    if(endB<0||after.slice(endB+1).trim())return null
    const b=decodeQuoted(after.slice(0,endB+1))
    return b?sidePath(b):null
  }
  if(!rest.startsWith('a/'))return null
  let idx=rest.indexOf(' b/')
  while(idx!==-1){const a=rest.slice(2,idx),b=rest.slice(idx+3);if(a===b)return a;idx=rest.indexOf(' b/',idx+1)}
  const last=rest.lastIndexOf(' b/')
  return last>1?rest.slice(last+3):null
}
function chunks(diff:string){
  if(!diff)return new Map<string,string>()
  const map=new Map<string,string>()
  let path:string|null=null
  let buf:string[]=[]
  const flush=()=>{if(path&&buf.length)map.set(path,buf.join('\n'));path=null;buf=[]}
  for(const line of diff.split('\n')){
    if(line.startsWith('diff --git ')){flush();path=headerPath(line);if(!path)return null;buf=[line]}
    else if(path)buf.push(line)
  }
  flush()
  return map
}
function currentPath(path:string){const at=path.indexOf(' -> ');return at===-1?path:path.slice(at+4)}
function observedFiles(session:Session){return (session as Session&{changedFiles?:string[]}).changedFiles??[]}

export function Changes({project,onError,focusPath,sessions}:{project:Project;onError:(message:string)=>void;focusPath?:string;sessions?:Session[]}){
  const [git,setGit]=useState<GitInfo|null>(null)
  const [ready,setReady]=useState(false)
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [tick,setTick]=useState(0)
  const [picked,setPicked]=useState(focusPath??'')

  useEffect(()=>{setPicked(focusPath??'')},[focusPath])
  useEffect(()=>{
    let live=true
    setLoading(true);setError('')
    api<{git:GitInfo|null}>('git/'+project.id).then(data=>{
      if(!live)return
      setGit(data.git);setReady(true);setLoading(false)
    }).catch(err=>{
      if(!live)return
      const message=err instanceof ApiError?err.message:'Failed to load git status'
      setError(message);onError(message);setLoading(false)
    })
    return()=>{live=false}
  },[project.id,tick])

  const parsed=useMemo(()=>git?chunks(git.diff):null,[git])
  const selected=picked?currentPath(picked):''
  const observed=useMemo(()=>{
    const map=new Map<string,string[]>()
    for(const session of sessions??[]){
      if(session.projectId!==project.id)continue
      for(const path of observedFiles(session)){
        const titles=map.get(path)??[]
        if(!titles.includes(session.title))titles.push(session.title)
        map.set(path,titles)
      }
    }
    return [...map.entries()]
  },[sessions,project.id])
  const untracked=!!git?.files.some(file=>currentPath(file.path)===selected&&file.status.includes('?'))
  const piece=parsed&&selected?parsed.get(selected):undefined
  const shown=piece??git?.diff??''
  const pick=(path:string)=>setPicked(path)

  return <section className="changes" style={{display:'flex',flexDirection:'column',flex:1,width:'100%',height:'100%',minHeight:0,gap:10}}>
    <div className="row"><span className="eyebrow">Changes</span><span className="spacer"/><button className="icon" type="button" title="Refresh" disabled={loading} onClick={()=>setTick(n=>n+1)}><RefreshCw size={16}/></button></div>
    <div className="row muted"><FolderGit2 size={14}/><span>{project.root}</span></div>
    <p className="muted">Local git status and diff for this folder only. Untracked files are listed by name and are not read.</p>
    {project.remote?<p className="muted">This project has a remote. Remote history and other checkouts are out of scope.</p>:null}
    {loading?<p className="muted">Loading git status…</p>:null}
    {error?<p className="error">{error}</p>:null}
    {!loading&&!error&&ready&&!git?<div className="empty">This folder is not a Git repository, or Git is unavailable.</div>:null}
    {!loading&&!error&&git?<>
      <div className="row"><GitBranch size={14}/><strong>{git.branch}</strong></div>
      {selected?<div className="row"><span>Selected {selected}</span><span className="spacer"/><button type="button" onClick={()=>setPicked('')}>Reset</button></div>:null}
      {!git.files.length&&!git.diff&&!observed.length?<div className="empty">No local changes and no session file observations.</div>:<>
        <div className="changes-files scroll" style={{maxHeight:160}}>
          <div className="muted">Working tree</div>
          {git.files.length?git.files.map(file=><button key={file.status+file.path} type="button" className="row" style={{width:'100%',textAlign:'left',background:selected===currentPath(file.path)?'var(--panel)':undefined}} onClick={()=>pick(file.path)}>
            <code>{file.status}</code><span>{file.path}</span>{file.status.includes('?')?<span className="muted">untracked</span>:null}
          </button>):<p className="muted">No preexisting working-tree changes.</p>}
          {sessions?<><div className="muted">Session observations</div>
            {observed.length?observed.map(([path,titles])=><button key={path} type="button" className="row" style={{width:'100%',textAlign:'left',background:selected===currentPath(path)?'var(--panel)':undefined}} onClick={()=>pick(path)}>
              <span>{path}</span><span className="muted">{titles.join(', ')}</span>
            </button>):<p className="muted">No files recorded on sessions for this project.</p>}
          </>:null}
        </div>
        {untracked?<p className="muted">Untracked path {selected}. Names are listed above; file contents are not read and are not included in the diff.</p>:null}
        {selected&&!untracked&&parsed===null?<p className="muted">Could not split the diff by path, including quoted Unicode names. Showing all local changes.</p>:null}
        {selected&&!untracked&&parsed&&!piece?<p className="muted">No path-specific diff for {selected}. Showing all local changes.</p>:null}
        {!untracked&&shown?<div className="changes-diff scroll" style={{flex:1,minHeight:0,fontFamily:'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',fontSize:12,lineHeight:1.45,border:'1px solid var(--line)',borderRadius:8,background:'var(--panel)'}}>
          {shown.split('\n').map((line,i)=><div key={i} className="changes-line" style={{whiteSpace:'pre',padding:'0 10px',background:tone(line)}}>{line||' '}</div>)}
        </div>:!untracked?<p className="muted">No tracked-file diff. Untracked files are listed above and are not included in the diff.</p>:null}
        {git.truncated?<p className="muted">Git output was truncated.</p>:null}
      </>}
    </>:null}
  </section>
}
