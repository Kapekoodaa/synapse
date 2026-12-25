import {ArrowRight, GitBranch, ListChecks, ScanSearch} from 'lucide-react'
import {names, type Provider} from '../../../packages/shared/src/model'

export function MilestoneSetup({provider, allowed, repair, disabled, onAllow, onRepair}: {
  provider: Provider
  allowed: boolean
  repair: boolean
  disabled: boolean
  onAllow: (value:boolean) => void
  onRepair: (value:boolean) => void
}) {
  return <fieldset className="milestone-setup" disabled={disabled} aria-label="Milestone settings">
    <div className="milestone-flow">
      <span><ListChecks size={15}/>Plan</span><ArrowRight size={13}/>
      <span><GitBranch size={15}/>Build &amp; verify</span><ArrowRight size={13}/>
      <span><ScanSearch size={15}/>Review</span>
    </div>
    <p>Four {names[provider]} agents share the goal and selected notes. The reviewer gets the proposed patch. You decide what to apply.</p>
    <label><input type="checkbox" checked={allowed} onChange={e=>onAllow(e.target.checked)}/>Allow Builder to edit a separate Git worktree</label>
    <small>Starts from the latest commit. Read-only agents can see local edits.</small>
    <label><input type="checkbox" checked={repair} onChange={e=>onRepair(e.target.checked)}/>Allow one repair and a second review if requested</label>
  </fieldset>
}
