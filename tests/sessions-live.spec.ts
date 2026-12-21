import {expect, test, type Page} from '@playwright/test'
import {spawn, type ChildProcess} from 'node:child_process'
import {chmod, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

interface Named {id: string; name: string}
interface LiveSession {id: string; title: string; status: string; projectId: string}

const WAIT = 'Wait for a synthetic approval.'
const HANG = 'HANG until this session is stopped.'
const COMPLETE = 'COMPLETE demo'
const PARTIAL = 'Partial complete preview'
const FINISHED = 'Finished complete work'
const DENIED = 'STUB-DENIED'
const STUB = `#!/usr/bin/env node
'use strict'
const {createInterface}=require('node:readline')
const {appendFileSync}=require('node:fs')
const logFile=process.env.CODEX_STUB_LOG
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n')
const log=o=>{if(logFile)appendFileSync(logFile,JSON.stringify(o)+'\\n')}
let thread=''
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);log(m)
  if(m.method==='initialize')send({id:m.id||1})
  else if(m.method==='thread/start'){thread='thr-'+process.pid+'-'+Date.now();send({id:m.id||2,result:{thread:{id:thread}}})}
  else if(m.method==='thread/resume')send({id:m.id||2,result:{thread:{id:(m.params||{}).threadId||thread}}})
  else if(m.method==='turn/start'){
    const text=(((m.params||{}).input||[])[0]||{}).text||''
    send({id:m.id||3,result:{turn:{id:'turn-1'}}})
    if(text.startsWith('HANG demo ')){
      send({method:'item/agentMessage/delta',params:{itemId:'demo',delta:'Progress for '+text.slice(10)}})
    }else if(text.startsWith('COMPLETE demo')){
      send({method:'item/agentMessage/delta',params:{itemId:'fin',delta:'Partial complete preview'}})
      send({method:'item/completed',params:{item:{id:'fin',type:'agentMessage',text:'Finished complete work'}}})
      send({method:'turn/completed',params:{turn:{status:'completed'}}})
    }else if(text.includes('HANG'))send({method:'item/started',params:{item:{id:'c1',type:'commandExecution',command:'STUB-SYNTHETIC-HANG'}}})
    else send({id:10,method:'item/commandExecution/requestApproval',params:{reason:'STUB-APPROVAL-REASON',command:'STUB-SYNTHETIC-COMMAND'}})
  }else if(m.method==='turn/interrupt')send({method:'turn/completed',params:{turn:{status:'interrupted'}}})
  else if(!m.method&&m.id===10){
    const decision=(m.result||{}).decision
    send({method:'item/completed',params:{item:{id:'a1',type:'agentMessage',text:decision==='decline'?'STUB-DENIED':'STUB-ALLOWED'}}})
    send({method:'turn/completed',params:{turn:{status:'completed'}}})
  }
})
`

let server: ChildProcess | undefined
let fixtureHome = '', stubDir = '', logPath = '', appUrl = '', origin = '', token = ''

function readAppUrl(child: ChildProcess): Promise<string> {
  const stdout = child.stdout
  if (!stdout) return Promise.reject(new Error('server stdout is not piped'))
  return new Promise((resolve, reject) => {
    let buffer = '', settled = false
    const finish = (error?: Error, url?: string): void => {
      if (settled) return
      settled = true
      stdout.off('data', onData)
      if (error) reject(error)
      else if (url) resolve(url)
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
  const res = await fetch(origin + path, {method: body ? 'POST' : 'GET', headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'}, body: body ? JSON.stringify(body) : undefined})
  if (!res.ok) throw new Error(path + ' failed: ' + await res.text())
  return await res.json() as T
}

async function workspace(): Promise<{projects: Named[]; sessions: LiveSession[]}> {
  return await api('/api/workspace')
}

async function welcomeProject(): Promise<Named> {
  const snap = await workspace()
  const project = snap.projects.find(item => item.id === 'welcome') ?? snap.projects.find(item => item.name === 'Atlas') ?? snap.projects[0]
  if (!project) throw new Error('Atlas project is missing')
  return project
}

async function startSession(projectId: string, prompt: string): Promise<LiveSession> {
  return await api('/api/sessions', {projectId, provider: 'codex', model: '', writable: false, prompt, context: []})
}

async function stopSession(id: string): Promise<void> {
  await api('/api/sessions/' + id + '/stop', {}).catch(() => undefined)
}

async function stopLiveSessions(): Promise<void> {
  const snap = await workspace()
  await Promise.all(snap.sessions.filter(session => session.status === 'running' || session.status === 'waiting').map(session => stopSession(session.id)))
}

async function openWorkspace(page: Page): Promise<string[]> {
  const errors: string[] = []
  page.on('pageerror', error => {errors.push(error.message)})
  await page.goto(appUrl)
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await expect(page.getByLabel('Project',{ exact:true })).toBeEnabled()
  await page.getByLabel('Project',{ exact:true }).selectOption('welcome')
  await expect(page.locator('.topbar-crumb')).toContainText('Atlas')
  return errors
}

async function showSessions(page: Page): Promise<void> {
  await page.getByRole('button', {name: 'Sessions'}).or(page.getByRole('tab', {name: 'Sessions'})).or(page.getByRole('link', {name: 'Sessions'})).first().click()
}

function liveCards(page: Page) {
  return page.locator('.run-grid-card')
}

function historyRow(page: Page, title: string) {
  return page.locator('.list-row').filter({hasText: title})
}

async function expectNoLivePreview(page: Page, text: string): Promise<void> {
  await expect(page.locator('.session-entry.streaming')).toHaveCount(0)
  await expect(page.locator('.session-pane')).not.toContainText(text)
}

async function expectTwelvePreviews(page: Page): Promise<void> {
  const cards = liveCards(page)
  await expect(cards).toHaveCount(12)
  for (let i = 0; i < 12; i++) {
    const num = String(i).padStart(2, '0')
    const card = cards.filter({hasText: 'HANG demo ' + num})
    await expect(card).toHaveCount(1)
    await expect(card).toBeInViewport({ratio: 1})
    await expect(card.locator('.run-grid-status')).toHaveText('running')
    await expect(card.locator('.run-grid-body')).toHaveText('Progress for ' + num)
    await expect(card).not.toContainText('Approval needed')
  }
}

test.use({viewport: {width: 1536, height: 864}})

test.beforeAll(async () => {
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-sessions-live-'))
  stubDir = await mkdtemp(join(tmpdir(), 'synapse-codex-stub-'))
  const stub = join(stubDir, 'codex')
  logPath = join(stubDir, 'in.jsonl')
  await writeFile(stub, STUB)
  await chmod(stub, 0o755)
  await writeFile(logPath, '')
  server = spawn('node', ['dist/server.mjs'], {cwd: process.cwd(), env: {...process.env, SYNAPSE_HOME: fixtureHome, SYNAPSE_PORT: '0', SYNAPSE_CODEX: stub, PATH: stubDir + ':' + process.env.PATH, CODEX_STUB_LOG: logPath}, stdio: ['ignore', 'pipe', 'pipe']})
  server.stderr?.resume()
  appUrl = await readAppUrl(server)
  const parsed = new URL(appUrl)
  origin = parsed.origin
  token = parsed.hash.replace(/^#token=/, '')
})

test.afterAll(async () => {
  const child = server
  server = undefined
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise<void>(resolve => {child.once('exit', () => resolve())})
    child.kill('SIGTERM')
    await exited
  }
  if (fixtureHome) await rm(fixtureHome, {recursive: true, force: true})
  if (stubDir) await rm(stubDir, {recursive: true, force: true})
  fixtureHome = ''
  stubDir = ''
})

test.beforeEach(async () => {
  await stopLiveSessions()
})

test('live session cards stay isolated across deny and stop', async ({page}) => {
  const errors = await openWorkspace(page)
  await showSessions(page)
  const project = await welcomeProject()
  const before = await readFile(logPath, 'utf8')
  const waitJob = await startSession(project.id, WAIT)
  const hangJob = await startSession(project.id, HANG)
  const cards = liveCards(page)
  await expect(cards).toHaveCount(2)
  const waitCard = cards.filter({hasText: WAIT})
  const hangCard = cards.filter({hasText: HANG})
  await expect(waitCard).toContainText('waiting')
  await expect(waitCard).toContainText('Approval needed')
  await expect(hangCard).toContainText('running')
  await expect(hangCard).not.toContainText('Approval needed')
  await expect(page.getByRole('button', {name: '1 awaiting approval'})).toBeVisible()
  await waitCard.click()
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.locator('.session-state')).toHaveText('waiting')
  await expect(page.locator('.session-pane')).not.toContainText(HANG)
  await page.getByRole('button', {name: 'Deny'}).click()
  await expect(page.getByRole('button', {name: 'Deny'})).toHaveCount(0)
  await expect(page.locator('.session-state')).toHaveText('complete')
  await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(DENIED)
  await expect(page.locator('.session-entry.streaming')).toHaveCount(0)
  await expect(page.getByLabel('Follow up')).toBeEnabled()
  await showSessions(page)
  await expect(cards).toHaveCount(1)
  await expect(hangCard).toContainText(HANG)
  await expect(hangCard).toContainText('running')
  await expect(page.locator('.run-grid')).not.toContainText(WAIT)
  await expect(historyRow(page, WAIT)).toContainText('complete')
  await expect(page.getByRole('button', {name: /awaiting approval/})).toHaveCount(0)
  await historyRow(page, WAIT).click()
  await expect(page.locator('.session-state')).toHaveText('complete')
  await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(DENIED)
  await expect(page.locator('.session-entry.streaming')).toHaveCount(0)
  await expect(page.locator('.session-pane')).not.toContainText('STUB-SYNTHETIC-HANG')
  await showSessions(page)
  await hangCard.click()
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.locator('.session-state')).toHaveText('running')
  await expect(page.locator('.session-pane')).not.toContainText(WAIT)
  await expect(page.locator('.session-pane')).not.toContainText(DENIED)
  await expect(page.getByRole('button', {name: 'Stop'})).toBeVisible()
  await page.getByRole('button', {name: 'Stop'}).click()
  await expect(page.getByRole('button', {name: 'Stop'})).toHaveCount(0)
  await expect.poll(async () => (await readFile(logPath, 'utf8')).includes('"method":"turn/interrupt"')).toBe(true)
  await expect(page.locator('.session-state')).toHaveText('stopped')
  await expect(page.locator('.session-entry.streaming')).toHaveCount(0)
  await showSessions(page)
  await expect(liveCards(page)).toHaveCount(0)
  await expect(page.locator('.run-grid')).toHaveCount(0)
  await expect(historyRow(page, WAIT)).toContainText('complete')
  await expect(historyRow(page, HANG)).toContainText('stopped')
  const log = (await readFile(logPath, 'utf8')).slice(before.length)
  expect(log.includes('"method":"initialize"')).toBe(true)
  expect(log.split('"method":"turn/start"').length - 1).toBe(2)
  expect(log.includes('"decision":"decline"')).toBe(true)
  await stopSession(waitJob.id)
  await stopSession(hangJob.id)
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('completed work replaces a partial preview and does not stay live', async ({page}) => {
  const errors = await openWorkspace(page)
  await showSessions(page)
  const project = await welcomeProject()
  const session = await startSession(project.id, COMPLETE)
  try {
    await expect(historyRow(page, COMPLETE)).toContainText('complete')
    await expect(liveCards(page)).toHaveCount(0)
    await expect(page.locator('.run-grid')).toHaveCount(0)
    await expect(page.getByText(PARTIAL)).toHaveCount(0)
    await historyRow(page, COMPLETE).click()
    await expect(page.locator('.session-state')).toHaveText('complete')
    const activity = page.getByRole('log', {name: 'Session activity'})
    await expect(activity).toContainText(FINISHED)
    await expect(activity.locator('.session-entry.agent').filter({hasText: FINISHED})).toHaveCount(1)
    await expect(activity).not.toContainText(PARTIAL)
    await expect(page.locator('.session-entry.streaming')).toHaveCount(0)
    await expect(page.getByLabel('Follow up')).toBeEnabled()
    await page.reload()
    await expect(page.getByText('Loading workspace…')).toHaveCount(0)
    await expect(page.getByLabel('Project',{ exact:true })).toBeEnabled()
    await page.getByLabel('Project',{ exact:true }).selectOption('welcome')
    await showSessions(page)
    await expect(liveCards(page)).toHaveCount(0)
    await expect(historyRow(page, COMPLETE)).toContainText('complete')
    await historyRow(page, COMPLETE).click()
    await expect(page.locator('.session-state')).toHaveText('complete')
    await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(FINISHED)
    await expect(page.getByRole('log', {name: 'Session activity'})).not.toContainText(PARTIAL)
    await expect(page.locator('.session-entry.streaming')).toHaveCount(0)
  } finally {
    await stopSession(session.id)
  }
  expect(errors).toEqual([])
})

test('shows twelve independent live streams and restores their previews after a reload', async ({page}) => {
  await page.setViewportSize({width: 1920, height: 1080})
  const errors = await openWorkspace(page)
  await showSessions(page)
  const project = await welcomeProject()
  const ids: string[] = []
  try {
    for (let i = 0; i < 12; i++) {
      const session = await startSession(project.id, 'HANG demo ' + String(i).padStart(2, '0'))
      ids.push(session.id)
    }
    await expectTwelvePreviews(page)
    await liveCards(page).filter({hasText: 'HANG demo 00'}).click()
    await expect(page.locator('.session-state')).toHaveText('running')
    await expect(page.locator('.session-entry.streaming')).toContainText('Progress for 00')
    await expect(page.locator('.session-entry.streaming')).toContainText('live')
    await expect(page.locator('.session-pane')).not.toContainText('Progress for 01')
    await expect(page.getByLabel('Follow up')).toBeDisabled()
    await showSessions(page)
    await expectTwelvePreviews(page)
    await page.reload()
    await expect(page.getByText('Loading workspace…')).toHaveCount(0)
    await expect(page.getByLabel('Project',{ exact:true })).toBeEnabled()
    await page.getByLabel('Project',{ exact:true }).selectOption('welcome')
    await showSessions(page)
    await expectTwelvePreviews(page)
    const stopped = ids[0]
    if (!stopped) throw new Error('missing first live session')
    await stopSession(stopped)
    await expect(liveCards(page)).toHaveCount(11)
    await expect(page.locator('.run-grid')).not.toContainText('HANG demo 00')
    await expect(page.locator('.run-grid')).not.toContainText('Progress for 00')
    await expect(historyRow(page, 'HANG demo 00')).toContainText('stopped')
    for (let i = 1; i < 12; i++) {
      const num = String(i).padStart(2, '0')
      await expect(liveCards(page).filter({hasText: 'HANG demo ' + num}).locator('.run-grid-body')).toHaveText('Progress for ' + num)
    }
    await historyRow(page, 'HANG demo 00').click()
    await expect(page.locator('.session-state')).toHaveText('stopped')
    await expectNoLivePreview(page, 'Progress for 00')
    await showSessions(page)
    await liveCards(page).filter({hasText: 'HANG demo 01'}).click()
    await expect(page.locator('.session-entry.streaming')).toContainText('Progress for 01')
    await expect(page.locator('.session-pane')).not.toContainText('Progress for 00')
    await showSessions(page)
  } finally {
    await Promise.all(ids.map(id => stopSession(id)))
  }
  await expect(page.locator('.run-grid')).toHaveCount(0)
  await expect(liveCards(page)).toHaveCount(0)
  for (let i = 0; i < 12; i++) {
    await expect(historyRow(page, 'HANG demo ' + String(i).padStart(2, '0'))).toContainText('stopped')
  }
  await historyRow(page, 'HANG demo 01').click()
  await expect(page.locator('.session-state')).toHaveText('stopped')
  await expectNoLivePreview(page, 'Progress for 01')
  expect(errors).toEqual([])
})

test('keeps live previews on the owning project and restores them after switching back', async ({page}) => {
  const errors = await openWorkspace(page)
  const atlas = await welcomeProject()
  const harbor = await api<Named>('/api/projects', {name: 'Harbor', description: '', root: '', vault: '', remote: '', remotePath: ''})
  const session = await startSession(atlas.id, 'HANG demo 99')
  try {
    await expect(page.getByLabel('Project',{ exact:true }).locator('option', {hasText: 'Harbor'})).toHaveCount(1)
    await showSessions(page)
    const card = liveCards(page).filter({hasText: 'HANG demo 99'})
    await expect(card).toHaveCount(1)
    await expect(card.locator('.run-grid-body')).toHaveText('Progress for 99')
    await card.click()
    await expect(page.locator('.session-entry.streaming')).toContainText('Progress for 99')
    await page.getByLabel('Project',{ exact:true }).selectOption(harbor.id)
    await expect(page.locator('.topbar-crumb')).toContainText('Harbor')
    await showSessions(page)
    await expect(page.locator('.run-grid')).toHaveCount(0)
    await expect(liveCards(page)).toHaveCount(0)
    await expect(page.getByText('HANG demo 99')).toHaveCount(0)
    await expect(page.getByText('Progress for 99')).toHaveCount(0)
    await expect(page.getByText('No sessions yet')).toBeVisible()
    await page.getByLabel('Project',{ exact:true }).selectOption('welcome')
    await expect(page.locator('.topbar-crumb')).toContainText('Atlas')
    await showSessions(page)
    await expect(card).toHaveCount(1)
    await expect(card.locator('.run-grid-body')).toHaveText('Progress for 99')
    await expect(historyRow(page, 'HANG demo 99')).toHaveCount(0)
  } finally {
    await stopSession(session.id)
    await page.getByLabel('Project',{ exact:true }).selectOption('welcome').catch(() => undefined)
  }
  await showSessions(page)
  await expect(page.locator('.run-grid')).toHaveCount(0)
  await expect(historyRow(page, 'HANG demo 99')).toContainText('stopped')
  await historyRow(page, 'HANG demo 99').click()
  await expect(page.locator('.session-state')).toHaveText('stopped')
  await expectNoLivePreview(page, 'Progress for 99')
  expect(errors).toEqual([])
})
