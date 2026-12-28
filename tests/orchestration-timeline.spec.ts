import AxeBuilder from '@axe-core/playwright'
import {expect, test, type Page} from '@playwright/test'
import {execFileSync, spawn, type ChildProcess} from 'node:child_process'
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {isAbsolute, join, resolve} from 'node:path'
import {sanitizedGitEnv} from '../apps/server/src/gitEnv'
import type {Project, Snapshot} from '../packages/shared/src/model'
import {codexServerEnv, protocolLog, removeTree, stopChild, writeCodexStub} from './codex-fixture'

const PROJECT = 'Timeline Fixture'
const LEAD = 'LEAD-SUMMARY-READY'

const STUB = `'use strict'
const {createInterface}=require('node:readline')
const {existsSync,writeFileSync}=require('node:fs')
const {join}=require('node:path')
const controlDir=process.env.CODEX_STUB_CONTROL
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n')
${protocolLog}
let thread=''
let holdTimer
const stopHold=()=>{if(holdTimer){clearInterval(holdTimer);holdTimer=undefined}}
const finish=(text)=>{
  send({method:'item/agentMessage/delta',params:{itemId:'team',delta:text}})
  send({method:'item/completed',params:{item:{id:'team',type:'agentMessage',text}}})
  send({method:'turn/completed',params:{turn:{status:'completed'}}})
}
const holdUntil=(flag, text, answer)=>{
  const done=()=>finish(answer)
  if(!text.includes(flag)){done();return}
  const role=flag.toLowerCase()
  if(controlDir)writeFileSync(join(controlDir,'ready-'+role),'1')
  const advancePath=controlDir?join(controlDir,'advance-'+role):''
  holdTimer=setInterval(()=>{
    if(!advancePath||!existsSync(advancePath))return
    stopHold()
    done()
  },20)
}
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);log(m)
  if(m.method==='initialize')send({id:m.id||1})
  else if(m.method==='thread/start'||m.method==='thread/resume'){
    thread='thr-'+process.pid+'-'+Date.now()
    send({id:m.id||2,result:{thread:{id:(m.params||{}).threadId||thread}}})
  }else if(m.method==='turn/start'){
    const text=(((m.params||{}).input||[])[0]||{}).text||''
    send({id:m.id||3,result:{turn:{id:'turn-1'}}})
    if(text.includes('read-only roadmap planner')){
      finish(JSON.stringify([{text:'Add a feature flag',after:[],tests:false,checkpoint:true},{text:'Add second flag',after:[1],tests:false,checkpoint:false}]))
      return
    }
    if(text.includes('read-only lead of a local development milestone')){
      finish('Builder: Add a flag\\nVerifier: Inspect defaults\\nReviewer: Verify the flag')
      return
    }
    if(text.includes('team worker with role Builder')){
      if(!process.cwd().includes('worktrees'))throw Error('Missing private checkout')
      writeFileSync(join(process.cwd(),text.includes('Add second flag')?'second.ts':'flag.ts'),'export const flag = true\\n')
      holdUntil('MILESTONE-HOLD', text, 'Flag implemented')
      return
    }
    if(text.includes('team worker with role Verifier')){
      holdUntil('MILESTONE-HOLD', text, 'Check the flag default')
      return
    }
    if(text.includes('Restate your findings on the same patch')){
      holdUntil('CLARIFY-HOLD', text, 'APPROVED\\nClarified flag review.')
      return
    }
    if(text.includes('team worker with role Reviewer')){
      if(!text.includes('+export const flag = true') || !text.includes('Check the flag default'))throw Error('Missing evidence')
      if(text.includes('MILESTONE-HOLD') && !text.includes('REVIEW-HOLD')){
        finish('CHANGES_REQUESTED\\nCheck the flag.\\n**UNVERIFIED**\\nTests not run.')
        return
      }
      holdUntil('REVIEW-HOLD', text, 'APPROVED\\nDefault verified from the patch.')
      return
    }
    if(text.includes('You are the team lead')){
      finish(${JSON.stringify(LEAD)})
      return
    }
    finish('STUB-SINGLE')
  }else if(m.method==='turn/interrupt'){
    stopHold()
    send({method:'turn/completed',params:{turn:{status:'interrupted'}}})
  }
})
process.stdin.once('end',stopHold)
process.on('exit',stopHold)
`

let server: ChildProcess | undefined
let fixtureHome = ''
let projectRoot = ''
let projectTemp = ''
let vaultRoot = ''
let stubDir = ''
let stubPath = ''
let logPath = ''
let controlDir = ''
let appUrl = ''
let origin = ''
let token = ''
let projectId = ''

function readAppUrl(child: ChildProcess): Promise<string> {
  const stdout = child.stdout
  if (!stdout) return Promise.reject(new Error('server stdout is not piped'))
  return new Promise((resolveUrl, reject) => {
    let buffer = '', settled = false
    const finish = (error?: Error, url?: string): void => {
      if (settled) return
      settled = true
      stdout.off('data', onData)
      if (error) reject(error)
      else if (url) resolveUrl(url)
    }
    const onData = (chunk: Buffer | string): void => {
      buffer += chunk.toString()
      const end = buffer.indexOf('\n')
      if (end < 0) return
      const line = buffer.slice(0, end).trim()
      if (!/^https?:\/\//.test(line) || !line.includes('#token=')) finish(new Error('server did not print an authenticated URL'))
      else finish(undefined, line)
    }
    stdout.on('data', onData)
    child.once('error', error => finish(error))
    child.once('exit', code => finish(new Error('server exited before printing a URL (' + String(code) + ')')))
  })
}

async function api<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) throw new Error(path + ' failed with ' + res.status)
  return await res.json() as T
}

async function workspace(): Promise<Snapshot> {
  return await api<Snapshot>('/api/workspace')
}

async function stopSession(id: string): Promise<void> {
  await api('/api/sessions/' + id + '/stop', {}).catch(() => undefined)
}

async function stopLiveSessions(): Promise<void> {
  const snap = await workspace()
  await Promise.all(snap.sessions.filter(session => session.status === 'running' || session.status === 'waiting').map(session => stopSession(session.id)))
  await expect.poll(async () => {
    const next = await workspace()
    return next.sessions.filter(session => session.status === 'running' || session.status === 'waiting').length
  }).toBe(0)
}

async function resetControlDir(): Promise<void> {
  if (!controlDir) return
  await removeTree(controlDir)
  await mkdir(controlDir, {recursive: true})
}

async function waitForControlFile(name: string): Promise<void> {
  const path = join(controlDir, name)
  await expect.poll(async () => {
    try {
      return (await readFile(path, 'utf8')).trim().length > 0
    } catch {
      return false
    }
  }, {timeout: 20_000}).toBe(true)
}

async function isolateCodex(page: Page): Promise<void> {
  await page.route('**/api/workspace', async route => {
    const response = await route.fetch()
    const data = await response.json() as Snapshot
    await route.fulfill({response, json: {...data, providers: {codex: true, grok: false, opencode: false}}})
  })
  await page.route('**/api/teams', async route => {
    const body = route.request().postDataJSON() as {provider?: string}
    if (body.provider !== 'codex') {
      await route.abort()
      return
    }
    await route.continue()
  })
  await page.route('**/api/sessions', async route => {
    if (route.request().method() !== 'POST') {
      await route.continue()
      return
    }
    const body = route.request().postDataJSON() as {provider?: string}
    if (body.provider !== 'codex') {
      await route.abort()
      return
    }
    await route.continue()
  })
}

async function ensureSidebar(page: Page): Promise<void> {
  const open = page.getByRole('button', {name: 'Open sidebar'})
  if (await open.isVisible()) await open.click()
}

async function openWorkspace(page: Page): Promise<string[]> {
  const errors: string[] = []
  page.on('pageerror', error => {errors.push(error.message)})
  await isolateCodex(page)
  await page.goto(appUrl)
  await expect(page.locator('.topbar-crumb')).toBeVisible()
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await ensureSidebar(page)
  await expect(page.getByLabel('Project', {exact: true})).toBeEnabled()
  await page.getByLabel('Project', {exact: true}).selectOption(projectId)
  await expect(page.locator('.topbar-crumb')).toContainText(PROJECT)
  return errors
}

async function openNewSession(page: Page): Promise<void> {
  await ensureSidebar(page)
  await page.getByRole('button', {name: 'New session', exact: true}).click()
  await expect(page.getByLabel('Prompt', {exact: true})).toBeVisible()
}

async function initMilestoneRepo(): Promise<void> {
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'), ...args,
  ], {cwd: projectRoot, env: sanitizedGitEnv()})
  git('init', '-q')
  git('add', 'README.md')
  git('commit', '--allow-empty', '-qm', 'Timeline baseline')
}

async function launchHeldMilestone(page: Page, prompt: string): Promise<void> {
  await openNewSession(page)
  await page.getByRole('button', {name: 'Milestone', exact: true}).click()
  await page.getByLabel('Prompt', {exact: true}).fill(prompt)
  await page.getByLabel('Allow Builder to edit', {exact: false}).check()
  await page.getByRole('button', {name: 'Run milestone', exact: true}).click()
  const wall = page.getByRole('region', {name: 'Agent wall', exact: true})
  await expect(wall).toBeVisible({timeout: 20_000})
  await waitForControlFile('ready-milestone-hold')
}

function wall(page: Page) {
  return page.getByRole('region', {name: 'Agent wall', exact: true})
}

function timeline(page: Page) {
  return wall(page).getByRole('region', {name: 'Milestone timeline', exact: true})
}

function detailsControl(page: Page) {
  return timeline(page).locator('details')
}

function summaryControl(page: Page) {
  return detailsControl(page).locator('summary')
}

async function expectCurrentPhase(page: Page, name: string): Promise<void> {
  const region = timeline(page)
  await expect(region).toBeVisible()
  for (const phase of ['Planning', 'Building', 'Reviewing', 'Repairing']) {
    await expect(region).toContainText(phase)
  }
  await expect(region).toContainText(/Completed|Finalizing/)
  const current = region.locator('[aria-current="step"]')
  await expect(current).toHaveCount(1)
  await expect(current).toContainText(name)
  await expect(current).not.toContainText('Completed')
  await expect(current).not.toContainText('Finalizing')
}

async function expectNativeDetails(page: Page): Promise<void> {
  const details = detailsControl(page)
  const summary = summaryControl(page)
  await expect(details).toHaveCount(1)
  await expect(summary).toHaveCount(1)
  await expect(summary).toContainText('Timeline details')
  await expect(details).not.toHaveAttribute('open')
}

async function expectChatsPrimary(page: Page): Promise<void> {
  const region = timeline(page)
  const conversation = wall(page).getByRole('region', {name: 'Builder conversation'})
  await expect(conversation).toBeVisible()
  await expect(wall(page).getByRole('region', {name: 'Lead conversation'})).toBeVisible()
  const timelineBox = await region.boundingBox()
  const conversationBox = await conversation.boundingBox()
  const gridBox = await wall(page).locator('.wall-grid').boundingBox()
  expect(timelineBox, 'timeline box').toBeTruthy()
  expect(conversationBox, 'conversation box').toBeTruthy()
  expect(gridBox, 'conversation grid').toBeTruthy()
  expect(conversationBox!.height).toBeGreaterThan(timelineBox!.height)
  expect(gridBox!.height).toBeGreaterThan(timelineBox!.height)
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  await expect.poll(() => wall(page).evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await expect.poll(() => timeline(page).evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
}

async function auditWall(page: Page) {
  const result = await new AxeBuilder({page}).include('.agent-wall').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(result.violations.map(v => ({
    rule: v.id, impact: v.impact, targets: v.nodes.map(n => n.target),
  }))).toEqual([])
}

test.use({viewport: {width: 1536, height: 864}})

test.afterEach(async ({page}) => {
  await page.unrouteAll({behavior: 'wait'})
})

test.beforeEach(async () => {
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-timeline-ui-'))
  projectTemp = await mkdtemp(join(tmpdir(), 'synapse-timeline-project-'))
  vaultRoot = await mkdtemp(join(tmpdir(), 'synapse-timeline-vault-'))
  stubDir = await mkdtemp(join(tmpdir(), 'synapse-timeline-stub-'))
  projectRoot = projectTemp
  await writeFile(join(projectRoot, 'README.md'), 'Synthetic timeline fixture.\n')
  stubPath = await writeCodexStub(stubDir, STUB)
  if (!isAbsolute(stubPath) || !isAbsolute(fixtureHome) || !isAbsolute(projectTemp)) {
    throw new Error('fixture paths must be absolute')
  }
  logPath = resolve(join(stubDir, 'in.jsonl'))
  controlDir = resolve(join(stubDir, 'control'))
  await writeFile(logPath, '')
  await mkdir(controlDir, {recursive: true})
  server = spawn(process.execPath, ['dist/server.mjs'], {
    cwd: process.cwd(),
    env: codexServerEnv({home: fixtureHome, stub: stubPath, logPath, extra: {CODEX_STUB_CONTROL: controlDir}}),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  server.stderr?.resume()
  appUrl = await readAppUrl(server)
  const parsed = new URL(appUrl)
  origin = parsed.origin
  token = parsed.hash.replace(/^#token=/, '')
  const created = await api<Project>('/api/projects', {
    name: PROJECT,
    description: '',
    root: projectTemp,
    vault: vaultRoot,
    remote: '',
    remotePath: '',
  })
  projectId = created.id
  projectRoot = await realpath(created.root)
})

test.afterEach(async () => {
  const child = server
  if (child && child.exitCode === null && appUrl) await stopLiveSessions().catch(() => undefined)
  server = undefined
  await stopChild(child)
  await removeTree(fixtureHome)
  await removeTree(projectTemp)
  await removeTree(vaultRoot)
  await removeTree(stubDir)
  fixtureHome = ''
  projectRoot = ''
  projectTemp = ''
  vaultRoot = ''
  stubDir = ''
  stubPath = ''
  controlDir = ''
})

test.beforeEach(async () => {
  await stopLiveSessions()
  await resetControlDir()
})

test('highlights the live milestone phase, expands from the keyboard, and keeps chats primary at 400px', async ({page}) => {
  test.setTimeout(90_000)
  await initMilestoneRepo()
  const errors = await openWorkspace(page)
  await launchHeldMilestone(page, 'MILESTONE-HOLD REVIEW-HOLD CLARIFY-HOLD Add a feature flag')
  await expectCurrentPhase(page, 'Building')
  await expectNativeDetails(page)
  const details = detailsControl(page)
  const summary = summaryControl(page)
  const collapsed = await timeline(page).innerText()
  await summary.focus()
  await expect(summary).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(details).toHaveAttribute('open', '')
  await expect(details.locator('dl')).toBeVisible()
  await expect.poll(async () => (await timeline(page).innerText()).length).toBeGreaterThan(collapsed.length)
  await expect(timeline(page)).toContainText(/\d+:\d{2}|elapsed|repair|retry|clarif|completed|pending/i)
  await page.keyboard.press(' ')
  await expect(details).not.toHaveAttribute('open')
  await expectChatsPrimary(page)
  await auditWall(page)

  await writeFile(join(controlDir, 'advance-milestone-hold'), '1')
  await waitForControlFile('ready-review-hold')
  await expectCurrentPhase(page, 'Reviewing')
  await expectChatsPrimary(page)

  await page.setViewportSize({width: 400, height: 700})
  await expect(wall(page)).toBeVisible()
  await expect(timeline(page)).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await expectCurrentPhase(page, 'Reviewing')
  await expectChatsPrimary(page)
  await expect(wall(page).getByRole('region', {name: 'Reviewer conversation'})).toBeVisible()
  await summary.focus()
  await page.keyboard.press('Enter')
  await expect(details).toHaveAttribute('open', '')
  await expectNoHorizontalOverflow(page)
  await expectChatsPrimary(page)
  await auditWall(page)
  const button=details.getByRole('button',{name:'Copy summary'})
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async(value:string)=>{document.body.dataset.copied=value}},configurable:true}))
  await button.focus()
  await page.keyboard.press('Enter')
  await expect(details.getByRole('status')).toHaveText('Copied')
  expect(await page.evaluate(()=>document.body.dataset.copied)).toContain('# Milestone summary')
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true})
    document.execCommand=()=>false
  })
  await button.focus()
  await page.keyboard.press('Space')
  await expect(details.getByRole('status')).toHaveText('Copy failed')
  await expectNoHorizontalOverflow(page)
  await expectChatsPrimary(page)
  expect(errors).toEqual([])
})

test('preserves timeline progress across reload and resume, then keeps Completed after finish', async ({page}) => {
  test.setTimeout(90_000)
  await initMilestoneRepo()
  const errors = await openWorkspace(page)
  await launchHeldMilestone(page, 'MILESTONE-HOLD REVIEW-HOLD Add a feature flag')
  await expectCurrentPhase(page, 'Building')
  await page.reload()
  await expect(wall(page)).toBeVisible()
  await expectCurrentPhase(page, 'Building')
  await expectChatsPrimary(page)

  await wall(page).getByRole('button', {name: 'Stop team'}).click()
  await expect(wall(page).getByRole('button', {name: 'Stop team'})).toHaveCount(0)
  await expect(wall(page).getByRole('button', {name: 'Resume'})).toBeVisible()
  await expectCurrentPhase(page, 'Building')
  await expect(timeline(page)).toContainText(/Paused/)

  await page.reload()
  await expect(wall(page).getByRole('button', {name: 'Resume'})).toBeVisible()
  await expectCurrentPhase(page, 'Building')
  await rm(join(controlDir, 'ready-milestone-hold'), {force: true})
  await wall(page).getByRole('button', {name: 'Resume'}).click()
  await page.getByRole('button', {name: 'Resume milestone'}).click()
  await expect(wall(page).getByRole('button', {name: 'Stop team'})).toBeVisible({timeout: 20_000})
  await waitForControlFile('ready-milestone-hold')
  await expectCurrentPhase(page, 'Building')
  await expectChatsPrimary(page)

  await writeFile(join(controlDir, 'advance-milestone-hold'), '1')
  await waitForControlFile('ready-review-hold')
  await expectCurrentPhase(page, 'Reviewing')
  await writeFile(join(controlDir, 'advance-review-hold'), '1')
  await expect(wall(page)).toContainText(LEAD, {timeout: 20_000})
  await expect(wall(page)).toContainText('Review approved')
  await expect.poll(async () => {
    const current = timeline(page).locator('[aria-current="step"]')
    if (await current.count() !== 1) return ''
    return await current.innerText()
  }).toMatch(/Completed/)
  await expect(timeline(page)).toContainText('Completed')
  await expect(timeline(page).locator('[aria-current="step"]')).not.toContainText('Finalizing')
  await expect(timeline(page).locator('li').filter({hasText: 'Repairing'})).toContainText('skipped')
  await expect(timeline(page).locator('li').filter({hasText: 'Repairing'})).not.toContainText('completed')

  await page.reload()
  await expect(wall(page)).toContainText(LEAD)
  await expect(timeline(page)).toContainText('Completed')
  await expect(timeline(page).locator('[aria-current="step"]')).toContainText('Completed')
  await expect(timeline(page)).toContainText('Planning')
  await expect(timeline(page)).toContainText('Building')
  await expect(timeline(page)).toContainText('Reviewing')
  await expectChatsPrimary(page)
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('Mission Control drafts, edits, checkpoints, resumes and applies a two-step roadmap',async({page})=>{
  test.setTimeout(90000)
  await initMilestoneRepo()
  const errors=await openWorkspace(page)
  const open=()=>page.getByRole('button',{name:'Mission Control',exact:true}).click()
  await open()
  const dialog=page.getByRole('dialog',{name:'Mission Control'})
  const audit=async()=>{
    const result=await new AxeBuilder({page}).include('.mission').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()
    expect(result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])).toEqual([])
  }
  const startButton = dialog.getByRole('button',{name:'Start roadmap'})
  await expect(startButton).toBeDisabled()
  await expect(dialog.getByText('Describe the goal to get started.')).toBeVisible()
  const settings = dialog.getByRole('region',{name:'Run settings'})
  await expect(settings).toBeInViewport()
  const goal = dialog.getByLabel('What should the team build?')
  expect((await settings.boundingBox())!.x).toBeGreaterThan((await goal.boundingBox())!.x)
  await dialog.getByLabel('What should the team build?').fill('Implement feature flags and verify both defaults.')
  await dialog.getByRole('button',{name:'Draft with agent'}).click()
  await expect(dialog.getByLabel('Step 2',{exact:true})).toHaveValue('Add second flag',{timeout:15000})
  await dialog.getByRole('button',{name:'Add step'}).click()
  await dialog.getByLabel('Step 3 after step 2').press('Space')
  await dialog.getByRole('button',{name:'Remove step 3'}).click()
  await expect(dialog.getByLabel('Step 2 after step 1')).toBeChecked()
  await audit()
  if(process.env.SYNAPSE_UI_SHOTS)await page.screenshot({path:join(process.env.SYNAPSE_UI_SHOTS,'editor.png')})
  await page.setViewportSize({width:390,height:844})
  await expect.poll(()=>dialog.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
  if(process.env.SYNAPSE_UI_SHOTS)await page.screenshot({path:join(process.env.SYNAPSE_UI_SHOTS,'compact.png')})
  await dialog.getByRole('button',{name:'Run settings',exact:true}).press('Enter')
  await expect(settings).toBeFocused()
  await expect(settings).toBeInViewport()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button',{name:/Providers and models/})).toBeFocused()
  await dialog.getByRole('button',{name:'Start roadmap'}).click()
  await dialog.getByRole('button',{name:'Confirm start'}).click()
  await expect(dialog).toContainText('Approval checkpoint reached',{timeout:30000})
  await expect(dialog).toContainText('1 of 2 integrated')
  await page.setViewportSize({width:1440,height:900})
  await page.reload()
  await open()
  await dialog.getByRole('button',{name:'Resume roadmap'}).click()
  await dialog.getByRole('button',{name:'Confirm resume'}).click()
  await expect(dialog).toContainText('2 of 2 integrated',{timeout:30000})
  await expect(dialog).toContainText('Combined patch ready')
  await audit()
  await dialog.getByRole('button',{name:'Open step 1'}).click()
  await page.locator('.agent-wall').getByRole('button',{name:'Mission Control'}).click()
  await expect(dialog).toContainText('Combined patch ready')
  if(process.env.SYNAPSE_UI_SHOTS)await page.screenshot({path:join(process.env.SYNAPSE_UI_SHOTS,'progress.png')})
  await expect(readFile(join(projectRoot,'flag.ts'))).rejects.toMatchObject({code:'ENOENT'})
  await dialog.getByRole('button',{name:'Review combined patch'}).click()
  const preview=dialog.getByRole('region',{name:'Patch preview'})
  await expect(preview).toBeFocused()
  await expect(preview).toBeInViewport()
  await dialog.getByRole('button',{name:'Apply to project'}).click()
  await dialog.getByRole('button',{name:'Confirm apply'}).click()
  await expect(dialog).toContainText('Combined patch applied')
  await dialog.getByRole('button', {name:'Save roadmap as memory'}).click()
  const draft=dialog.getByLabel('Roadmap memory draft')
  await expect(draft).toHaveValue(/Applied to the project/)
  await expect(draft).toHaveValue(/second.ts/)
  await draft.fill('# Flag defaults\n\nKeep the flags enabled.')
  await dialog.getByRole('button',{name:'Save project memory'}).click()
  await expect(dialog).toContainText('Saved to Memory/Flag defaults')
  const workspace=await api<Snapshot>('/api/workspace')
  expect(workspace.notes.filter(n=>n.projectId===projectId&&n.kind==='memory'&&n.body.includes('Keep the flags enabled.'))).toHaveLength(1)
  for(const name of ['flag.ts','second.ts'])expect(await readFile(join(projectRoot,name),'utf8')).toContain('export const flag')
  expect(errors).toEqual([])
})

test('Supervised rollback preserves the project and restores a pending step after reload',async({page})=>{
  test.setTimeout(60000)
  await initMilestoneRepo()
  const errors=await openWorkspace(page)
  const open=()=>page.getByRole('button',{name:'Mission Control',exact:true}).click()
  await open()
  const dialog=page.getByRole('dialog',{name:'Mission Control'})
  await dialog.getByLabel('What should the team build?').fill('Implement feature flags and verify both defaults.')
  await dialog.getByLabel('Step 1',{exact:true}).fill('Add a feature flag')
  await dialog.getByLabel('Execution mode').selectOption('supervised')
  await dialog.getByRole('button',{name:'Start roadmap'}).click()
  await dialog.getByRole('button',{name:'Confirm start'}).click()
  await expect(dialog).toContainText('Combined patch ready',{timeout:30000})
  const checkout = dialog.getByRole('button', {name:'Integration checkout', exact:true})
  await checkout.press('Enter')
  await expect(checkout).toHaveAttribute('aria-expanded', 'true')
  await dialog.getByRole('button',{name:'Roll back last wave'}).click()
  await dialog.getByRole('button',{name:'Confirm rollback'}).click()
  await expect(dialog).toContainText('Last wave rolled back')
  await page.reload()
  await open()
  await expect(dialog.getByRole('button',{name:'Resume roadmap'})).toBeVisible()
  await expect(dialog.getByRole('button',{name:'Review combined patch'})).toHaveCount(0)
  await expect(readFile(join(projectRoot,'flag.ts'))).rejects.toMatchObject({code:'ENOENT'})
  expect(errors).toEqual([])
})

test('Mission Control can recover a checkpoint after a selected memory is deleted', async ({page}) => {
  test.setTimeout(90_000)
  await initMilestoneRepo()
  const path = 'Memory/Flag notes.md'
  await api('/api/notes', {projectId, kind: 'memory', path, body: 'Flag rollout conventions.'})
  const errors = await openWorkspace(page)
  await page.getByRole('navigation', {name: 'Project tools'}).getByRole('button', {name: 'Mission Control'}).click()
  const dialog = page.getByRole('dialog', {name: 'Mission Control'})
  await dialog.getByLabel('What should the team build?').fill('Implement feature flags and verify both defaults.')
  await dialog.getByRole('button', {name: 'Draft with agent'}).click()
  await expect(dialog.getByLabel('Step 2', {exact: true})).toHaveValue('Add second flag', {timeout: 15_000})
  const picker = dialog.locator('.step-memories').nth(1)
  await picker.getByRole('button', {name: /Project memory/}).click()
  await picker.getByRole('button', {name: 'Attach ' + path + ' to step 2'}).click()
  await dialog.getByRole('button', {name: 'Start roadmap'}).click()
  await expect(dialog.locator('.mission-confirm')).toContainText('Step 2 shares ' + path)
  await dialog.getByRole('button', {name: 'Confirm start'}).click()
  await expect(dialog).toContainText('Approval checkpoint reached', {timeout: 30_000})
  await rm(join(vaultRoot, path))
  const resume = async () => {
    await dialog.getByRole('button', {name: 'Resume roadmap'}).click()
    await dialog.getByRole('button', {name: 'Confirm resume'}).click()
  }
  await resume()
  await expect(dialog).toContainText('A project memory changed or is missing', {timeout: 15_000})
  await expect(dialog).toContainText('1 of 2 integrated')
  await dialog.getByRole('button', {name: 'Attached project memories'}).click()
  await dialog.getByRole('button', {name: 'Remove unfinished steps’ memories'}).click()
  await expect(dialog.locator('.mission-confirm')).toContainText('Automatic Apply will turn off')
  await dialog.getByRole('button', {name: 'Confirm detach'}).click()
  await expect(dialog.getByRole('button', {name: 'Attached project memories'})).toHaveCount(0)
  await resume()
  await expect(dialog).toContainText('2 of 2 integrated', {timeout: 30_000})
  await expect(dialog).toContainText('Combined patch ready')
  for (const name of ['flag.ts', 'second.ts']) {
    await expect(readFile(join(projectRoot, name), 'utf8')).rejects.toMatchObject({code: 'ENOENT'})
  }
  expect(errors).toEqual([])
})

test('tunes locally, pauses a live team, redirects the step and exposes usage for both attempts',async({page})=>{
  test.setTimeout(100_000)
  await initMilestoneRepo()
  const errors=await openWorkspace(page)
  await page.getByRole('navigation',{name:'Project tools'}).getByRole('button',{name:'Mission Control'}).click()
  const dialog=page.getByRole('dialog',{name:'Mission Control'})
  const button=(name:string)=>dialog.getByRole('button',{name,exact:true})
  const audit=async()=>{
    await expect.poll(()=>dialog.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
    const result=await new AxeBuilder({page}).include('.mission').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()
    expect(result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])).toEqual([])
  }
  await dialog.getByLabel('What should the team build?').fill('Improve the settings page with the README flag')
  await button('Tune locally').click()
  await expect(dialog.getByLabel('Step 1',{exact:true})).toHaveValue(/settings page/)
  await expect(dialog.locator('.roadmap-guidance')).not.toHaveCount(0)
  await expect(dialog.getByText(/Verify keyboard navigation/)).toBeVisible()
  await expect(dialog.getByLabel(/Use local assignments/)).toBeChecked()
  expect((await workspace()).sessions.filter(s=>s.projectId===projectId)).toHaveLength(0)
  await page.setViewportSize({width:390,height:844})
  await audit()
  if(process.env.SYNAPSE_UI_SHOTS)await page.screenshot({path:join(process.env.SYNAPSE_UI_SHOTS,'tune.png')})
  await dialog.getByLabel('Step 1',{exact:true}).fill('MILESTONE-HOLD Implement the flag')
  await button('Start roadmap').click()
  await expect(dialog.locator('.mission-confirm')).toContainText('Local assignments')
  await button('Confirm start').click()
  await waitForControlFile('ready-milestone-hold')
  // A worker can start between the last UI poll and the user's pause click.
  let pauses=0
  await page.route('**/api/roadmap/*',route=>{
    const request=route.request()
    if(request.method()==='POST' && request.postDataJSON().action==='pause' && ++pauses===1){
      return route.continue({postData:JSON.stringify({...request.postDataJSON(),revision:0})})
    }
    return route.continue()
  })
  await button('Pause roadmap').click()
  await expect(button('Resume roadmap')).toBeVisible({timeout:20000})
  expect(pauses).toBe(2)
  await button('Redirect a step').click()
  await dialog.getByLabel('Updated step instructions').fill('Implement the flag with the default enabled')
  await button('Review redirect').click()
  await audit()
  await button('Confirm redirect').click()
  await expect(dialog).toContainText('Step 1 redirected')
  // Only the second attempt reports a reviewer restart. Simulate one missing
  // usage record and one reported turn without changing provider behavior.
  const prior = new Set((await workspace()).sessions.map(s => s.id))
  await page.route('**/api/workspace', async route => {
    const response = await route.fetch()
    const data = await response.json() as Snapshot
    for (const member of data.sessions) {
      if (!prior.has(member.id) && member.team?.role === 'Reviewer') {
        member.team.restartUsage = [17, null]
        member.team.repairs = 3
        member.team.priorTokens = 17
        member.usage = {scope:'turn',inputTokens:2,outputTokens:1}
      } else if (!prior.has(member.id) && member.team?.role === 'Lead') {
        member.team.repairs = 1
        member.team.clarifications = 2
      } else if (!prior.has(member.id) && member.team?.role === 'Builder') {
        member.usage = {scope:'turn',inputTokens:55,outputTokens:5}
      }
    }
    await route.fulfill({response,json:{...data, providers:{codex:true,grok:false,opencode:false}}})
  })
  await button('Resume roadmap').click()
  await button('Confirm resume').click()
  await expect(dialog).toContainText('Combined patch ready',{timeout:30000})
  await expect(dialog.locator('.roadmap-progress-member')).toHaveCount(4)
  await button('Usage by role').click()
  await dialog.getByLabel('Usage for step').selectOption('1')
  const attempt=dialog.getByLabel('Usage for attempt')
  await expect(attempt.locator('option')).toHaveCount(3)
  await attempt.selectOption('1')
  await expect(dialog.locator('.usage-breakdown').first()).toBeVisible()
  const summary = dialog.locator('.restart-summary')
  await expect(summary).toHaveCount(0)
  await expect(dialog.locator('.review-summary')).toHaveCount(0)
  await attempt.selectOption('2')
  await expect(dialog.locator('.review-summary')).toHaveText('2 review clarifications · 1 repair')
  await expect(summary).toContainText('2 role restarts')
  await expect(summary).toContainText('17 tokens reported')
  await expect(summary).toContainText('1 report missing')
  const rows = dialog.locator('.usage-breakdown')
  await expect(rows).toHaveCount(4)
  await expect(rows.filter({hasText:'Builder'})).toContainText(/75(?:[.,]0)?%/)
  await expect(rows.locator('.usage-highest-label')).toHaveCount(1)
  await expect(rows.filter({hasText:'Builder'})).toContainText('Highest')
  await expect(rows.filter({hasText:'Reviewer'})).toContainText(/25(?:[.,]0)?%/)
  await expect(rows.filter({hasText:'Verifier'})).not.toContainText('%')
  await audit()
  await rows.last().evaluate(row => row.scrollIntoView({block:'center'}))
  await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  if(process.env.SYNAPSE_UI_SHOTS)await page.screenshot({path:join(process.env.SYNAPSE_UI_SHOTS,'usage.png')})
  expect(errors).toEqual([])
})
