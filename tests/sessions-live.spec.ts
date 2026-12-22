import {expect, test, type Page} from '@playwright/test'
import {spawn, type ChildProcess} from 'node:child_process'
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {isAbsolute, join, resolve} from 'node:path'
import {codexServerEnv, protocolLog, removeTree, stopChild, writeCodexStub} from './codex-fixture'

interface Named {id: string; name: string}
interface LiveSession {id: string; title: string; status: string; projectId: string}
interface LiveSocketGate {
  interrupt: () => Promise<void>
  resume: () => void
}

const WAIT = 'Wait for a synthetic approval.'
const HANG = 'HANG until this session is stopped.'
const COMPLETE = 'COMPLETE demo'
const PARTIAL = 'Partial complete preview'
const FINISHED = 'Finished complete work'
const DENIED = 'STUB-DENIED'
const STREAM_COUNT = 12
const FLUSH_WAIT_MS = 400
const STUB = `'use strict'
const {createInterface}=require('node:readline')
const {existsSync,readFileSync,writeFileSync}=require('node:fs')
const {join}=require('node:path')
const controlDir=process.env.CODEX_STUB_CONTROL
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n')
${protocolLog}
let thread=''
let demo=''
let advanceTimer
const stopAdvance=()=>{if(advanceTimer){clearInterval(advanceTimer);advanceTimer=undefined}}
const watchAdvance=()=>{
  if(!controlDir||!demo||advanceTimer)return
  writeFileSync(join(controlDir,'ready-'+demo),'1')
  const advancePath=join(controlDir,'advance-'+demo)
  advanceTimer=setInterval(()=>{
    if(!existsSync(advancePath))return
    let next=''
    try{next=readFileSync(advancePath,'utf8').trim()}catch{return}
    if(!next)return
    stopAdvance()
    send({method:'item/agentMessage/delta',params:{itemId:'fresh-'+demo,delta:next}})
    writeFileSync(join(controlDir,'acked-'+demo),next)
  },20)
}
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);log(m)
  if(m.method==='initialize')send({id:m.id||1})
  else if(m.method==='thread/start'){thread='thr-'+process.pid+'-'+Date.now();send({id:m.id||2,result:{thread:{id:thread}}})}
  else if(m.method==='thread/resume')send({id:m.id||2,result:{thread:{id:(m.params||{}).threadId||thread}}})
  else if(m.method==='turn/start'){
    const text=(((m.params||{}).input||[])[0]||{}).text||''
    send({id:m.id||3,result:{turn:{id:'turn-1'}}})
    const match=/^HANG demo (\\d{2})$/.exec(text)
    if(match){
      demo=match[1]
      send({method:'item/agentMessage/delta',params:{itemId:'demo',delta:'Progress for '+demo}})
      watchAdvance()
    }else if(text.startsWith('COMPLETE demo')){
      send({method:'item/agentMessage/delta',params:{itemId:'fin',delta:'Partial complete preview'}})
      send({method:'item/completed',params:{item:{id:'fin',type:'agentMessage',text:'Finished complete work'}}})
      send({method:'turn/completed',params:{turn:{status:'completed'}}})
    }else if(text.includes('HANG'))send({method:'item/started',params:{item:{id:'c1',type:'commandExecution',command:'STUB-SYNTHETIC-HANG'}}})
    else send({id:10,method:'item/commandExecution/requestApproval',params:{reason:'STUB-APPROVAL-REASON',command:'STUB-SYNTHETIC-COMMAND'}})
  }else if(m.method==='turn/interrupt'){
    stopAdvance()
    send({method:'turn/completed',params:{turn:{status:'interrupted'}}})
  }else if(!m.method&&m.id===10){
    const decision=(m.result||{}).decision
    send({method:'item/completed',params:{item:{id:'a1',type:'agentMessage',text:decision==='decline'?'STUB-DENIED':'STUB-ALLOWED'}}})
    send({method:'turn/completed',params:{turn:{status:'completed'}}})
  }
})
process.on('exit',stopAdvance)
`

let server: ChildProcess | undefined
let fixtureHome = '', stubDir = '', stubPath = '', logPath = '', controlDir = '', appUrl = '', origin = '', token = ''

function demoId(index: number): string {
  return String(index).padStart(2, '0')
}

function progressText(index: number): string {
  return 'Progress for ' + demoId(index)
}

function freshText(index: number): string {
  return 'Fresh for ' + demoId(index)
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
  await expect.poll(async () => {
    const next = await workspace()
    return next.sessions.filter(session => session.status === 'running' || session.status === 'waiting').length
  }).toBe(0)
}

async function resetControlDir(): Promise<void> {
  if (!controlDir) return
  await rm(controlDir, {recursive: true, force: true})
  await mkdir(controlDir, {recursive: true})
}

async function waitForControlFile(name: string, expected?: string): Promise<void> {
  const path = join(controlDir, name)
  await expect.poll(async () => {
    try {
      const text = (await readFile(path, 'utf8')).trim()
      return expected === undefined ? text.length > 0 : text === expected
    } catch {
      return false
    }
  }).toBe(true)
}

async function expectConnected(page: Page, timeout = 5000): Promise<void> {
  await expect(page.locator('.conn')).toHaveClass(/\blive\b/, {timeout})
}

async function expectDisconnected(page: Page): Promise<void> {
  await expect(page.locator('.conn')).not.toHaveClass(/\blive\b/)
  await expect(page.getByText('Reconnecting')).toBeVisible()
}

async function installLiveSocketGate(page: Page): Promise<LiveSocketGate> {
  let hold = false
  let current: {close: () => Promise<void>} | undefined
  await page.routeWebSocket(url => url.pathname === '/api/live', ws => {
    if (hold) {
      void ws.close()
      return
    }
    current = ws
    ws.connectToServer()
  })
  return {
    interrupt: async () => {
      hold = true
      const socket = current
      current = undefined
      if (!socket) throw new Error('live socket is not connected')
      await socket.close()
    },
    resume: () => {
      hold = false
    },
  }
}

async function openWorkspace(page: Page): Promise<string[]> {
  const errors: string[] = []
  page.on('pageerror', error => {errors.push(error.message)})
  await page.goto(appUrl)
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await expect(page.getByLabel('Project',{ exact:true })).toBeEnabled()
  await page.getByLabel('Project',{ exact:true }).selectOption('welcome')
  await expect(page.locator('.topbar-crumb')).toContainText('Atlas')
  await expectConnected(page)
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

async function expectTwelvePreviews(page: Page, previewFor: (index: number) => string): Promise<void> {
  const cards = liveCards(page)
  await expect(cards).toHaveCount(STREAM_COUNT)
  const seen = new Set<string>()
  for (let i = 0; i < STREAM_COUNT; i++) {
    const num = demoId(i)
    const preview = previewFor(i)
    const card = cards.filter({hasText: 'HANG demo ' + num})
    await expect(card).toHaveCount(1)
    await expect(card).toBeInViewport({ratio: 1})
    await expect(card.locator('.run-grid-status')).toHaveText('running')
    await expect(card.locator('.run-grid-body')).toHaveText(preview)
    await expect(card).not.toContainText('Approval needed')
    seen.add(preview)
  }
  expect(seen.size).toBe(STREAM_COUNT)
}

async function restoreSessionsView(page: Page): Promise<void> {
  await page.reload()
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await expect(page.getByLabel('Project',{ exact:true })).toBeEnabled()
  await page.getByLabel('Project',{ exact:true }).selectOption('welcome')
  await expectConnected(page, 15000)
  await showSessions(page)
}

test.use({viewport: {width: 1536, height: 864}})

test.beforeAll(async () => {
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-sessions-live-'))
  stubDir = await mkdtemp(join(tmpdir(), 'synapse-codex-stub-'))
  stubPath = await writeCodexStub(stubDir, STUB)
  if (!isAbsolute(stubPath) || !isAbsolute(fixtureHome)) throw new Error('fixture paths must be absolute')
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
})

test.afterAll(async () => {
  const child = server
  server = undefined
  await stopChild(child)
  await removeTree(fixtureHome)
  await removeTree(stubDir)
  fixtureHome = ''
  stubDir = ''
  stubPath = ''
  controlDir = ''
})

test.beforeEach(async () => {
  await stopLiveSessions()
  await resetControlDir()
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
  await expect(page.getByRole('button', {name:'Stop',exact:true})).toBeVisible()
  await page.getByRole('button', {name:'Stop',exact:true}).click()
  await expect(page.getByRole('button', {name:'Stop',exact:true})).toHaveCount(0)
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

test('shows twelve independent live streams, recovers fresh previews after a socket drop, and restores them after reload', async ({page}) => {
  test.setTimeout(60000)
  await page.setViewportSize({width: 1920, height: 1080})
  const gate = await installLiveSocketGate(page)
  const errors = await openWorkspace(page)
  await showSessions(page)
  const project = await welcomeProject()
  const ids: string[] = []
  try {
    for (let i = 0; i < STREAM_COUNT; i++) {
      const session = await startSession(project.id, 'HANG demo ' + demoId(i))
      ids.push(session.id)
    }
    for (let i = 0; i < STREAM_COUNT; i++) await waitForControlFile('ready-' + demoId(i))
    await expectTwelvePreviews(page, progressText)
    await liveCards(page).filter({hasText: 'HANG demo 00'}).click()
    await expect(page.locator('.session-state')).toHaveText('running')
    await expect(page.locator('.session-entry.streaming')).toContainText(progressText(0))
    await expect(page.locator('.session-entry.streaming')).toContainText('live')
    await expect(page.locator('.session-pane')).not.toContainText(progressText(1))
    const draft = page.getByLabel('Follow up')
    await expect(draft).toBeEnabled()
    await draft.fill('A queued thought, not a second turn')
    await draft.press('Enter')
    await expect(draft).toHaveValue('A queued thought, not a second turn\n')
    await expect(page.getByRole('button', {name:'Send follow-up'})).toHaveCount(0)
    await expect(page.getByRole('button', {name:'Stop',exact:true})).toBeEnabled()
    await showSessions(page)
    await expectTwelvePreviews(page, progressText)
    await gate.interrupt()
    await expectDisconnected(page)
    await expectTwelvePreviews(page, progressText)
    await expect(page.locator('.run-grid')).not.toContainText('Fresh for')
    for (let i = 0; i < STREAM_COUNT; i++) {
      await writeFile(join(controlDir, 'advance-' + demoId(i)), freshText(i))
    }
    for (let i = 0; i < STREAM_COUNT; i++) await waitForControlFile('acked-' + demoId(i), freshText(i))
    await new Promise<void>(resolveWait => {setTimeout(resolveWait, FLUSH_WAIT_MS)})
    await expectDisconnected(page)
    await expectTwelvePreviews(page, progressText)
    await expect(page.locator('.run-grid')).not.toContainText('Fresh for')
    const leftover = (await readdir(controlDir)).filter(name => name.startsWith('acked-'))
    expect(leftover).toHaveLength(STREAM_COUNT)
    gate.resume()
    await expectConnected(page, 20000)
    await expectTwelvePreviews(page, freshText)
    await expect(page.locator('.run-grid')).not.toContainText('Progress for')
    await liveCards(page).filter({hasText: 'HANG demo 00'}).click()
    await expect(page.locator('.session-state')).toHaveText('running')
    await expect(page.locator('.session-entry.streaming')).toContainText(freshText(0))
    await expect(page.locator('.session-entry.streaming')).toContainText('live')
    await expect(page.locator('.session-pane')).not.toContainText(progressText(0))
    await expect(page.locator('.session-pane')).not.toContainText(freshText(1))
    await expect(page.getByLabel('Follow up')).toHaveValue('A queued thought, not a second turn\n')
    await expect(page.getByRole('button', {name:'Send follow-up'})).toHaveCount(0)
    await showSessions(page)
    await expectTwelvePreviews(page, freshText)
    await restoreSessionsView(page)
    await expectTwelvePreviews(page, freshText)
    await expect(page.locator('.run-grid')).not.toContainText('Progress for')
    const stopped = ids[0]
    if (!stopped) throw new Error('missing first live session')
    await stopSession(stopped)
    await expect(liveCards(page)).toHaveCount(11)
    await expect(page.locator('.run-grid')).not.toContainText('HANG demo 00')
    await expect(page.locator('.run-grid')).not.toContainText(freshText(0))
    await expect(historyRow(page, 'HANG demo 00')).toContainText('stopped')
    for (let i = 1; i < STREAM_COUNT; i++) {
      await expect(liveCards(page).filter({hasText: 'HANG demo ' + demoId(i)}).locator('.run-grid-body')).toHaveText(freshText(i))
    }
    await historyRow(page, 'HANG demo 00').click()
    await expect(page.locator('.session-state')).toHaveText('stopped')
    await expectNoLivePreview(page, freshText(0))
    await expect(page.locator('.session-pane')).not.toContainText(progressText(0))
    await showSessions(page)
    await liveCards(page).filter({hasText: 'HANG demo 01'}).click()
    await expect(page.locator('.session-entry.streaming')).toContainText(freshText(1))
    await expect(page.locator('.session-pane')).not.toContainText(freshText(0))
    await showSessions(page)
  } finally {
    gate.resume()
    await Promise.all(ids.map(id => stopSession(id)))
  }
  await expect(page.locator('.run-grid')).toHaveCount(0)
  await expect(liveCards(page)).toHaveCount(0)
  for (let i = 0; i < STREAM_COUNT; i++) {
    await expect(historyRow(page, 'HANG demo ' + demoId(i))).toContainText('stopped')
  }
  await historyRow(page, 'HANG demo 01').click()
  await expect(page.locator('.session-state')).toHaveText('stopped')
  await expectNoLivePreview(page, freshText(1))
  await expect(page.locator('.session-pane')).not.toContainText(progressText(1))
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
    await expect(card.locator('.run-grid-body')).toHaveText(progressText(99))
    await card.click()
    await expect(page.locator('.session-entry.streaming')).toContainText(progressText(99))
    await page.getByLabel('Project',{ exact:true }).selectOption(harbor.id)
    await expect(page.locator('.topbar-crumb')).toContainText('Harbor')
    await showSessions(page)
    await expect(page.locator('.run-grid')).toHaveCount(0)
    await expect(liveCards(page)).toHaveCount(0)
    await expect(page.getByText('HANG demo 99')).toHaveCount(0)
    await expect(page.getByText(progressText(99))).toHaveCount(0)
    await expect(page.getByRole('heading', {name:'Harbor',exact:true})).toBeVisible()
    await expect(page.getByLabel('Prompt', {exact:true})).toHaveValue('')
    await expect(page.getByRole('button',{name:'Link session'})).toBeVisible()
    const prompt = page.getByLabel('Prompt', {exact:true})
    await prompt.fill('Review Harbor when I am ready')
    const second = await startSession(harbor.id, 'HANG demo 98')
    try {
      await expect(page.locator('.recent-open').filter({hasText:'HANG demo 98'})).toBeVisible()
      await expect(prompt).toHaveValue('Review Harbor when I am ready')
      await showSessions(page)
      await expect(liveCards(page).filter({hasText:'HANG demo 98'})).toHaveCount(1)
      await page.getByRole('button',{name:'New session',exact:true}).click()
      await expect(prompt).toHaveValue('Review Harbor when I am ready')
    } finally {
      await stopSession(second.id)
    }
    await page.getByLabel('Project',{ exact:true }).selectOption('welcome')
    await expect(page.locator('.topbar-crumb')).toContainText('Atlas')
    await showSessions(page)
    await expect(card).toHaveCount(1)
    await expect(card.locator('.run-grid-body')).toHaveText(progressText(99))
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
  await expectNoLivePreview(page, progressText(99))
  expect(errors).toEqual([])
})
