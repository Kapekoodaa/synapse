import {expect, test, type Page} from '@playwright/test'
import {spawn, type ChildProcess} from 'node:child_process'
import {chmod, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

interface ClientMsg {
  method?: string
  params?: {threadId?: string; sandbox?: string}
}

const THREAD = 'thr-native-ui'
const FINAL = 'STUB-FIXTURE-FINAL'
const FOLLOW = 'STUB-FIXTURE-FOLLOWUP'
const CHANGED = 'greeting.txt'
const FAILED = 'failed-change.txt'

const STUB = `#!/usr/bin/env node
'use strict'
const {createInterface}=require('node:readline')
const {appendFileSync}=require('node:fs')
const logFile=process.env.CODEX_STUB_LOG
const replyThread=process.env.CODEX_STUB_REPLY_THREAD||'thr-native-ui'
let resumed=false
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n')
const log=o=>{if(logFile)appendFileSync(logFile,JSON.stringify(o)+'\\n')}
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);log(m)
  if(m.method==='initialize')send({id:m.id||1})
  else if(m.method==='thread/start'||m.method==='thread/resume'){
    if(m.method==='thread/resume')resumed=true
    send({id:m.id||2,result:{thread:{id:replyThread}}})
  }else if(m.method==='turn/start'){
    const text=resumed?'STUB-FIXTURE-FOLLOWUP':'STUB-FIXTURE-FINAL'
    const delta=resumed?'STUB-FOLLOW':'STUB-FIXTURE'
    send({id:m.id||3,result:{turn:{id:'turn-1'}}})
    send({method:'item/completed',params:{item:{id:'f1',type:'fileChange',status:'completed',changes:[{path:'greeting.txt'}]}}})
    send({method:'item/completed',params:{item:{id:'f2',type:'fileChange',status:'failed',changes:[{path:'failed-change.txt'}]}}})
    send({method:'item/agentMessage/delta',params:{itemId:'a1',delta}})
    send({method:'item/completed',params:{item:{id:'a1',type:'agentMessage',text}}})
    send({method:'turn/completed',params:{turn:{status:'completed'}}})
  }else if(m.method==='turn/interrupt')send({method:'turn/completed',params:{turn:{status:'interrupted'}}})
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

function turnStarts(log: ClientMsg[]): number {
  return log.filter(m => m.method === 'turn/start').length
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
test.describe.configure({mode: 'serial'})

test.beforeAll(async () => {
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-native-'))
  stubDir = await mkdtemp(join(tmpdir(), 'synapse-codex-stub-'))
  const stub = join(stubDir, 'codex')
  logPath = join(stubDir, 'in.jsonl')
  await writeFile(stub, STUB)
  await chmod(stub, 0o755)
  await writeFile(logPath, '')
  server = spawn('node', ['dist/server.mjs'], {
    cwd: process.cwd(),
    env: {...process.env, SYNAPSE_HOME: fixtureHome, SYNAPSE_PORT: '0', SYNAPSE_CODEX: stub, PATH:stubDir + ':' + process.env.PATH, CODEX_STUB_LOG: logPath, CODEX_STUB_REPLY_THREAD: THREAD},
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

test('runs a stubbed Codex session, reloads, follows up, and saves memory', async ({page}) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Run agent'}).click()
  const dialog = page.getByRole('dialog', {name: 'Run agent'})
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('group', {name: 'Provider'})).toBeVisible()
  await expect(dialog.getByRole('button', {name: 'Codex'})).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByLabel('Model')).toHaveValue('Default')
  await expect(dialog.getByLabel('Prompt')).toBeVisible()
  await expect(dialog.getByLabel('Request write access')).not.toBeChecked()
  await expect(dialog).toContainText('The agent runs in')
  await expect(dialog).toContainText('Selected notes are attached as context.')
  await dialog.getByLabel('Prompt').fill('Summarize Atlas without writing files.')
  await dialog.getByRole('button', {name: 'Run', exact: true}).click()
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.locator('.session-meta')).toContainText('Read only')
  await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(FINAL)
  await expect(page.getByRole('log', {name: 'Session activity'})).not.toContainText('Hi there')
  const afterRun = await readLog()
  expect(afterRun.length).toBeGreaterThan(0)
  expect(afterRun.some(m => m.method === 'initialize')).toBe(true)
  expect(afterRun.find(m => m.method === 'thread/start')?.params?.sandbox).toBe('read-only')
  expect(turnStarts(afterRun)).toBe(1)
  await page.reload()
  await expect(page.locator('.topbar-crumb')).toContainText('Atlas')
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(FINAL)
  expect(turnStarts(await readLog())).toBe(1)
  await expect(page.getByLabel('Follow up')).toBeEnabled()
  await page.getByLabel('Follow up').fill('Continue with the same conversation.')
  await page.getByRole('button', {name: 'Send follow-up'}).click()
  await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(FOLLOW)
  const afterFollow = await readLog()
  expect(afterFollow.find(m => m.method === 'thread/resume')?.params?.threadId).toBe(THREAD)
  expect(afterFollow.find(m => m.method === 'thread/resume')?.params?.sandbox).toBe('read-only')
  expect(turnStarts(afterFollow)).toBe(2)
  await page.locator('.session-entry.agent').filter({hasText: FINAL}).getByTitle('Save as memory').click()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-head .eyebrow')).toContainText('memory')
  await expect(page.getByRole('button', {name: 'Open session'})).toBeVisible()
  await page.getByRole('button', {name: 'Universe'}).click()
  await expect(page.locator('.graph')).toBeVisible()
  await page.locator('.graph').getByRole('button', {name: 'Fit'}).click()
  const memoryNode = page.locator('button.vertex').filter({hasText: FINAL})
  await expect(memoryNode).toBeVisible()
  await memoryNode.dblclick()
  await expect(page.locator('.note-pane')).toBeVisible()
  await page.getByRole('button', {name: 'Open session'}).click()
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.locator('.session-meta')).toContainText('Codex')
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('shows completed Codex file changes in the session and Universe', async ({page}) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Run agent'}).click()
  const dialog = page.getByRole('dialog', {name: 'Run agent'})
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('Prompt').fill('Update greeting.txt.')
  await dialog.getByRole('button', {name: 'Run', exact: true}).click()
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(FINAL)
  await expect(page.locator('.session-pane')).toContainText('Changed files')
  await expect(page.locator('.session-pane')).toContainText(CHANGED)
  await expect(page.locator('.session-pane')).not.toContainText(FAILED)
  await page.getByRole('button', {name: 'Universe'}).click()
  await expect(page.locator('.graph')).toBeVisible()
  await page.locator('.graph').getByRole('button', {name: 'Fit'}).click()
  const fileNode = page.getByRole('button', {name: 'File '+CHANGED, exact: true})
  await expect(fileNode).toBeVisible()
  await expect(page.getByRole('button', {name: 'File '+FAILED, exact: true})).toHaveCount(0)
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})
