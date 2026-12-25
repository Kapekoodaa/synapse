import {execFileSync} from 'node:child_process'
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {runCli} from '../apps/server/src/cli'
import {Runs} from '../apps/server/src/runs'
import {Store} from '../apps/server/src/store'
import {plannedBriefs, reviewPrompt, reviewVerdict} from '../apps/server/src/milestonePrompts'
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
