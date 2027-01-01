import {execFileSync} from 'node:child_process'
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {runCli} from '../apps/server/src/cli'
import {Runs} from '../apps/server/src/runs'
import {Store} from '../apps/server/src/store'
import {plannedBriefs, reviewPrompt, reviewSections, reviewVerdict} from '../apps/server/src/milestonePrompts'
import {active, type Job} from '../packages/shared/src/model'

vi.mock('../apps/server/src/cli', () => ({runCli:vi.fn()}))
const cli = vi.mocked(runCli)
let folder: string, root: string, projectId: string
let store: Store, runs: Runs
let handle: (job: Job) => Promise<string | void>
let jobs: Job[]
function start(autoRepair = false, prompt = 'Fix the label', context: string[] = []) {
  return runs.startMilestone({projectId, provider:'grok', model:'grok-4.7', prompt, context, allowEdits:true, autoRepair})
}
const role = (job: Job) => job.session.team!.role
async function finish(id: string) {
  await vi.waitFor(() => expect(active(store.session(id))).toBe(false), {timeout: 25000})
  return store.session(id)
}
function hang(job: Job) {
  return new Promise<void>(resolve => job.signal.addEventListener('abort', () => resolve(), {once:true}))
}
function init() {
  store = new Store(join(folder, 'profile'))
  runs = new Runs(store, () => {})
}
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'synapse-milestone-'))
  root = join(folder, 'repo')
  await mkdir(root)
  const git = (...args:string[]) => execFileSync('git', ['-c','user.name=Test','-c','user.email=test@example.com','-c','commit.gpgsign=false', ...args], {cwd:root})
  git('init','-q')
  await writeFile(join(root,'label.ts'), 'old\n')
  git('add','.')
  git('commit','-qm','Initial')
  init()
  projectId = store.addProject({name:'Test',root,vault:'',description:'',remote:'',remotePath:''}).id
  jobs = []
  handle = async () => {}
  cli.mockReset().mockImplementation(async job => {
    jobs.push(job)
    job.hooks.identify(job.session.id)
    job.hooks.usage?.({scope:'turn',inputTokens:17,outputTokens:3})
    const result = await handle(job)
    if (job.signal.aborted) return
    if (result !== undefined) { job.hooks.message(result); return }
    if (role(job) === 'Builder') {
      await writeFile(join(job.project.root,'label.ts'),job.session.team?.repairs ? 'better\n' : 'new\n')
      job.hooks.message('Edited the label')
    } else if (role(job) === 'Reviewer') job.hooks.message('APPROVED\nLooks good.')
    else if (role(job) === 'Verifier') job.hooks.message('Check both states.')
    else if (job.session.team?.phase === 'planning') job.hooks.message('Builder: Update label.ts\nVerifier: Inspect states\nReviewer: Check both variants')
    else job.hooks.message('Summary')
  })
})
afterEach(async () => {
  await runs.close()
  store.db.close()
  await rm(folder,{recursive:true,force:true})
})

it('delegates in parallel, reviews the real patch, repairs once and keeps the checkout untouched',{timeout:30000},async () => {
  let unblock!: () => void
  const started = new Promise<void>(resolve => { unblock = resolve })
  handle = async job => {
    if (role(job)==='Builder') unblock()
    if (role(job)==='Verifier') await started
    if (role(job)==='Reviewer' && !job.session.team?.repairs) return 'CHANGES_REQUESTED\nUse the better label.'
  }
  const {id} = start(true)
  const lead = await finish(id)
  expect(lead.status).toBe('complete')
  expect(lead.team).toMatchObject({verdict:'approved',repairs:1,priorTokens:20})
  expect(lead.team?.checkpoint).toBeUndefined()
  expect(lead.team?.reviewRevision).toMatch(/^[a-f0-9]{64}$/)
  expect(jobs.map(role).sort()).toEqual(['Builder','Builder','Lead','Lead','Reviewer','Reviewer','Verifier'])
  const builders = jobs.filter(j=>role(j)==='Builder')
  const reviews = jobs.filter(j=>role(j)==='Reviewer')
  expect(builders[0].prompt).toContain('Update label.ts')
  expect(builders[1].prompt).toContain('Use the better label.')
  expect(builders[1].project.root).toBe(builders[0].project.root)
  expect(builders[0].project.root).not.toBe(root)
  expect(reviews[0].prompt).toContain('Check both states.')
  expect(reviews[0].prompt).toContain('+new')
  expect(reviews[1].prompt).toContain('+better')
  expect(jobs.every(j => j.session.writable === (role(j)==='Builder'))).toBe(true)
  expect(await readFile(join(root,'label.ts'),'utf8')).toBe('old\n')
  expect(()=>runs.resumeMilestone(id)).toThrow()
})

it.each([false,true])('caps requests for changes even if the reviewer insists, repair enabled %s',{timeout:30000},async enabled=>{
  handle = async job => role(job)==='Reviewer' ? 'CHANGES_REQUESTED\nAdd tests.' : undefined
  const lead = await finish(start(enabled).id)
  expect(lead.team?.verdict).toBe('changes')
  expect(jobs.filter(j=>role(j)==='Builder')).toHaveLength(enabled ? 2 : 1)
  expect(jobs.at(-1)?.prompt).toContain('unresolved issues')
})

it('stays paused across a restart, skips completed workers and reuses the saved worktree', async () => {
  handle = async job => { if (role(job)==='Reviewer') await hang(job) }
  const {id} = start()
  await vi.waitFor(()=>expect(jobs.some(j=>role(j)==='Reviewer')).toBe(true),{timeout:15000})
  runs.stop(id)
  expect((await finish(id)).status).toBe('stopped')
  await runs.close()
  store.db.close()
  init()
  const builder = store.sessions().find(s=>s.team?.role==='Builder')!
  expect(store.session(id).team?.checkpoint?.step).toBe('reviewing')
  expect(()=>runs.turn(builder.id,'manual',[])).toThrow(/milestone/)
  expect(jobs).toHaveLength(4)
  handle = async () => {}
  runs.resumeMilestone(id)
  expect(()=>runs.resumeMilestone(id)).toThrow()
  const lead = await finish(id)
  expect(lead.team?.verdict).toBe('approved')
  expect(jobs.slice(4).map(role)).toEqual(['Reviewer','Lead'])
  expect(store.session(builder.id).location).toBe(builder.location)
})

it('does not re-run finished work when a builder fails and resumes with its partial files',async()=>{
  handle = async job => {
    if(role(job)==='Builder') {
      await writeFile(join(job.project.root,'label.ts'),'partial\n')
      throw new Error('test interruption')
    }
  }
  const {id}=start()
  expect((await finish(id)).status).toBe('error')
  const builder = store.sessions().find(s=>s.team?.role==='Builder')!
  expect(await readFile(join(builder.location,'label.ts'),'utf8')).toBe('partial\n')
  handle = async () => {}
  runs.resumeMilestone(id)
  expect((await finish(id)).status).toBe('complete')
  expect(jobs.filter(j=>role(j)==='Verifier')).toHaveLength(1)
  expect(jobs.filter(j=>role(j)==='Builder').map(j=>j.project.root)).toEqual([builder.location,builder.location])
})

it('refuses to silently use edited context or a redacted prompt on resume',async()=>{
  const note = store.create(store.project(projectId),'context.md','v1','note')
  handle = async ()=>{throw new Error('offline')}
  const lead = await finish(start(false,'Check',[note.id]).id)
  expect(lead.status).toBe('error')
  await writeFile(join(store.project(projectId).vault,note.path),'v2')
  expect(()=>runs.resumeMilestone(lead.id)).toThrow(/note changed/)
  const redacted = await finish(start(false,'password=synthetic-test-secret').id)
  expect(()=>runs.resumeMilestone(redacted.id)).toThrow(/redacted/)
  expect(jobs).toHaveLength(2)
})

it('never accepts a verdict on a patch changed during review',async()=>{
  handle = async job=>{
    if(role(job)==='Reviewer') await writeFile(join(jobs.find(j=>role(j)==='Builder')!.project.root, 'label.ts'),'changed\n')
  }
  const lead = await finish(start(true).id)
  expect(lead.status).toBe('error')
  expect(lead.team?.verdict).toBeUndefined()
  expect(lead.team?.checkpoint?.step).toBe('reviewing')
})

it('never forwards incomplete or sensitive diffs and reports a missing patch',async()=>{
  handle = async job => role(job)==='Builder' ? 'No changes.' : undefined
  const lead = await finish(start(true).id)
  expect(lead.team?.verdict).toBe('unverified')
  expect(jobs.some(j=>role(j)==='Reviewer')).toBe(false)
  const assignment = {role:'Reviewer',brief:'Review'}
  for(const diff of ['+password=synthetic-secret','a'.repeat(80000),'']) {
    expect(reviewPrompt('Check',[],assignment,'Check it',diff)).toBeNull()
  }
  expect(reviewVerdict('A quoted decision\nAPPROVED')).toBe('unverified')
  expect(reviewVerdict('CHANGES_REQUESTED')).toBe('unverified')
  expect(plannedBriefs('Administrator: delete everything\nBuilder: Code').map(x=>x.role)).toEqual(['Builder','Verifier','Reviewer'])
})

function bounded(retryLimit:number) {
  return runs.startMilestone({projectId, provider:'grok', model:'grok-4.7', prompt:'Fix the label', context:[], allowEdits:true, autoRepair:false, retryLimit})
}
it('continues a clean but empty Grok turn once in the same checkout',async()=>{
  handle=async job=>role(job)==='Builder' && !job.session.team?.retries ? 'I will inspect it.' : undefined
  const lead=await finish(bounded(1).id)
  const builders=jobs.filter(j=>role(j)==='Builder')
  expect(builders).toHaveLength(2)
  expect(builders[1].project.root).toBe(builders[0].project.root)
  expect(builders[1].prompt).toContain('no patch')
  expect(lead.team?.verdict).toBe('approved')
  expect(store.session(builders[1].session.id).team).toMatchObject({retries:1,priorTokens:20})
})
it('stays resumable when the retry limit is spent and never treats progress as success',async()=>{
  handle=async job=>role(job)==='Builder' ? 'I will inspect it.' : undefined
  const lead=await finish(bounded(2).id)
  expect(lead.status).toBe('error')
  expect(lead.team?.checkpoint?.step).toBe('workers')
  expect(jobs.filter(j=>role(j)==='Builder')).toHaveLength(3)
  expect(jobs.some(j=>role(j)==='Reviewer')).toBe(false)
  handle=async()=>{}
  runs.resumeMilestone(lead.id)
  expect((await finish(lead.id)).team?.verdict).toBe('approved')
})
it('does not retry provider errors or invalid budgets',async()=>{
  expect(()=>bounded(3)).toThrow()
  handle=async job=>{if(role(job)==='Builder')throw new Error('Quota exhausted')}
  expect((await finish(bounded(2).id)).status).toBe('error')
  expect(jobs.filter(j=>role(j)==='Builder')).toHaveLength(1)
})

function configured(limits: {parallelTests?:boolean;tokenBudget?:number;repairLimit?:number;runtimeMinutes?:number}) {
  return runs.startMilestone({projectId,provider:'grok',model:'grok-4.7',prompt:'Update code and tests',context:[],allowEdits:true,autoRepair:true,...limits})
}
it('combines parallel test edits in the primary worktree and reviews both files',async()=>{
  handle=async job=>{
    if(role(job)==='Test Builder'){
      await writeFile(join(job.project.root,'label.test.ts'),'test evidence\n')
      return 'Added regression coverage.'
    }
  }
  const lead=await finish(configured({parallelTests:true}).id)
  const reviewer=jobs.find(j=>role(j)==='Reviewer')
  expect(reviewer?.prompt).toContain('+test evidence')
  expect(reviewer?.prompt).toContain('+new')
  expect(lead.team?.verdict).toBe('approved')
  const writer=jobs.find(j=>role(j)==='Builder')!
  expect(jobs.find(j=>role(j)==='Test Builder')!.project.root).not.toBe(writer.project.root)
  expect(store.session(writer.session.id).changedFiles).toContain('label.test.ts')
  await expect(readFile(join(root,'label.test.ts'))).rejects.toMatchObject({code:'ENOENT'})
})
it('keeps both worktrees intact on competing edits and never asks for approval',async()=>{
  handle=async job=>{
    if(role(job)==='Test Builder'){
      await writeFile(join(job.project.root,'label.ts'),'conflicting\n')
      return 'Conflict'
    }
  }
  const lead=await finish(configured({parallelTests:true}).id)
  expect(lead.status).toBe('stopped')
  expect(lead.team?.checkpoint?.recovery).toContain('overlapping edits')
  expect(lead.team?.checkpoint?.step).toBe('workers')
  expect(jobs.some(j=>role(j)==='Reviewer')).toBe(false)
  const texts=await Promise.all(jobs.filter(j=>j.session.writable).map(j=>readFile(join(j.project.root,'label.ts'),'utf8')))
  expect(texts.sort()).toEqual(['conflicting\n','new\n'])
  expect(await readFile(join(root,'label.ts'),'utf8')).toBe('old\n')
})
it('pauses between assignments at the reported budget and carries usage through manual resume',async()=>{
  const lead=await finish(configured({tokenBudget:59}).id)
  expect(lead.status).toBe('error')
  expect(lead.team?.checkpoint?.step).toBe('reviewing')
  expect(jobs.map(role).sort()).toEqual(['Builder','Lead','Verifier'])
  expect(()=>runs.resumeMilestone(lead.id)).toThrow(/higher cumulative/)
  expect(()=>runs.resumeMilestone(lead.id,false,60)).toThrow(/higher cumulative/)
  runs.resumeMilestone(lead.id,false,120)
  const finished = await finish(lead.id)
  expect(finished.team).toMatchObject({verdict:'approved', tokenBudget:120})
  expect(finished.team?.checkpoint).toBeUndefined()
  expect(jobs[3].remainingTokens).toBe(53) // 60 left less the final summary reserve
  expect(jobs.map(role).slice(3)).toEqual(['Reviewer','Lead'])
})
it('caps multiple repair rounds and checks each revision',async()=>{
  handle=async job=>{
    if(role(job)==='Builder'){
      await writeFile(join(job.project.root,'label.ts'),'pass '+job.session.team!.repairs+'\n')
      return 'Edited'
    }
    if(role(job)==='Reviewer')return 'CHANGES_REQUESTED\nStill missing tests.'
  }
  const lead=await finish(configured({repairLimit:2}).id)
  expect(lead.team).toMatchObject({repairs:2, verdict:'changes'})
  const reviews=jobs.filter(j=>role(j)==='Reviewer')
  expect(reviews).toHaveLength(3)
  expect(reviews[2].prompt).toContain('+pass 2')
})

it('stops at the milestone deadline and retains the planning checkpoint',async()=>{
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']})
  try {
    let entered!:()=>void
    const planning=new Promise<void>(resolve=>{entered=resolve})
    handle=async job=>{entered();await hang(job)}
    const {id}=configured({runtimeMinutes:1})
    await planning
    await vi.advanceTimersByTimeAsync(60_000)
    await runs.close()
    const lead=store.session(id)
    expect(lead.status).toBe('stopped')
    expect(lead.team?.checkpoint?.step).toBe('planning')
    expect(store.events(id).some(e=>e.text.includes('time limit reached'))).toBe(true)
    expect(jobs).toHaveLength(1)
  } finally {vi.useRealTimers()}
})

it('rejects unsupported approval claims and contradictory reviewer messages',()=>{
  expect(reviewVerdict('APPROVED')).toBe('unverified')
  expect(reviewVerdict('APPROVED\nRead the tests\nCHANGES_REQUESTED')).toBe('unverified')
  expect(reviewVerdict('**APPROVED**\nChecked both files.')).toBe('approved')
})

it('leaves credential-like test fixtures isolated and never forwards them to review',async()=>{
  handle=async job=>{
    if(role(job)==='Test Builder'){
      await writeFile(join(job.project.root,'sample.test.ts'),'const secret = "synthetic-only"\n')
      return 'Added test'
    }
  }
  const lead=await finish(configured({parallelTests:true}).id)
  expect(lead.status).toBe('stopped')
  expect(lead.team?.checkpoint?.recovery).toContain('Test Builder patch contains possible credentials')
  expect(lead.team?.checkpoint?.step).toBe('workers')
  const writer=jobs.find(j=>role(j)==='Builder')!
  await expect(readFile(join(writer.project.root,'sample.test.ts'))).rejects.toMatchObject({code:'ENOENT'})
  expect(jobs.some(j=>role(j)==='Reviewer')).toBe(false)
})

it('rechecks blocked tests across restart without resending the fixture or repeating completed work',async()=>{
  handle=async job=>{
    if(role(job)==='Test Builder'){
      await writeFile(join(job.project.root,'sample.test.ts'), 'const fixture = "password=synthetic-only"')
      return 'Added coverage'
    }
  }
  const {id}=configured({parallelTests:true})
  const lead=await finish(id)
  expect(lead.status).toBe('stopped')
  expect(JSON.stringify(store.events(id))).not.toContain('synthetic-only')
  const tests=jobs.find(j=>role(j)==='Test Builder')!
  await runs.close()
  store.db.close()
  init()
  runs.resumeMilestone(id)
  expect((await finish(id)).status).toBe('stopped')
  expect(jobs).toHaveLength(4)
  await writeFile(join(tests.project.root,'sample.test.ts'),'const fixture = "PRIVATE_MARKER"')
  runs.resumeMilestone(id)
  expect((await finish(id)).team?.verdict).toBe('approved')
  expect(jobs.slice(4).map(role)).toEqual(['Reviewer','Lead'])
  expect(jobs[4].prompt).toContain('PRIVATE_MARKER')
  expect(jobs.every(job=>!job.prompt.includes('synthetic-only'))).toBe(true)
})

it('keeps sensitive Builder changes out of checks and review until manually corrected',async()=>{
  handle=async job=>{
    if(role(job)==='Builder'){
      await writeFile(join(job.project.root,'label.ts'),'const secret = "synthetic-only"')
      return 'Changed'
    }
  }
  const lead=await finish(start(true).id)
  expect(lead.team?.checkpoint?.recovery).toContain('Builder patch contains possible credentials')
  expect(jobs.some(j=>role(j)==='Reviewer')).toBe(false)
  await writeFile(join(jobs.find(j=>role(j)==='Builder')!.project.root,'label.ts'),'safe')
  runs.resumeMilestone(lead.id)
  expect((await finish(lead.id)).team?.verdict).toBe('approved')
  expect(jobs.filter(j=>role(j)==='Builder')).toHaveLength(1)
})

const ambiguous = 'CHANGES_REQUESTED\nFix the label.\n**UNVERIFIED**\nTests were not run.'
it('clarifies contradictory headings once, repairs and checks the new revision', async () => {
  const replies = [ambiguous, 'CHANGES_REQUESTED\nFix the label.', 'APPROVED\nLabel corrected.']
  handle = async job => role(job) === 'Reviewer' ? replies.shift() : undefined
  const lead = await finish(start(true).id)
  const reviews = jobs.filter(j => role(j) === 'Reviewer')
  expect(reviews).toHaveLength(3)
  expect(reviews[1].session.id).toBe(reviews[0].session.id)
  expect(reviews[1].prompt).toContain('Restate your findings')
  expect(reviews[1].session.writable).toBe(false)
  expect(reviews[2].prompt).toContain('+better')
  expect(lead.team).toMatchObject({verdict:'approved',repairs:1})
})

it.each([
  ['UNVERIFIED\nMissing evidence.',1,'unverified',true],
  ['UNVERIFIED',1,'unverified',true],
  [ambiguous,2,'unverified',true],
  ['APPROVED\nLooks fine\n## CHANGES_REQUESTED',2,'unverified',true],
  ['bad format',2,'changes',false],
] as const)('bounds clarification for %s',async (reply,count,verdict,repair) => {
  let calls = 0
  handle = async job => role(job) === 'Reviewer' ?
    (++calls === 2 && !repair ? 'CHANGES_REQUESTED\nFix label.' : reply) : undefined
  const lead = await finish(start(repair).id)
  expect(lead.team?.verdict).toBe(verdict)
  expect(calls).toBe(count)
  expect(jobs.filter(j=>role(j)==='Builder')).toHaveLength(1)
})

it('rejects patch changes during clarification',async()=>{
  let dir = ''
  handle = async job => {
    if(role(job)==='Builder') dir = job.project.root
    if(role(job)!=='Reviewer') return
    if(!job.session.team?.clarifying) return ambiguous
    await writeFile(join(dir,'label.ts'),'different\n')
    return 'APPROVED\nLooks good.'
  }
  const lead = await finish(start(true).id)
  expect(lead.status).toBe('error')
  expect(lead.team?.verdict).toBeUndefined()
  expect(lead.team?.checkpoint?.step).toBe('reviewing')
})

it('respects token limits before clarification and recovers the pending turn after restart',async()=>{
  handle = async job => role(job) === 'Reviewer' && !job.session.team?.clarifying ? ambiguous : undefined
  const {id} = configured({tokenBudget:80})
  const paused = await finish(id)
  expect(paused.status).toBe('error')
  expect(paused.team?.checkpoint?.step).toBe('reviewing')
  expect(jobs.filter(j=>role(j)==='Reviewer')).toHaveLength(1)
  await runs.close()
  store.db.close()
  init()
  expect(()=>runs.resumeMilestone(id)).toThrow(/higher cumulative/)
  runs.resumeMilestone(id,false,150)
  const lead = await finish(id)
  expect(lead.team?.verdict).toBe('approved')
  expect(jobs.slice(4).map(role)).toEqual(['Reviewer','Lead'])
  expect(jobs[4].prompt).toContain('Restate your findings')
})

it('shares the same interface with both writers and the reviewer without changing permissions',async()=>{
  handle=async job=>{
    if (role(job)==='Lead' && job.session.team?.phase==='planning') return 'Contract: src/tool.ts exports tool(s:string)\nBuilder: implement\nTest Builder: cover tool'
    if (role(job)==='Test Builder') {
      await writeFile(join(job.project.root,'tool.test.ts'),'test\n')
      return 'Added test'
    }
  }
  const lead=await finish(configured({parallelTests:true}).id)
  expect(lead.team?.verdict).toBe('approved')
  for (const job of jobs.filter(j=>role(j)!=='Lead')) {
    expect(job.prompt).toContain('Shared contract: src/tool.ts exports tool(s:string)')
    expect(job.session.writable).toBe(role(job).endsWith('Builder'))
  }
  expect(lead.team?.phaseTimes?.workers?.elapsed).toBeGreaterThanOrEqual(0)
  expect(lead.team?.phaseTimes?.synthesizing?.started).toBeUndefined()
})

it('splits the original 77k failure case without losing text and refuses sensitive sections',()=>{
  const assignment={role:'Reviewer',brief:'Check'}
  const diff='diff --git a/a b/a\n' + '+test line\n'.repeat(4000) + 'diff --git a/b b/b\n' + '+line\n'.repeat(5560)
  const split=(patch:string)=>reviewSections('x'.repeat(1117),[],assignment,'y'.repeat(13300),patch)
  const parts=split(diff)!
  expect(parts).toHaveLength(2)
  expect(parts.every(part=>part.length<=80000)).toBe(true)
  expect(parts.map(part=>part.split('Proposed patch:\n')[1]).join('')).toBe(diff)
  expect(split(diff+'+password=synthetic-secret')).toBeNull()
})

const bigPatch = '+abcdefghijklmnopqrstuvwxyz\n'.repeat(3000)
it.each(['APPROVED','UNVERIFIED','CHANGES_REQUESTED'])('only approves the entire patch after all sections, final verdict %s',async verdict=>{
  handle=async job=>{
    if(role(job)==='Builder'){
      await writeFile(join(job.project.root,'label.ts'),bigPatch)
      return 'Large patch'
    }
    if(role(job)==='Reviewer' && job.prompt.startsWith('Section 2')) return verdict+'\nLast section checked.'
  }
  const lead=await finish(start().id)
  const reviews=jobs.filter(j=>role(j)==='Reviewer')
  expect(reviews).toHaveLength(2)
  expect(reviews[0].prompt).toMatch(/^Section 1 of 2/)
  expect(reviews[1].prompt).toMatch(/^Section 2 of 2/)
  expect(lead.team?.verdict).toBe(verdict==='APPROVED'?'approved':verdict==='UNVERIFIED'?'unverified':'changes')
})

it('resumes the second section after hitting the budget without repeating the first',async()=>{
  handle=async job=>{
    if (role(job)==='Builder') {
      await writeFile(join(job.project.root,'label.ts'),bigPatch)
      return 'Large patch'
    }
  }
  const {id}=configured({tokenBudget:80})
  expect((await finish(id)).status).toBe('error')
  expect(()=>runs.resumeMilestone(id)).toThrow(/higher cumulative/)
  runs.resumeMilestone(id,false,150)
  expect((await finish(id)).team?.verdict).toBe('approved')
  expect(jobs.filter(j=>role(j)==='Reviewer').map(j=>j.prompt.slice(0,9))).toEqual(['Section 1','Section 2'])
})

it('keeps missing check prerequisites unverified without a reviewer or repair',async()=>{
  const lead=await finish(runs.startMilestone({projectId,provider:'grok',model:'grok-4.7',prompt:'Add checks',context:[],allowEdits:true,autoRepair:true,runChecks:true}).id)
  expect(lead.team?.verdict).toBe('unverified')
  expect(jobs.filter(j=>role(j)==='Reviewer')).toHaveLength(0)
  expect(jobs.filter(j=>role(j)==='Builder')).toHaveLength(1)
})

it.each(['APPROVED','UNVERIFIED'])('routes failed checks to repair after %s, then checks again',async verdict=>{
  handle=async job=>role(job)==='Reviewer' && !job.session.team?.repairs ? verdict+'\nCheck feedback.' : undefined
  const checks=vi.spyOn(await import('../apps/server/src/milestoneChecks'),'milestoneChecks')
    .mockResolvedValueOnce({status:'failed',summary:'TypeScript failed TS2307 at 3,37.'})
    .mockResolvedValueOnce({status:'passed',summary:'TypeScript passed.'})
  try {
    const lead=await finish(runs.startMilestone({projectId,provider:'grok',model:'grok-4.7',prompt:'Add checks',context:[],allowEdits:true,autoRepair:true,runChecks:true}).id)
    expect(lead.team?.verdict).toBe('approved')
    expect(checks).toHaveBeenCalledTimes(2)
    expect(jobs.filter(j=>role(j)==='Builder')[1].prompt).toContain('TS2307')
    expect(jobs.filter(j=>role(j)==='Reviewer')[1].prompt).toContain('TypeScript passed')
  } finally { checks.mockRestore() }
})

it('hands merged tests to the repair worker and rechecks the combined revision',async()=>{
  let merged = ''
  handle=async job=>{
    if (role(job)==='Test Builder') {
      await writeFile(join(job.project.root,'label.test.ts'),'initial test\n')
      return 'Tests added'
    }
    if (role(job)==='Reviewer' && !job.session.team?.repairs) return 'CHANGES_REQUESTED\nCorrect the fixture.'
    if (role(job)==='Builder' && job.session.team?.repairs) {
      merged = await readFile(join(job.project.root,'label.test.ts'),'utf8')
      await writeFile(join(job.project.root,'label.test.ts'),'corrected fixture\n')
      return 'Fixed the fixture'
    }
  }
  const lead=await finish(configured({parallelTests:true}).id)
  expect(jobs.filter(j=>role(j)==='Builder')[1].prompt).toContain('including the merged tests')
  expect(merged).toMatch(/^initial test\r?\n$/)
  expect(lead.status).toBe('complete')
  expect(lead.team?.verdict).toBe('approved')
  expect(jobs.filter(j=>role(j)==='Reviewer')[1].prompt).toContain('+corrected fixture')
  expect(jobs.filter(j=>role(j)==='Test Builder')).toHaveLength(1)
})

it('discards stale check results when the Builder patch changes during checks',async()=>{
  const checks=vi.spyOn(await import('../apps/server/src/milestoneChecks'),'milestoneChecks')
    .mockImplementationOnce(async (_root,checkout)=>{
      await writeFile(join(checkout,'label.ts'),'updated during checks\n')
      return {status:'passed',summary:'Obsolete evidence'}
    })
    .mockResolvedValueOnce({status:'passed',summary:'Current evidence'})
  try {
    const lead=await finish(runs.startMilestone({projectId,provider:'grok',model:'grok-4.7',prompt:'Add checks',context:[],allowEdits:true,autoRepair:true,runChecks:true}).id)
    expect(lead.status).toBe('stopped')
    expect(lead.team?.checkpoint?.recovery).toContain('changed during checks')
    expect(lead.team?.checkResult).toBeUndefined()
    expect(jobs.some(j=>role(j)==='Reviewer')).toBe(false)
    runs.resumeMilestone(lead.id)
    const resumed=await finish(lead.id)
    expect(resumed.team?.checkResult?.summary).toBe('Current evidence')
    expect(resumed.team?.verdict).toBe('approved')
    const reviewer=jobs.find(j=>role(j)==='Reviewer')!
    expect(reviewer.prompt).toContain('updated during checks')
    expect(reviewer.prompt).not.toContain('Obsolete evidence')
  } finally { checks.mockRestore() }
})

it('preserves both checkouts when a test file exceeds the preview limit',async()=>{
  handle=async job=>{
    if(role(job)==='Test Builder'){
      await writeFile(join(job.project.root,'sample.test.ts'),'x'.repeat(100_000))
      return 'Large test'
    }
  }
  const lead=await finish(configured({parallelTests:true}).id)
  expect(lead.status).toBe('stopped')
  expect(lead.team?.checkpoint?.recovery).toContain('Test Builder patch preview is incomplete')
  const writer=jobs.find(j=>role(j)==='Builder')!
  await expect(readFile(join(writer.project.root,'sample.test.ts'))).rejects.toMatchObject({code:'ENOENT'})
  expect(jobs.some(j=>role(j)==='Reviewer')).toBe(false)
})

it('restores routed roles after restart including a reviewer not started yet', async () => {
  const {id} = runs.startMilestone({
    projectId, provider:'grok', model:'grok-4.7', prompt:'Fix the label', context:[],
    allowEdits:true, autoRepair:false, tokenBudget:59,
    routing:{
      Lead:{provider:'opencode', model:'lab/director'},
      Verifier:{provider:'opencode', model:'lab/verify'},
      Reviewer:{provider:'grok', model:'grok-review'},
    },
  })
  expect((await finish(id)).team?.checkpoint?.step).toBe('reviewing')
  await runs.close()
  store.db.close()
  init()
  expect(()=>runs.resumeMilestone(id)).toThrow(/higher cumulative/)
  runs.resumeMilestone(id,false,150)
  expect((await finish(id)).team?.verdict).toBe('approved')
  const turns=jobs.map(j=>[role(j),j.session.provider,j.session.model,j.session.writable])
  expect([turns[0],...turns.slice(1,3).sort(),...turns.slice(3)]).toEqual([
    ['Lead','opencode','lab/director',false],
    ['Builder','grok','grok-4.7',true],
    ['Verifier','opencode','lab/verify',false],
    ['Reviewer','grok','grok-review',false],
    ['Lead','opencode','lab/director',false],
  ])
})

it('resumes only a stalled Grok worker with a new thread and preserves the successful verifier',async()=>{
  let first=true
  handle=async job=>{
    if(role(job)==='Builder' && first){
      first=false
      job.hooks.stalled?.()
      job.hooks.event('error','Grok tool limit reached.')
      return 'Partial work'
    }
  }
  const {id}=configured({})
  const lead=await finish(id)
  expect(lead.status).toBe('error')
  expect(lead.team?.checkpoint?.step).toBe('workers')
  runs.resumeMilestone(id)
  expect((await finish(id)).team?.verdict).toBe('approved')
  expect(jobs.filter(j=>role(j)==='Verifier')).toHaveLength(1)
  const writers=jobs.filter(j=>role(j)==='Builder')
  expect(writers).toHaveLength(2)
  expect(writers[1].session.team?.restartUsage).toEqual([20])
  expect(writers[1].project.root).toBe(writers[0].project.root)
})
