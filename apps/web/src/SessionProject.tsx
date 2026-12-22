import {ChevronDown, FolderGit2, FolderOpen, Server} from 'lucide-react'
import type {MouseEventHandler} from 'react'
import type {Project} from '../../../packages/shared/src/model'

type Props = {
  project: Project
  projects: Project[]
  sample: boolean
  onAdd: MouseEventHandler<HTMLButtonElement>
  onSelect: (id:string) => void
}

export function SessionProject({project, projects, sample, onAdd, onSelect}: Props) {
  const multiple = projects.length > 1
  return <header className="new-heading">
    <div className="session-project">
      {project.remote ? <Server size={24} aria-hidden/> : <FolderGit2 size={26} strokeWidth={2} aria-hidden/>}
      <h2 title={project.name}>{project.name}</h2>
      {multiple && <>
        <ChevronDown size={17} aria-hidden/>
        <select aria-label="Session project" value={project.id} onChange={event=>onSelect(event.target.value)}>
          {projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </>}
    </div>
    {sample && <span className="sample-label">Sample project</span>}
    <span className="spacer"/>
    {sample && <button className="btn primary open-project" aria-haspopup="dialog" onClick={onAdd} type="button">
      <FolderOpen size={16} aria-hidden/>Open your project
    </button>}
  </header>
}
