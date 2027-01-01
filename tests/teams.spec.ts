import AxeBuilder from '@axe-core/playwright'
import {expect, test, type Page} from '@playwright/test'
import {execFileSync, spawn, type ChildProcess} from 'node:child_process'
import {mkdir, mkdtemp, readFile, realpath, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {isAbsolute, join, resolve} from 'node:path'
import {sanitizedGitEnv} from '../apps/server/src/gitEnv'
import {initialWorkers} from '../packages/shared/src/team'
import type {Project, Session, Snapshot} from '../packages/shared/src/model'
import {codexServerEnv, protocolLog, removeTree, stopChild, writeCodexStub} from './codex-fixture'

interface ClientMsg {
  method?: string
  params?: {threadId?: string; sandbox?: string; cwd?: string}
}

const PROJECT = 'Team Fixture'
const HOLD = 'TEAM-HOLD Coordinate the isolated fixture.'
const HANG = 'TEAM-HANG Hold both workers until stop.'
const IMPL = 'IMPLEMENTATION-READY'
const VERIFY = 'VERIFICATION-READY'
const LEAD = 'LEAD-SUMMARY-READY'
const [implementation, verification] = initialWorkers()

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
  const complete=()=>send({method:'turn/completed',params:{turn:{status:'completed'}}})
  if(text!==${JSON.stringify(LEAD)}||!controlDir||!existsSync(join(controlDir,'advance-milestone')))return complete()
  holdTimer=setInterval(()=>{
    if(!existsSync(join(controlDir,'advance-lead')))return
    stopHold()
    complete()
  },20)
}
const workerRole=text=>{
  if(text.includes('You are a team worker with role Implementation'))return 'implementation'
  if(text.includes('You are a team worker with role Verification'))return 'verification'
  return ''
}
const workerAnswer=role=>role==='implementation'?${JSON.stringify(IMPL)}:${JSON.stringify(VERIFY)}
const holdOrFinish=(role, text, answer)=>{
  const done=()=>finish(answer)
  if(!text.includes('MILESTONE-HOLD')){done();return}
  if(controlDir)writeFileSync(join(controlDir,'ready-'+role),'1')
  const advancePath=controlDir?join(controlDir,'advance-milestone'):''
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
    if(text.includes('read-only lead of a local development milestone')){
      finish('Builder: Add a flag\\nVerifier: Inspect defaults\\nReviewer: Verify the flag')
      return
    }
    if(text.includes('team worker with role Builder')){
      if(!process.cwd().includes('worktrees'))throw Error('Missing private checkout')
      writeFileSync(join(process.cwd(),'flag.ts'),'export const flag = true\\n')
      holdOrFinish('builder', text, 'Flag implemented')
      return
    }
    if(text.includes('team worker with role Test Builder')){
      if(!process.cwd().includes('worktrees'))throw Error('Missing private checkout')
      writeFileSync(join(process.cwd(),'flag.test.ts'),text.includes('PRIVATE-FIXTURE') ? '// password=synthetic-only' : '// Regression check for the test flag')
      finish('Test implemented')
      return
    }
    if(text.includes('team worker with role Verifier')){
      holdOrFinish('verifier', text, 'Check the flag default')
      return
    }
    if(text.includes('Restate your findings on the same patch')){
      finish('APPROVED\\nClarified flag review.')
      return
    }
    if(text.includes('team worker with role Reviewer')){
      if(!text.includes('+export const flag = true') || !text.includes('Check the flag default'))throw Error('Missing evidence')
      if(text.includes('MILESTONE-HOLD')){
        finish('CHANGES_REQUESTED\\nCheck the flag.\\n**UNVERIFIED**\\nTests not run.')
        return
      }
      holdOrFinish('reviewer', text, 'APPROVED\\nDefault verified from the patch.')
      return
    }
    if(text.includes('You are the team lead')){
      finish(${JSON.stringify(LEAD)})
      return
    }
    const role=workerRole(text)
    if(!role){
      finish('STUB-SINGLE')
      return
    }
    if(role==='implementation' && text.includes('TEAM-SHARED')){
      if(!process.cwd().includes('worktrees'))throw Error('Missing private checkout')
      const target=join(process.cwd(),'shared.ts')
      writeFileSync(target,require('node:fs').readFileSync(target,'utf8').replace('line 12','worker'))
    }
    if(role==='implementation' && text.includes('TEAM-WRITE')) {
      if(!process.cwd().includes('worktrees'))throw Error('Missing private checkout')
      writeFileSync(join(process.cwd(),'worker result.ts'),'export const answer = 42\\n')
      send({method:'turn/diff/updated',params:{diff:'diff --git a/worker result.ts b/worker result.ts\\nnew file mode 100644\\n--- /dev/null\\n+++ b/worker result.ts\\n@@ -0,0 +1 @@\\n+export const answer = 42\\n'}})
    }
    if(controlDir)writeFileSync(join(controlDir,'ready-'+role),'1')
    if(text.includes('TEAM-HANG'))return
    const advancePath=controlDir?join(controlDir,'advance-'+role):''
    holdTimer=setInterval(()=>{
      if(!advancePath||!existsSync(advancePath))return
      stopHold()
      finish(workerAnswer(role))
    },20)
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

function samePath(left: string, right: string): boolean {
  const a = resolve(left)
  const b = resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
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

async function projectSessions(): Promise<Session[]> {
  const snap = await workspace()
  return snap.sessions.filter(session => session.projectId === projectId)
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
  }).toBe(true)
}

async function advanceWorkers(): Promise<void> {
  await writeFile(join(controlDir, 'advance-implementation'), '1')
  await writeFile(join(controlDir, 'advance-verification'), '1')
}

async function readLog(): Promise<ClientMsg[]> {
  const raw = await readFile(logPath, 'utf8').catch(() => '')
  return raw.split('\n').filter(Boolean).map(line => JSON.parse(line) as ClientMsg)
}

function turnStarts(log: ClientMsg[]): number {
  return log.filter(message => message.method === 'turn/start').length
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
  await expect(page.locator('.topbar-crumb')).toContainText('New session')
}

async function enableTeam(page: Page): Promise<void> {
  const team = page.getByRole('button', {name: 'Team', exact: true})
  await expect(team).toBeVisible()
  await team.click()
  await expect(team).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('group', {name: /Workers/})).toBeVisible()
  await expect(page.getByLabel('Role for worker 1')).toHaveValue(implementation.role)
  await expect(page.getByLabel('Role for worker 2')).toHaveValue(verification.role)
  await expect(page.getByLabel('Assignment for worker 1')).toHaveValue(implementation.brief)
  await expect(page.getByLabel('Assignment for worker 2')).toHaveValue(verification.brief)
  await expect(page.getByLabel('Allow edits in a separate worktree for worker 1')).not.toBeChecked()
  await expect(page.getByLabel('Allow edits in a separate worktree for worker 2')).not.toBeChecked()
  await expect(page.getByRole('button', {name: /^Permissions/})).toHaveCount(0)
  await expect(page.getByRole('button', {name: 'Run team', exact: true})).toBeVisible()
  await expect(page.getByLabel('Prompt', {exact: true})).toHaveAttribute('placeholder', 'What should the team work on?')
}

async function launchTeam(page: Page, prompt: string): Promise<void> {
  await page.getByLabel('Prompt', {exact: true}).fill(prompt)
  await page.getByRole('button', {name: 'Run team', exact: true}).click()
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.getByRole('region', {name: 'Team'})).toBeVisible()
}

function teamPanel(page: Page) {
  return page.getByRole('region', {name: 'Team'})
}

function memberButton(page: Page, role: string, status: string) {
  return teamPanel(page).getByRole('button', {name: role + ' ' + status})
}

async function expectWorkersRunning(page: Page): Promise<void> {
  await waitForControlFile('ready-implementation')
  await waitForControlFile('ready-verification')
  await expect(memberButton(page, 'Implementation', 'running')).toBeVisible()
  await expect(memberButton(page, 'Verification', 'running')).toBeVisible()
  await expect(teamPanel(page).getByRole('status')).toContainText('0/2 workers done')
  await expect(page.getByRole('button', {name: 'Stop Implementation'})).toBeVisible()
  await expect(page.getByRole('button', {name: 'Stop Verification'})).toBeVisible()
  await expect(page.getByRole('button', {name: 'Stop team'})).toBeVisible()
}

async function auditTeam(page: Page) {
  const result = await new AxeBuilder({page}).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze()
  expect(result.violations.map(v => ({
    rule: v.id, impact: v.impact, targets: v.nodes.map(n => n.target),
  }))).toEqual([])
}

type Box = {x: number; y: number; width: number; height: number}

function overlap(a: Box, b: Box): boolean {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 1 && h > 1
}

function toolbarElapsed(text: string): string | undefined {
  return text.match(/\b\d+:\d{2}(?::\d{2})?\b/)?.[0]
}

function toolbarCount(text: string, label: string): number | undefined {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = text.match(new RegExp('(?:^|\\b)(\\d+)\\s*' + escaped + '\\b|\\b' + escaped + '\\s*:?\\s*(\\d+)', 'i'))
  if (!match) return undefined
  return Number(match[1] ?? match[2])
}

function wallToolbar(page: Page) {
  return page.getByRole('region', {name: 'Agent wall', exact: true}).locator('.wall-toolbar')
}

async function expectWallToolbarActivity(page: Page): Promise<string> {
  const toolbar = wallToolbar(page).getByRole('group', {name:'Team activity'})
  await expect(toolbar).toBeVisible()
  await expect(toolbar).toContainText(/running/i)
  await expect(toolbar).toContainText(/completed/i)
  await expect(toolbar).toContainText(/waiting/i)
  await expect(toolbar).toContainText(/failed/i)
  await expect(toolbar).toContainText(/quiet/i)
  await expect.poll(async () => toolbarElapsed(await toolbar.innerText()) ?? '').toMatch(/^\d+:\d{2}(?::\d{2})?$/)
  return await toolbar.innerText()
}

async function expectToolbarClear(page: Page): Promise<void> {
  const toolbar = wallToolbar(page)
  const boxes = await toolbar.evaluate(element => {
    const visible = (node: Element) => {
      const box = node.getBoundingClientRect()
      const style = getComputedStyle(node)
      return box.width > 1 && box.height > 1 && style.visibility !== 'hidden' && style.display !== 'none'
    }
    const rect = (node: Element | null | undefined) => {
      if (!node || !visible(node)) return null
      const box = node.getBoundingClientRect()
      return {x: box.x, y: box.y, width: box.width, height: box.height}
    }
    const resume = [...element.querySelectorAll('button')].find(node => (node.textContent || '').trim() === 'Resume')
    return {
      summary: rect(element.querySelector('.wall-team')),
      focus: rect(element.querySelector('button.wall-focus')),
      resources: rect(element.querySelector('.resource-strip')),
      resume: rect(resume),
    }
  })
  expect(boxes.summary, 'team activity summary').toBeTruthy()
  expect(boxes.resources, 'team resources').toBeTruthy()
  const pairs: Array<[string, Box | null, string, Box | null]> = [
    ['summary', boxes.summary, 'Focus Builder', boxes.focus],
    ['summary', boxes.summary, 'resources', boxes.resources],
    ['summary', boxes.summary, 'Resume', boxes.resume],
    ['Focus Builder', boxes.focus, 'resources', boxes.resources],
    ['Focus Builder', boxes.focus, 'Resume', boxes.resume],
    ['resources', boxes.resources, 'Resume', boxes.resume],
  ]
  for (const [leftName, left, rightName, right] of pairs) {
    if (!left || !right) continue
    expect(overlap(left, right), leftName + ' overlaps ' + rightName).toBe(false)
  }
}

async function initMilestoneRepo(): Promise<void> {
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'), ...args,
  ], {cwd: projectRoot, env: sanitizedGitEnv()})
  git('init', '-q')
  git('add', 'README.md')
  git('commit', '--allow-empty', '-qm', 'Team activity baseline')
}

async function launchHeldMilestone(page: Page, prompt: string): Promise<void> {
  await openNewSession(page)
  await page.getByRole('button', {name: 'Milestone', exact: true}).click()
  await page.getByLabel('Prompt', {exact: true}).fill(prompt)
  await page.getByLabel('Allow Builder to edit', {exact: false}).check()
  await page.getByRole('button', {name: 'Run milestone', exact: true}).click()
  const wall = page.getByRole('region', {name: 'Agent wall', exact: true})
  await expect(wall).toBeVisible({timeout: 20_000})
  for (const name of ['ready-builder', 'ready-verifier']) {
    const path = join(controlDir, name)
    await expect.poll(async () => {
      try {
        return (await readFile(path, 'utf8')).trim().length > 0
      } catch {
        return false
      }
    }, {timeout: 20_000}).toBe(true)
  }
}

test.use({viewport: {width: 1536, height: 864}})

test.afterEach(async ({page}) => {
  await page.unrouteAll({behavior:'wait'})
})

test.beforeAll(async () => {
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-teams-ui-'))
  projectTemp = await mkdtemp(join(tmpdir(), 'synapse-teams-project-'))
  vaultRoot = await mkdtemp(join(tmpdir(), 'synapse-teams-vault-'))
  stubDir = await mkdtemp(join(tmpdir(), 'synapse-codex-stub-'))
  projectRoot = projectTemp
  await writeFile(join(projectRoot, 'README.md'), 'Synthetic team fixture.\n')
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

test.afterAll(async () => {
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

test('starts a default team from New session, runs both workers, and returns from a worker to the lead summary', async ({page}) => {
  const errors = await openWorkspace(page)
  await openNewSession(page)
  await expect(page.getByRole('button', {name: 'Agent · Codex'})).toBeVisible()
  await enableTeam(page)
  await auditTeam(page)
  const before = await readLog()
  const prior = new Set((await projectSessions()).map(session => session.id))
  await launchTeam(page, HOLD)
  await expectWorkersRunning(page)
  expect(turnStarts(await readLog()) - turnStarts(before)).toBe(2)
  const started = (await readLog()).slice(before.length)
  expect(started.filter(message => message.method === 'thread/start').every(message => message.params?.sandbox === 'read-only')).toBe(true)
  const starts = started.filter(message => message.method === 'thread/start')
  expect(starts).toHaveLength(2)
  for (const message of starts) {
    const cwd = message.params?.cwd
    expect(cwd && isAbsolute(cwd)).toBe(true)
    expect(samePath(await realpath(cwd!), projectRoot)).toBe(true)
  }
  await expect(page.getByRole('status').filter({hasText: 'Waiting for workers'})).toBeVisible()
  await auditTeam(page)
  await advanceWorkers()
  await expect(page.locator('.session-state')).toHaveText('complete')
  await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(LEAD)
  await expect(page.getByRole('log', {name: 'Session activity'})).toContainText('2 of 2 workers returned answers')
  await expect(teamPanel(page).getByRole('status')).toContainText('2/2 workers done')
  await expect(page.locator('.session-provider')).toContainText('Codex · Lead')
  await expect(memberButton(page, 'Implementation', 'complete')).toBeVisible()
  await expect(memberButton(page, 'Verification', 'complete')).toBeVisible()
  await memberButton(page, 'Implementation', 'complete').click()
  await expect(page.getByRole('region', {name: 'Team member'})).toBeVisible()
  await expect(page.locator('.session-title')).toContainText('Implementation')
  await auditTeam(page)
  await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(IMPL)
  await expect(page.getByRole('log', {name: 'Session activity'})).not.toContainText(VERIFY)
  await expect(page.getByRole('log', {name: 'Session activity'})).not.toContainText(LEAD)
  await page.getByRole('button', {name: 'Implementation · Switch worker'}).click()
  await page.getByRole('region', {name: 'Team member'}).getByRole('button', {name: 'Verification complete'}).click()
  await expect(page.locator('.session-title')).toContainText('Verification')
  await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(VERIFY)
  await page.getByRole('button', {name: 'Back to lead'}).click()
  await expect(page.getByRole('region', {name: 'Team'})).toBeVisible()
  await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(LEAD)
  await expect(page.getByRole('button', {name: 'Stop team'})).toHaveCount(0)
  const after = await readLog()
  expect(turnStarts(after) - turnStarts(before)).toBe(3)
  const members = (await projectSessions()).filter(session => !prior.has(session.id))
  expect(members).toHaveLength(3)
  expect(members.filter(session => session.team?.index === 0)).toHaveLength(1)
  expect(members.map(session => session.team?.role).sort()).toEqual(['Implementation', 'Lead', 'Verification'])
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('reuses the original team notes without including a later lead-only attachment', async ({page}) => {
  for (const name of ['Team plan', 'Lead only']) {
    await api('/api/notes', {projectId, kind:'note', path:name + '.md', body:'# ' + name})
  }
  await openWorkspace(page)
  await openNewSession(page)
  await enableTeam(page)
  await page.getByRole('button', {name:'Context notes (0)'}).click()
  await page.getByRole('checkbox', {name:/Team plan/}).check()
  await page.getByRole('button', {name:'Close context'}).click()
  await launchTeam(page, HOLD)
  await advanceWorkers()
  await expect(page.getByRole('log')).toContainText(LEAD)
  await page.locator('.context-selector').click()
  await page.getByRole('checkbox', {name:'Team plan'}).uncheck()
  await page.getByRole('checkbox', {name:'Lead only'}).check()
  await page.getByLabel('Follow up', {exact:true}).fill('Consider this separately.')
  await page.getByRole('button', {name:'Send follow-up'}).click()
  await expect(page.getByRole('log')).toContainText('STUB-SINGLE')
  await page.reload()
  await page.getByRole('button', {name:'Reuse team'}).click()
  const dialog = page.getByRole('dialog', {name:'Reuse team'})
  await expect(dialog.getByLabel('Prompt', {exact:true})).toHaveValue(HOLD)
  await expect(dialog.getByRole('list', {name:'Selected context'})).toHaveText('Team plan')
  await dialog.getByRole('button', {name:'Shared prompt preview'}).click()
  await expect(page.locator('.run-form-preview')).toContainText('Team plan.md')
  await expect(page.locator('.run-form-preview')).not.toContainText('Lead only.md')
})

test('stops one worker from the lead roster and can still stop the rest of the team', async ({page}) => {
  const errors = await openWorkspace(page)
  await openNewSession(page)
  await enableTeam(page)
  await launchTeam(page, HANG)
  await expectWorkersRunning(page)
  await page.getByRole('button', {name: 'Stop Implementation'}).click()
  await expect(memberButton(page, 'Implementation', 'stopped')).toBeVisible()
  await expect(page.getByRole('button', {name: 'Stop Implementation'})).toHaveCount(0)
  await expect(memberButton(page, 'Verification', 'running')).toBeVisible()
  await expect(page.getByRole('button', {name: 'Stop Verification'})).toBeVisible()
  await expect(page.locator('.session-state')).toHaveText('running')
  await expect(page.getByRole('button', {name: 'Stop team'})).toBeVisible()
  await page.getByRole('button', {name: 'Stop team'}).click()
  await expect(page.getByRole('button', {name: 'Stop team'})).toHaveCount(0)
  await expect.poll(async () => (await readLog()).some(message => message.method === 'turn/interrupt')).toBe(true)
  await expect(page.locator('.session-state')).toHaveText('stopped')
  await expect(memberButton(page, 'Implementation', 'stopped')).toBeVisible()
  await expect(memberButton(page, 'Verification', 'stopped')).toBeVisible()
  await expect(page.getByLabel('Follow up', {exact:true})).toHaveCount(0)
  await page.getByRole('button', {name: 'Reuse team'}).click()
  const retry = page.getByRole('dialog', {name:'Reuse team'})
  await expect(retry.getByLabel('Prompt', {exact:true})).toHaveValue(HANG)
  await expect(retry.getByLabel('Role for worker 1')).toHaveValue(implementation.role)
  await expect(retry.getByLabel('Role for worker 2')).toHaveValue(verification.role)
  await expect(retry.getByRole('button', {name:'Run team'})).toBeEnabled()
  await auditTeam(page)
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('recovers custom assignments after a checkout setup failure without granting edits', async ({page}) => {
  await openWorkspace(page)
  await openNewSession(page)
  await enableTeam(page)
  await page.getByLabel('Role for worker 1').fill('Frontend')
  await page.getByLabel('Assignment for worker 1').fill('Check keyboard navigation.')
  await page.getByLabel('Allow edits in a separate worktree for worker 1').check()
  const before = turnStarts(await readLog())
  await launchTeam(page, 'TEAM-RETRY Check the project launcher.')
  await expect(page.locator('.session-state')).toHaveText('error')
  await expect(page.getByText('No workers started', {exact:true}).first()).toBeAttached()
  await page.reload()
  await page.getByRole('button', {name:'Reuse team'}).click()
  const dialog = page.getByRole('dialog', {name:'Reuse team'})
  await expect(dialog.getByLabel('Prompt', {exact:true})).toHaveValue('TEAM-RETRY Check the project launcher.')
  await expect(dialog.getByLabel('Role for worker 1')).toHaveValue('Frontend')
  await expect(dialog.getByLabel('Assignment for worker 1')).toHaveValue('Check keyboard navigation.')
  await expect(dialog.getByLabel('Allow edits in a separate worktree for worker 1')).not.toBeChecked()
  expect(turnStarts(await readLog())).toBe(before)
})

test('prevents a duplicate team launch while the first request is still starting', async ({page}) => {
  const errors = await openWorkspace(page)
  await openNewSession(page)
  await enableTeam(page)
  const prior = new Set((await projectSessions()).map(session => session.id))
  let teamPosts = 0
  let release: (() => void) | undefined
  const held = new Promise<void>(resolveHold => {release = resolveHold})
  await page.route('**/api/teams', async route => {
    teamPosts += 1
    await held
    await route.continue()
  })
  await page.getByLabel('Prompt', {exact: true}).fill(HANG)
  await page.getByRole('button', {name: 'Run team', exact: true}).click()
  try {
    const starting = page.getByRole('button', {name: 'Starting…'})
    await expect(starting).toBeVisible()
    await expect(starting).toBeDisabled()
    await expect(page.getByLabel('Prompt', {exact: true})).toBeDisabled()
    await expect(page.getByRole('button', {name: 'Team', exact: true})).toBeDisabled()
    expect(teamPosts).toBe(1)
    release?.()
    await expect(page.locator('.session-pane')).toBeVisible()
    await expectWorkersRunning(page)
    expect(teamPosts).toBe(1)
    expect((await projectSessions()).filter(session => !prior.has(session.id))).toHaveLength(3)
    await page.getByRole('button', {name: 'Stop team'}).click()
    await expect(page.locator('.session-state')).toHaveText('stopped')
  } finally {
    release?.()
  }
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('keeps team assignments but never restores a write grant', async ({page}) => {
  await openWorkspace(page)
  await openNewSession(page)
  await enableTeam(page)
  const add = page.getByRole('button', {name: 'Add worker'})
  await add.focus()
  await page.keyboard.press('Enter')
  const role = page.getByLabel('Role for worker 3')
  await expect(role).toBeFocused()
  await role.fill('Docs')
  await page.getByLabel('Assignment for worker 3').fill('Review examples.')
  const write = page.getByLabel('Allow edits in a separate worktree for worker 3')
  await write.check()
  await page.getByLabel('Prompt', {exact:true}).fill('Document the behavior.')
  await page.reload()
  await expect(role).toHaveValue('Docs')
  await expect(write).not.toBeChecked()
  await expect(page.getByLabel('Assignment for worker 3')).toHaveValue('Review examples.')
  await page.getByRole('button', {name: 'Remove Docs'}).click()
  await expect(page.getByLabel('Role for worker 2')).toBeFocused()
  await page.getByRole('button', {name: 'Discard draft'}).click()
  await expect(page.getByRole('button', {name: 'Team',exact:true})).toHaveAttribute('aria-pressed','false')
})

test('applies a reviewed worker patch only after explicit confirmation', async ({page}) => {
  test.setTimeout(60_000)
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
    '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args,
  ], {cwd:projectRoot, env:sanitizedGitEnv(), windowsHide:true, encoding:'utf8'})
  git('init','-q')
  git('add','README.md')
  git('commit','-qm','Initial fixture')
  const file = join(projectRoot, 'worker result.ts')
  await openWorkspace(page)
  await openNewSession(page)
  await enableTeam(page)
  await page.getByLabel('Allow edits in a separate worktree for worker 1').check()
  await launchTeam(page, 'TEAM-WRITE Create a file for review.')
  await advanceWorkers()
  await expect(page.locator('.session-state')).toHaveText('complete', {timeout:30000})
  const review = teamPanel(page).getByRole('button', {name:'Review changes from Implementation'})
  const modal = page.getByRole('dialog', {name:/Worktree/})
  await memberButton(page, 'Implementation', 'complete').click()
  await page.locator('.turn-diff').getByRole('button', {name:'Worktree', exact:true}).click()
  await expect(modal).toContainText('worker result.ts', {timeout:15000})
  await page.keyboard.press('Escape')
  await page.getByRole('button', {name:'Back to lead'}).click()
  await review.click()
  await expect(modal.getByText('worker result.ts',{exact:true})).toBeVisible({timeout:15000})
  await expect(modal).toContainText('export const answer = 42')
  await auditTeam(page)
  await modal.getByRole('button',{name:'Apply 1 file',exact:true}).click()
  await expect(modal.getByRole('button',{name:'Cancel'})).toBeFocused()
  await modal.getByRole('button',{name:'Cancel'}).click()
  await expect(modal.getByRole('button',{name:'Apply 1 file',exact:true})).toBeFocused()
  await expect(readFile(file)).rejects.toMatchObject({code:'ENOENT'})
  await modal.getByRole('button',{name:'Apply 1 file',exact:true}).click()
  await modal.getByRole('button',{name:'Apply to project'}).click()
  await expect(modal).toContainText('Applied 1 file', {timeout:15000})
  expect((await readFile(file,'utf8')).trim()).toBe('export const answer = 42')
  expect(git('diff','--cached','--name-only')).toBe('')
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  await review.click()
  await expect(modal).toContainText('already present', {timeout:15000})
  await expect(modal.getByRole('button',{name:'Apply 1 file',exact:true})).toHaveCount(0)
  await modal.getByRole('button',{name:'Undo patch'}).click()
  await modal.getByRole('button',{name:'Confirm undo'}).click()
  await modal.getByRole('button',{name:'Apply 1 file',exact:true}).waitFor()
  await expect(readFile(file)).rejects.toMatchObject({code:'ENOENT'})
  await modal.getByRole('button',{name:'Apply 1 file',exact:true}).click()
  await modal.getByRole('button',{name:'Apply to project'}).click()
  await expect(modal).toContainText('Applied 1 file', {timeout:15000})
  await modal.getByRole('button',{name:'Review project'}).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.changes-files')).toContainText('worker result.ts')
})

test('applies and undoes a worker change alongside an unstaged edit in the same file', async ({page}) => {
  test.setTimeout(60_000)
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.com',
    '-c','commit.gpgsign=false','-c','core.hooksPath='+(process.platform==='win32'?'NUL':'/dev/null'),...args],
    {cwd:projectRoot,env:sanitizedGitEnv(),encoding:'utf8'})
  git('init','-q')
  const target=join(projectRoot,'shared.ts')
  const original=Array.from({length:20},(_,i)=>'// line '+i+'\n').join('')
  await writeFile(target,original)
  git('add','shared.ts')
  git('commit','-qm','Shared file')
  // Start with Git's actual checkout bytes, including CRLF on Windows.
  const checkout=git('cat-file','--filters','HEAD:shared.ts')
  const local='// my local change'+(checkout.includes('\r\n')?'\r\n':'\n')+checkout
  await writeFile(target,local)
  await openWorkspace(page)
  await openNewSession(page)
  await enableTeam(page)
  await page.getByLabel('Allow edits in a separate worktree for worker 1').check()
  await launchTeam(page,'TEAM-SHARED Update the shared file.')
  await advanceWorkers()
  await expect(page.locator('.session-state')).toHaveText('complete',{timeout:30000})
  await teamPanel(page).getByRole('button',{name:'Review changes from Implementation'}).click()
  const modal=page.getByRole('dialog',{name:/Worktree/})
  await expect(modal).toContainText('also have local edits')
  await modal.getByRole('button',{name:'Apply 1 file',exact:true}).click()
  await modal.getByRole('button',{name:'Apply to project'}).click()
  await expect(modal).toContainText('Applied 1 file')
  expect(await readFile(target,'utf8')).toBe(local.replace('line 12','worker'))
  await modal.getByRole('button',{name:'Undo patch'}).click()
  await modal.getByRole('button',{name:'Confirm undo'}).click()
  await expect(modal.getByRole('button',{name:'Apply 1 file',exact:true})).toBeVisible()
  expect(await readFile(target,'utf8')).toBe(local)
  expect(git('diff','--cached','--name-only')).toBe('')
})

test('keeps team setup, roster, and worker navigation usable at compact widths', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844})
  const errors = await openWorkspace(page)
  await openNewSession(page)
  await enableTeam(page)
  await expect(page.getByRole('button', {name: 'Team', exact: true})).toBeVisible()
  await expect(page.getByRole('button', {name: 'Run team', exact: true})).toBeInViewport({ratio:1})
  await page.getByLabel('Role for worker 1').scrollIntoViewIfNeeded()
  await expect(page.getByLabel('Role for worker 1')).toBeVisible()
  await page.getByLabel('Role for worker 2').scrollIntoViewIfNeeded()
  await expect(page.getByLabel('Role for worker 2')).toBeVisible()
  await page.getByRole('button', {name: 'Run team', exact: true}).scrollIntoViewIfNeeded()
  await expect(page.getByRole('button', {name: 'Run team', exact: true})).toBeVisible()
  await launchTeam(page, HANG)
  await expectWorkersRunning(page)
  await expect(teamPanel(page)).toBeVisible()
  await expect(page.getByRole('button', {name: 'Stop team'})).toBeVisible()
  await memberButton(page, 'Verification', 'running').click()
  await expect(page.getByRole('button',{name:'Stop worker',exact:true})).toBeVisible()
  await expect(page.getByRole('region', {name: 'Team member'})).toBeVisible()
  await expect(page.getByRole('button', {name: 'Back to lead'})).toBeVisible()
  await page.getByRole('button', {name: 'Back to lead'}).click()
  await expect(page.getByRole('region', {name: 'Team'})).toBeVisible()
  await page.setViewportSize({width: 320, height: 640})
  await expect(page.getByRole('button', {name: 'Stop team'})).toBeVisible()
  await expect(page.getByRole('button', {name: 'Stop Implementation'})).toBeVisible()
  await page.getByRole('button', {name: 'Stop team'}).click()
  await expect(page.locator('.session-state')).toHaveText('stopped')
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('runs a milestone, shows all four conversations and requires manual application',async({page})=>{
  test.setTimeout(60_000)
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.com',
    '-c','commit.gpgsign=false','-c','core.hooksPath='+(process.platform==='win32'?'NUL':'/dev/null'),...args],
    {cwd:projectRoot,env:sanitizedGitEnv()})
  git('init','-q')
  git('add','README.md')
  git('commit','--allow-empty','-qm','Milestone baseline')
  const errors = await openWorkspace(page)
  await openNewSession(page)
  await page.getByRole('button',{name:'Milestone',exact:true}).click()
  await page.getByLabel('Prompt',{exact:true}).fill('Add a feature flag')
  const launch = page.getByRole('button',{name:'Run milestone',exact:true})
  await expect(launch).toBeDisabled()
  await page.getByLabel('Allow Builder to edit',{exact:false}).check()
  await expect(page.getByText('Plan for 5 Codex turns')).toBeVisible()
  await page.getByLabel('Allow one repair',{exact:false}).check()
  await expect(page.getByText('Plan for 7 Codex turns')).toBeVisible()
  await launch.click()
  const wall = page.getByRole('region',{name:'Agent wall',exact:true})
  await expect(wall).toContainText('Default verified from the patch.',{timeout:20_000})
  await expect(wall).toContainText(LEAD)
  await expect(wall).toContainText('Review approved')
  await expect(wall.locator('.wall-pane')).toHaveCount(4)
  for(const name of ['Lead','Builder','Verifier','Reviewer']){
    await expect(wall.getByRole('region',{name:name+' conversation'})).toBeInViewport()
  }
  const split = wall.getByRole('separator',{name:'Resize columns'})
  const start = await split.getAttribute('aria-valuenow')
  await split.press('ArrowRight')
  expect(await split.getAttribute('aria-valuenow')).not.toBe(start)
  const resized = await split.getAttribute('aria-valuenow')
  const rows = wall.getByRole('separator',{name:'Resize rows'})
  const rowStart = await rows.getAttribute('aria-valuenow')
  const focus = wall.getByRole('button',{name:'Focus Builder',exact:true})
  await expect(focus).toBeVisible()
  await expect(focus).toHaveAttribute('aria-pressed','false')
  const grid = wall.locator('.wall-grid')
  const builderPane = wall.locator('.wall-pane').filter({has:page.getByRole('heading',{name:'Builder',exact:true})})
  await focus.click()
  await expect(focus).toHaveAttribute('aria-pressed','true')
  for(const name of ['Lead','Builder','Verifier','Reviewer']){
    await expect(wall.getByRole('region',{name:name+' conversation'})).toBeInViewport()
  }
  await expect.poll(async () => {
    const focusedGrid = await grid.boundingBox()
    const focusedBuilder = await builderPane.boundingBox()
    if(!focusedGrid || !focusedBuilder) return 0
    return Math.min(focusedBuilder.width / focusedGrid.width, focusedBuilder.height / focusedGrid.height)
  }).toBeGreaterThan(0.55)
  const full = wall.getByRole('button',{name:'Full screen Builder',exact:true})
  await full.click()
  await expect.poll(()=>page.evaluate(()=>document.fullscreenElement?.className)).toBe('wall-pane')
  await wall.getByRole('button',{name:'Exit full screen'}).click()
  await expect.poll(()=>page.evaluate(()=>!!document.fullscreenElement)).toBe(false)
  const focusedCols = await split.getAttribute('aria-valuenow')
  await split.press('ArrowLeft')
  expect(await split.getAttribute('aria-valuenow')).not.toBe(focusedCols)
  await focus.click()
  await expect(focus).toHaveAttribute('aria-pressed','false')
  await expect.poll(() => split.getAttribute('aria-valuenow')).toBe(resized)
  await expect.poll(() => rows.getAttribute('aria-valuenow')).toBe(rowStart)
  await wall.getByRole('button',{name:/Team resources and quota/}).click()
  await expect(page.getByText('Provider quota')).toBeVisible()
  await expect(page.getByText('Reported cost',{exact:true})).toBeVisible()
  await page.keyboard.press('Escape')
  await auditTeam(page)
  await page.reload()
  await expect(wall).toContainText('Flag implemented')
  await wall.getByRole('button',{name:'Open Builder'}).click()
  await expect(page.getByRole('button',{name:'Back to lead'})).toBeVisible()
  await page.getByRole('button',{name:'Agent wall',exact:true}).click()
  await expect(wall).toContainText('Flag implemented')
  for(const width of [960, 400, 1280]){
    await page.setViewportSize({width,height:700})
    await expect(wall).toBeVisible()
    await expect.poll(()=>wall.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
    const focusToggle = wall.getByRole('button',{name:'Focus Builder',exact:true})
    if(width === 400) await expect(focusToggle).toHaveCount(0)
    else await expect(focusToggle).toBeVisible()
  }
  await wall.getByRole('button',{name:'Review changes from Builder'}).click()
  const dialog=page.getByRole('dialog')
  await expect(dialog).toContainText('export const flag = true')
  const path = join(projectRoot,'flag.ts')
  await expect(readFile(path)).rejects.toMatchObject({code:'ENOENT'})
  await dialog.getByRole('button',{name:'Apply 1 file',exact:true}).click()
  await dialog.getByRole('button',{name:'Apply to project'}).click()
  await expect(dialog).toContainText('Applied 1 file')
  expect((await readFile(path,'utf8')).trim()).toBe('export const flag = true')
  expect(errors).toEqual([])
})

for (const blocked of [false,true]) test(blocked ? 'parallel milestone resumes after a private fixture is corrected' : 'parallel milestone combines both worktrees for review with explicit limits',async({page})=>{
  test.setTimeout(60_000)
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.com',
    '-c','commit.gpgsign=false','-c','core.hooksPath='+(process.platform==='win32'?'NUL':'/dev/null'),...args],
    {cwd:projectRoot,env:sanitizedGitEnv()})
  git('init','-q')
  git('add','README.md')
  git('commit','--allow-empty','-qm','Parallel baseline')
  const errors=await openWorkspace(page)
  await openNewSession(page)
  await page.getByRole('button',{name:'Milestone',exact:true}).click()
  await page.getByLabel('Prompt',{exact:true}).fill((blocked ? 'PRIVATE-FIXTURE ' : '') + 'Add and test a feature flag')
  await page.getByLabel('Allow Builder to edit',{exact:false}).check()
  await page.getByLabel('Allow one repair',{exact:false}).check()
  await page.getByText('Parallel work and limits').click()
  await page.getByLabel('Add a Test Builder',{exact:false}).check()
  await page.getByLabel('Repair limit').selectOption('2')
  await page.getByLabel('Time limit').selectOption('15')
  await page.getByLabel('Reported tokens').selectOption('100000')
  await expect(page.getByText('Plan for 10 Codex turns')).toBeVisible()
  await page.getByRole('button',{name:'Run milestone',exact:true}).click()
  const wall=page.getByRole('region',{name:'Agent wall',exact:true})
  if (blocked) {
    const reason='Test Builder patch contains possible credentials'
    await expect(wall.locator('.wall-recovery')).toContainText(reason,{timeout:20_000})
    await expect(wall).not.toContainText('synthetic-only')
    const sessions=(await workspace()).sessions
    const lead=sessions.find(s=>s.team?.checkpoint?.recovery?.includes(reason))!
    const tests=sessions.find(s=>s.team?.leadId===lead.id && s.team.role==='Test Builder')!
    expect(tests.location).toContain('worktrees')
    await writeFile(join(tests.location,'flag.test.ts'),'// Regression check for the test flag')
    await wall.getByRole('button',{name:'Resume',exact:true}).click()
    const dialog=page.getByRole('dialog')
    await expect(dialog).toContainText(reason)
    const total = dialog.getByLabel('New total token budget')
    const confirm = dialog.getByRole('button',{name:'Resume milestone'})
    await expect(total).toHaveValue('')
    await expect(confirm).toBeEnabled()
    await total.fill('100000')
    await expect(confirm).toBeDisabled()
    await total.fill('125000')
    const request = page.waitForRequest(req => req.url().endsWith('/milestones/'+lead.id+'/resume'))
    await confirm.click()
    expect((await request).postDataJSON()).toEqual({confirm:true,tokenBudget:125000})
    await expect(wall.locator('.wall-recovery')).toHaveCount(0)
  }
  await expect(wall).toContainText('Review approved',{timeout:20_000})
  await expect(wall.locator('.wall-pane')).toHaveCount(5)
  await expect(wall.locator('.wall-activity')).toHaveCount(5)
  const limit = blocked ? 125000 : 100000
  await expect(wall.locator('.wall-budget')).toContainText(limit.toLocaleString('en-US') + ' tokens')
  await expect(wall.locator('.wall-budget')).toContainText('incomplete reports')
  await expect(wall.getByText('Review the combined patch in Builder.')).toBeVisible()
  await expect(wall.getByRole('button',{name:'Review changes from Test Builder'})).toHaveCount(0)
  await expect(wall.getByRole('button',{name:'Focus Builder'})).toHaveCount(0)
  await wall.getByRole('button',{name:'Review changes from Builder',exact:true}).click()
  await expect(page.getByRole('dialog')).toContainText('flag.test.ts')
  await expect(readFile(join(projectRoot,'flag.test.ts'))).rejects.toMatchObject({code:'ENOENT'})
  expect(errors).toEqual([])
})

test('shows live team activity in the wall toolbar, freezes it after finish, and keeps controls clear at 400px', async ({page}) => {
  test.setTimeout(90_000)
  await initMilestoneRepo()
  const errors = await openWorkspace(page)
  await launchHeldMilestone(page, 'MILESTONE-HOLD Add a feature flag')
  const wall = page.getByRole('region', {name: 'Agent wall', exact: true})
  const toolbar = wallToolbar(page)
  // The provider fixtures can become ready before the roster socket update.
  await expect(toolbar).toContainText('1 queued')
  const activity = wallToolbar(page).getByRole('group', {name:'Team activity'})
  await expect.poll(async () => toolbarCount(await activity.innerText(), 'running')).toBe(3)
  const liveText = await expectWallToolbarActivity(page)
  expect(toolbarCount(liveText, 'running')).toBe(3)
  expect(toolbarCount(liveText, 'completed')).toBe(0)
  expect(toolbarCount(liveText, 'waiting')).toBe(0)
  expect(toolbarCount(liveText, 'failed')).toBe(0)
  expect(toolbarCount(liveText, 'quiet')).toBe(0)
  const builder = wall.getByRole('region', {name:'Builder', exact:true})
  const clock = builder.locator('.wall-activity time')
  await expect(clock).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/)
  const log = builder.getByRole('region', {name:'Builder conversation'})
  await builder.getByRole('button', {name:'Open Builder', exact:true}).focus()
  await page.keyboard.press('Tab')
  await expect(log).toBeFocused()
  const ticking = toolbarElapsed(liveText)
  await expect.poll(async () => toolbarElapsed(await toolbar.innerText()), {timeout: 8000}).not.toBe(ticking)
  await expect(page.getByRole('button', {name: 'Focus Builder', exact: true})).toBeVisible()
  await expectToolbarClear(page)
  await auditTeam(page)
  await writeFile(join(controlDir, 'advance-milestone'), '1')
  await expect(wall).toContainText(LEAD, {timeout: 20_000})
  // Output is streamed independently of the final roster update. Keep the
  // lead's turn open until we have observed both the summary and its live state.
  await expect(activity.getByText('3 completed', {exact: true})).toBeVisible()
  await expect(activity.getByText('1 running', {exact: true})).toBeVisible()
  await writeFile(join(controlDir, 'advance-lead'), '1')
  await expect(activity.getByText('4 completed', {exact: true})).toBeVisible()
  await expect(wall).toContainText('Review approved')
  await expect(wall).toContainText('Clarified flag review.')
  const finishedText = await expectWallToolbarActivity(page)
  expect(toolbarCount(finishedText, 'running')).toBe(0)
  expect(toolbarCount(finishedText, 'completed')).toBe(4)
  const timers = wall.locator('.wall-activity')
  await expect(timers.locator('time')).toHaveCount(4)
  await expect(wall.locator('.wall-stream')).toHaveCount(0)
  const frozenTimers = await timers.allTextContents()
  const frozen = toolbarElapsed(finishedText)
  const frozenAt = Date.now()
  await expect.poll(() => Date.now() - frozenAt, {timeout: 4000}).toBeGreaterThan(1600)
  expect(toolbarElapsed(await toolbar.innerText())).toBe(frozen)
  expect(await timers.allTextContents()).toEqual(frozenTimers)
  await expect(wall).toContainText('Clarified flag review.')
  await page.reload()
  await expect(wall).toContainText(LEAD)
  await expectWallToolbarActivity(page)
  await expect.poll(async () => toolbarElapsed(await wallToolbar(page).innerText())).toBe(frozen)
  await resetControlDir()
  await launchHeldMilestone(page, 'MILESTONE-HOLD Pause for toolbar layout')
  await expectWallToolbarActivity(page)
  await wall.getByRole('button', {name: 'Stop team'}).click()
  await expect(wall.getByRole('button', {name: 'Stop team'})).toHaveCount(0)
  await expect(wall.getByRole('button', {name: 'Resume'})).toBeVisible()
  await expect(activity.getByText('0 running', {exact: true})).toBeVisible()
  await expect(activity.getByText('0 waiting', {exact: true})).toBeVisible()
  const stoppedText = await expectWallToolbarActivity(page)
  expect(toolbarCount(stoppedText, 'running')).toBe(0)
  const stoppedElapsed = toolbarElapsed(stoppedText)
  const stoppedAt = Date.now()
  await expect.poll(() => Date.now() - stoppedAt, {timeout: 4000}).toBeGreaterThan(1600)
  expect(toolbarElapsed(await toolbar.innerText())).toBe(stoppedElapsed)
  await page.setViewportSize({width: 400, height: 700})
  await expect(wall).toBeVisible()
  await expect.poll(() => wall.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await expect(wallToolbar(page)).toBeVisible()
  await expectWallToolbarActivity(page)
  await expect(wall.getByRole('button', {name: /Team resources and quota/})).toBeVisible()
  await expect(wall.getByRole('button', {name: 'Resume'})).toBeVisible()
  const focus = wall.getByRole('button', {name: 'Focus Builder', exact: true})
  if (await focus.count()) await expect(focus).toBeVisible()
  await expect(clock).toBeVisible()
  await expect.poll(() => wall.locator('.wall-head').evaluateAll(heads =>
    heads.every(head => head.scrollWidth <= head.clientWidth + 1))).toBe(true)
  await expectToolbarClear(page)
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})
