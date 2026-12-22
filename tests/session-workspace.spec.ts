import {expect, test, type Page} from '@playwright/test'
import {spawn, type ChildProcess} from 'node:child_process'
import {mkdtemp, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Store} from '../apps/server/src/store'
import type {Session} from '../packages/shared/src/model'
import {codexServerEnv, jsonLiteral, protocolLog, removeTree, stopChild, writeCodexStub} from './codex-fixture'

const PARSER = 'Parser review'
const DRAFT = 'Draft keeper'
const SCROLL = 'Long transcript'
const HANDOFF = 'Handoff source'
const ARCHIVE = 'Archive candidate'
const RENAME = 'Rename candidate'
const WAIT_PROMPT = 'WAIT-APPROVAL-SESSION'
const WAIT_REASON = 'STUB-APPROVAL-REASON'
const WAIT_COMMAND = 'STUB-SYNTHETIC-COMMAND'
const THREAD = 'thr-session-workspace'
const DRAFT_TEXT = 'Keep this follow-up across the map.'
const LAST_USER = 'LAST-USER-REQUEST-VISIBLE'
const LAST_AGENT = 'LAST-AGENT-REPLY-VISIBLE'
const EARLIER_USER = 'EARLIER-USER-REQUEST'
const TOOL_SECRET = 'TOOL-OUTPUT-SECRET'
const APPROVAL_SECRET = 'APPROVAL-PAYLOAD-HIDDEN'
const HANDOFF_EXTERNAL = 'thr-handoff-secret'
const SCROLL_TOP = 'SCROLL-TOP-MARKER'
const SCROLL_BOTTOM = 'SCROLL-BOTTOM-MARKER'
const TRANSCRIPT = 'Keep this transcript after organize.'

const STUB = `'use strict'
const {createInterface}=require('node:readline')
const replyThread=process.env.CODEX_STUB_REPLY_THREAD||${jsonLiteral(THREAD)}
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n')
${protocolLog}
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);log(m)
  if(m.method==='initialize')send({id:m.id||1})
  else if(m.method==='thread/start'||m.method==='thread/resume'){
    send({id:m.id||2,result:{thread:{id:replyThread}}})
  }else if(m.method==='turn/start'){
    send({id:m.id||3,result:{turn:{id:'turn-1'}}})
    send({id:10,method:'item/commandExecution/requestApproval',params:{reason:${jsonLiteral(WAIT_REASON)},command:${jsonLiteral(WAIT_COMMAND)}}})
  }else if(m.method==='turn/interrupt'){
    send({method:'turn/completed',params:{turn:{status:'interrupted'}}})
  }else if(!m.method&&m.id===10){
    send({method:'item/completed',params:{item:{id:'a1',type:'agentMessage',text:'STUB-DENIED'}}})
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
    child.once('exit', code => finish(new Error('server exited before printing a URL (' + String(code) + ')')))
  })
}

function sessionToken(): string {
  const token = new URLSearchParams(new URL(appUrl).hash.slice(1)).get('token')
  if (!token) throw new Error('missing session')
  return token
}

function apiOrigin(): string {
  return new URL(appUrl).origin
}

function seeded(id: string, title: string, updated: number, extra: Partial<Session> = {}): Session {
  return {
    id,
    projectId: 'welcome',
    title,
    provider: 'codex',
    model: '',
    externalId: 'thr-' + id,
    status: 'complete',
    context: [],
    updated,
    writable: false,
    location: 'Atlas',
    ...extra,
  }
}

function seedProfile(folder: string): void {
  const store = new Store(folder)
  try {
    store.saveSession(seeded('sess-parser', PARSER, 60))
    store.append('sess-parser', 'user', 'Review the parser.')
    store.append('sess-parser', 'agent', 'Parser looks consistent.')

    store.saveSession(seeded('sess-draft', DRAFT, 50))
    store.append('sess-draft', 'user', 'Hold a draft.')
    store.append('sess-draft', 'agent', 'Ready for a follow-up.')

    store.saveSession(seeded('sess-scroll', SCROLL, 40))
    store.append('sess-scroll', 'user', SCROLL_TOP)
    for (let index = 1; index <= 28; index++) {
      store.append('sess-scroll', index % 2 ? 'agent' : 'user', 'Transcript line ' + index + ' keeps the log taller than the pane.')
    }
    store.append('sess-scroll', 'agent', SCROLL_BOTTOM)

    store.saveSession(seeded('sess-handoff', HANDOFF, 30, {externalId: HANDOFF_EXTERNAL, provider: 'codex'}))
    store.append('sess-handoff', 'user', EARLIER_USER)
    store.append('sess-handoff', 'agent', 'EARLIER-AGENT-REPLY')
    store.append('sess-handoff', 'tool', TOOL_SECRET + ' id=tool-hidden')
    store.append('sess-handoff', 'user', LAST_USER)
    store.append('sess-handoff', 'approval', APPROVAL_SECRET)
    store.append('sess-handoff', 'info', 'INFO-HIDDEN')
    store.append('sess-handoff', 'agent', LAST_AGENT)
    store.append('sess-handoff', 'diff', 'DIFF-HIDDEN')

    store.saveSession(seeded('sess-archive', ARCHIVE, 20))
    store.append('sess-archive', 'user', TRANSCRIPT)
    store.append('sess-archive', 'agent', 'Archive keeps this reply.')

    store.saveSession(seeded('sess-rename', RENAME, 10))
    store.append('sess-rename', 'user', 'Rename keeps this request.')
    store.append('sess-rename', 'agent', 'Rename keeps this reply.')
  } finally {
    store.db.close()
  }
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

async function expectHealthy(page: Page, errors: string[]): Promise<void> {
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
}

function recentNav(page: Page) {
  return page.getByRole('navigation', {name: 'Project conversations'})
}

async function openRecent(page: Page, title: string): Promise<void> {
  await recentNav(page).locator('.recent-open').filter({hasText: title}).click()
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.locator('.session-title')).toHaveText(title)
  await expect(page.getByRole('log', {name: 'Session activity'})).toBeVisible()
}

async function manageRecent(page: Page, title: string): Promise<void> {
  await recentNav(page).getByRole('button', {name: 'Manage ' + title}).click()
  await expect(page.getByRole('dialog', {name: 'Manage session'})).toBeVisible()
}

function handoffButton(page: Page) {
  return page.getByRole('button', {name: 'Hand off to another agent'})
}

async function startWaitingSession(page: Page, prompt: string): Promise<string> {
  const response = await page.request.post(apiOrigin() + '/api/sessions', {
    headers: {authorization: 'Bearer ' + sessionToken(), 'content-type': 'application/json'},
    data: {projectId: 'welcome', provider: 'codex', model: '', writable: false, prompt, context: []},
  })
  expect(response.ok()).toBe(true)
  const session = await response.json() as Session
  await expect.poll(async () => {
    const workspace = await page.request.get(apiOrigin() + '/api/workspace', {
      headers: {authorization: 'Bearer ' + sessionToken()},
    })
    const snap = await workspace.json() as {sessions: Session[]}
    return snap.sessions.find(item => item.id === session.id)?.status
  }).toBe('waiting')
  return session.id
}

async function stopSession(page: Page, id: string): Promise<void> {
  await page.request.post(apiOrigin() + '/api/sessions/' + id + '/stop', {
    headers: {authorization: 'Bearer ' + sessionToken(), 'content-type': 'application/json'},
    data: {},
  }).catch(() => undefined)
}

async function exerciseWorkspace(page: Page): Promise<void> {
  const errors = await openWorkspace(page)

  await test.step('opens a recent conversation directly from the sidebar', async () => {
    await expect(recentNav(page)).toBeVisible()
    await expect(recentNav(page).getByText('Recent', {exact: true})).toBeVisible()
    await openRecent(page, PARSER)
    await expect(page.getByRole('log', {name: 'Session activity'})).toContainText('Parser looks consistent.')
    await expect(recentNav(page).locator('.recent-open').filter({hasText: PARSER})).toHaveAttribute('aria-current', 'page')
  })

  await test.step('keeps the follow-up draft and reading position after map and back', async () => {
    await openRecent(page, DRAFT)
    await page.getByLabel('Follow up').fill(DRAFT_TEXT)
    await openRecent(page, SCROLL)
    const log = page.getByRole('log', {name: 'Session activity'})
    await expect(log).toContainText(SCROLL_BOTTOM)
    await log.evaluate(element => {
      element.scrollTop = 0
      element.dispatchEvent(new Event('scroll'))
    })
    await expect(page.getByRole('button', {name: 'Jump to latest'})).toBeVisible()
    await expect(log).toContainText(SCROLL_TOP)
    const top = await log.evaluate(element => element.scrollTop)

    await page.getByRole('button', {name: 'Map view'}).click()
    await expect(page.locator('.graph')).toBeVisible()
    await page.getByRole('button', {name: 'Session view'}).click()
    await expect(page.locator('.session-title')).toHaveText(SCROLL)
    await expect(page.getByRole('button', {name: 'Jump to latest'})).toBeVisible()
    await expect.poll(async () => log.evaluate(element => element.scrollTop)).toBeLessThan(48)
    expect(top).toBeLessThan(48)

    await openRecent(page, DRAFT)
    await expect(page.getByLabel('Follow up')).toHaveValue(DRAFT_TEXT)
    await page.getByRole('button', {name: 'Map view'}).click()
    await expect(page.locator('.graph')).toBeVisible()
    await page.keyboard.press('Control+m')
    await expect(page.locator('.session-title')).toHaveText(DRAFT)
    await expect(page.getByLabel('Follow up')).toHaveValue(DRAFT_TEXT)
  })

  await test.step('pins, renames, archives and restores without dropping the transcript', async () => {
    await openRecent(page, RENAME)
    await manageRecent(page, RENAME)
    const manage = page.getByRole('dialog', {name: 'Manage session'})
    await manage.getByRole('button', {name: 'Pin'}).click()
    await expect(manage).toHaveCount(0)
    await expect(recentNav(page).getByText('Pinned', {exact: true})).toBeVisible()
    await expect(page.getByRole('log', {name: 'Session activity'})).toContainText('Rename keeps this reply.')

    await manageRecent(page, RENAME)
    await manage.getByLabel('Session title').fill('Renamed candidate')
    await manage.getByRole('button', {name: 'Rename'}).click()
    await expect(manage).toHaveCount(0)
    await expect(page.locator('.session-title')).toHaveText('Renamed candidate')
    await expect(page.getByRole('log', {name: 'Session activity'})).toContainText('Rename keeps this request.')

    await manageRecent(page, 'Renamed candidate')
    await manage.getByLabel('Session title').fill(RENAME)
    await manage.getByRole('button', {name: 'Rename'}).click()
    await expect(page.locator('.session-title')).toHaveText(RENAME)
    await manageRecent(page, RENAME)
    await manage.getByRole('button', {name: 'Unpin'}).click()
    await expect(manage).toHaveCount(0)

    await openRecent(page, ARCHIVE)
    await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(TRANSCRIPT)
    await manageRecent(page, ARCHIVE)
    await manage.getByRole('button', {name: 'Archive'}).click()
    await expect(manage).toHaveCount(0)
    await expect(page.locator('.session-index')).toBeVisible()
    await expect(recentNav(page).locator('.recent-open').filter({hasText: ARCHIVE})).toHaveCount(0)
    await page.getByRole('button', {name: 'Archived'}).click()
    await expect(page.locator('.history-item').filter({hasText: ARCHIVE})).toBeVisible()
    await page.locator('.history-item').filter({hasText: ARCHIVE}).getByRole('button', {name: 'Manage ' + ARCHIVE}).click()
    await manage.getByRole('button', {name: 'Restore'}).click()
    await expect(manage).toHaveCount(0)
    await page.getByRole('button', {name: 'Sessions'}).click()
    await openRecent(page, ARCHIVE)
    await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(TRANSCRIPT)
    await expect(page.getByRole('log', {name: 'Session activity'})).toContainText('Archive keeps this reply.')
  })

  await test.step('opens an editable handoff prompt from the last visible pair and does not send', async () => {
    const starts: string[] = []
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/sessions') starts.push(request.url())
    })
    await openRecent(page, HANDOFF)
    await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(LAST_AGENT)
    await handoffButton(page).click()
    const dialog = page.getByRole('dialog', {name: 'Run agent'})
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('.handoff-note')).toContainText('Review the last exchange')
    const prompt = dialog.getByRole('textbox', {name:'Prompt', exact:true})
    await expect(prompt).toHaveValue(new RegExp(LAST_USER))
    await expect(prompt).toHaveValue(new RegExp(LAST_AGENT))
    await expect(prompt).toHaveValue(/Continue work on “Handoff source” from Codex/)
    const value = await prompt.inputValue()
    expect(value).not.toContain(EARLIER_USER)
    expect(value).not.toContain(TOOL_SECRET)
    expect(value).not.toContain(APPROVAL_SECRET)
    expect(value).not.toContain('INFO-HIDDEN')
    expect(value).not.toContain('DIFF-HIDDEN')
    expect(value).not.toContain(HANDOFF_EXTERNAL)
    expect(value).not.toContain('sess-handoff')
    await prompt.fill(value + '\nEdited before any send.')
    await expect(prompt).toHaveValue(/Edited before any send/)
    expect(starts).toEqual([])
    await dialog.getByRole('button', {name: 'Close'}).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('.session-title')).toHaveText(HANDOFF)
  })

  await test.step('uses keyboard command mode for session actions', async () => {
    await openRecent(page, PARSER)
    await page.keyboard.press('Control+Shift+K')
    const palette = page.getByRole('dialog', {name: 'Quick find'})
    await expect(palette).toBeVisible()
    await expect(palette.getByRole('combobox', {name: 'Quick find'})).toHaveValue('>')
    await expect(palette.getByRole('option', {name: /Hand off to another agent/})).toBeVisible()
    await expect(palette.getByRole('option', {name: /Manage current session/})).toBeVisible()
    await palette.getByRole('combobox', {name: 'Quick find'}).fill('> Open project map')
    await palette.getByRole('option', {name: /Open project map/}).click()
    await expect(page.locator('.graph')).toBeVisible()

    await page.keyboard.press('Control+k')
    await expect(palette).toBeVisible()
    await palette.getByRole('combobox', {name: 'Quick find'}).fill('> Show session history')
    await page.keyboard.press('Enter')
    await expect(page.locator('.session-index')).toBeVisible()

    await openRecent(page, PARSER)
    await page.keyboard.press('Control+Shift+K')
    await palette.getByRole('combobox', {name: 'Quick find'}).fill('> Manage current session')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', {name: 'Manage session'})).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', {name: 'Manage session'})).toHaveCount(0)
    await expect(page.locator('.session-title')).toHaveText(PARSER)
  })

  await expectHealthy(page, errors)
}

test.beforeAll(async () => {
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-session-workspace-'))
  seedProfile(fixtureHome)
  stubDir = await mkdtemp(join(tmpdir(), 'synapse-session-workspace-stub-'))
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

test.describe('desktop session workspace', () => {
  test.use({viewport: {width: 1536, height: 864}})
  test('covers recent navigation, map return, organize, handoff and command mode', async ({page}) => {
    await exerciseWorkspace(page)
    await expect(page.getByRole('complementary', {name: 'Session workspace'})).toBeVisible()
  })
})

test.describe('compact session workspace', () => {
  test.use({viewport: {width: 1100, height: 800}})
  test('covers recent navigation, map return, organize, handoff and command mode', async ({page}) => {
    await exerciseWorkspace(page)
    await expect(page.getByRole('complementary', {name: 'Session workspace'})).toHaveCount(0)
    await expect(page.getByRole('button', {name: 'Hand off to another agent'})).toBeVisible()
  })
})

for (const viewport of [
  {name: 'desktop', width: 1536, height: 864},
  {name: 'compact', width: 1100, height: 800},
] as const) {
  test.describe(viewport.name + ' approval visibility', () => {
    test.use({viewport: {width: viewport.width, height: viewport.height}})
    test('keeps a waiting approval visible after pin and rename', async ({page}) => {
      const title = WAIT_PROMPT + '-' + viewport.name
      const renamed = 'Waiting renamed ' + viewport.name
      const errors = await openWorkspace(page)
      const id = await startWaitingSession(page, title)
      try {
        await expect(recentNav(page).locator('.recent-open').filter({hasText: title})).toBeVisible()
        await openRecent(page, title)
        await expect(page.locator('.session-state')).toHaveText('waiting')
        await expect(page.getByRole('group', {name: 'Permission request'})).toBeVisible()
        await expect(page.getByRole('button', {name: 'Allow'})).toBeVisible()
        await expect(page.getByRole('button', {name: 'Deny'})).toBeVisible()
        await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(WAIT_REASON)
        await expect(recentNav(page).getByText('Approval needed', {exact: true})).toBeVisible()

        await manageRecent(page, title)
        const manage = page.getByRole('dialog', {name: 'Manage session'})
        await expect(manage.getByRole('button', {name: 'Archive'})).toBeDisabled()
        await manage.getByRole('button', {name: 'Pin'}).click()
        await expect(manage).toHaveCount(0)
        await expect(page.getByRole('group', {name: 'Permission request'})).toBeVisible()
        await expect(page.getByRole('button', {name: 'Allow'})).toBeVisible()

        await manageRecent(page, title)
        await manage.getByLabel('Session title').fill(renamed)
        await manage.getByRole('button', {name: 'Rename'}).click()
        await expect(page.locator('.session-title')).toHaveText(renamed)
        await expect(page.locator('.session-state')).toHaveText('waiting')
        await expect(page.getByRole('button', {name: 'Deny'})).toBeVisible()
        await expect(page.getByRole('log', {name: 'Session activity'})).toContainText(WAIT_COMMAND)
        await expectHealthy(page, errors)
      } finally {
        await stopSession(page, id)
      }
    })
  })
}
