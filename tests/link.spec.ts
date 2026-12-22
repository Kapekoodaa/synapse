import {expect, test, type Page} from '@playwright/test'
import {spawn, type ChildProcess} from 'node:child_process'
import {mkdtemp, readFile, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {codexServerEnv, protocolLog, jsonLiteral, removeTree, stopChild, writeCodexStub} from './codex-fixture'

interface ClientMsg {
  method?: string
  params?: {threadId?: string; sandbox?: string; cwd?: string}
}

const THREAD = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const TITLE = 'Recovered thread'
const REPLY = 'STUB-LINK-REPLY'
const EXTERNAL = 'EXTERNAL-IMPORTED-CONTENT'

const STUB = `'use strict'
const {createInterface}=require('node:readline')
const threadId=process.env.CODEX_STUB_REPLY_THREAD||${jsonLiteral(THREAD)}
const otherId=${jsonLiteral(OTHER)}
const otherCwd=process.env.CODEX_STUB_OTHER_CWD||''
const title=${jsonLiteral(TITLE)}
const reply=${jsonLiteral(REPLY)}
const external=${jsonLiteral(EXTERNAL)}
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n')
${protocolLog}
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);log(m)
  if(m.method==='initialize')send({id:m.id||1,result:{}})
  else if(m.method==='thread/list'){
    const cwd=m.params&&m.params.cwd
    send({id:m.id,result:{data:[
      {id:threadId,cwd:cwd,name:title,updatedAt:1700000000,status:{type:'notLoaded'}},
      {id:otherId,cwd:otherCwd,name:'Other project',updatedAt:1700000000,status:{type:'notLoaded'}}
    ]}})
  }else if(m.method==='thread/read'||m.method==='thread/get'){
    send({id:m.id,result:{thread:{id:threadId,turns:[{items:[{type:'agentMessage',text:external}]}]}}})
  }else if(m.method==='thread/start'||m.method==='thread/resume'){
    send({id:m.id||2,result:{thread:{id:threadId}}})
  }else if(m.method==='turn/start'){
    send({id:m.id||3,result:{turn:{id:'turn-1'}}})
    send({method:'item/agentMessage/delta',params:{itemId:'a1',delta:'STUB-LINK'}})
    send({method:'item/completed',params:{item:{id:'a1',type:'agentMessage',text:reply}}})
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
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-link-'))
  stubDir = await mkdtemp(join(tmpdir(), 'synapse-link-stub-'))
  const stub = await writeCodexStub(stubDir, STUB)
  logPath = join(stubDir, 'in.jsonl')
  await writeFile(logPath, '')
  server = spawn(process.execPath, ['dist/server.mjs'], {
    cwd: process.cwd(),
    env: codexServerEnv({
      home: fixtureHome,
      stub,
      logPath,
      extra: {CODEX_STUB_REPLY_THREAD: THREAD, CODEX_STUB_OTHER_CWD: join(fixtureHome, 'other-project')},
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stderr?.resume()
  appUrl = await readAppUrl(server)
})

test.afterAll(async () => {
  const child = server
  server = undefined
  await stopChild(child)
  await removeTree(fixtureHome)
  await removeTree(stubDir)
  fixtureHome = ''
  stubDir = ''
})

test('links a Codex thread from Sessions and follows up without importing history', async ({page}) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Sessions'}).click()
  await page.getByRole('button', {name: 'Link session'}).click()
  const dialog = page.getByRole('dialog', {name: 'Link session'})
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', {name: 'Codex'}).click()
  await dialog.getByRole('button', {name: 'Find sessions'}).click()
  await expect(dialog.getByText(TITLE)).toBeVisible()
  await expect(dialog.getByText('Other project')).toHaveCount(0)
  const afterFind = await readLog()
  expect(afterFind.some(m => m.method === 'initialize')).toBe(true)
  expect(afterFind.find(m => m.method === 'thread/list')?.params?.cwd).toBe(join(fixtureHome, 'welcome'))
  await dialog.getByText(TITLE).click()
  await dialog.getByRole('button', {name: 'Link session'}).click()
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.locator('.session-title')).toContainText(TITLE)
  await expect(page.getByRole('log', {name: 'Session activity'})).toContainText('No prompt has been sent')
  await expect(page.getByRole('log', {name: 'Session activity'})).not.toContainText(EXTERNAL)
  expect(turnStarts(await readLog())).toBe(0)
  await expect(page.getByLabel('Follow up')).toBeEnabled()
  await page.getByLabel('Follow up').fill('Continue the recovered thread.')
  await page.getByRole('button', {name: 'Send follow-up'}).click()
  await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(REPLY)
  await expect(page.getByRole('log', {name: 'Session activity'})).not.toContainText(EXTERNAL)
  const afterFollow = await readLog()
  expect(afterFollow.find(m => m.method === 'thread/resume')?.params?.threadId).toBe(THREAD)
  expect(afterFollow.find(m => m.method === 'thread/resume')?.params?.sandbox).toBe('read-only')
  expect(turnStarts(afterFollow)).toBe(1)
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})
