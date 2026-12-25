import {expect, test, type Page} from '@playwright/test'
import {spawn, type ChildProcess} from 'node:child_process'
import {mkdtemp, readFile, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {codexServerEnv, protocolLog, jsonLiteral, removeTree, stopChild, writeCodexStub} from './codex-fixture'

interface ClientMsg {
  method?: string
  params?: {threadId?: string; sandbox?: string}
}

const THREAD = 'thr-native-ui'
const FINAL = 'STUB-FIXTURE-FINAL'
const FOLLOW = 'STUB-FIXTURE-FOLLOWUP'
const CHANGED = 'greeting.txt'
const FAILED = 'failed-change.txt'

const STUB = `'use strict'
const {createInterface}=require('node:readline')
const replyThread=process.env.CODEX_STUB_REPLY_THREAD||${jsonLiteral(THREAD)}
const finalText=${jsonLiteral(FINAL)}
const followText=${jsonLiteral(FOLLOW)}
const changed=${jsonLiteral(CHANGED)}
const failed=${jsonLiteral(FAILED)}
let resumed=false
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n')
${protocolLog}
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);log(m)
  if(m.method==='initialize')send({id:m.id||1})
  else if(m.method==='thread/start'||m.method==='thread/resume'){
    if(m.method==='thread/resume')resumed=true
    send({id:m.id||2,result:{thread:{id:replyThread}}})
  }else if(m.method==='turn/start'){
    const text=resumed?followText:finalText
    const delta=resumed?'STUB-FOLLOW':'STUB-FIXTURE'
    send({id:m.id||3,result:{turn:{id:'turn-1'}}})
    send({method:'item/completed',params:{item:{id:'f1',type:'fileChange',status:'completed',changes:[{path:changed}]}}})
    send({method:'item/completed',params:{item:{id:'f2',type:'fileChange',status:'failed',changes:[{path:failed}]}}})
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
  const stub = await writeCodexStub(stubDir, STUB)
  logPath = join(stubDir, 'in.jsonl')
  await writeFile(logPath, '')
  server = spawn(process.execPath, ['dist/server.mjs'], {
    cwd: process.cwd(),
    env: codexServerEnv({home: fixtureHome, stub, logPath, extra: {CODEX_STUB_REPLY_THREAD: THREAD}}),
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

test('runs a stubbed Codex session, reloads, follows up, and saves memory', async ({page}) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Project map', exact:true}).click()
  await page.getByRole('button', {name: 'Run agent'}).click()
  const dialog = page.getByRole('dialog', {name: 'Run agent'})
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', {name:'Agent · Codex'}).click()
  const provider = page.getByRole('group', {name:'Provider'})
  const codex = provider.getByRole('button', {name:/Codex/})
  await expect(codex).toHaveAttribute('aria-pressed', 'true')
  await expect(codex.getByText('Default model', {exact:true})).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog.getByLabel('Prompt',{exact:true})).toBeVisible()
  await dialog.getByRole('button',{name:'Permissions · Read only'}).click()
  const permissions = page.getByRole('group', {name:'Agent permissions'})
  await expect(permissions.getByRole('button', {name:/Request write access/})).toHaveAttribute('aria-pressed','false')
  await page.keyboard.press('Escape')
  await dialog.getByRole('button',{name:'Working directory'}).click()
  await expect(page.locator('.run-form-location')).toContainText('Working directory')
  await expect(page.locator('.run-form-location code')).not.toBeEmpty()
  await page.keyboard.press('Escape')
  await expect(dialog.getByRole('button', {name:'Context notes (0)'})).toBeVisible()
  await dialog.getByRole('button',{name:'Full prompt preview'}).click()
  await expect(page.getByRole('dialog',{name:'Full prompt preview'})).toContainText('Full prompt preview')
  await page.keyboard.press('Escape')
  await dialog.getByRole('textbox', {name:'Prompt', exact:true}).fill('Summarize Atlas without writing files.')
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
  await expect(page.getByRole('combobox', {name:'Note type'})).toHaveValue('memory')
  await expect(page.getByRole('button', {name: 'Open session'})).toBeVisible()
  await page.getByRole('button', {name: 'Project map', exact:true}).click()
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

test('shows completed Codex file changes in the session and Project map', async ({page}) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Project map', exact:true}).click()
  await page.getByRole('button', {name: 'Run agent'}).click()
  const dialog = page.getByRole('dialog', {name: 'Run agent'})
  await expect(dialog).toBeVisible()
  await dialog.getByRole('textbox', {name:'Prompt', exact:true}).fill('Update greeting.txt.')
  await dialog.getByRole('button', {name: 'Run', exact: true}).click()
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(FINAL)
  await expect(page.locator('.session-pane')).toContainText('Changed files')
  await expect(page.locator('.session-pane')).toContainText(CHANGED)
  await expect(page.locator('.session-pane')).not.toContainText(FAILED)
  await page.getByRole('button', {name: 'Project map', exact:true}).click()
  await expect(page.locator('.graph')).toBeVisible()
  await page.locator('.graph').getByRole('button', {name: 'Fit'}).click()
  const fileNode = page.getByRole('button', {name: CHANGED+' File', exact: true})
  await expect(fileNode).toBeVisible()
  await expect(page.getByRole('button', {name: FAILED+' File', exact: true})).toHaveCount(0)
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('provider refinement is optional and user evidence survives a reload',async({page})=>{
  const errors=await openWorkspace(page)
  const before=turnStarts(await readLog())
  await page.getByRole('button',{name:'New session',exact:true}).click()
  const prompt=page.getByLabel('Prompt',{exact:true})
  await prompt.fill('Review the parser API.')
  await page.getByRole('button',{name:'Prompt Engineer'}).click()
  const dialog=page.getByRole('dialog',{name:'Prompt Engineer'})
  await dialog.getByLabel('Prompt mode').selectOption('Goal')
  await dialog.getByText('Refine with Codex').click()
  await dialog.getByText('Request rewrite').click()
  await expect(dialog.locator('pre')).toContainText(FINAL)
  await expect(dialog.getByLabel('Original request')).toHaveValue('Review the parser API.')
  await dialog.getByText('Use draft').click()
  expect(turnStarts(await readLog())).toBe(before+1)
  await prompt.press('Control+Enter')
  const checks=page.locator('.verification')
  await expect(page.locator('.session-state')).toHaveText('complete')
  await expect(checks).toContainText('0/2 verified')
  await checks.locator('summary').click()
  await checks.getByLabel('Evidence for check 1').fill('Fixture returned the expected error.')
  await checks.getByText('Save checkpoint').click()
  await expect(checks).toContainText('1/2 verified')
  await page.reload()
  await expect(checks).toContainText('1/2 verified')
  await checks.locator('summary').click()
  await checks.getByText('Draft next step').click()
  await expect(page.locator('.session-composer textarea').first()).toHaveValue(/outstanding checks/)
  expect(turnStarts(await readLog())).toBe(before+2)
  expect(errors).toEqual([])
})
