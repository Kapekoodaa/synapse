import {expect, test, type Page} from '@playwright/test'
import {spawn, type ChildProcess} from 'node:child_process'
import {chmod, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

interface Named {id: string; name: string}

const WAIT = 'Wait for a synthetic approval.'
const HANG = 'HANG until this session is stopped.'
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

async function openWorkspace(page: Page): Promise<string[]> {
  const errors: string[] = []
  page.on('pageerror', error => {errors.push(error.message)})
  await page.goto(appUrl)
  await expect(page.locator('.topbar-crumb')).toContainText('Atlas')
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  return errors
}

async function showSessions(page: Page): Promise<void> {
  await page.getByRole('button', {name: 'Sessions'}).or(page.getByRole('tab', {name: 'Sessions'})).or(page.getByRole('link', {name: 'Sessions'})).first().click()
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

test('live session cards stay isolated across deny and stop', async ({page}) => {
  const errors = await openWorkspace(page)
  await showSessions(page)
  const workspace = await api<{projects: Named[]}>('/api/workspace')
  const project = workspace.projects.find(item => item.name.toLowerCase() === 'welcome') ?? workspace.projects[0]
  if (!project) throw new Error('welcome project is missing')
  const job = (prompt: string) => api('/api/sessions', {projectId: project.id, provider: 'codex', model: '', writable: false, prompt, context: []})
  await Promise.all([job(WAIT), job(HANG)])
  const cards = page.locator('.run-grid button')
  await expect(cards).toHaveCount(2)
  const waitCard = cards.filter({hasText: WAIT})
  const hangCard = cards.filter({hasText: HANG})
  await expect(waitCard).toContainText(WAIT)
  await expect(waitCard).toContainText('waiting')
  await expect(hangCard).toContainText(HANG)
  await expect(hangCard).toContainText('running')
  await waitCard.getByText(WAIT).click()
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.locator('.session-state')).toHaveText('waiting')
  await page.getByRole('button', {name: 'Deny'}).click()
  await expect(page.getByRole('button', {name: 'Deny'})).toHaveCount(0)
  await showSessions(page)
  await expect(cards).toHaveCount(1)
  await expect(hangCard).toContainText(HANG)
  await expect(hangCard).toContainText('running')
  await expect(page.locator('.run-grid')).not.toContainText(WAIT)
  await expect(page.getByText(WAIT)).toBeVisible()
  await hangCard.getByText(HANG).click()
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.getByRole('button', {name: 'Stop'})).toBeVisible()
  await page.getByRole('button', {name: 'Stop'}).click()
  await expect(page.getByRole('button', {name: 'Stop'})).toHaveCount(0)
  await expect.poll(async () => (await readFile(logPath, 'utf8')).includes('"method":"turn/interrupt"')).toBe(true)
  await showSessions(page)
  await expect(page.locator('.run-grid button')).toHaveCount(0)
  await expect(page.getByText(WAIT)).toBeVisible()
  await expect(page.getByText(HANG)).toBeVisible()
  const log = await readFile(logPath, 'utf8')
  expect(log.includes('"method":"initialize"')).toBe(true)
  expect(log.split('"method":"turn/start"').length - 1).toBe(2)
  expect(log.includes('"decision":"decline"')).toBe(true)
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('shows twelve independent live streams and restores their previews after a reload', async ({page}) => {
  await page.setViewportSize({width:1920,height:1080})
  const errors = await openWorkspace(page)
  await showSessions(page)
  const ids:string[]=[]
  try {
    for(let i=0;i<12;i++){
      const session=await api<{id:string}>('/api/sessions',{
        projectId:'welcome', provider:'codex', prompt:'HANG demo '+String(i).padStart(2,'0'),
        context:[], writable:false, model:''
      })
      ids.push(session.id)
    }
    const cards=page.locator('.run-grid-card')
    for(let pass=0;pass<2;pass++){
      if(pass) {
        await page.reload()
        await showSessions(page)
      }
      await expect(cards).toHaveCount(12)
      for(let i=0;i<12;i++){
        const num=String(i).padStart(2,'0')
        const card=cards.filter({hasText:'HANG demo '+num})
        await expect(card).toBeInViewport({ratio:1})
        await expect(card.locator('.run-grid-body')).toHaveText('Progress for '+num)
      }
    }
  } finally {
    await Promise.all(ids.map(id=>api('/api/sessions/'+id+'/stop',{})))
  }
  await expect(page.locator('.run-grid')).toHaveCount(0)
  expect(errors).toEqual([])
})
