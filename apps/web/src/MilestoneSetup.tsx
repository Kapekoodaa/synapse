import {ArrowRight, GitBranch, ListChecks, ScanSearch} from 'lucide-react'
import {names, type Provider} from '../../../packages/shared/src/model'

export const defaults = {retryLimit:0, repairLimit:1, parallelTests:false, runChecks:false, tokenBudget:0, runtimeMinutes:0}

export function MilestoneSetup({canRunChecks,limits,setLimits,provider, allowed, repair, disabled, onAllow, onRepair}: {
  canRunChecks?: boolean
  limits: typeof defaults
  setLimits: (value:typeof defaults)=>void
  provider: Provider
  allowed: boolean
  repair: boolean
  disabled: boolean
  onAllow: (value:boolean) => void
  onRepair: (value:boolean) => void
}) {
  function limit(key:Exclude<keyof typeof defaults,'parallelTests'|'runChecks'>, label:string, options:[number,string][]) {
    return <label>{label}<select value={limits[key]} onChange={event=>setLimits({...limits,[key]:Number(event.target.value)})}>
      {options.map(([value,text])=><option key={value} value={value}>{text}</option>)}
    </select></label>
  }
  return <fieldset className="milestone-setup" disabled={disabled} aria-label="Milestone settings">
    <div className="milestone-flow">
      <span><ListChecks size={15}/>Plan</span><ArrowRight size={13}/>
      <span><GitBranch size={15}/>Build &amp; verify</span><ArrowRight size={13}/>
      <span><ScanSearch size={15}/>Review</span>
    </div>
    <p>{limits.parallelTests ? 'Five' : 'Four'} {names[provider]} agents share the goal and selected notes. The reviewer gets the proposed patch. You decide what to apply.</p>
    <label><input type="checkbox" checked={allowed} onChange={e=>onAllow(e.target.checked)}/>Allow Builder to edit a separate Git worktree</label>
    <small>Starts from the latest commit. Read-only agents can see local edits.</small>
    <label><input type="checkbox" checked={repair} onChange={e=>onRepair(e.target.checked)}/>Allow {limits.repairLimit===1?'one repair':'up to '+limits.repairLimit+' repairs'} and re-review if requested</label>
    <details className="milestone-limits">
      <summary>Parallel work and limits</summary>
      <label><input type="checkbox" checked={limits.parallelTests}
        onChange={e=>setLimits({...limits,parallelTests:e.target.checked})}/>Add a Test Builder in another worktree</label>
      <p>Writers share the same interface plan. Synapse combines edits in Builder’s checkout and pauses on conflicts.</p>
      {canRunChecks && <><label><input type="checkbox" checked={limits.runChecks}
        onChange={e=>setLimits({...limits,runChecks:e.target.checked})}/>Run TypeScript and changed Vitest and Playwright files before review</label>
      <p>Trusted projects only. Runs project code in Linux bubblewrap using installed dependencies, without network or write access to your project. Requires a tsconfig.json. Changed .spec files require Playwright and Chromium.</p></>}
      <div>
        {provider==='grok' && limit('retryLimit','Incomplete Grok turns',[[0,'Pause'],[1,'Retry once per agent'],[2,'Retry twice per agent']])}
        {repair && limit('repairLimit','Repair limit',[[1,'1 pass'],[2,'2 passes'],[3,'3 passes'],[5,'5 passes']])}
        {limit('runtimeMinutes','Time limit',[[0,'No team limit'],[15,'15 minutes'],[30,'30 minutes'],[60,'1 hour'],[120,'2 hours'],[240,'4 hours']])}
        {limit('tokenBudget','Reported tokens',[[0,'No budget'],[50000,'50,000'],[100000,'100,000'],[250000,'250,000'],[500000,'500,000'],[1000000,'1,000,000']])}
      </div>
      <p>Resume resets the timer. Reported tokens accumulate across attempts. The token budget pauses new turns after usage is reported. Concurrent turns may exceed it.</p>
    </details>
  </fieldset>
}
