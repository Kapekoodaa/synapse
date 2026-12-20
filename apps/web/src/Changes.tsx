import {useEffect,useState} from 'react'
import {FolderGit2,GitBranch,RefreshCw} from 'lucide-react'
import type {Project} from '../../../packages/shared/src/model'
import type {GitInfo} from '../../server/src/git'
import {api,ApiError} from './api'

function tone(line:string){
  if(line.startsWith('+')&&!line.startsWith('+++'))return 'rgba(63,185,80,.16)'
  if(line.startsWith('-')&&!line.startsWith('---'))return 'rgba(248,81,73,.16)'
}

export function Changes({project,onError}:{project:Project;onError:(message:string)=>void}){
  const [git,setGit]=useState<GitInfo|null>(null)
  const [ready,setReady]=useState(false)
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [tick,setTick]=useState(0)

  useEffect(()=>{
    let live=true
    setLoading(true)
    setError('')
    api<{git:GitInfo|null}>('git/'+project.id).then(data=>{
      if(!live)return
      setGit(data.git)
      setReady(true)
      setLoading(false)
    }).catch(err=>{
      if(!live)return
      const message=err instanceof ApiError?err.message:'Failed to load git status'
      setError(message)
      onError(message)
      setLoading(false)
    })
    return()=>{live=false}
  },[project.id,tick])

  return <section className="changes" style={{display:'flex',flexDirection:'column',flex:1,width:'100%',height:'100%',minHeight:0,gap:10}}>
    <div className="row">
      <span className="eyebrow">Changes</span>
      <span className="spacer"/>
      <button className="icon" type="button" title="Refresh" disabled={loading} onClick={()=>setTick(n=>n+1)}><RefreshCw size={16}/></button>
    </div>
    <div className="row muted"><FolderGit2 size={14}/><span>{project.root}</span></div>
    {project.remote?<p className="muted">This project has a remote. Only local git status for this folder is available.</p>:null}
    {loading?<p className="muted">Loading git status…</p>:null}
    {error?<p className="error">{error}</p>:null}
    {!loading&&!error&&ready&&!git?<div className="empty">This folder is not a Git repository, or Git is unavailable.</div>:null}
    {!loading&&!error&&git?<>
      <div className="row"><GitBranch size={14}/><strong>{git.branch}</strong></div>
      {!git.files.length&&!git.diff?<div className="empty">No local changes.</div>:<>
        <div className="changes-files scroll" style={{maxHeight:160}}>
          {git.files.map(file=><div key={file.status+file.path} className="row">
            <code>{file.status}</code>
            <span>{file.path}</span>
            {file.status==='??'?<span className="muted">untracked</span>:null}
          </div>)}
        </div>
        {git.diff?<div className="changes-diff scroll" style={{flex:1,minHeight:0,fontFamily:'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',fontSize:12,lineHeight:1.45,border:'1px solid var(--line)',borderRadius:8,background:'var(--panel)'}}>
          {git.diff.split('\n').map((line,i)=><div key={i} className="changes-line" style={{whiteSpace:'pre',padding:'0 10px',background:tone(line)}}>{line||' '}</div>)}
        </div>:<p className="muted">No tracked-file diff. Untracked files are listed above and are not included in the diff.</p>}
        {git.truncated?<p className="muted">Git output was truncated.</p>:null}
      </>}
    </>:null}
  </section>
}
