import AxeBuilder from '@axe-core/playwright'
import {expect, test, type Locator, type Page} from '@playwright/test'
import {execFileSync, spawn, type ChildProcess} from 'node:child_process'
import {mkdir, mkdtemp, readFile, realpath, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {isAbsolute, join, resolve} from 'node:path'
import {sanitizedGitEnv} from '../apps/server/src/gitEnv'
import type {Project, Snapshot} from '../packages/shared/src/model'
import type {Roadmap} from '../packages/shared/src/roadmap'
import {codexServerEnv, protocolLog, removeTree, stopChild, writeCodexStub} from './codex-fixture'

const PROJECT = 'Attention Fixture'
const MARKER = 'NEUTRAL_MARKER_MISSION_ATTENTION'
const STEP_BLOCK = MARKER + ' STEP-BLOCK first step'
const STEP_WAIT = MARKER + ' STEP-WAIT first step'
const STEP_HOLD = MARKER + ' STEP-HOLD first step'
const STEP_LATER = MARKER + ' later step'
const GOAL_BLOCK = MARKER + ' STEP-BLOCK roadmap'
const GOAL_WAIT = MARKER + ' STEP-WAIT roadmap'
const GOAL_HOLD = MARKER + ' STEP-HOLD roadmap'
const CHECK = 'NEUTRAL_MARKER_CHECK'
const LEAD = 'NEUTRAL_MARKER_LEAD'
const WAIT_REASON = 'STUB-APPROVAL-REASON'
const WAIT_COMMAND = 'STUB-SYNTHETIC-COMMAND'
const PATCH = 'export const attention = true\n'

const STUB = `'use strict'
const {createInterface}=require('node:readline')
const {existsSync,writeFileSync}=require('node:fs')
const {join}=require('node:path')
const controlDir=process.env.CODEX_STUB_CONTROL
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n')
${protocolLog}
let holdTimer
const stopHold=()=>{if(holdTimer){clearInterval(holdTimer);holdTimer=undefined}}
const finish=(text)=>{
  send({method:'item/agentMessage/delta',params:{itemId:'team',delta:text}})
  send({method:'item/completed',params:{item:{id:'team',type:'agentMessage',text}}})
  send({method:'turn/completed',params:{turn:{status:'completed'}}})
}
const holdUntil=(flag, answer)=>{
  if(controlDir)writeFileSync(join(controlDir,'ready-'+flag),'1')
  const advancePath=controlDir?join(controlDir,'advance-'+flag):''
  holdTimer=setInterval(()=>{
    if(!advancePath||!existsSync(advancePath))return
    stopHold()
    finish(answer)
  },20)
}
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);log(m)
  if(m.method==='initialize')send({id:m.id||1})
  else if(m.method==='thread/start'||m.method==='thread/resume'){
    send({id:m.id||2,result:{thread:{id:(m.params||{}).threadId||('thr-'+process.pid+'-'+Date.now())}}})
  }else if(m.method==='turn/start'){
    const text=(((m.params||{}).input||[])[0]||{}).text||''
    send({id:m.id||3,result:{turn:{id:'turn-1'}}})
    if(text.includes('read-only lead of a local development milestone')){
      finish('Builder: Add a flag\\nVerifier: Inspect defaults\\nReviewer: Verify the flag')
      return
    }
    if(text.includes('team worker with role Builder')){
      if(!process.cwd().includes('worktrees'))throw Error('Missing private checkout')
      if(text.includes('STEP-WAIT')){
        if(controlDir)writeFileSync(join(controlDir,'ready-wait'),'1')
        send({id:10,method:'item/commandExecution/requestApproval',params:{reason:${JSON.stringify(WAIT_REASON)},command:${JSON.stringify(WAIT_COMMAND)}}})
        return
      }
      writeFileSync(join(process.cwd(),'attention.ts'),${JSON.stringify(PATCH)})
      if(text.includes('STEP-HOLD')){
        holdUntil('hold', 'Flag implemented')
        return
      }
      finish('Flag implemented')
      return
    }
    if(text.includes('team worker with role Verifier')){
      if(text.includes('STEP-WAIT'))return holdUntil('verifier', ${JSON.stringify(CHECK)})
      finish(${JSON.stringify(CHECK)})
      return
    }
    if(text.includes('Restate your findings on the same patch')){
      finish('APPROVED\\nClarified flag review.')
      return
    }
    if(text.includes('team worker with role Reviewer')){
      if(!text.includes('+export const attention = true') || !text.includes(${JSON.stringify(CHECK)}))throw Error('Missing evidence')
      if(text.includes('STEP-BLOCK')){
        finish('CHANGES_REQUESTED\\nKeep the attention flag isolated.')
        return
      }
      finish('APPROVED\\nDefault verified from the patch.')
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
  }else if(!m.method&&m.id===10){
    holdUntil('wait', 'STUB-ALLOWED')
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

type Totals = {
  live: string
  meterMax: string | null
  meterValue: string | null
  meterLabel: string | null
}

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

async function currentRoadmap(): Promise<Roadmap | null> {
  return await api<Roadmap | null>('/api/roadmap/' + projectId)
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

async function cancelRoadmap(): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const map = await currentRoadmap()
    if (!map || map.status === 'cancelled' || map.status === 'applied') return
    try {
      if (map.status === 'running') {
        await api('/api/roadmap/' + projectId, {action: 'pause', confirm: true, id: map.id, revision: map.revision})
        continue
      }
      if (map.status === 'paused' || map.status === 'ready') {
        await api('/api/roadmap/' + projectId, {action: 'cancel', confirm: true, id: map.id, revision: map.revision})
        continue
      }
    } catch {
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }
  const leftover = await currentRoadmap()
  if (leftover && leftover.status !== 'cancelled' && leftover.status !== 'applied') {
    throw new Error('Could not cancel roadmap (' + leftover.status + ')')
  }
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

async function isolateCodex(page: Page, previewGrok = false): Promise<void> {
  await page.route('**/api/workspace', async route => {
    const response = await route.fetch()
    const data = await response.json() as Snapshot
    await route.fulfill({response, json: {...data, canRunChecks: previewGrok || data.canRunChecks, providers: {codex: true, grok: previewGrok, opencode: false}}})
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

async function openWorkspace(page: Page, previewGrok = false): Promise<string[]> {
  const errors: string[] = []
  page.on('pageerror', error => {errors.push(error.message)})
  await isolateCodex(page, previewGrok)
  await page.goto(appUrl)
  await expect(page.locator('.topbar-crumb')).toBeVisible()
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await expect(page.getByLabel('Project', {exact: true})).toBeEnabled()
  await page.getByLabel('Project', {exact: true}).selectOption(projectId)
  await expect(page.locator('.topbar-crumb')).toContainText(PROJECT)
  return errors
}

function mission(page: Page) {
  return page.getByRole('dialog', {name: 'Mission Control'})
}

async function openMission(page: Page): Promise<Locator> {
  await page.getByRole('navigation', {name: 'Project tools'}).getByRole('button', {name: 'Mission Control', exact: true}).click()
  const dialog = mission(page)
  await expect(dialog).toBeVisible()
  // Wait through both the lazy module import and the first roadmap request.
  await expect(dialog.locator('.mission-plan, .mission-run')).toBeVisible({timeout: 20_000})
  return dialog
}

async function openEditor(page: Page): Promise<Locator> {
  const dialog = await openMission(page)
  const start = dialog.getByRole('button', {name: 'Start roadmap'})
  await expect(start.or(dialog.getByRole('button', {name: 'New roadmap'}))).toBeVisible()
  if (!(await start.isVisible())) {
    await dialog.getByRole('button', {name: 'New roadmap'}).click()
  }
  await expect(start).toBeVisible()
  await expect(dialog.getByLabel('What should the team build?')).toBeVisible()
  return dialog
}

async function startTwoStepRoadmap(page: Page, goal: string, firstStep: string): Promise<Locator> {
  const dialog = await openEditor(page)
  await dialog.getByLabel('What should the team build?').fill(goal)
  await dialog.getByLabel('Step 1', {exact: true}).fill(firstStep)
  await dialog.getByRole('button', {name: 'Add step'}).click()
  await dialog.getByLabel('Step 2', {exact: true}).fill(STEP_LATER)
  await dialog.getByLabel('Step 2 after step 1').press('Space')
  await dialog.getByLabel('Repairs per step').selectOption('0')
  await dialog.getByRole('button', {name: 'Start roadmap'}).click()
  await dialog.getByRole('button', {name: 'Confirm start'}).click()
  await expect(dialog.getByRole('region', {name: 'Roadmap progress'})).toBeVisible({timeout: 20_000})
  return dialog
}

async function initRepo(): Promise<void> {
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'), ...args,
  ], {cwd: projectRoot, env: sanitizedGitEnv()})
  git('init', '-q')
  git('add', 'README.md')
  git('commit', '--allow-empty', '-qm', 'Attention baseline')
}

function progress(dialog: Locator) {
  return dialog.getByRole('region', {name: 'Roadmap progress'})
}

function steps(dialog: Locator) {
  return progress(dialog).locator('.roadmap-progress-step')
}

async function recordTotals(dialog: Locator): Promise<Totals> {
  const live = progress(dialog).locator('.roadmap-progress-live')
  const meter = progress(dialog).locator('.roadmap-progress-meter')
  await expect(live).toBeVisible()
  await expect(meter).toBeVisible()
  return {
    live: await live.innerText(),
    meterMax: await meter.getAttribute('max'),
    meterValue: await meter.getAttribute('value'),
    meterLabel: await meter.getAttribute('aria-label'),
  }
}

async function expectTotals(dialog: Locator, totals: Totals): Promise<void> {
  expect(await recordTotals(dialog)).toEqual(totals)
}

async function activateNeedsAttention(page: Page, dialog: Locator): Promise<void> {
  const toggle = dialog.getByRole('button', {name: 'Needs attention'})
  await toggle.focus()
  await expect(toggle).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
}

async function restoreAllSteps(dialog: Locator): Promise<void> {
  await dialog.getByRole('button', {name: 'All steps'}).click()
  await expect(dialog.getByRole('button', {name: 'Needs attention'})).toHaveAttribute('aria-pressed', 'false')
}

async function expectNoHorizontalOverflow(target: Locator): Promise<void> {
  await expect.poll(() => target.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
}

async function expectKeyboardReachable(target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded()
  await expect(target).toBeVisible()
  await target.focus()
  await expect(target).toBeFocused()
}

async function auditMission(page: Page): Promise<void> {
  const result = await new AxeBuilder({page}).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(result.violations.map(v => ({
    rule: v.id, impact: v.impact, targets: v.nodes.map(n => n.target),
  }))).toEqual([])
}

async function expectFullList(dialog: Locator, firstStep: string): Promise<void> {
  await expect(steps(dialog)).toHaveCount(2)
  await expect(progress(dialog).getByText(firstStep)).toBeVisible()
  await expect(progress(dialog).getByText(STEP_LATER)).toBeVisible()
  await expect(progress(dialog).locator('.roadmap-progress-index')).toHaveText(['1', '2'])
  await expect(dialog.getByText('No steps need attention.')).toHaveCount(0)
}

test.use({viewport: {width: 1536, height: 864}})

test.afterEach(async ({page}) => {
  await page.unrouteAll({behavior: 'wait'})
})

test.beforeAll(async () => {
  test.setTimeout(60_000)
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-mission-attention-'))
  projectTemp = await mkdtemp(join(tmpdir(), 'synapse-mission-attention-project-'))
  vaultRoot = await mkdtemp(join(tmpdir(), 'synapse-mission-attention-vault-'))
  stubDir = await mkdtemp(join(tmpdir(), 'synapse-mission-attention-stub-'))
  projectRoot = projectTemp
  await writeFile(join(projectRoot, 'README.md'), 'Synthetic attention fixture.\n')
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
  await initRepo()
})

test.afterAll(async () => {
  const child = server
  if (child && child.exitCode === null && appUrl) {
    await cancelRoadmap().catch(() => undefined)
    await stopLiveSessions().catch(() => undefined)
  }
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
  await cancelRoadmap()
  await stopLiveSessions()
  await resetControlDir()
})

test('filters a blocked step from the keyboard and restores every step in one click', async ({page}) => {
  test.setTimeout(90_000)
  const errors = await openWorkspace(page)
  const dialog = await startTwoStepRoadmap(page, GOAL_BLOCK, STEP_BLOCK)
  await expect(progress(dialog).locator('.roadmap-progress-step.blocked')).toHaveCount(1, {timeout: 30_000})
  await expect(progress(dialog).getByText('Blocked', {exact: true})).toBeVisible()
  await expectFullList(dialog, STEP_BLOCK)
  const totals = await recordTotals(dialog)
  expect(totals.live).toContain('0 of 2 integrated')
  expect(totals.meterMax).toBe('2')
  await activateNeedsAttention(page, dialog)
  await expect(steps(dialog)).toHaveCount(1)
  await expect(progress(dialog).locator('.roadmap-progress-index')).toHaveText(['1'])
  await expect(progress(dialog).getByText(STEP_BLOCK)).toBeVisible()
  await expect(progress(dialog).getByText(STEP_LATER)).toHaveCount(0)
  await expect(progress(dialog).getByText('Blocked', {exact: true})).toBeVisible()
  await expectTotals(dialog, totals)
  await auditMission(page)
  await restoreAllSteps(dialog)
  await expectFullList(dialog, STEP_BLOCK)
  await expectTotals(dialog, totals)
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('filters a waiting-approval step from the keyboard and restores every step in one click', async ({page}) => {
  test.setTimeout(90_000)
  let sendOutput: (sessionId: string) => void
  await page.routeWebSocket(url => url.pathname === '/api/live', socket => {
    socket.connectToServer()
    sendOutput = sessionId => socket.send(JSON.stringify({type:'stream', sessionId, text:'Review in progress'}))
  })
  const errors = await openWorkspace(page)
  const dialog = await startTwoStepRoadmap(page, GOAL_WAIT, STEP_WAIT)
  await waitForControlFile('ready-wait')
  await expect(progress(dialog).getByText('Approval needed')).toBeVisible({timeout: 20_000})
  await expectFullList(dialog, STEP_WAIT)
  const totals = await recordTotals(dialog)
  expect(totals.live).toContain('0 of 2 integrated')
  expect(totals.meterMax).toBe('2')
  await activateNeedsAttention(page, dialog)
  await expect(steps(dialog)).toHaveCount(1)
  await expect(progress(dialog).locator('.roadmap-progress-index')).toHaveText(['1'])
  await expect(progress(dialog).getByText(STEP_WAIT)).toBeVisible()
  await expect(progress(dialog).getByText(STEP_LATER)).toHaveCount(0)
  await expect(progress(dialog).getByText('Approval needed')).toBeVisible()
  await expectTotals(dialog, totals)
  await auditMission(page)
  await restoreAllSteps(dialog)
  await expectFullList(dialog, STEP_WAIT)
  await expectTotals(dialog, totals)
  await dialog.getByRole('button', {name:'Open step 1'}).click()
  const wall = page.getByRole('region', {name:'Agent wall', exact:true})
  const builder = wall.getByRole('region', {name:'Builder', exact:true})
  await expect(builder.locator('.wall-activity')).toContainText('Waiting for approval')
  await expect(builder.getByRole('button', {name:'Allow', exact:true})).toBeVisible()
  await page.clock.setFixedTime(new Date(Date.now() + 95_000))
  const lead = wall.getByRole('region', {name:'Lead', exact:true})
  const verifier = wall.getByRole('region', {name:'Verifier', exact:true})
  await expect(verifier.locator('.wall-activity')).toContainText('No progress update', {timeout:8_000})
  await expect(lead.locator('.wall-state')).toContainText('Coordinating')
  await expect(lead.locator('.wall-activity')).not.toContainText('No progress update')
  await expect(builder.locator('.wall-activity')).toContainText('Waiting for approval')
  await expect(builder.locator('.wall-activity')).not.toContainText('No progress update')
  const currentVerifier = (await workspace()).sessions.find(s => s.team?.role === 'Verifier' && s.status === 'running')
  expect(currentVerifier).toBeDefined()
  sendOutput!(currentVerifier!.id)
  await expect(verifier.locator('.wall-stream')).toHaveText('Review in progress')
  await expect(verifier.locator('.wall-activity')).not.toContainText('No progress update')
  await page.setViewportSize({width:390,height:844})
  await expectNoHorizontalOverflow(wall)
  await expect(builder.locator('.wall-activity time')).toBeVisible()
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('shows the empty attention state and keeps the filter usable at 390 by 844', async ({page}) => {
  test.setTimeout(120_000)
  const errors = await openWorkspace(page)
  let dialog = await startTwoStepRoadmap(page, GOAL_WAIT, STEP_WAIT)
  await waitForControlFile('ready-wait')
  await expect(progress(dialog).getByText('Approval needed')).toBeVisible({timeout: 20_000})
  await page.setViewportSize({width: 390, height: 844})
  await expect(dialog).toBeVisible()
  const toolbar = dialog.locator('.roadmap-attention-toolbar')
  const needs = dialog.getByRole('button', {name: 'Needs attention'})
  const all = dialog.getByRole('button', {name: 'All steps'})
  await expect(toolbar).toBeVisible()
  await expectKeyboardReachable(needs)
  await expectKeyboardReachable(all)
  await expectNoHorizontalOverflow(dialog)
  await expectNoHorizontalOverflow(toolbar)
  const filteredTotals = await recordTotals(dialog)
  await activateNeedsAttention(page, dialog)
  const list = progress(dialog).getByRole('list', {name: 'Roadmap steps'})
  await expect(list).toBeVisible()
  await expect(steps(dialog)).toHaveCount(1)
  await expect(progress(dialog).getByText(STEP_LATER)).toHaveCount(0)
  await expectTotals(dialog, filteredTotals)
  await expectNoHorizontalOverflow(dialog)
  await expectNoHorizontalOverflow(toolbar)
  await expectNoHorizontalOverflow(list)
  await expectKeyboardReachable(needs)
  await expectKeyboardReachable(all)
  await auditMission(page)
  await restoreAllSteps(dialog)
  await expectFullList(dialog, STEP_WAIT)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await cancelRoadmap()
  await stopLiveSessions()
  await resetControlDir()
  await page.setViewportSize({width: 1536, height: 864})
  // The sidebar container exists at both widths. The desktop rail appears
  // only once React has removed the mobile drawer toggle.
  await expect(page.getByRole('button', {name: 'Open sidebar'})).toHaveCount(0)
  await expect(page.getByRole('navigation', {name: 'Project tools'})).toBeVisible()
  dialog = await startTwoStepRoadmap(page, GOAL_HOLD, STEP_HOLD)
  await waitForControlFile('ready-hold')
  await expect(progress(dialog).locator('.roadmap-progress-step.running')).toHaveCount(1, {timeout: 20_000})
  await expectFullList(dialog, STEP_HOLD)
  await page.setViewportSize({width: 390, height: 844})
  await expect(dialog).toBeVisible()
  const emptyTotals = await recordTotals(dialog)
  expect(emptyTotals.live).toContain('0 of 2 integrated')
  await activateNeedsAttention(page, dialog)
  const empty = dialog.locator('.roadmap-progress-empty')
  await expect(empty).toHaveText('No steps need attention.')
  await expect(progress(dialog).getByRole('list', {name: 'Roadmap steps'})).toHaveCount(0)
  await expectTotals(dialog, emptyTotals)
  await expect(toolbar).toBeVisible()
  await expectNoHorizontalOverflow(dialog)
  await expectNoHorizontalOverflow(toolbar)
  await expectNoHorizontalOverflow(empty)
  await expectKeyboardReachable(needs)
  await expectKeyboardReachable(all)
  await auditMission(page)
  await page.keyboard.press(' ')
  await expect(needs).toHaveAttribute('aria-pressed', 'false')
  await activateNeedsAttention(page, dialog)
  await restoreAllSteps(dialog)
  await expectFullList(dialog, STEP_HOLD)
  await expectTotals(dialog, emptyTotals)
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('keeps the reserve across resumes and requires an explicit higher total',async({page})=>{
  const errors = await openWorkspace(page)
  const paused = {
    projectId, id:'budget', revision:12, status:'paused', provider:'codex', capacity:4,
    goal:'Inspect cumulative usage', runtimeMinutes:30, elapsed:1200, message:'Token reserve reached.',
    mode:'autopilot',runChecks:true,tokenBudget:100000,reservePercent:10,tokens:90000,runStartTokens:85000,
    steps:[{text:'Review',after:[],state:'blocked'}],
  }
  const commands: unknown[] = []
  await page.route('**/api/roadmap/'+projectId,route=>{
    if(route.request().method()==='POST') commands.push(route.request().postDataJSON())
    return route.fulfill({json:paused})
  })
  const dialog=await openMission(page)
  await expect(dialog).toContainText(/90.000 \/ 100.000 tokens across all runs/)
  const resume=dialog.getByRole('button',{name:'Resume roadmap'})
  await resume.click()
  const confirm=dialog.getByRole('button',{name:'Confirm resume'})
  const total=dialog.getByLabel('New total token budget')
  await expect(confirm).toBeDisabled()
  await total.fill('99999')
  await expect(confirm).toBeDisabled()
  await total.fill('150000')
  await expect(confirm).toBeEnabled()
  await expect(dialog.locator('.mission-confirm')).toContainText(/135.000/)
  await dialog.getByRole('button',{name:'Go back'}).click()
  await page.setViewportSize({width:390,height:844})
  await resume.click()
  await expect(total).toHaveValue('')
  await expect(confirm).toBeDisabled()
  await total.focus()
  await page.keyboard.type('150000')
  await expectNoHorizontalOverflow(dialog)
  await auditMission(page)
  if(process.env.SYNAPSE_UI_SHOTS)await page.screenshot({path:join(process.env.SYNAPSE_UI_SHOTS,'budget.png')})
  expect(commands).toEqual([])
  await confirm.click()
  await expect.poll(()=>commands).toEqual([{action:'resume',confirm:true,id:'budget',revision:12,tokenBudget:150000}])
  expect(errors).toEqual([])
})

test('compares matching visual evidence and handles a missing mobile baseline',async({page})=>{
  const errors = await openWorkspace(page)
  const frame = {width:1280,height:800,errors:0,overflow:false,violations:0,
    image:(await page.screenshot({type:'jpeg',clip:{x:0,y:0,width:20,height:20}})).toString('base64')}
  await page.route('**/api/roadmap/'+projectId,route=>route.fulfill({json:{
    projectId, id:'visual', status:'paused', visualReady:true, provider:'codex', capacity:2,
    goal:'Inspect responsive previews', runtimeMinutes:30, elapsed:1200, message:'Paused for review',
    steps:[{text:'Preview',after:[],state:'blocked'}],
  }}))
  await page.route('**/api/roadmap/'+projectId+'/evidence',route=>route.fulfill({json:{
    before:[frame],
    after:[frame,{...frame,width:390,height:844,overflow:true,overflowPx:56,violations:1,rules:['button-name']}],
  }}))
  const dialog=await openMission(page)
  const showEvidence = dialog.getByRole('button', {name:'Visual evidence', exact:true})
  await expect(showEvidence).toHaveAttribute('aria-expanded', 'false')
  await showEvidence.press('Space')
  await expect(showEvidence).toHaveAttribute('aria-expanded', 'true')
  const previews=dialog.locator('.visual-frames')
  await expect(previews.getByRole('img')).toHaveCount(2)
  await expect(previews.getByRole('img',{name:'Before preview at 1280 pixels'})).toBeVisible()
  await page.setViewportSize({width:390,height:844})
  await dialog.getByRole('button',{name:'Mobile',exact:true}).press('Space')
  await expect(previews.getByText('Preview unavailable',{exact:false})).toBeVisible()
  await expect(previews.getByText(/Horizontal overflow by 56px/)).toContainText('button-name')
  await dialog.getByRole('button',{name:'After',exact:true}).click()
  await expect(previews.getByRole('figure')).toHaveCount(1)
  await expect(previews.getByRole('img',{name:'After preview at 390 pixels'})).toBeVisible()
  expect(await dialog.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
})


test('previews mixed providers and resets inherited models at compact width', async ({page}) => {
  // Preview only. Do not send assignments to either provider.
  await page.route('**/api/roadmap/**', route =>
    route.request().method() === 'GET' ? route.continue() : route.abort())
  const errors = await openWorkspace(page, true)
  const dialog = await openEditor(page)
  await dialog.getByLabel('What should the team build?').fill('Review mixed routing')
  await dialog.getByLabel('Step 1', {exact:true}).fill('Update the title')
  await dialog.getByText('Providers and models').click()
  const provider = dialog.getByLabel('Builder provider', {exact:true})
  const model = dialog.getByLabel('Builder model', {exact:true})
  await expect(model).toBeDisabled()
  await provider.selectOption('grok')
  await model.fill('alternate-model')
  await provider.selectOption('')
  await expect(model).toBeDisabled()
  await provider.selectOption('grok')
  await expect(model).toHaveValue('')
  await model.fill('grok-4.7')
  await page.setViewportSize({width:390,height:844})
  await expectNoHorizontalOverflow(dialog)
  await auditMission(page)
  await dialog.getByRole('button', {name:'Start roadmap'}).click()
  await expect(dialog).toContainText('Builder → Grok Build · grok-4.7')
  expect(errors).toEqual([])
})

test('previews the first wave as capacity, dependencies and supervision change', async ({page}) => {
  const errors = await openWorkspace(page, true)
  const dialog = await openEditor(page)
  const preview = dialog.locator('.wave-preview')
  await expect(preview).toHaveCount(0)
  await dialog.getByLabel('What should the team build?').fill('Improve project navigation')
  await dialog.getByLabel('Step 1', {exact:true}).fill('Update focus rings')
  await dialog.getByRole('button', {name:'Add step'}).click()
  await expect(preview).toHaveCount(0)
  await dialog.getByLabel('Step 2', {exact:true}).fill('Improve keyboard navigation')
  const capacity = dialog.getByLabel('Concurrent agents')
  await capacity.selectOption('4')
  await expect(preview).toContainText('4 of 4 slots')
  const disclosure = dialog.locator('.wave-deferred')
  await expect(disclosure).toHaveCount(0)
  await capacity.selectOption('3')
  await disclosure.locator('summary').focus()
  await page.keyboard.press('Enter')
  await expect(disclosure.getByText(/capacity/i).last()).toBeVisible()
  await expect(disclosure).not.toContainText('Improve keyboard navigation')
  await page.keyboard.press('Space')
  await expect(disclosure).not.toHaveAttribute('open', '')
  await capacity.selectOption('4')
  const dependency = dialog.getByLabel('Step 2 after step 1')
  await dependency.focus()
  await page.keyboard.press('Space')
  await expect(dependency).toBeFocused()
  await expect(preview).toContainText('2 of 4 slots')
  await expect(disclosure).toContainText(/after.*1/i)
  await page.keyboard.press('Space')
  await expect(disclosure).toHaveCount(0)
  await expect(preview).toContainText('4 of 4 slots')
  await page.setViewportSize({width:390,height:844})
  await dialog.getByLabel('Execution mode').selectOption('supervised')
  await expect(preview).toContainText('2 of 4 slots')
  await disclosure.locator('summary').click()
  await expect(disclosure.getByText(/supervised/i).last()).toBeVisible()
  await expectNoHorizontalOverflow(dialog)
  if (process.env.SYNAPSE_UI_SHOTS) await page.screenshot({path:join(process.env.SYNAPSE_UI_SHOTS,'deferred.png')})
  await auditMission(page)
  expect(errors).toEqual([])
})

test('Autopilot shows a reserve and requires checks while supervised mode prevents automatic application', async ({page})=>{
  const errors=await openWorkspace(page,true)
  const dialog=await openEditor(page)
  const mode=dialog.getByLabel('Execution mode')
  await expect(mode).toHaveValue('assisted')
  await mode.selectOption('autopilot')
  const checks=dialog.getByLabel('Run isolated checks before review and after integration')
  await expect(checks).toBeChecked()
  await expect(checks).toBeDisabled()
  await dialog.getByLabel('Token reserve').selectOption('20')
  await dialog.getByLabel('Fresh teams per step').selectOption('2')
  await expect(dialog).toContainText(/Pause at 800.000 reported tokens/)
  await page.setViewportSize({width:390,height:844})
  const rust = dialog.getByRole('checkbox', {name:/^Rust · /})
  await expect(rust).toHaveCount(4)
  for (const choice of await rust.all()) {
    await expect(choice).not.toBeChecked()
    await choice.focus()
    await page.keyboard.press('Space')
    await expect(choice).toBeChecked()
  }
  await expectNoHorizontalOverflow(dialog)
  await auditMission(page)
  await mode.selectOption('supervised')
  await expect(dialog.getByLabel('Automatically apply the final verified patch to this project')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('shares only selected project memories with the intended step, including after removal and renumbering',async({page})=>{
  test.setTimeout(80_000)
  page.setDefaultTimeout(12000)
  const path='Memory/Keyboard.md'
  await api('/api/notes',{projectId,kind:'memory',path,body:'# Keyboard conventions\n\nUse arrow navigation.'})
  await api('/api/notes',{projectId,kind:'note',path:'Private.md',body:'# Private unrelated note'})
  const errors=await openWorkspace(page)
  const dialog=await openEditor(page)
  await dialog.getByLabel('What should the team build?').fill('Keyboard navigation')
  await dialog.getByLabel('Step 1',{exact:true}).fill('Update focus rings')
  await dialog.getByRole('button',{name:'Add step'}).click()
  await dialog.getByLabel('Step 2',{exact:true}).fill('Improve keyboard navigation')
  const selection=dialog.locator('.step-memories').nth(1)
  await selection.getByRole('button', {name: /Project memory/}).click()
  await selection.getByRole('searchbox').fill('Keyboard')
  await expect(selection).not.toContainText('Private unrelated note')
  await selection.getByRole('button', {name: /^Keyboard/}).click()
  await expect(selection.getByText(/Use arrow navigation/)).toBeVisible()
  await selection.getByRole('button',{name:'Attach '+path+' to step 2'}).click()
  await dialog.getByRole('button',{name:'Remove step 1'}).click()
  await page.setViewportSize({width:390,height:844})
  const only=dialog.locator('.step-memories')
  const toggle = only.getByRole('button', {name:/Project memory/})
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  await expect(only.getByRole('button',{name:'Remove '+path+' from step 1'})).toBeVisible()
  await expectNoHorizontalOverflow(dialog)
  await auditMission(page)
  await dialog.getByRole('button',{name:'Start roadmap'}).click()
  await expect(dialog.locator('.mission-confirm')).toContainText('Step 1 shares '+path)
  await dialog.getByRole('button',{name:'Go back'}).click()
  await only.getByRole('button',{name:'Remove '+path+' from step 1'}).click()
  await dialog.getByRole('button',{name:'Start roadmap'}).click()
  await expect(dialog.locator('.mission-confirm')).not.toContainText(path)
  expect(errors).toEqual([])
})

test('keeps collapsed steps light and finds memories beyond the first page', async ({page}) => {
  test.setTimeout(60_000)
  for (let i = 1; i <= 25; i++) {
    await api('/api/notes', {projectId, kind: 'memory', path: 'Memory/Reference ' + i + '.md',
      body: 'A'.repeat(2200) + '\nSaved context for sample ' + i + '.'})
  }
  const errors = await openWorkspace(page)
  const dialog = await openEditor(page)
  const picker = dialog.locator('.step-memories').first()
  await expect(picker).toBeVisible()
  await expect(picker.locator('.memory-choice')).toHaveCount(0)
  const toggle = picker.getByRole('button', {name: /Project memory/})
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const search = picker.getByRole('searchbox')
  await search.fill('Reference')
  const rows = picker.locator('.memory-options .memory-choice')
  await expect(rows).toHaveCount(20)
  await expect(picker.locator('pre')).toHaveCount(0)
  const shown = await rows.getByRole('button', {name: /^Attach /})
    .evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))
  const missing = Array.from({length: 25}, (_,i) => i+1).find(n => !shown.includes('Attach Memory/Reference ' + n + '.md to step 1'))
  expect(missing).toBeDefined()
  await search.fill('sample ' + missing + '.')
  await expect(rows).toHaveCount(1)
  await rows.getByRole('button', {name: /^Reference/}).press('Space')
  await expect(rows.locator('pre')).toContainText('Saved context for sample ' + missing + '.')
  await search.fill('Reference')
  const more = picker.getByRole('button', {name: /Show more memories/})
  await more.click()
  await expect(rows).toHaveCount(25)
  await expect(more).toHaveCount(0)
  await toggle.press('Space')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(toggle).toBeFocused()
  await expect(rows).toHaveCount(0)
  await expect(picker.locator('pre')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('shows why a Grok draft failed, keeps edits and allows local recovery', async ({page}) => {
  const errors = await openWorkspace(page, true)
  const dialog = await openEditor(page)
  const session = {id:'draft-failed', projectId, provider:'grok', status:'error', planningRoadmap:true}
  await page.route('**/api/roadmap/*/plan', route => route.fulfill({json:session}))
  await page.route('**/api/workspace', async route => {
    const response = await route.fetch()
    const data = await response.json() as Snapshot
    await route.fulfill({response,json:{...data,providers:{...data.providers,grok:true},sessions:[...data.sessions,session]}})
  })
  const reason = 'Grok reached the planning tool limit before returning a draft.'
  await page.route('**/api/events/draft-failed', route => route.fulfill({json:[
    {type:'info',text:'Internal detail'}, {type:'error',text:reason}, {type:'error',text:'CLI exited with code 1'},
  ]}))
  await dialog.getByLabel('Roadmap provider').selectOption('grok')
  const goal = dialog.getByLabel('What should the team build?')
  const step = dialog.getByLabel('Step 1',{exact:true})
  await goal.fill('Improve the agent wall')
  await step.fill('Show individual elapsed times')
  await dialog.getByRole('button',{name:'Draft with agent'}).click()
  const alert = dialog.getByRole('alert')
  await expect(alert).toContainText(reason)
  await expect(alert).not.toContainText('Internal detail')
  await expect(alert).toBeInViewport()
  await expect(goal).toHaveValue('Improve the agent wall')
  await expect(step).toHaveValue('Show individual elapsed times')
  await page.setViewportSize({width:390,height:844})
  await expectNoHorizontalOverflow(dialog)
  await dialog.getByRole('button',{name:'Tune locally'}).click()
  await expect(alert).toHaveCount(0)
  await expect(dialog.getByLabel(/Use local assignments/)).toBeVisible()
  await expect(step).toHaveValue('Show individual elapsed times')
  expect(errors).toEqual([])
})

test('shows run shares and copies a report with fallback feedback on a narrow screen',async({page})=>{
  const errors = await openWorkspace(page)
  const data = {
    projectId, id:'history', revision:12, status:'paused', provider:'codex', capacity:4,
    goal:'Compare runs', runtimeMinutes:30, elapsed:3500, message:'Paused for review',
    mode:'assisted',runChecks:true,tokenBudget:100000,tokens:80000,
    steps:[{text:'Review',after:[],state:'blocked'}],
    history:[{started:1000,elapsed:1000,tokens:20000,outcome:'paused'},
             {started:3000,elapsed:2500,tokens:60000,outcome:'paused'}],
  }
  await page.route('**/api/roadmap/'+projectId,route=>route.fulfill({json:data}))
  const dialog = await openMission(page)
  await page.setViewportSize({width:390,height:844})
  await dialog.getByRole('button',{name:/Run history/}).press('Space')
  const history=dialog.locator('.run-history')
  await expect(history.getByRole('meter')).toHaveCount(2)
  await expect(history).toContainText('75.0%')
  await expect(history).toContainText('25.0%')
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:async(value:string)=>{document.body.dataset.report=value}
    }})
  })
  const copy = history.getByRole('button',{name:'Copy report'})
  await copy.press('Enter')
  await expect(history.getByRole('status')).toHaveText('Report copied')
  await expect(page.locator('body')).toHaveAttribute('data-report',/80000 reported tokens/)
  await expectNoHorizontalOverflow(dialog)
  await auditMission(page)
  if(process.env.SYNAPSE_UI_SHOTS)await page.screenshot({path:join(process.env.SYNAPSE_UI_SHOTS,'history.png')})
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{value:undefined})
    document.execCommand=()=>false
  })
  await copy.press('Enter')
  await expect(history.getByRole('status')).toHaveText('Could not copy report')
  await expect(copy).toBeFocused()
  expect(errors).toEqual([])
})

test('applies editable run presets without enabling automatic Apply',async({page})=>{
  const errors = await openWorkspace(page)
  await page.route('**/api/roadmap/'+projectId,route=>route.fulfill({json:null}))
  const dialog=await openMission(page)
  for(const [name,capacity,minutes,tokens] of [['Economy',3,30,250000],['Balanced',6,45,500000],['Thorough',6,60,1000000]] as const){
    await dialog.getByRole('button',{name,exact:true}).press('Space')
    await expect(dialog.getByLabel('Concurrent agents')).toHaveValue(String(capacity))
    await expect(dialog.getByLabel('Run time')).toHaveValue(String(minutes))
    await expect(dialog.getByLabel('Reported tokens')).toHaveValue(String(tokens))
  }
  await dialog.getByLabel('Concurrent agents').selectOption('4')
  await expect(dialog.getByLabel('Concurrent agents')).toHaveValue('4')
  await page.setViewportSize({width:390,height:844})
  await expectNoHorizontalOverflow(dialog)
  expect(errors).toEqual([])
})
