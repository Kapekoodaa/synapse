import {useEffect,useMemo,useState, type FormEvent} from 'react'
import {Archive, ArchiveRestore, Brain, CheckSquare, ChevronRight, FileCode2, FlaskConical, ArrowUpRight, CodeXml, Ellipsis, FileDiff, FileText, GitBranch, Link2, Network, PanelRightClose, Pin, Repeat2, Search, UsersRound, X} from 'lucide-react'
import {active,names,type Note,type Session} from '../../../packages/shared/src/model'
import {ProviderIcon,StatusIcon} from './icons'
import {fileLeaf,recentGroups} from './sessionWorkspace'
import {SessionsLive} from './SessionsLive'
import {api} from './api'

type SelectSession = {onOpen:(id:string)=>void; onManage:(session:Session)=>void}

function sessionSummary(session: Session) {
  const count = session.changedFiles?.length || 0
  if (session.status === 'complete') return count ? count + (count===1?' file':' files') : 'Complete'
  return session.status
}

export function RecentSessions({sessions,currentId,mappedId,onOpen,onManage}:SelectSession & {
  sessions:Session[]; currentId:string; mappedId?:string
}){
  const groups=useMemo(()=>{
    const leads = new Map(sessions.filter(s => s.team?.index === 0 && !s.archived).map(s => [s.id,s]))
    return recentGroups(sessions.filter(s => {
      if (!s.team?.index || s.pinned || s.status === 'waiting' || s.id === currentId || s.id === mappedId) return true
      const lead = leads.get(s.team.leadId)
      return !lead || (active(s) && !lead.team?.phase)
    }))
  },[sessions,currentId,mappedId])
  if(!groups.length)return null
  return <nav className="recent-sessions" aria-label="Project conversations">
    {groups.map(group=><div key={group.label}>
      <div className="rail-caption">{group.label}</div>
      {group.items.map(s=>{
        const current=currentId===s.id
        const title=s.title+' · '+names[s.provider]+' · '+sessionSummary(s)
        return <div className={'recent-item'+(current?' selected':mappedId===s.id?' mapped':'')} key={s.id}>
          <button type="button" className="recent-open" aria-current={current?'page':undefined}
            title={title} aria-label={title} onClick={()=>onOpen(s.id)}>
            {s.status==='complete' ? s.team?.index === 0 ? <UsersRound size={15} aria-label="Team"/> : <ProviderIcon provider={s.provider} size={15}/> : <StatusIcon status={s.status}/>}
            {s.team?.index === 0 && <span className="team-live">Team</span>}
            <span className="recent-copy">{s.title}</span>
          </button>
          <ManageButton session={s} onManage={onManage}/>
        </div>
      })}
    </div>)}
  </nav>
}

function ManageButton({session,onManage}:{session:Session;onManage:(s:Session)=>void}){
  return <button className="icon manage-session" aria-label={'Manage '+session.title} title="Manage session" type="button" onClick={()=>onManage(session)}><Ellipsis size={16}/></button>
}

export function SessionIndex({sessions,streams,onOpen,onManage,onLink}:SelectSession & {
  sessions:Session[]; streams:Record<string,string>;onLink:()=>void
}){
  const [query,setQuery]=useState('')
  const [archived,setArchived]=useState(false)
  const [progress,setProgress]=useState<Record<string,{verified:number;total:number}>>({})
  const [outstanding,setOutstanding]=useState(false)
  const project=sessions[0]?.projectId
  const live=sessions.some(active)
  useEffect(()=>{
    let current=true
    if(project)api<typeof progress>('progress/'+encodeURIComponent(project))
      .then(data=>{if(current)setProgress(data)}).catch(()=>{if(current)setProgress({})})
    return ()=>{current=false}
  },[project,live,sessions.length])
  const rows=useMemo(()=>{
    const q=query.trim().toLowerCase()
    return sessions.filter(s=>!active(s)&&!!s.archived===archived&&
      (!outstanding||progress[s.id]?.verified<progress[s.id]?.total)&&
      (!q||[s.title,names[s.provider],s.status,s.team?.role ?? '',s.team?.brief ?? '',...(s.changedFiles??[])].some(label=>label.toLowerCase().includes(q))))
      .sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||b.updated-a.updated)
  },[sessions,archived,query,outstanding,progress])
  return <div className="list-pane session-index scroll">
    <div className="list-head row">
      <h2>Sessions</h2><span className="spacer"/>
      <button className="btn sm" onClick={onLink}><Link2 size={14}/>Link session</button>
    </div>
    <SessionsLive sessions={sessions} streams={streams} onOpen={onOpen}/>
    {sessions.some(s=>!active(s))&&<>
      <div className="session-filters row">
        <label className="filter-field"><Search size={15}/><input aria-label="Filter session history" type="search" placeholder="Find by title, agent or file" value={query} onChange={e=>setQuery(e.currentTarget.value)}/></label>
        <button className="btn sm" aria-pressed={archived} onClick={()=>setArchived(v=>!v)}><Archive size={14}/>Archived</button>
      </div>
      {(outstanding||Object.keys(progress).length>0)&&<button type="button" className="btn sm" aria-pressed={outstanding} onClick={()=>setOutstanding(!outstanding)}>
        <CheckSquare size={14}/>Outstanding checks
      </button>}
      <h3 className="rail-caption">{archived?'Archive':live?'Earlier sessions':'History'}</h3>
      {rows.length===0&&<div className="empty">{query?'No matching sessions':archived?'No archived sessions':'No earlier sessions'}</div>}
      {rows.map(s=><div key={s.id} className="history-item">
        <button className="list-row" onClick={()=>onOpen(s.id)}>
          {s.team?.index === 0 ? <UsersRound size={16} aria-label="Team"/> : <ProviderIcon provider={s.provider}/>}<span className="history-name">{s.title}</span>
          {s.pinned&&<Pin size={13} aria-label="Pinned"/>}
          {progress[s.id]&&<span className="muted" title="Verified acceptance checks">{progress[s.id].verified}/{progress[s.id].total} checks</span>}
          <span className="spacer"/><span className="muted history-provider">{names[s.provider]}</span>
          <span className={'session-state '+s.status}>{s.status}</span>
          <time dateTime={new Date(s.updated).toISOString()}>{new Date(s.updated).toLocaleDateString(undefined,{month:'short',day:'numeric'})}</time>
        </button>
        <ManageButton session={s} onManage={onManage}/>
      </div>)}
    </>}
  </div>
}

export function ManageSession({session,onSaved}:{session:Session;onSaved:(s:Session)=>void}){
  const [name,setName]=useState(session.title)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  async function save(change:Pick<Partial<Session>,'pinned'|'archived'|'title'>){
    if(busy)return
    setBusy(true);setError('')
    try{onSaved(await api<Session>('sessions/'+session.id+'/organize',change))}
    catch(err){setError(err instanceof Error?err.message:'Could not update this session.');setBusy(false)}
  }
  function submit(e:FormEvent){
    e.preventDefault()
    if(name.trim())void save({title:name.trim()})
  }
  return <form className="form" onSubmit={submit}>
    <label className="field">Session title
      <input value={name} onChange={e=>setName(e.target.value)} maxLength={100} required disabled={busy}/>
    </label>
    <div className="organize-options row">
      <button type="button" className="btn sm" disabled={busy} onClick={()=>void save({pinned:!session.pinned})}>
        <Pin size={15}/>{session.pinned?'Unpin':'Pin'}
      </button>
      <button type="button" className="btn sm" disabled={busy||active(session)} onClick={()=>void save({archived:!session.archived})}>
        {session.archived?<ArchiveRestore size={15}/>:<Archive size={15}/>}{session.archived?'Restore':'Archive'}
      </button>
      <span className="spacer"/>
      <button type="submit" className="btn primary sm" disabled={busy||!name.trim()||name.trim()===session.title}>Rename</button>
    </div>
    <small className="muted">{active(session)?'You can archive this session when it stops.':'Archiving keeps the conversation and its links. Find it again under Sessions → Archived.'}</small>
    {error&&<div role="alert" className="error">{error}</div>}
  </form>
}

type WorkspaceProps={
  session:Session; peers?:Session[]; onReview?:(id:string)=>void; notes:Note[];onOpen:(id:string)=>void;onFile:(path?:string)=>void;onMap:()=>void;onProvider:()=>void
  onManage:(session:Session)=>void;onClose:()=>void;onHandoff:()=>void;canHandoff:boolean;onBrowse?:()=>void
}
export function SessionWorkspace({session,peers=[],onReview,notes,onOpen,onFile,onMap,onProvider,onManage,onClose,onHandoff,canHandoff,onBrowse}:WorkspaceProps){
  const related=useMemo(()=>{
    const attachments=new Set(session.context)
    return notes.filter(n=>attachments.has(n.id)||n.source===session.id)
  },[session,notes])
  const files=session.changedFiles??[]
  const worktrees=peers.filter(s=>s.team?.base)
  return <aside className="session-workspace scroll" aria-label="Session workspace">
    <header className="row"><GitBranch size={16}/><h2>Workspace</h2><span className="spacer"/>
      <ManageButton session={session} onManage={onManage}/>
      <button type="button" className="icon" aria-label="Close workspace panel" onClick={onClose}><PanelRightClose size={16}/></button>
    </header>
    {session.team?.index === 0 && onReview ? <section>
      <div className="row"><h3>Worktrees</h3><span className="rail-count">{worktrees.length}</span></div>
      {worktrees.length ? worktrees.map(s=>
        <button type="button" className="related-path file" key={s.id}
          onClick={() => active(s) ? onOpen(s.id) : onReview(s.id)}>
          <GitBranch size={16}/><span>{s.team?.role}
            <small>{active(s) ? 'Open worker' : 'Review changes'} · {s.team?.base?.slice(0,8)}</small></span>
          <ChevronRight size={14}/>
        </button>
      ) : <p>{session.team.phase === 'preparing' ? 'Preparing assignments…' : 'No separate worktrees in this team.'}</p>}
      <button className="rail-action" onClick={()=>onFile()}><FileDiff size={15}/>Project changes<ArrowUpRight size={14}/></button>
    </section> : <section>
      <div className="row"><h3>{session.team?.base ? 'Worktree files' : 'Reported edits'}</h3><span className="rail-count">{files.length}</span>
        <span className="spacer"/>
        {onBrowse && <button className="icon" title="Browse source" aria-label="Browse source" onClick={onBrowse}><CodeXml size={16}/></button>}
      </div>
      {files.length ? files.map(path=>{
        const isTest=/(^|[/.])(tests?|spec)([/.]|$)/i.test(path)
        const Icon=isTest?FlaskConical:FileCode2
        return <button type="button" key={path} className={'related-path file'+(isTest?' test':'')} onClick={()=>onFile(path)} title={path}>
          <Icon size={16}/><span>{fileLeaf(path)}<small>{path.includes('/')?path.slice(0,path.lastIndexOf('/')):'Project root'}</small></span>
          <ChevronRight size={14}/>
        </button>
      }) : <p>No file edits reported by this session.</p>}
      <button className="rail-action" disabled={!!session.team?.base && active(session)} onClick={()=>onFile()}><FileDiff size={15}/>{session.team?.base ? 'Review worktree' : 'Review changes'}<ArrowUpRight size={14}/></button>
    </section>}
    <section>
      <div className="row"><h3>Linked notes</h3><span className="rail-count">{related.length}</span></div>
      {related.length ? related.map(note=>{
        const Icon=note.kind==='task'?CheckSquare:note.kind==='memory'?Brain:FileText
        return <button key={note.id} type="button" className={'related-path '+note.kind} title={note.path} onClick={()=>onOpen(note.id)}>
          <Icon size={15}/><span>{note.title}{note.source===session.id&&<small>Saved from this session</small>}</span>
          <ChevronRight size={14}/>
        </button>
      }) : <p>Add a note to your next message or save an answer as memory.</p>}
    </section>
    <section className="session-map-section">
      <button className="context-map" type="button" onClick={onMap} aria-label="Connections · Show this session on the project map">
        <span className="row"><Network size={15}/>Connections<span className="spacer"/><ArrowUpRight size={14}/></span>
      </button>
      <SessionMap session={session} peers={peers} notes={related} onOpen={onOpen} onFile={onFile} onMap={onMap} onProvider={onProvider}/>
    </section>
    <section className="handoff-section">
      <button className="rail-action" onClick={onHandoff} disabled={!canHandoff}
        title="Review an editable copy of the last exchange before sending."><Repeat2 size={15}/>Hand off to another agent<ArrowUpRight size={14}/></button>
      {!canHandoff && <p>{active(session)?'Available when this turn ends.':'Waiting for the conversation to load.'}</p>}
    </section>
  </aside>
}

function SessionMap({session,peers=[],notes,onOpen,onFile,onMap,onProvider}: Pick<WorkspaceProps, 'session'|'peers'|'notes'|'onOpen'|'onFile'|'onMap'|'onProvider'>) {
  const sources = (session.changedFiles ?? []).slice(0,3).map(path=>({
    label:fileLeaf(path),kind:'source',title:path,open:()=>onFile(path)
  }))
  const links = notes.slice(0,3).map(note=>({
    label:note.title,kind:note.kind,title:note.path,open:()=>onOpen(note.id)
  }))
  const agent = {
    label:names[session.provider],kind:'agent',title:'Show '+names[session.provider]+' on the map',open:onProvider
  }
  const related = peers.filter(s => !session.team?.index || s.id === session.team.leadId).map(s=>({
    label:s.team?.role ?? s.title,kind:'team',title:s.title,open:()=>onOpen(s.id)
  }))
  const neighbors=[...related,agent,...links.slice(0,1),...sources,...links.slice(1)].slice(0,4)
  const points=[[24,18],[76,18],[24,82],[76,82]]
  if(neighbors.length===1)points[0][0]=50
  if(neighbors.length===3)points[2][0]=50
  return <div className="session-map" role="group" aria-label="Session connections">
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {neighbors.map((node,index)=>{
        const [x,y]=points[index]
        return <path key={index} d={'M50 50 C50 '+y+' '+x+' 50 '+x+' '+y} vectorEffect="non-scaling-stroke"
          fill="none" stroke={node.kind==='agent'?'#998cab':'#778983'} strokeWidth={1.25}/>
      })}
    </svg>
    <button className="link-point center" title={'Show on map · '+session.title} onClick={onMap}>{session.team?.role ?? session.title}</button>
    {neighbors.map((node,index)=><button type="button" key={node.kind+node.title}
      className={'link-point '+node.kind} title={node.title} onClick={node.open}
      style={{left:points[index][0]+'%', top:points[index][1]+'%'}}>{node.label}</button>)}
  </div>
}
