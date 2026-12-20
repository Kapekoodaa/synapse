import {useState} from 'react'
import type {FormEvent} from 'react'
import {Folder,Server} from 'lucide-react'
import type {Project} from '../../../packages/shared/src/model'
import {api,ApiError} from './api'

export function ProjectForm({project,onSave,onError}:{project?:Project;onSave:(p:Project)=>void;onError:(s:string)=>void}) {
  const [name,setName]=useState(project?.name??'')
  const [description,setDescription]=useState(project?.description??'')
  const [root,setRoot]=useState('')
  const [vault,setVault]=useState('')
  const [useRemote,setUseRemote]=useState(false)
  const [remote,setRemote]=useState('')
  const [remotePath,setRemotePath]=useState('')
  const [pending,setPending]=useState(false)
  const [error,setError]=useState('')

  async function save(e:FormEvent) {
    e.preventDefault()
    const nextName=name.trim()
    const nextDescription=description.trim()
    const nextRoot=root.trim()
    const nextVault=vault.trim()
    const nextRemote=useRemote?remote.trim():''
    const nextRemotePath=useRemote?remotePath.trim():''
    if(!nextName){setError('Name is required');return}
    if(!project){
      if(nextRoot&&!nextRoot.startsWith('/')){setError('Project folder must be an absolute path');return}
      if(nextVault&&!nextVault.startsWith('/')){setError('Vault path must be an absolute path');return}
      if(useRemote){
        if(!/^[^@\s]+@[^@\s]+$/.test(nextRemote)){setError('Remote must be user@host');return}
        if(!nextRemotePath.startsWith('/')){setError('Remote working directory must be an absolute path');return}
      }
    }
    setError('')
    setPending(true)
    try{
      const saved=project
        ?await api<Project>('projects/'+project.id,{name:nextName,description:nextDescription})
        :await api<Project>('projects',{name:nextName,description:nextDescription,root:nextRoot,vault:nextVault,remote:nextRemote,remotePath:nextRemotePath})
      onSave(saved)
    }catch(err){
      const message=err instanceof ApiError?err.message:'Request failed'
      setError(message)
      onError(message)
    }finally{
      setPending(false)
    }
  }

  return (
    <form className="form" onSubmit={save}>
      <label className="field">Name
        <input value={name} onChange={e=>setName(e.target.value)} required autoFocus disabled={pending}/>
      </label>
      <label className="field">Description
        <textarea value={description} onChange={e=>setDescription(e.target.value)} rows={3} disabled={pending}/>
      </label>
      {project?(
        <div className="paths">
          <p className="muted">Folder {project.root}</p>
          <p className="muted">Vault {project.vault}</p>
          {project.remote?<p className="muted">Remote {project.remote} · {project.remotePath}</p>:null}
        </div>
      ):(
        <>
          <label className="field"><span className="row"><Folder size={14}/>Project folder</span>
            <input value={root} onChange={e=>setRoot(e.target.value)} placeholder="/absolute/path" disabled={pending}/>
            <span className="muted">Optional absolute path. Blank creates a private folder.</span>
          </label>
          <label className="field">Markdown vault
            <input value={vault} onChange={e=>setVault(e.target.value)} placeholder="/absolute/vault" disabled={pending}/>
            <span className="muted">Optional existing vault. Blank creates a private vault.</span>
          </label>
          <label className="row remote-toggle">
            <input type="checkbox" checked={useRemote} onChange={e=>setUseRemote(e.target.checked)} disabled={pending}/>
            <Server size={14}/>Remote OpenCode
          </label>
          {useRemote&&<>
            <label className="field">SSH host
              <input value={remote} onChange={e=>setRemote(e.target.value)} placeholder="user@host" disabled={pending}/>
            </label>
            <label className="field">Remote working directory
              <input value={remotePath} onChange={e=>setRemotePath(e.target.value)} placeholder="/absolute/remote/path" disabled={pending}/>
              <span className="muted">Requires a configured SSH key.</span>
            </label>
          </>}
        </>
      )}
      {error?<p className="error">{error}</p>:null}
      <div className="row">
        <span className="spacer"/>
        <button className="btn primary" type="submit" disabled={pending}>{pending?'Saving…':project?'Save':'Create project'}</button>
      </div>
    </form>
  )
}
