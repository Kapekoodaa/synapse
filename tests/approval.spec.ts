import {expect, test, type Page} from '@playwright/test'
import {spawn, type ChildProcess} from 'node:child_process'
import {chmod, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

interface ClientMsg {
  id?: number | string
  method?: string
  params?: {threadId?: string; sandbox?: string}
  result?: {decision?: string}
}

const THREAD = 'thr-approval-ui'
const REASON = 'STUB-APPROVAL-REASON'
const COMMAND = 'STUB-SYNTHETIC-COMMAND'
const DENIED = 'STUB-DENIED'
const HANG_CMD = 'STUB-SYNTHETIC-HANG'

const STUB = `#!/usr/bin/env node
'use strict'
const {createInterface}=require('node:readline')
const {appendFileSync}=require('node:fs')
const logFile=process.env.CODEX_STUB_LOG
const replyThread=process.env.CODEX_STUB_REPLY_THREAD||'thr-approval-ui'
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n')
const log=o=>{if(logFile)appendFileSync(logFile,JSON.stringify(o)+'\\n')}
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);log(m)
  if(m.method==='initialize')send({id:m.id||1})
  else if(m.method==='thread/start'||m.method==='thread/resume'){
    send({id:m.id||2,result:{thread:{id:replyThread}}})
  }else if(m.method==='turn/start'){
    const text=(((m.params||{}).input||[])[0]||{}).text||''
    send({id:m.id||3,result:{turn:{id:'turn-1'}}})
    if(text.includes('HANG')){
      send({method:'item/started',params:{item:{id:'c1',type:'commandExecution',command:'STUB-SYNTHETIC-HANG'}}})
    }else{
      send({id:10,method:'item/commandExecution/requestApproval',params:{reason:'STUB-APPROVAL-REASON',command:'STUB-SYNTHETIC-COMMAND'}})
    }
  }else if(m.method==='turn/interrupt'){
    send({method:'turn/completed',params:{turn:{status:'interrupted'}}})
  }else if(!m.method&&m.id===10){
    const decision=(m.result||{}).decision
    send({method:'item/completed',params:{item:{id:'a1',type:'agentMessage',text:decision==='decline'?'STUB-DENIED':'STUB-ALLOWED'}}})
    send({method:'turn/completed',params:{turn:{status:'completed'}}})
  }
})
`

let server: ChildProcess | undefined
let fixtureHome = ''
let stubDir = ''
let logPath = ''
let appUrl = ''

function readAppUrl(child: ChildProcess): Promise<string> {
  const stdout = child.stdout
  if (!stdout) return Promise.reject(new Error('server stdout is not piped'))
  return new Promise((resolve, reject) => {
    let buffer = ''
    let settled = false
    const finish = (error: Error | undefined, url?: string): void => {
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
      if (!/^https?:\/\//.test(line) || !line.includes('#token=')) {
        finish(new Error('server did not print an authenticated URL'))
        return
      }
      finish(undefined, line)
    }
    stdout.on('data', onData)
    child.once('error', error => finish(error))
    child.once('exit', code => finish(new Error(`server exited before printing a URL (${String(code)})`)))
  })
}

async function readLog(): Promise<ClientMsg[]> {
  const raw = await readFile(logPath, 'utf8').catch(() => '')
  return raw.split('\n').filter(Boolean).map(line => JSON.parse(line) as ClientMsg)
}

function decisions(log: ClientMsg[]): string[] {
  return log.flatMap(m => m.result?.decision ? [m.result.decision] : [])
}

async function openWorkspace(page: Page): Promise<string[]> {
  const errors: string[] = []
  page.on('pageerror', error => {
    errors.push(error.message)
  })
  await page.goto(appUrl)
  await expect(page.locator('.topbar-crumb')).toContainText('Atlas')
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  return errors
}

test.use({viewport: {width: 1536, height: 864}})

test.beforeAll(async () => {
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-approval-'))
  stubDir = await mkdtemp(join(tmpdir(), 'synapse-codex-stub-'))
  const stub = join(stubDir, 'codex')
  logPath = join(stubDir, 'in.jsonl')
  await writeFile(stub, STUB)
  await chmod(stub, 0o755)
  await writeFile(logPath, '')
  server = spawn('node', ['dist/server.mjs'], {
    cwd: process.cwd(),
    env: {...process.env, SYNAPSE_HOME: fixtureHome, SYNAPSE_PORT: '0', SYNAPSE_CODEX: stub, PATH: stubDir + ':' + process.env.PATH, CODEX_STUB_LOG: logPath, CODEX_STUB_REPLY_THREAD: THREAD},
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stderr?.resume()
  appUrl = await readAppUrl(server)
})

test.afterAll(async () => {
  const child = server
  server = undefined
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise<void>(resolve => {
      child.once('exit', () => resolve())
    })
    child.kill('SIGTERM')
    await exited
  }
  if (fixtureHome) await rm(fixtureHome, {recursive: true, force: true})
  if (stubDir) await rm(stubDir, {recursive: true, force: true})
  fixtureHome = ''
  stubDir = ''
})

test('requires an explicit deny for a stubbed approval, then stops a hanging turn', async ({page}) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Run agent'}).click()
  const dialog = page.getByRole('dialog', {name: 'Run agent'})
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', {name: 'Codex'})).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByLabel('Request write access')).not.toBeChecked()
  await dialog.getByLabel('Prompt').fill('Ask before a synthetic command.')
  await dialog.getByRole('button', {name: 'Run', exact: true}).click()
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.locator('.session-meta')).toContainText('Read only')
  const activity = page.getByRole('log', {name: 'Session activity'})
  await expect(activity).toContainText(REASON)
  await expect(activity).toContainText(COMMAND)
  await expect(page.getByRole('button', {name: 'Allow'})).toBeVisible()
  await expect(page.getByRole('button', {name: 'Deny'})).toBeVisible()
  await expect(page.locator('.session-state')).toHaveText('waiting')
  const beforeClick = await readLog()
  expect(beforeClick.some(m => m.method === 'initialize')).toBe(true)
  expect(beforeClick.find(m => m.method === 'thread/start')?.params?.sandbox).toBe('read-only')
  expect(beforeClick.filter(m => m.method === 'turn/start')).toHaveLength(1)
  expect(decisions(beforeClick)).toEqual([])
  await page.getByRole('button', {name: 'Deny'}).click()
  await expect.poll(async () => decisions(await readLog())).toEqual(['decline'])
  await expect(activity).toContainText(DENIED)
  await expect(page.getByRole('button', {name: 'Deny'})).toHaveCount(0)
  await expect(page.getByRole('button', {name: 'Allow'})).toHaveCount(0)
  await expect(page.getByLabel('Follow up')).toBeEnabled()
  await page.getByLabel('Follow up').fill('HANG the turn until stopped.')
  await page.getByRole('button', {name: 'Send follow-up'}).click()
  await expect(activity).toContainText(HANG_CMD)
  await expect(page.getByRole('button', {name: 'Stop'})).toBeVisible()
  const beforeStop = await readLog()
  expect(beforeStop.find(m => m.method === 'thread/resume')?.params?.threadId).toBe(THREAD)
  expect(beforeStop.find(m => m.method === 'thread/resume')?.params?.sandbox).toBe('read-only')
  expect(beforeStop.filter(m => m.method === 'turn/start')).toHaveLength(2)
  expect(beforeStop.some(m => m.method === 'turn/interrupt')).toBe(false)
  await page.getByRole('button', {name: 'Stop'}).click()
  await expect.poll(async () => (await readLog()).some(m => m.method === 'turn/interrupt')).toBe(true)
  await expect(page.getByRole('button', {name: 'Stop'})).toHaveCount(0)
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})
