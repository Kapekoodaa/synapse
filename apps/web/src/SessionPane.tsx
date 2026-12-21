import {useEffect,useRef,useState,type FormEvent,type KeyboardEvent} from 'react'
import {Brain,ChevronDown,ExternalLink,Send,Square} from 'lucide-react'
import {active,names,type Entry,type Note,type Session} from '../../../packages/shared/src/model'
import {attach, references, MAX_INPUT} from '../../../packages/shared/src/context'
import {api,ApiError} from './api'

const clock=(t:number)=>new Date(t).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})
const fail=(e:unknown,onError:(s:string)=>void)=>onError(e instanceof ApiError?e.message:e instanceof Error?e.message:'Request failed')
const draftKey=(id:string)=>'synapse-followup:'+id

export function SessionPane({session,events,stream,notes,onError,onMemory,onOpen,onFile}: {session:Session&{changedFiles?:string[]};events:Entry[];stream:string;notes:Note[];onError:(s:string)=>void;onMemory:(body:string)=>void;onOpen:(id:string)=>void;onFile?:(path:string)=>void}){
  const [prompt,setPrompt]=useState(()=>sessionStorage.getItem(draftKey(session.id))??'')
  const [context,setContext]=useState(()=>session.context.filter(id=>notes.some(n=>n.id===id)))
  const [expand,setExpand]=useState(false)
  const [busy,setBusy]=useState(false)
  const scroller=useRef<HTMLDivElement>(null)
  const stick=useRef(true)
  const live=active(session)
  const waiting=session.status==='waiting'
  const resumable=Boolean(session.externalId)
  const locked=busy||live||!resumable
  const lastApproval=[...events].reverse().find(e=>e.type==='approval')
  const pool=notes.filter(n=>n.projectId===session.projectId)
  const selected=pool.filter(n=>context.includes(n.id))
  const preview=attach(prompt.trim(),selected)
  const tooLarge=preview.length>MAX_INPUT || prompt.trim().length>40000 || selected.length>50
  const files=session.changedFiles??[]

  useEffect(()=>{
    const el=scroller.current
    if(el&&stick.current)el.scrollTop=el.scrollHeight
  },[events,stream])

  useEffect(()=>{
    setPrompt(sessionStorage.getItem(draftKey(session.id))??'')
    setContext(session.context.filter(id=>notes.some(n=>n.id===id)))
  },[session.id])

  useEffect(()=>{
    if(!live||busy)return
    const onWin=(e:globalThis.KeyboardEvent)=>{
      if(e.key!=='Escape')return
      e.preventDefault()
      void post('sessions/'+session.id+'/stop',{})
    }
    window.addEventListener('keydown',onWin)
    return ()=>window.removeEventListener('keydown',onWin)
  },[live,busy,session.id])

  function writePrompt(value:string){
    setPrompt(value)
    sessionStorage.setItem(draftKey(session.id),value)
  }

  async function post(path:string,body:unknown){
    if(busy)return
    setBusy(true)
    try{await api(path,body)}
    catch(e){fail(e,onError)}
    finally{setBusy(false)}
  }

  async function send(){
    const text=prompt.trim()
    if(!text||locked||tooLarge)return
    setBusy(true)
    try{
      await api('sessions/'+session.id+'/turn',{prompt:text,context:selected.map(n=>n.id),expected:references(selected)})
      writePrompt('')
    }catch(e){fail(e,onError)}
    finally{setBusy(false)}
  }

  function onKey(e:KeyboardEvent<HTMLTextAreaElement>){
    if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void send()}
  }

  return <div className="session-pane">
    <header className="session-head">
      <div className="row">
        <strong className="session-title">{session.title}</strong>
        <span className="spacer"/>
        <span className={'session-state '+session.status}>{session.status}</span>
      </div>
      <div className="row session-meta">
        <span className="eyebrow">{names[session.provider]}</span>
        <span className="muted">{session.model}</span>
        <span className="muted">{session.location}</span>
        <span className="muted">{session.writable?'Write requested':session.provider==='codex'?'Read only':'Plan mode'}</span>
      </div>
      <div className="muted">{resumable?`Resumable · ${names[session.provider]} ID ${session.externalId}`:live?`Waiting for ${names[session.provider]} session ID`:`Not resumable · no ${names[session.provider]} session ID`}</div>
      {session.status==='error'&&<div className="error">Session ended with an error.</div>}
      {session.context.length>0&&<div className="row session-links">
        <span className="eyebrow">Attached</span>
        {session.context.map(id=>{
          const note=notes.find(n=>n.id===id)
          return note
            ?<button key={id} type="button" className="btn ghost sm" onClick={()=>onOpen(id)}><ExternalLink size={12}/>{note.title}</button>
            :<span key={id} className="muted">Unavailable · {id}</span>
        })}
      </div>}
      {files.length>0&&<div className="row session-links">
        <span className="eyebrow">Changed files</span>
        {files.map(path=>onFile
          ?<button key={path} type="button" className="btn ghost sm" onClick={()=>onFile(path)}>{path}</button>
          :<span key={path} className="muted">{path}</span>)}
      </div>}
    </header>
    <div role="log" aria-label="Session activity" className="scroll session-log" ref={scroller} onScroll={()=>{
      const el=scroller.current
      if(el)stick.current=el.scrollHeight-el.scrollTop-el.clientHeight<72
    }}>
      {events.length===0&&!(live&&stream)&&<div className="empty">No messages yet</div>}
      {events.map(entry=>{
        const approve=waiting&&lastApproval?.id===entry.id
        return <article key={entry.id} className={'session-entry '+entry.type}>
          <div className="row">
            <span className="eyebrow">{entry.type}</span>
            <span className="muted">{clock(entry.time)}</span>
            {entry.type==='agent'&&<><span className="spacer"/><button type="button" className="icon" title="Save as memory" onClick={()=>onMemory(entry.text)}><Brain size={14}/></button></>}
          </div>
          {entry.type==='diff'?<pre className="session-diff">{entry.text}</pre>
            :entry.type==='error'?<div className="error session-text">{entry.text}</div>
            :<div className={entry.type==='tool'?'session-tool session-text':'session-text'}>{entry.text}</div>}
          {approve&&<div className="row session-approve">
            <button type="button" className="btn primary sm" disabled={busy} onClick={()=>void post('sessions/'+session.id+'/approve',{allow:true,entryId:entry.id})}>Allow</button>
            <button type="button" className="btn danger sm" disabled={busy} onClick={()=>void post('sessions/'+session.id+'/approve',{allow:false,entryId:entry.id})}>Deny</button>
          </div>}
        </article>
      })}
      {live&&stream&&<article className="session-entry agent streaming">
        <div className="row"><span className="eyebrow">agent</span><span className="muted">live</span></div>
        <div className="session-text">{stream}</div>
      </article>}
    </div>
    <form className="session-composer" onSubmit={(e:FormEvent)=>{e.preventDefault();void send()}}>
      <button type="button" className="btn ghost sm" onClick={()=>setExpand(v=>!v)}><ChevronDown size={14}/>Next-turn notes ({context.length})</button>
      {expand&&<div className="session-ctx">
        {pool.length===0?<div className="muted">No notes in this project</div>:pool.map(n=><label key={n.id} className="row session-check">
          <input type="checkbox" checked={context.includes(n.id)} disabled={busy} onChange={()=>setContext(c=>c.includes(n.id)?c.filter(id=>id!==n.id):[...c,n.id])}/>
          <span>{n.title}</span>
          <button type="button" className="icon" title="Open" onClick={()=>onOpen(n.id)}><ExternalLink size={12}/></button>
        </label>)}
        <details>
          <summary>Outgoing preview</summary>
          <pre className="session-text">{preview}</pre>
        </details>
      </div>}
      {tooLarge&&<div className="error">Use up to 40,000 prompt characters, 50 notes and 80,000 characters in total.</div>}
      {!live && !resumable && <div className="muted">No provider session ID was returned. Start a new run to continue.</div>}
      {resumable && session.status==='disconnected'&&<div className="muted">Send a message to reconnect this session by ID.</div>}
      {waiting&&<div className="muted">Waiting for approval. Allow, Deny, or cancel with Stop or Escape.</div>}
      <div className="row">
        <textarea value={prompt} onChange={e=>writePrompt(e.target.value)} onKeyDown={onKey} aria-label="Follow up" placeholder={live?'Waiting for the agent…':session.status==='disconnected'?'Reconnect with a follow-up…':'Follow up…'} disabled={locked} rows={2}/>
        {live
          ?<button type="button" className="btn danger" disabled={busy} onClick={()=>void post('sessions/'+session.id+'/stop',{})}><Square size={16}/>Stop</button>
          :<button aria-label="Send follow-up" title="Send follow-up" className="btn primary" type="submit" disabled={locked||tooLarge||!prompt.trim()}><Send size={16}/></button>}
      </div>
    </form>
  </div>
}
