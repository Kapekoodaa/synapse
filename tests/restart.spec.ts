import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let server: ChildProcess | undefined
let home = ''
let appUrl = ''

function readAppUrl(child: ChildProcess): Promise<string> {
  const stdout = child.stdout
  if (!stdout) return Promise.reject(new Error('server stdout is not piped'))
  return new Promise((resolve, reject) => {
    let buffer = ''
    const onData = (chunk: Buffer | string): void => {
      buffer += chunk.toString()
      const end = buffer.indexOf('\n')
      if (end < 0) return
      stdout.off('data', onData)
      const line = buffer.slice(0, end).trim()
      if (/^https?:\/\//.test(line) && line.includes('#token=')) resolve(line)
      else reject(new Error('server did not print an authenticated URL'))
    }
    stdout.on('data', onData)
    child.once('error', reject)
    child.once('exit', (code) => reject(new Error('server exited before printing a URL (' + String(code) + ')')))
  })
}

async function startServer(): Promise<void> {
  server = spawn(process.execPath, ['dist/server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, SYNAPSE_HOME: home, SYNAPSE_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stderr?.resume()
  appUrl = await readAppUrl(server)
}

async function stopServer(): Promise<void> {
  const child = server
  server = undefined
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise<void>((resolve) => { child.once('exit', () => resolve()) })
  child.kill('SIGTERM')
  await exited
}

async function api<T>(path: string): Promise<T> {
  const parsed = new URL(appUrl)
  const token = parsed.hash.startsWith('#token=') ? parsed.hash.slice(7) : ''
  if (!token) throw new Error('missing session')
  const response = await fetch(parsed.origin + '/api/' + path, { headers: { Authorization: 'Bearer ' + token } })
  if (!response.ok) throw new Error('request failed: ' + path)
  return await response.json() as T
}

async function openApp(page: Page): Promise<void> {
  await page.goto(appUrl)
  await expect(page.locator('.topbar-crumb')).toContainText('Atlas')
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
}

async function locate(dir: string, name: string): Promise<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.name === name) return full
    if (entry.isDirectory()) {
      try { return await locate(full, name) } catch { continue }
    }
  }
  throw new Error('missing ' + name)
}

async function draftBody(id: string): Promise<string> {
  return (await api<{ draft: { body: string } | null }>('drafts/' + id)).draft?.body ?? ''
}

function underDir(child: string, parent: string): boolean {
  const norm = (value: string): string => {
    const next = value.replace(/\\/g, '/').replace(/\/+$/, '')
    return process.platform === 'win32' ? next.toLowerCase() : next
  }
  const root = norm(parent)
  const path = norm(child)
  return path === root || path.startsWith(root + '/')
}

test('survives restart with draft, prefs, conflict copy, and backup', async ({ page, browser }) => {
  home = await mkdtemp(join(tmpdir(), 'synapse-restart-'))
  let fresh: BrowserContext | undefined
  try {
    await startServer()
    expect(home.startsWith(tmpdir())).toBe(true)
    const resolvedHome = await realpath(home)
    // Windows temp directories can have both a short alias and a long name.
    const workspace = await api<{projects:{root:string;vault:string}[]}>('workspace')
    expect(JSON.stringify(workspace)).toContain('Atlas')
    expect(workspace.projects.length).toBeGreaterThan(0)
    for (const project of workspace.projects) {
      expect(underDir(await realpath(project.root), resolvedHome)).toBe(true)
      expect(underDir(await realpath(project.vault), resolvedHome)).toBe(true)
    }

    await openApp(page)
    const notePath = 'Restart-' + Date.now() + '.md'
    const draftText = 'UNSAVED-RESTART-' + Date.now()
    const createdWait = page.waitForResponse((response) =>
      response.url().includes('/api/notes') && response.request().method() === 'POST' && response.ok())
    await page.getByRole('button', { name: 'New note' }).click()
    const dialog = page.getByRole('dialog', { name: 'New note' })
    await dialog.getByLabel('Path').fill(notePath)
    await dialog.getByLabel('Body').fill('Seed')
    await dialog.getByRole('button', { name: 'Create' }).click()
    const created = await (await createdWait).json() as { id: string }
    await expect(page.locator('.note-path')).toHaveText(notePath)
    await page.locator('.note-editor .cm-content').click()
    await page.keyboard.press('Control+A')
    await page.keyboard.type(draftText)
    await expect(page.locator('.note-head .eyebrow')).toContainText('unsaved')
    await expect.poll(() => draftBody(created.id)).toContain(draftText)

    await page.close()
    await stopServer()
    await startServer()

    fresh = await browser.newContext()
    const next = await fresh.newPage()
    await openApp(next)
    await expect(next.locator('.note-pane')).toBeVisible()
    await expect(next.locator('.note-path')).toHaveText(notePath)
    await expect(next.locator('.note-editor .cm-content')).toContainText(draftText)
    await expect(next.locator('.note-head .eyebrow')).toContainText('unsaved')

    const saveWait = next.waitForResponse((response) =>
      response.url().includes('/api/notes/' + created.id) && response.ok())
    await next.locator('.note-pane').getByRole('button', { name: 'Save' }).click()
    expect(((await (await saveWait).json()) as { body: string }).body).toContain(draftText)
    await expect(next.locator('.note-head .eyebrow')).not.toContainText('unsaved')
    await next.reload()
    await expect(next.locator('.topbar-crumb')).toContainText('Atlas')
    await expect(next.getByText('Loading workspace…')).toHaveCount(0)
    await expect(next.locator('.note-editor .cm-content')).toContainText(draftText)
    await expect.poll(() => draftBody(created.id)).toBe('')

    const dirtyText = 'DIRTY-CONFLICT-' + Date.now()
    const externalText = 'EXTERNAL-EDIT-' + Date.now()
    await next.locator('.note-editor .cm-content').click()
    await next.keyboard.press('Control+A')
    await next.keyboard.type(dirtyText)
    await expect(next.locator('.note-head .eyebrow')).toContainText('unsaved')
    await expect.poll(() => draftBody(created.id)).toContain(dirtyText)
    const noteFile = await locate(home, notePath)
    await writeFile(noteFile, externalText)
    await expect(next.locator('.note-conflict')).toBeVisible()
    await next.getByRole('button', { name: 'Save draft as new copy' }).click()
    const copyPath = notePath.replace(/\.md$/, ' copy.md')
    await expect(next.locator('.note-path')).toHaveText(copyPath)
    await expect(next.locator('.note-editor .cm-content')).toContainText(dirtyText)
    expect(await readFile(await locate(home, copyPath), 'utf8')).toContain(dirtyText)
    await next.getByRole('button', { name: 'Notes' }).click()
    await next.locator('.list-row').filter({ hasText: notePath }).click()
    await expect(next.locator('.note-path')).toHaveText(notePath)
    await expect(next.locator('.note-editor .cm-content')).toContainText(externalText)
    expect(await readFile(noteFile, 'utf8')).toContain(externalText)

    const backupWait = next.waitForResponse((response) => response.url().includes('/api/backup') && response.ok())
    await next.getByRole('button', { name: 'Settings' }).click()
    await next.getByRole('button', { name: 'Create backup' }).click()
    const backup = await (await backupWait).json() as { path: string }
    expect(underDir(await realpath(backup.path), resolvedHome)).toBe(true)
    const manifest = await readFile(backup.path.endsWith('.json') ? backup.path : join(backup.path, 'manifest.json'), 'utf8')
    expect(manifest.length).toBeGreaterThan(0)
    expect(JSON.parse(manifest) as unknown).toBeTruthy()
  } finally {
    await fresh?.close()
    await stopServer()
    if (home.startsWith(join(tmpdir(), 'synapse-restart-'))) {
      await rm(home, { recursive: true, force: true })
      home = ''
    }
  }
})

test('new-session drafts survive a fresh origin without replaying a request', async ({page,browser})=>{
  home=await mkdtemp(join(tmpdir(),'synapse-composer-'))
  let fresh:BrowserContext|undefined
  try {
    await startServer()
    await openApp(page)
    const prompt=page.getByRole('textbox',{name:'Prompt',exact:true})
    await prompt.fill('Continue the parser review after restarting')
    await expect.poll(async()=> (await api<{value:string}[]>('composers')).some(row=>JSON.parse(row.value).prompt==='Continue the parser review after restarting')).toBe(true)
    await page.close()
    await stopServer()
    await startServer()
    fresh=await browser.newContext()
    const next=await fresh.newPage()
    await openApp(next)
    await expect(next.getByRole('textbox',{name:'Prompt',exact:true})).toHaveValue('Continue the parser review after restarting')
    expect((await api<{sessions:unknown[]}>('workspace')).sessions).toHaveLength(0)
    await next.getByRole('button',{name:'Discard draft'}).click()
    await expect.poll(async()=> (await api<unknown[]>('composers')).length).toBe(0)
  } finally {
    await fresh?.close()
    await stopServer()
    await rm(home,{recursive:true,force:true})
  }
})
