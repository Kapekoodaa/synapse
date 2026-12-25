import { expect, test, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

let server: ChildProcess | undefined
let fixtureHome = ''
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
    child.once('error', (error) => finish(error))
    child.once('exit', (code) => finish(new Error(`server exited before printing a URL (${String(code)})`)))
  })
}

async function openWorkspace(page: Page): Promise<string[]> {
  const errors: string[] = []
  page.on('pageerror', (error) => {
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
  const overflowX = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflowX).toBeLessThanOrEqual(0)
}

function sessionToken(): string {
  const token = new URLSearchParams(new URL(appUrl).hash.slice(1)).get('token')
  if (!token) throw new Error('missing session')
  return token
}

function apiOrigin(): string {
  return new URL(appUrl).origin
}

async function readDraftBody(page: Page, id: string): Promise<string> {
  const response = await page.request.get(apiOrigin() + '/api/drafts/' + id, {
    headers: { authorization: 'Bearer ' + sessionToken() },
  })
  expect(response.ok()).toBe(true)
  const data = await response.json() as { draft: { body: string } | null }
  return data.draft?.body ?? ''
}

async function waitForEditor(page: Page): Promise<void> {
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-pane').getByText('Loading…')).toHaveCount(0)
  await expect(page.locator('.note-editor .cm-content')).toBeVisible()
}

async function openNoteByPath(page: Page, path: string): Promise<void> {
  await page.getByRole('button', { name: 'Notes' }).click()
  await page.locator('.list-row').filter({ hasText: path }).click()
  await expect(page.locator('.note-path')).toHaveText(path)
  await waitForEditor(page)
}

async function replaceEditorText(page: Page, text: string): Promise<void> {
  await page.locator('.note-editor .cm-content').click()
  await page.keyboard.press('Control+A')
  await page.keyboard.type(text)
}

async function createNote(page: Page, name: string, body: string) {
  const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/notes' && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'New note' }).click()
  const dialog = page.getByRole('dialog', { name: 'New note' })
  await dialog.getByLabel('Path').fill(name)
  await dialog.getByLabel('Body').fill(body)
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('.note-path')).toHaveText(name)
  await waitForEditor(page)
  return await (await response).json() as {id: string; revision: string}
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

test.use({ viewport: { width: 1536, height: 864 } })

test.beforeAll(async () => {
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-e2e-'))
  server = spawn(process.execPath, ['dist/server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, SYNAPSE_HOME: fixtureHome, SYNAPSE_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stderr?.resume()
  appUrl = await readAppUrl(server)
})

test.afterAll(async () => {
  const child = server
  server = undefined
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise<void>((resolve) => {
      child.once('exit', () => resolve())
    })
    child.kill('SIGTERM')
    await exited
  }
  if (fixtureHome) {
    await rm(fixtureHome, { recursive: true, force: true })
    fixtureHome = ''
  }
})

test('opens the composer with the Atlas sample and keeps the selected map on reload', async ({ page }) => {
  const errors = await openWorkspace(page)
  await expect(page.locator('.brand-name')).toHaveText('Synapse')
  await expect(page.locator('.project-switch select')).toContainText('Atlas')
  await expect(page.getByRole('heading', {name:'Atlas', exact:true})).toBeVisible()
  await expect(page.getByText('Sample project', {exact:true})).toBeVisible()
  await expect(page.getByLabel('Prompt', {exact:true})).toBeFocused()
  await page.getByRole('button', {name:'Open your project'}).click()
  const add=page.getByRole('dialog',{name:'Add project'})
  await expect(add.getByLabel('Project folder')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(add).toHaveCount(0)
  await expect(page.getByRole('button', {name:'Open your project'})).toBeFocused()
  const saved = page.waitForResponse(response=>response.url().endsWith('/api/preferences')
    && response.request().postDataJSON().view==='universe' && response.ok())
  await page.getByRole('button',{name:'Explore sample map'}).click()
  await saved
  await page.reload()
  await expect(page.locator('.nav-item.active')).toContainText('Project map')
  await expect(page.locator('.topbar-crumb')).toContainText('Project map')
  await expect(page.locator('.graph')).toBeVisible()
  await expectHealthy(page, errors)
})

test('selects a graph node, opens a note, and shows the editor', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name:'Project map', exact:true}).click()
  await page.locator('.graph').getByRole('button', { name: 'Fit' }).click()
  const node = page.locator('button.vertex').filter({ hasText: 'Git parser' })
  await expect(node).toBeVisible()
  await node.click()
  await expect(node).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('aside.inspector-dock')).toContainText('Git parser')
  await node.dblclick()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-title')).toHaveText('Git parser')
  await expect(page.locator('.note-editor .cm-content')).toBeVisible()
  await expectHealthy(page, errors)
})

test('creates a note with a Git parser wikilink and persists it', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'New note' }).click()
  const dialog = page.getByRole('dialog', { name: 'New note' })
  await dialog.getByLabel('Path').fill('Playwright-Git-parser.md')
  await dialog.getByLabel('Body').fill('Draft')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Git-parser.md')
  const editor = page.locator('.note-editor .cm-content')
  await editor.click()
  await page.keyboard.press('Control+A')
  await page.keyboard.type('See [[Git parser]] for the starter note.')
  await page.locator('.note-pane').getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.note-head .eyebrow')).not.toContainText('unsaved')
  await page.reload()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Git-parser.md')
  await expect(page.locator('.note-editor .cm-content')).toContainText('[[Git parser]]')
  await expect(page.locator('.note-links')).toContainText('Git parser')
  await expectHealthy(page, errors)
})

test('opens quick find from the keyboard', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog', { name: 'Quick find' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox', {name:'Quick find'}).fill('Git parser')
  await dialog.locator('.palette-item').filter({ hasText: 'Git parser' }).first().click()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-title')).toHaveText('Git parser')
  await expectHealthy(page, errors)
})

test('opens a linked note without carrying over the unsaved draft', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'Project map' }).click()
  await page.getByRole('button', { name: 'New note' }).click()
  const dialog = page.getByRole('dialog', { name: 'New note' })
  await dialog.getByLabel('Path').fill('Playwright-Draft-Hop.md')
  await dialog.getByLabel('Body').fill('See [[Git parser]] next.')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Draft-Hop.md')
  const editor = page.locator('.note-editor .cm-content')
  await editor.click()
  await page.keyboard.press('Control+A')
  await page.keyboard.type('UNSAVED-DRAFT-HOP see [[Git parser]] next.')
  await expect(page.locator('.note-head .eyebrow')).toContainText('unsaved')
  await page.locator('.note-links').getByRole('button', { name: 'Git parser' }).click()
  await expect(page.locator('.note-title')).toHaveText('Git parser')
  await expect(page.locator('.note-editor .cm-content')).not.toContainText('UNSAVED-DRAFT-HOP')
  await page.getByRole('button', { name: 'Notes' }).click()
  await page.locator('.list-row').filter({ hasText: 'Playwright-Draft-Hop.md' }).click()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Draft-Hop.md')
  await expect(page.locator('.note-editor .cm-content')).toContainText('UNSAVED-DRAFT-HOP')
  await expect(page.locator('.note-head .eyebrow')).toContainText('unsaved')
  await expectHealthy(page, errors)
})

test('persists a dragged graph node across reload', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'Project map' }).click()
  await expect(page.locator('.graph')).toBeVisible()
  await page.locator('.graph').getByRole('button', { name: 'Fit' }).click()
  const node = page.locator('button.vertex[title="Git parser"]')
  await expect(node).toBeVisible()
  const before = await node.boundingBox()
  if (!before) throw new Error('Git parser node is not laid out')
  const originX = before.x + before.width / 2
  const originY = before.y + before.height / 2
  const persisted = page.waitForResponse((response) => response.url().includes('position') && response.ok())
  await page.mouse.move(originX, originY)
  await page.mouse.down()
  await page.mouse.move(originX + 110, originY + 80, { steps: 14 })
  await page.mouse.up()
  await persisted
  const dragged = await node.boundingBox()
  if (!dragged) throw new Error('Git parser node is not laid out after drag')
  expect(Math.hypot(dragged.x - before.x, dragged.y - before.y)).toBeGreaterThan(24)
  await page.reload()
  await expect(page.locator('.topbar-crumb')).toContainText('Atlas')
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await page.getByRole('button', { name: 'Project map' }).click()
  await expect(page.locator('.graph')).toBeVisible()
  await page.locator('.graph').getByRole('button', { name: 'Fit' }).click()
  await expect(node).toBeVisible()
  const restored = await node.boundingBox()
  if (!restored) throw new Error('Git parser node is not laid out after reload')
  expect(Math.hypot(restored.x - before.x, restored.y - before.y)).toBeGreaterThan(12)
  await expectHealthy(page, errors)
})

test('toggles graph filters and list view, then opens a note', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'Project map' }).click()
  await expect(page.locator('.graph')).toBeVisible()
  await page.locator('.graph').getByRole('button', { name: 'Fit' }).click()
  const node = page.locator('button.vertex[title="Git parser"]')
  await expect(node).toBeVisible()
  await page.locator('.graph').getByRole('button', { name: 'Filter' }).click()
  const filter = page.getByRole('dialog', { name: 'Filter kinds' })
  await expect(filter).toBeVisible()
  const notesToggle = filter.locator('.graph-filter-row').filter({ hasText: 'Note' }).getByRole('checkbox')
  await notesToggle.uncheck()
  await expect(node).toHaveCount(0)
  await notesToggle.check()
  await expect(node).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('.graph').getByRole('button', { name: 'List', exact: true }).click()
  await expect(page.locator('.graph-list')).toBeVisible()
  await page.getByLabel('Search nodes').fill('Git parser')
  const row = page.locator('.graph-list-item').filter({ has: page.getByText('Git parser', { exact: true }) })
  await expect(row).toBeVisible()
  await row.dblclick()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-title')).toHaveText('Git parser')
  await expect(page.locator('.note-editor .cm-content')).toBeVisible()
  await expectHealthy(page, errors)
})

test('creates a task and updates its done state', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'Project map' }).click()
  await page.getByRole('button', { name: 'Tasks' }).click()
  await expect(page.getByRole('heading', { name: 'Tasks', exact:true })).toBeVisible()
  await page.getByRole('button', { name: 'New task' }).click()
  const dialog = page.getByRole('dialog', { name: 'New task' })
  await expect(dialog.getByLabel('Kind')).toHaveValue('task')
  await dialog.getByLabel('Path').fill('Tasks/Playwright-Done-Task.md')
  await dialog.getByLabel('Body').fill('Finish the workspace task.')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-path')).toHaveText('Tasks/Playwright-Done-Task.md')
  await expect(page.getByLabel('Note type')).toHaveValue('task')
  await page.getByRole('button', { name: 'Mark done' }).click()
  await page.locator('.note-pane').getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.note-head .eyebrow')).not.toContainText('unsaved')
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.locator('.topbar-crumb')).toContainText('Atlas')
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-path')).toHaveText('Tasks/Playwright-Done-Task.md')
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Tasks' }).click()
  const taskRow = page.locator('.list-row').filter({ hasText: 'Tasks/Playwright-Done-Task.md' })
  await expect(taskRow).toHaveClass(/done/)
  await expect(taskRow).toContainText('Done')
  await expectHealthy(page, errors)
})
test('saves editor changes with Control+S', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'Project map' }).click()
  await page.getByRole('button', { name: 'New note' }).click()
  const dialog = page.getByRole('dialog', { name: 'New note' })
  await dialog.getByLabel('Path').fill('Playwright-Keys-Save.md')
  await dialog.getByLabel('Body').fill('Draft')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Keys-Save.md')
  const editor = page.locator('.note-editor .cm-content')
  await editor.click()
  await page.keyboard.press('Control+A')
  await page.keyboard.type('Saved from the keyboard.')
  await expect(page.locator('.note-head .eyebrow')).toContainText('unsaved')
  await page.keyboard.press('Control+s')
  await expect(page.locator('.note-head .eyebrow')).not.toContainText('unsaved')
  await page.reload()
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await expect(page.locator('.note-path')).toHaveText('Playwright-Keys-Save.md')
  await expect(page.locator('.note-editor .cm-content')).toContainText('Saved from the keyboard.')
  await expectHealthy(page, errors)
})

test('opens editor search with Control+F', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'Project map' }).click()
  await page.getByRole('button', { name: 'New note' }).click()
  const dialog = page.getByRole('dialog', { name: 'New note' })
  await dialog.getByLabel('Path').fill('Playwright-Keys-Search.md')
  await dialog.getByLabel('Body').fill('Find this unique search token.')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Keys-Search.md')
  await page.locator('.note-editor .cm-content').click()
  await page.keyboard.press('Control+f')
  await expect(page.locator('.cm-panel.cm-search')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.cm-panel.cm-search')).toHaveCount(0)
  await expectHealthy(page, errors)
})

test('renames a unique note and keeps the new path after reload', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'Project map' }).click()
  await page.getByRole('button', { name: 'New note' }).click()
  const dialog = page.getByRole('dialog', { name: 'New note' })
  await dialog.getByLabel('Path').fill('Playwright-Rename-From.md')
  await dialog.getByLabel('Body').fill('Rename this unique note.')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Rename-From.md')
  await page.locator('.note-pane').getByRole('button', { name: 'Rename' }).click()
  const pathInput = page.getByLabel('New path')
  await pathInput.fill('Playwright-Rename-To.md')
  // A workspace refresh used to reset the text being typed in the rename box.
  const workspace = page.waitForResponse(response => response.url().endsWith('/api/workspace'))
  const url = new URL(appUrl)
  const response = await page.request.post(url.origin + '/api/projects/welcome/refresh', {
    headers:{authorization:'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token')},data:{},
  })
  expect(response.ok()).toBe(true)
  await workspace
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect(pathInput).toHaveValue('Playwright-Rename-To.md')
  await pathInput.press('Enter')
  await expect(page.locator('.note-path')).toHaveText('Playwright-Rename-To.md')
  await expect(page.locator('.note-title')).toHaveText('Playwright-Rename-To')
  await page.reload()
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Rename-To.md')
  await expect(page.locator('.note-title')).toHaveText('Playwright-Rename-To')
  await expectHealthy(page, errors)
})

test('navigates unique notes through an editor wikilink and a backlink', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'Project map' }).click()
  await page.getByRole('button', { name: 'New note' }).click()
  let dialog = page.getByRole('dialog', { name: 'New note' })
  await dialog.getByLabel('Path').fill('Playwright-Link-Target.md')
  await dialog.getByLabel('Body').fill('Unique target body.')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Link-Target.md')
  await page.getByRole('button', { name: 'New note' }).click()
  dialog = page.getByRole('dialog', { name: 'New note' })
  await dialog.getByLabel('Path').fill('Playwright-Link-Source.md')
  await dialog.getByLabel('Body').fill('See [[Playwright-Link-Target]] next.')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Link-Source.md')
  await expect(page.locator('.note-links')).toContainText('Playwright-Link-Target')
  await page.locator('.note-editor .cm-wikilink').click()
  await expect(page.locator('.note-title')).toHaveText('Playwright-Link-Target')
  await expect(page.locator('.note-editor .cm-content')).toContainText('Unique target body.')
  await expect(page.locator('.note-links')).toContainText('Playwright-Link-Source')
  await page.locator('.note-links').getByRole('button', { name: 'Playwright-Link-Source' }).click()
  await expect(page.locator('.note-title')).toHaveText('Playwright-Link-Source')
  await expect(page.locator('.note-path')).toHaveText('Playwright-Link-Source.md')
  await expectHealthy(page, errors)
})

test('focuses an invalid SSH host or remote path before creating a project', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'Add project' }).click()
  const add = page.getByRole('dialog', { name: 'Add project' })
  await add.getByLabel('Name').fill('Remote validation')
  await add.getByLabel('Remote OpenCode').check()
  const host = add.getByLabel('SSH host')
  const directory = add.getByLabel('Remote working directory')
  await host.fill('user@server/path')
  await directory.fill('C:/workspace')
  await add.getByRole('button', { name: 'Create project' }).click()
  await expect(host).toBeFocused()
  await expect(host).toHaveAttribute('aria-invalid', 'true')
  await host.fill('user@example.invalid')
  await add.getByRole('button', { name: 'Create project' }).click()
  await expect(directory).toBeFocused()
  await expect(directory).toHaveAttribute('aria-invalid', 'true')
  await expectHealthy(page, errors)
})

test('adds a project with blank paths, persists it, and still edits an existing project', async ({ page }) => {
  const errors = await openWorkspace(page)
  const projectName = 'Playwright-Blank-Project'
  await page.getByRole('button', { name: 'Add project' }).click()
  const add = page.getByRole('dialog', { name: 'Add project' })
  await expect(add).toBeVisible()
  await expect(add.getByLabel('Project folder')).toBeVisible()
  await expect(add.getByLabel('Markdown vault')).toBeVisible()
  await expect(add.getByLabel('Project folder')).toHaveValue('')
  await expect(add.getByLabel('Markdown vault')).toHaveValue('')
  await add.getByLabel('Name').fill(projectName)
  const posting = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/projects' && response.request().method() === 'POST')
  const prefsSaved = page.waitForResponse((response) =>
    response.url().includes('/api/preferences') && response.ok())
  await add.getByRole('button', { name: 'Create project' }).click()
  const created = await posting
  expect(created.ok()).toBe(true)
  const payload = created.request().postDataJSON() as { name: string; root: string; vault: string }
  expect(payload.name).toBe(projectName)
  expect(payload.root).toBe('')
  expect(payload.vault).toBe('')
  const project = await created.json() as { id: string; name: string; root: string; vault: string }
  expect(project.name).toBe(projectName)
  const resolvedHome = await realpath(fixtureHome)
  expect(underDir(await realpath(project.root), resolvedHome)).toBe(true)
  expect(underDir(await realpath(project.vault), resolvedHome)).toBe(true)
  await expect(page.locator('.project-switch select option:checked')).toHaveText(projectName)
  await expect(page.locator('.topbar-crumb')).toContainText(projectName)
  await expect(page.getByLabel('Prompt', {exact:true})).toBeFocused()
  await expect(page.getByText('Atlas is a sample project.')).toHaveCount(0)
  await prefsSaved
  await page.reload()
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await expect(page.locator('.project-switch select option:checked')).toHaveText(projectName)
  await expect(page.locator('.topbar-crumb')).toContainText(projectName)
  await page.getByRole('button', { name: 'New note' }).click()
  const noteDialog = page.getByRole('dialog', { name: 'New note' })
  await noteDialog.getByLabel('Path').fill('Playwright-Project-Note.md')
  await noteDialog.getByLabel('Body').fill('Note in the blank-path project.')
  await noteDialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Project-Note.md')
  await expect(page.locator('.note-editor .cm-content')).toContainText('Note in the blank-path project.')
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Edit project' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit project' })
  await expect(edit).toBeVisible()
  await expect(edit.getByLabel('Name')).toHaveValue(projectName)
  await expect(edit.getByLabel('Project folder')).toHaveCount(0)
  await expect(edit.getByLabel('Markdown vault')).toHaveCount(0)
  await expect(edit.getByRole('button', { name: 'Create project' })).toHaveCount(0)
  await edit.getByLabel('Description').fill('Edited blank-path project.')
  const saving = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/projects/' + project.id && response.request().method() === 'POST')
  await edit.getByRole('button', { name: 'Save' }).click()
  expect((await saving).ok()).toBe(true)
  await expect(edit).toHaveCount(0)
  await page.locator('.project-switch select').selectOption('welcome')
  await expect(page.locator('.topbar-crumb')).toContainText('Atlas')
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Edit project' }).click()
  const atlasEdit = page.getByRole('dialog', { name: 'Edit project' })
  await expect(atlasEdit.getByLabel('Name')).toHaveValue('Atlas')
  await expect(atlasEdit.getByLabel('Project folder')).toHaveCount(0)
  await expect(atlasEdit.getByRole('button', { name: 'Save' })).toBeVisible()
  await atlasEdit.getByRole('button', { name: 'Close' }).click()
  await expectHealthy(page, errors)
})

test('the first edit survives a workspace refresh and newer file revisions preserve dirty drafts', async ({page}) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name:'Project map'}).click()
  const path = 'Playwright-File-Refresh.md'
  const note = await createNote(page, path, 'Original on disk')
  const file = join(fixtureHome, 'welcome', 'Notes', path)
  const editor = page.locator('.note-editor .cm-content')
  const preview = page.getByRole('group',{name:'Note view'})
  await editor.click()
  await page.keyboard.press('Control+A')
  await page.keyboard.insertText('First edit')
  await preview.getByRole('button',{name:'Preview'}).click()
  const rendered = page.getByRole('region',{name:'Note preview'})
  await expect(rendered).toHaveText('First edit')
  await expect.poll(()=>readDraftBody(page,note.id)).toBe('First edit')
  await page.keyboard.press('Control+s')
  await expect(page.locator('.note-head .eyebrow')).not.toContainText('unsaved')
  expect(await readFile(file,'utf8')).toBe('First edit')

  await writeFile(file,'A clean external edit')
  await expect(rendered).toHaveText('A clean external edit')
  await preview.getByRole('button',{name:'Edit'}).click()
  await expect(editor).toContainText('A clean external edit')
  await replaceEditorText(page,'My local change')
  await writeFile(file,'A competing external edit')
  await expect(page.getByRole('alert')).toContainText('This note changed on the server')
  await expect(editor).toContainText('My local change')
  await preview.getByRole('button',{name:'Preview'}).click()
  await expect(rendered).toHaveText('My local change')
  await expect.poll(()=>readDraftBody(page,note.id)).toBe('My local change')
  expect(await readFile(file,'utf8')).toBe('A competing external edit')
  await page.getByRole('button',{name:'Reload latest'}).click()
  await expect(rendered).toHaveText('A competing external edit')
  await expectHealthy(page, errors)
})

test('requires a draft retry before saving and preserves typing during a failed load', async ({page}) => {
  const errors = await openWorkspace(page)
  // Finish restoring any previously selected note before injecting the outage.
  await page.getByRole('button', {name:'Project map'}).click()
  await expect(page.locator('.graph')).toBeVisible()
  await page.route('**/api/drafts/*', route => route.fulfill({status: 503, json:{error:'Simulated outage'}}), {times:1})
  const note = await createNote(page, 'Playwright-Retry.md', 'original')
  await expect(page.getByRole('button', {name:'Retry loading draft'})).toBeVisible()
  await replaceEditorText(page, 'kept while unavailable')
  await page.keyboard.press('Control+s')
  await expect(page.locator('.note-head').getByRole('button', {name:'Save', exact:true})).toBeDisabled()
  expect(await readDraftBody(page, note.id)).toBe('')
  await page.getByRole('button', {name:'Retry loading draft'}).click()
  await expect(page.locator('.note-editor .cm-content')).toContainText('kept while unavailable')
  await page.locator('.note-head').getByRole('button', {name:'Save', exact:true}).click()
  await expect(page.locator('.note-head .eyebrow')).not.toContainText('unsaved')
  await page.reload()
  await expect(page.locator('.note-editor .cm-content')).toContainText('kept while unavailable')
  await expect(page.locator('.note-conflict')).toHaveCount(0)
  await expectHealthy(page, errors)
})

test('backs up the latest unsaved text while a previous draft write is still in flight', async ({page}) => {
  const errors = await openWorkspace(page)
  const note = await createNote(page, 'Playwright-Inflight.md', 'saved file')
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  let intercepted = false
  await page.route('**/api/drafts/' + note.id, async route => {
    intercepted = true
    await delayed
    await route.continue()
  }, {times:1})
  try {
    await replaceEditorText(page, 'earlier')
    await expect.poll(() => intercepted).toBe(true)
    await replaceEditorText(page, 'latest unsaved draft')
    await page.getByRole('button', {name:'Settings'}).click()
    await page.getByRole('button', {name:'Create backup'}).click()
    await expect(page.locator('.settings-backup button')).toBeDisabled()
  } finally { release() }
  const result = page.locator('.backup-path')
  await expect(result).toHaveText(/^Saved to /)
  const backup = (await result.innerText()).slice('Saved to '.length)
  expect(underDir(await realpath(backup), await realpath(join(fixtureHome, 'backups')))).toBe(true)
  const db = new DatabaseSync(join(backup, 'synapse.db'), {readOnly:true})
  try {
    const row = db.prepare('SELECT data FROM drafts WHERE id=?').get(note.id)
    expect(JSON.parse(String(row?.data)).body).toBe('latest unsaved draft')
  } finally { db.close() }
  await expectHealthy(page, errors)
})

test('protects another window’s draft when Control+S beats autosave', async ({page}) => {
  const errors = await openWorkspace(page)
  const note = await createNote(page, 'Playwright-Fast-Save.md', 'original')
  const response = await page.request.post(apiOrigin() + '/api/drafts/' + note.id, {
    headers: {authorization:'Bearer ' + sessionToken()},
    data: {version:'', draft:{revision:note.revision, body:'another window', kind:'note', done:false}},
  })
  expect(response.ok()).toBe(true)
  const commit = page.waitForResponse(r => new URL(r.url()).pathname === '/api/notes/' + note.id)
  await page.locator('.note-editor .cm-content').click()
  await page.keyboard.press('Control+A')
  await page.keyboard.insertText('fast save')
  await page.keyboard.press('Control+s')
  expect((await commit).status()).toBe(409)
  await expect(page.locator('.note-conflict')).toContainText('another window')
  await expect(page.locator('.note-editor .cm-content')).toContainText('fast save')
  expect(await readDraftBody(page, note.id)).toBe('another window')
  await page.reload()
  await expect(page.locator('.note-editor .cm-content')).toContainText('fast save')
  await page.getByRole('button', {name:'Recover server draft'}).click()
  await expect(page.locator('.note-editor .cm-content')).toContainText('another window')
  await expectHealthy(page, errors)
})

test('keeps the first page draft when a second page reloads after a 409', async ({ page, context }) => {
  const errors = await openWorkspace(page)
  const notePath = 'Playwright-Draft-Conflict.md'
  const textA = 'DRAFT-FROM-PAGE-A'
  const textB = 'DRAFT-FROM-PAGE-B'
  const firstCopy = notePath.replace(/\.md$/, ' copy.md')
  await createNote(page, firstCopy, 'Previously rescued text')
  const created = await createNote(page, notePath, 'Shared seed')

  const pageB = await context.newPage()
  const errorsB: string[] = []
  pageB.on('pageerror', (error) => {
    errorsB.push(error.message)
  })
  try {
    await pageB.goto(appUrl)
    await expect(pageB.getByText('Loading workspace…')).toHaveCount(0)
    await openNoteByPath(pageB, notePath)
    await waitForEditor(page)
    await expect(page.locator('.note-editor .cm-content')).toContainText('Shared seed')
    await expect(pageB.locator('.note-editor .cm-content')).toContainText('Shared seed')

    await replaceEditorText(page, textA)
    await expect(page.locator('.note-head .eyebrow')).toContainText('draft stored')
    await expect.poll(() => readDraftBody(page, created.id)).toContain(textA)

    const stale = pageB.waitForResponse((response) =>
      response.url().includes('/api/drafts/' + created.id) &&
      response.request().method() === 'POST' &&
      response.status() === 409)
    await replaceEditorText(pageB, textB)
    await stale
    await expect(pageB.locator('.note-conflict')).toBeVisible()
    await expect(pageB.locator('.note-editor .cm-content')).toContainText(textB)
    expect(await readDraftBody(page, created.id)).toContain(textA)
    expect(await readDraftBody(page, created.id)).not.toContain(textB)

    await pageB.reload()
    await expect(pageB.getByText('Loading workspace…')).toHaveCount(0)
    await openNoteByPath(pageB, notePath)
    expect(await readDraftBody(page, created.id)).toContain(textA)
    expect(await readDraftBody(page, created.id)).not.toContain(textB)
    await expect(pageB.locator('.note-editor .cm-content')).toContainText(textB)
    await expect(pageB.locator('.note-conflict')).toBeVisible()
    await pageB.getByRole('button', { name: 'Save draft as new copy' }).click()
    const copyPath = notePath.replace(/\.md$/, ' copy 2.md')
    await expect(pageB.locator('.note-path')).toHaveText(copyPath)
    await expect(pageB.locator('.note-editor .cm-content')).toContainText(textB)
    expect(await readDraftBody(page, created.id)).toContain(textA)
    expect(await readDraftBody(page, created.id)).not.toContain(textB)
    await openNoteByPath(pageB, firstCopy)
    await expect(pageB.locator('.note-editor .cm-content')).toContainText('Previously rescued text')
    await openNoteByPath(pageB, notePath)
    await expect(pageB.locator('.note-editor .cm-content')).toContainText(textA)
    await expect(pageB.locator('.note-editor .cm-content')).not.toContainText(textB)
    await expectHealthy(page, errors)
    await expectHealthy(pageB, errorsB)
  } finally {
    await pageB.close()
  }
})

test('renames after undoing edits and autosaves again without a stale draft version', async ({ page }) => {
  const errors = await openWorkspace(page)
  const note = await createNote(page, 'Playwright-Undo.md', 'Original')
  await replaceEditorText(page, 'Changed')
  await expect.poll(() => readDraftBody(page, note.id)).toBe('Changed')
  await replaceEditorText(page, 'Original')
  await expect.poll(() => readDraftBody(page, note.id)).toBe('Original')
  await page.reload()
  await waitForEditor(page)
  await expect(page.locator('.note-head .eyebrow')).not.toContainText('unsaved')
  await page.locator('.note-pane').getByRole('button', { name: 'Rename' }).click()
  await page.getByLabel('New path').fill('Playwright-Undo-Moved.md')
  await page.getByLabel('New path').press('Enter')
  await expect(page.locator('.note-path')).toHaveText('Playwright-Undo-Moved.md')
  expect(await readDraftBody(page, note.id)).toBe('')
  await replaceEditorText(page, 'After rename')
  await expect.poll(() => readDraftBody(page, note.id)).toBe('After rename')
  await expect(page.locator('.note-conflict')).toHaveCount(0)
  await expectHealthy(page, errors)
})

test('renames a unique wiki target and keeps backlinks after reload', async ({ page }) => {
  const errors = await openWorkspace(page)
  await createNote(page, 'Playwright-Wiki-Target.md', 'Unique wiki target.')
  await createNote(page, 'Playwright-Wiki-Source.md', 'See [[Playwright-Wiki-Target]] after rename.')
  await openNoteByPath(page, 'Playwright-Wiki-Target.md')
  await expect(page.locator('.note-links')).toContainText('Playwright-Wiki-Source')
  await page.locator('.note-pane').getByRole('button', { name: 'Rename' }).click()
  await page.getByLabel('New path').fill('Playwright-Wiki-Renamed.md')
  for (const accept of [false, true]) {
    const preview = page.waitForEvent('dialog')
    const submit = page.getByLabel('New path').press('Enter')
    const dialog = await preview
    const message = dialog.message()
    if (accept) await dialog.accept()
    else await dialog.dismiss()
    await submit
    expect(message).toContain('Playwright-Wiki-Source.md')
    if (!accept) await expect(page.locator('.note-title')).toHaveText('Playwright-Wiki-Target')
  }
  await expect(page.locator('.note-path')).toHaveText('Playwright-Wiki-Renamed.md')
  await expect(page.locator('.note-title')).toHaveText('Playwright-Wiki-Renamed')
  await page.reload()
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await openNoteByPath(page, 'Playwright-Wiki-Source.md')
  await page.locator('.note-editor .cm-wikilink').click()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Wiki-Renamed.md')
  await expect(page.locator('.note-title')).toHaveText('Playwright-Wiki-Renamed')
  await expect(page.locator('.note-links')).toContainText('Playwright-Wiki-Source')
  await page.locator('.note-links').getByRole('button', { name: 'Playwright-Wiki-Source' }).click()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Wiki-Source.md')
  await page.reload()
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await openNoteByPath(page, 'Playwright-Wiki-Renamed.md')
  await expect(page.locator('.note-links')).toContainText('Playwright-Wiki-Source')
  await page.locator('.note-links').getByRole('button', { name: 'Playwright-Wiki-Source' }).click()
  await expect(page.locator('.note-title')).toHaveText('Playwright-Wiki-Source')
  await page.locator('.note-editor .cm-wikilink').click()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Wiki-Renamed.md')
  await expectHealthy(page, errors)
})
