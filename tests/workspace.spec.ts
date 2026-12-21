import { expect, test, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

test.use({ viewport: { width: 1536, height: 864 } })

test.beforeAll(async () => {
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-e2e-'))
  server = spawn('node', ['dist/server.mjs'], {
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

test('opens Universe with starter Atlas', async ({ page }) => {
  const errors = await openWorkspace(page)
  await expect(page.locator('.brand-name')).toHaveText('Synapse')
  await expect(page.locator('.project-switch select')).toContainText('Atlas')
  await expect(page.locator('.nav-item.active')).toContainText('Universe')
  await expect(page.locator('.topbar-crumb')).toContainText('Universe')
  await expect(page.locator('.graph')).toBeVisible()
  await expectHealthy(page, errors)
})

test('selects a graph node, opens a note, and shows the editor', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.locator('.graph').getByRole('button', { name: 'Fit' }).click()
  const node = page.locator('button.vertex').filter({ hasText: 'Helsinki' })
  await expect(node).toBeVisible()
  await node.click()
  await expect(node).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('aside.inspector-dock')).toContainText('Helsinki')
  await node.dblclick()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-title')).toHaveText('Helsinki')
  await expect(page.locator('.note-editor .cm-content')).toBeVisible()
  await expectHealthy(page, errors)
})

test('creates a note with a Helsinki wikilink and persists it', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'New note' }).click()
  const dialog = page.getByRole('dialog', { name: 'New note' })
  await dialog.getByLabel('Path').fill('Playwright-Helsinki.md')
  await dialog.getByLabel('Body').fill('Draft')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Helsinki.md')
  const editor = page.locator('.note-editor .cm-content')
  await editor.click()
  await page.keyboard.press('Control+A')
  await page.keyboard.type('See [[Helsinki]] for the starter note.')
  await page.locator('.note-pane').getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.note-head .eyebrow')).not.toContainText('unsaved')
  await page.reload()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Helsinki.md')
  await expect(page.locator('.note-editor .cm-content')).toContainText('[[Helsinki]]')
  await expect(page.locator('.note-links')).toContainText('Helsinki')
  await expectHealthy(page, errors)
})

test('opens quick find from the keyboard', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog', { name: 'Quick find' })
  await expect(dialog).toBeVisible()
  await dialog.getByPlaceholder('Search notes, tasks, memory, sessions…').fill('Helsinki')
  await dialog.locator('.palette-item').filter({ hasText: 'Helsinki' }).first().click()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-title')).toHaveText('Helsinki')
  await expectHealthy(page, errors)
})

test('opens a linked note without carrying over the unsaved draft', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'Universe' }).click()
  await page.getByRole('button', { name: 'New note' }).click()
  const dialog = page.getByRole('dialog', { name: 'New note' })
  await dialog.getByLabel('Path').fill('Playwright-Draft-Hop.md')
  await dialog.getByLabel('Body').fill('See [[Helsinki]] next.')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-path')).toHaveText('Playwright-Draft-Hop.md')
  const editor = page.locator('.note-editor .cm-content')
  await editor.click()
  await page.keyboard.press('Control+A')
  await page.keyboard.type('UNSAVED-DRAFT-HOP see [[Helsinki]] next.')
  await expect(page.locator('.note-head .eyebrow')).toContainText('unsaved')
  await page.locator('.note-links').getByRole('button', { name: 'Helsinki' }).click()
  await expect(page.locator('.note-title')).toHaveText('Helsinki')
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
  await page.getByRole('button', { name: 'Universe' }).click()
  await expect(page.locator('.graph')).toBeVisible()
  await page.locator('.graph').getByRole('button', { name: 'Fit' }).click()
  const node = page.locator('button.vertex[title="Helsinki"]')
  await expect(node).toBeVisible()
  const before = await node.boundingBox()
  if (!before) throw new Error('Helsinki node is not laid out')
  const originX = before.x + before.width / 2
  const originY = before.y + before.height / 2
  const persisted = page.waitForResponse((response) => response.url().includes('position') && response.ok())
  await page.mouse.move(originX, originY)
  await page.mouse.down()
  await page.mouse.move(originX + 110, originY + 80, { steps: 14 })
  await page.mouse.up()
  await persisted
  const dragged = await node.boundingBox()
  if (!dragged) throw new Error('Helsinki node is not laid out after drag')
  expect(Math.hypot(dragged.x - before.x, dragged.y - before.y)).toBeGreaterThan(24)
  await page.reload()
  await expect(page.locator('.topbar-crumb')).toContainText('Atlas')
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await page.getByRole('button', { name: 'Universe' }).click()
  await expect(page.locator('.graph')).toBeVisible()
  await page.locator('.graph').getByRole('button', { name: 'Fit' }).click()
  await expect(node).toBeVisible()
  const restored = await node.boundingBox()
  if (!restored) throw new Error('Helsinki node is not laid out after reload')
  expect(Math.hypot(restored.x - before.x, restored.y - before.y)).toBeGreaterThan(12)
  await expectHealthy(page, errors)
})

test('toggles graph filters and list view, then opens a note', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'Universe' }).click()
  await expect(page.locator('.graph')).toBeVisible()
  await page.locator('.graph').getByRole('button', { name: 'Fit' }).click()
  const node = page.locator('button.vertex[title="Helsinki"]')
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
  await page.locator('.graph').getByRole('button', { name: 'List' }).click()
  await expect(page.locator('.graph-list')).toBeVisible()
  await page.getByLabel('Search nodes').fill('Helsinki')
  const row = page.locator('.graph-list-item').filter({ has: page.getByText('Helsinki', { exact: true }) })
  await expect(row).toBeVisible()
  await row.dblclick()
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-title')).toHaveText('Helsinki')
  await expect(page.locator('.note-editor .cm-content')).toBeVisible()
  await expectHealthy(page, errors)
})

test('creates a task and updates its done state', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'Universe' }).click()
  await page.getByRole('button', { name: 'Tasks' }).click()
  await expect(page.getByRole('heading', { name: 'Tasks' })).toBeVisible()
  await page.getByRole('button', { name: 'New task' }).click()
  const dialog = page.getByRole('dialog', { name: 'New note' })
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
  await page.getByRole('button', { name: 'Universe' }).click()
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
  await page.getByRole('button', { name: 'Universe' }).click()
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
  await page.getByRole('button', { name: 'Universe' }).click()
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
  await page.getByRole('button', { name: 'Universe' }).click()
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
