import {useEffect, useId, useRef, useState} from 'react'
import type {FormEvent, RefObject} from 'react'
import {FolderOpen,Server} from 'lucide-react'
import type {Project} from '../../../packages/shared/src/model'
import {isRemotePath,isSshHost} from '../../../packages/shared/src/model'
import {isLocalAbsolute,isWindowsHost,localDirectoryHelp,localDirectoryPlaceholder} from '../../../packages/shared/src/paths'
import {api,ApiError} from './api'
import './projectForm.css'

type Field='name'|'description'|'root'|'vault'|'remote'|'remotePath'
type DropTarget='root'|'vault'

const FOLDER_DROP_EVENT='synapse-project-folder-drop'
const PICK_ERROR_LIMIT=180

function windowsClient(){
  return typeof navigator!=='undefined'&&isWindowsHost(navigator.platform,navigator.userAgent)
}

function describedBy(...ids:Array<string|false|undefined>){
  const value=ids.filter(Boolean).join(' ')
  return value||undefined
}

function droppedFolderPath(value:unknown){
  if(typeof value!=='string')return
  const path=value.trim()
  if(!path||path.length>2048)return
  if(/[\u0000-\u001f\u007f]/.test(path))return
  if(path.startsWith('\\\\')||path.startsWith('//')||path.startsWith('\\'))return
  if(path==='/dev'||path.startsWith('/dev/'))return
  if(!isLocalAbsolute(path))return
  return path
}

function dropPoint(detail:unknown){
  if(!detail||typeof detail!=='object')return
  const point=detail as {x?:unknown;y?:unknown}
  if(typeof point.x!=='number'||typeof point.y!=='number')return
  if(!Number.isFinite(point.x)||!Number.isFinite(point.y))return
  return {x:point.x,y:point.y}
}

function hitTarget(x:number,y:number,root:HTMLElement|null,vault:HTMLElement|null):DropTarget|undefined{
  const inside=(node:HTMLElement|null)=>{
    if(!node)return false
    const box=node.getBoundingClientRect()
    return x>=box.left&&x<=box.right&&y>=box.top&&y<=box.bottom
  }
  if(inside(vault))return 'vault'
  if(inside(root))return 'root'
}

function boundPickError(message:string){
  const text=message.trim()||'Could not choose a folder.'
  return text.length>PICK_ERROR_LIMIT?text.slice(0,PICK_ERROR_LIMIT-1)+'…':text
}

function suggestedProjectName(path:string){
  const trimmed=path.replace(/[\\/]+$/,'')
  const base=trimmed.split(/[\\/]/).pop()??''
  if(!base||base==='.'||base==='..'||/^[A-Za-z]:$/.test(base))return ''
  return base.slice(0,80)
}

function readPickedPath(data:unknown){
  if(!data||typeof data!=='object'||!('path' in data))return
  const path=(data as {path:unknown}).path
  if(path===null)return null
  if(typeof path!=='string')return
  return path
}

export function ProjectForm({project,onSave,onError,canPickDirectory}:{project?:Project;onSave:(p:Project)=>void;onError:(s:string)=>void;canPickDirectory?:boolean}) {
  const existing=project?.id?project:undefined
  const uid=useId()
  const nameId=uid+'name'
  const descriptionId=uid+'description'
  const rootId=uid+'root'
  const vaultId=uid+'vault'
  const remoteId=uid+'remote'
  const remotePathId=uid+'remote-path'
  const rootHelpId=uid+'root-help'
  const vaultHelpId=uid+'vault-help'
  const remoteHelpId=uid+'remote-help'
  const errorId=uid+'error'
  const dropStatusId=uid+'drop-status'
  const nameRef=useRef<HTMLInputElement>(null)
  const descriptionRef=useRef<HTMLTextAreaElement>(null)
  const rootRef=useRef<HTMLInputElement>(null)
  const vaultRef=useRef<HTMLInputElement>(null)
  const remoteRef=useRef<HTMLInputElement>(null)
  const remotePathRef=useRef<HTMLInputElement>(null)
  const rootBrowseRef=useRef<HTMLButtonElement>(null)
  const vaultBrowseRef=useRef<HTMLButtonElement>(null)
  const rootDropRef=useRef<HTMLDivElement>(null)
  const vaultDropRef=useRef<HTMLDivElement>(null)
  const pickEpoch=useRef({root:0,vault:0,name:0})
  const pickingRef=useRef(false)
  const mounted=useRef(true)
  const [name,setName]=useState(project?.name??'')
  const [description,setDescription]=useState(project?.description??'')
  const [root,setRoot]=useState('')
  const [vault,setVault]=useState('')
  const [useRemote,setUseRemote]=useState(false)
  const [remote,setRemote]=useState('')
  const [remotePath,setRemotePath]=useState('')
  const [pending,setPending]=useState(false)
  const [picking,setPicking]=useState<DropTarget|''>('')
  const [error,setError]=useState('')
  const [invalid,setInvalid]=useState<Field|''>('')
  const [dropStatus,setDropStatus]=useState('')
  const windows=windowsClient()
  const showBrowse=!existing&&canPickDirectory===true
  const busy=pending||!!picking

  function reject(field:Field,message:string,ref:RefObject<HTMLInputElement|HTMLTextAreaElement|null>){
    setInvalid(field)
    setError(message)
    ref.current?.focus()
  }

  function bumpPickEpoch(target:DropTarget){
    pickEpoch.current[target]+=1
  }

  function restorePickFocus(target:DropTarget,toField:boolean){
    const attempt=(left:number)=>{
      if(!mounted.current)return
      const node=toField
        ?(target==='root'?rootRef.current:vaultRef.current)
        :(target==='root'?rootBrowseRef.current:vaultBrowseRef.current)
      if(node&&!node.disabled){
        node.focus()
        return
      }
      if(left>0)requestAnimationFrame(()=>attempt(left-1))
    }
    requestAnimationFrame(()=>attempt(12))
  }

  useEffect(()=>{
    mounted.current=true
    return ()=>{mounted.current=false}
  },[])

  useEffect(()=>{
    if(existing||pending)return
    function onDrop(event:Event){
      const detail=(event as CustomEvent<unknown>).detail
      const path=droppedFolderPath(detail&&typeof detail==='object'?(detail as {path?:unknown}).path:undefined)
      const point=dropPoint(detail)
      if(!path||!point)return
      const target=hitTarget(point.x,point.y,rootDropRef.current,vaultDropRef.current)
      if(!target){
        setDropStatus('Drop a folder onto Project folder or Markdown vault.')
        return
      }
      if(target==='root'){
        bumpPickEpoch('root')
        setRoot(path)
        if(invalid==='root'){setInvalid('');setError('')}
        setDropStatus('Project folder set from the dropped folder.')
        rootRef.current?.focus()
        return
      }
      bumpPickEpoch('vault')
      setVault(path)
      if(invalid==='vault'){setInvalid('');setError('')}
      setDropStatus('Markdown vault set from the dropped folder.')
      vaultRef.current?.focus()
    }
    window.addEventListener(FOLDER_DROP_EVENT,onDrop)
    return ()=>window.removeEventListener(FOLDER_DROP_EVENT,onDrop)
  },[existing,pending,invalid])

  async function pickDirectory(target:DropTarget){
    if(existing||pending||pickingRef.current||canPickDirectory!==true)return
    pickingRef.current=true
    setPicking(target)
    setDropStatus('')
    setError('')
    setInvalid('')
    const epoch=pickEpoch.current[target]
    const nameEpoch=pickEpoch.current.name
    try{
      const data=await api<unknown>('desktop/pick-directory',{target})
      if(!mounted.current)return
      const picked=readPickedPath(data)
      if(picked===null){
        restorePickFocus(target,false)
        return
      }
      if(pickEpoch.current[target]!==epoch){
        restorePickFocus(target,true)
        return
      }
      const path=droppedFolderPath(picked)
      if(!path){
        setInvalid(target)
        setError('Selected folder path is not usable.')
        restorePickFocus(target,true)
        return
      }
      if(target==='root'){
        setRoot(path)
        const suggested=suggestedProjectName(path)
        if(suggested && nameEpoch===pickEpoch.current.name)setName(current=>current.trim()?current:suggested)
        setDropStatus('Project folder set from the selected folder.')
      }else{
        setVault(path)
        setDropStatus('Markdown vault set from the selected folder.')
      }
      setInvalid('')
      setError('')
      restorePickFocus(target,true)
    }catch(err){
      if(!mounted.current)return
      const message=boundPickError(err instanceof ApiError?err.message:'Could not choose a folder.')
      setInvalid('')
      setError(message)
      restorePickFocus(target,false)
    }finally{
      pickingRef.current=false
      if(mounted.current)setPicking('')
    }
  }

  async function save(e:FormEvent) {
    e.preventDefault()
    const nextName=name.trim()
    const nextDescription=description.trim()
    const nextRoot=root.trim()
    const nextVault=vault.trim()
    const nextRemote=useRemote?remote.trim():''
    const nextRemotePath=useRemote?remotePath.trim():''
    if(!nextName){reject('name','Name is required',nameRef);return}
    if(nextName.length>80){reject('name','Name must be 80 characters or fewer',nameRef);return}
    if(nextDescription.length>800){reject('description','Description must be 800 characters or fewer',descriptionRef);return}
    if(!existing){
      if(nextRoot.includes('\0')||(nextRoot&&!isLocalAbsolute(nextRoot))){reject('root','Project folder must be an absolute path',rootRef);return}
      if(nextRoot.length>2048){reject('root','Project folder must be 2048 characters or fewer',rootRef);return}
      if(nextVault.includes('\0')||(nextVault&&!isLocalAbsolute(nextVault))){reject('vault','Vault path must be an absolute path',vaultRef);return}
      if(nextVault.length>2048){reject('vault','Vault path must be 2048 characters or fewer',vaultRef);return}
      if(useRemote){
        if(!isSshHost(nextRemote)){reject('remote','Remote must be user@host',remoteRef);return}
        if(nextRemote.length>240){reject('remote','SSH host must be 240 characters or fewer',remoteRef);return}
        if(!isRemotePath(nextRemotePath)){reject('remotePath','Remote working directory must be an absolute path',remotePathRef);return}
        if(nextRemotePath.length>2048){reject('remotePath','Remote working directory must be 2048 characters or fewer',remotePathRef);return}
      }
    }
    setInvalid('')
    setError('')
    setPending(true)
    try{
      const saved=existing
        ?await api<Project>('projects/'+existing.id,{name:nextName,description:nextDescription})
        :await api<Project>('projects',{name:nextName,description:nextDescription,root:nextRoot,vault:nextVault,remote:nextRemote,remotePath:nextRemotePath})
      onSave(saved)
    }catch(err){
      const message=err instanceof ApiError?err.message:'Request failed'
      setInvalid('')
      setError(message)
      onError(message)
    }finally{
      setPending(false)
    }
  }

  return (
    <form className="form project-form" onSubmit={save} aria-describedby={describedBy(error&&errorId,!existing&&dropStatusId)} aria-busy={busy}>
      {existing?null:(
        <div className="field project-drop project-folder" ref={rootDropRef} data-drop-target="root">
          <label htmlFor={rootId}>Project folder</label>
          <div className="project-path-row">
            <input
              ref={rootRef}
              id={rootId}
              className="project-path"
              value={root}
              onChange={e=>{bumpPickEpoch('root');setRoot(e.target.value)}}
              placeholder={localDirectoryPlaceholder('root',windows)}
              maxLength={2048}
              autoComplete="off"
              spellCheck={false}
              disabled={pending}
              aria-invalid={invalid==='root'||undefined}
              aria-describedby={describedBy(rootHelpId,invalid==='root'&&errorId)}
            />
            {showBrowse?(
              <button
                ref={rootBrowseRef}
                className="btn sm project-browse"
                type="button"
                disabled={busy}
                aria-busy={picking==='root'||undefined}
                onClick={()=>void pickDirectory('root')}
                aria-label="Choose project folder"
              ><FolderOpen size={15} aria-hidden/>Choose</button>
            ):null}
          </div>
          <span className="muted" id={rootHelpId}>{showBrowse?'Drop a folder here or leave blank for a private workspace.':localDirectoryHelp('root',windows)}</span>
        </div>
      )}
      <div className="field">
        <label htmlFor={nameId}>Name</label>
        <input
          ref={nameRef}
          id={nameId}
          value={name}
          onChange={e=>{pickEpoch.current.name++;setName(e.target.value)}}
          required
          maxLength={80}
          disabled={pending}
          aria-invalid={invalid==='name'||undefined}
          aria-describedby={describedBy(invalid==='name'&&errorId)}
        />
      </div>
      {existing?(
        <>
          <div className="field">
            <label htmlFor={descriptionId}>Description</label>
            <textarea
              ref={descriptionRef}
              id={descriptionId}
              value={description}
              onChange={e=>setDescription(e.target.value)}
              rows={2}
              placeholder="What does this project do?"
              maxLength={800}
              disabled={pending}
              aria-invalid={invalid==='description'||undefined}
              aria-describedby={invalid==='description'?errorId:undefined}
            />
          </div>
          <div className="paths project-locked">
            <p className="muted"><span>Folder</span> {existing.root}</p>
            <p className="muted"><span>Vault</span> {existing.vault}</p>
            {existing.remote?<p className="muted"><span>Remote</span> {existing.remote} · {existing.remotePath}</p>:null}
          </div>
        </>
      ):(
        <>
          <fieldset className="project-optional">
            <legend>Optional</legend>
            <div className="field project-drop" ref={vaultDropRef} data-drop-target="vault">
              <label htmlFor={vaultId}>Markdown vault</label>
              <div className="project-path-row">
                <input
                  ref={vaultRef}
                  id={vaultId}
                  className="project-path"
                  value={vault}
                  onChange={e=>{bumpPickEpoch('vault');setVault(e.target.value)}}
                  placeholder={localDirectoryPlaceholder('vault',windows)}
                  maxLength={2048}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={pending}
                  aria-invalid={invalid==='vault'||undefined}
                  aria-describedby={describedBy(vaultHelpId,invalid==='vault'&&errorId)}
                />
                {showBrowse?(
                  <button
                    ref={vaultBrowseRef}
                    className="btn sm project-browse"
                    type="button"
                    disabled={busy}
                    aria-busy={picking==='vault'||undefined}
                    onClick={()=>void pickDirectory('vault')}
                    aria-label="Choose vault folder"
                  ><FolderOpen size={15} aria-hidden/>Choose</button>
                ):null}
              </div>
              <span className="muted" id={vaultHelpId}>{showBrowse?'Leave blank to keep notes in Synapse.':localDirectoryHelp('vault',windows)}</span>
            </div>
            <label className="row remote-toggle">
              <input type="checkbox" checked={useRemote} onChange={e=>setUseRemote(e.target.checked)} disabled={pending}/>
              <Server size={14} aria-hidden/>Remote OpenCode
            </label>
            {useRemote&&<>
              <div className="field">
                <label htmlFor={remoteId}>SSH host</label>
                <input
                  ref={remoteRef}
                  id={remoteId}
                  value={remote}
                  onChange={e=>setRemote(e.target.value)}
                  placeholder="user@host"
                  required
                  maxLength={240}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={pending}
                  aria-invalid={invalid==='remote'||undefined}
                  aria-describedby={invalid==='remote'?errorId:undefined}
                />
              </div>
              <div className="field">
                <label htmlFor={remotePathId}>Remote working directory</label>
                <input
                  ref={remotePathRef}
                  id={remotePathId}
                  className="project-path"
                  value={remotePath}
                  onChange={e=>setRemotePath(e.target.value)}
                  placeholder="/absolute/remote/path"
                  required
                  maxLength={2048}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={pending}
                  aria-invalid={invalid==='remotePath'||undefined}
                  aria-describedby={describedBy(remoteHelpId,invalid==='remotePath'&&errorId)}
                />
                <span className="muted" id={remoteHelpId}>Requires a configured SSH key.</span>
              </div>
            </>}
            <div className="field">
              <label htmlFor={descriptionId}>Description</label>
              <textarea
                ref={descriptionRef}
                id={descriptionId}
                value={description}
                onChange={e=>setDescription(e.target.value)}
                rows={2}
                placeholder="What does this project do?"
                maxLength={800}
                disabled={pending}
                aria-invalid={invalid==='description'||undefined}
                aria-describedby={invalid==='description'?errorId:undefined}
              />
            </div>
          </fieldset>
          <p className="muted project-drop-status" id={dropStatusId} role="status">{dropStatus}</p>
        </>
      )}
      {error?<p className="error" id={errorId} role="alert">{error}</p>:null}
      <div className="row project-actions">
        <span className="spacer"/>
        <button className="btn primary" type="submit" disabled={busy}>{pending?'Saving…':existing?'Save':'Create project'}</button>
      </div>
    </form>
  )
}
