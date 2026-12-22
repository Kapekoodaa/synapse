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

async function waitForEditor(page: Page): Promise<void> {
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-pane').getByText('Loading…')).toHaveCount(0)
  await expect(page.locator('.note-editor .cm-content')).toBeVisible()
}

function noteView(page: Page) {
  return page.getByRole('group', { name: 'Note view' })
}

function previewRegion(page: Page) {
  return page.getByRole('region', { name: 'Note preview' })
}

async function openPreview(page: Page): Promise<void> {
  await noteView(page).getByRole('button', { name: 'Preview' }).click()
  await expect(noteView(page).getByRole('button', { name: 'Preview' })).toHaveAttribute('aria-pressed', 'true')
  await expect(previewRegion(page)).toBeVisible()
}

async function openEdit(page: Page): Promise<void> {
  await noteView(page).getByRole('button', { name: 'Edit' }).click()
  await expect(noteView(page).getByRole('button', { name: 'Edit' })).toHaveAttribute('aria-pressed', 'true')
  await waitForEditor(page)
}

async function replaceEditorText(page: Page, text: string): Promise<void> {
  await page.locator('.note-editor .cm-content').click()
  await page.keyboard.press('Control+A')
  await page.keyboard.insertText(text)
}

async function createNote(page: Page, name: string, body: string): Promise<void> {
  await page.getByRole('button', { name: 'New note' }).click()
  const dialog = page.getByRole('dialog', { name: 'New note' })
  await dialog.getByLabel('Path').fill(name)
  await dialog.getByLabel('Body').fill(body)
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('.note-path')).toHaveText(name)
  await waitForEditor(page)
}

test.use({ viewport: { width: 1536, height: 864 } })

test.beforeAll(async () => {
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-md-preview-'))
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

test('previews the unsaved draft with rendered markdown and fenced code', async ({ page }) => {
  const errors = await openWorkspace(page)
  await createNote(page, 'Playwright-MD-Draft.md', 'Saved seed body.')
  const draft = [
    '# Unsaved preview heading',
    '',
    'Live draft with `inline-token` and a task.',
    '',
    '- [ ] keep the parked editor',
    '',
    '```ts',
    'const previewCode = "UNSAVED-CODE"',
    '[[Git parser]]',
    '```',
  ].join('\n')
  await replaceEditorText(page, draft)
  await expect(page.locator('.note-head .eyebrow')).toContainText('unsaved')
  await openPreview(page)
  const preview = previewRegion(page)
  await expect(preview.getByRole('heading', { name: 'Unsaved preview heading' })).toBeVisible()
  await expect(preview.locator('.note-preview-inline')).toHaveText('inline-token')
  await expect(preview.getByRole('checkbox', { name: 'Open task' })).toBeDisabled()
  await expect(preview.getByLabel('ts code')).toContainText('const previewCode = "UNSAVED-CODE"')
  await expect(preview.getByLabel('ts code')).toContainText('[[Git parser]]')
  await expect(preview.getByRole('button', { name: 'Copy code ts' })).toBeVisible()
  await expect(preview.getByRole('button', { name: 'Git parser' })).toHaveCount(0)
  await expect(preview).not.toContainText('Saved seed body.')
  await expect(preview).not.toContainText('# Unsaved preview heading')
  await expect(page.locator('.note-edit-surface')).toHaveAttribute('aria-hidden', 'true')
  await expectHealthy(page, errors)
})

test('keeps external HTML and markdown destinations inert in preview', async ({ page }) => {
  const errors = await openWorkspace(page)
  const dialogs: string[] = []
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message())
    void dialog.dismiss()
  })
  const popups: string[] = []
  page.on('popup', (popup) => {
    popups.push(popup.url())
  })
  await createNote(page, 'Playwright-MD-Inert.md', [
    '<script>alert(1)</script>',
    '',
    '<img src="https://evil.example/x.png">',
    '',
    '[click](javascript:alert(1))',
    '',
    '![pic](https://evil.example/a.png)',
    '',
    '<https://evil.example>',
  ].join('\n'))
  await openPreview(page)
  const preview = previewRegion(page)
  await expect(preview).toContainText('<script>alert(1)</script>')
  await expect(preview).toContainText('<img src="https://evil.example/x.png">')
  await expect(preview).toContainText('click')
  await expect(preview).toContainText('pic')
  await expect(preview).toContainText('https://evil.example')
  await expect(preview.locator('script, img, iframe, object, embed, a')).toHaveCount(0)
  await expect(preview.locator('[href], [src]')).toHaveCount(0)
  await preview.getByText('click', { exact: true }).click()
  await expect(page.locator('.note-path')).toHaveText('Playwright-MD-Inert.md')
  expect(dialogs).toEqual([])
  expect(popups).toEqual([])
  expect(page.url().startsWith(new URL(appUrl).origin)).toBe(true)
  await expectHealthy(page, errors)
})

test('returns to the editor with the draft intact and undo still available', async ({ page }) => {
  const errors = await openWorkspace(page)
  await createNote(page, 'Playwright-MD-Undo.md', 'Original preview body.')
  await replaceEditorText(page, 'Changed preview body.')
  await expect(page.locator('.note-editor .cm-content')).toContainText('Changed preview body.')
  await openPreview(page)
  await expect(previewRegion(page)).toContainText('Changed preview body.')
  await openEdit(page)
  await expect(page.locator('.note-editor .cm-content')).toContainText('Changed preview body.')
  await expect(page.locator('.note-head .eyebrow')).toContainText('unsaved')
  await page.locator('.note-editor .cm-content').click()
  await page.keyboard.press('Control+Z')
  await expect(page.locator('.note-editor .cm-content')).toContainText('Original preview body.')
  await expect(page.locator('.note-editor .cm-content')).not.toContainText('Changed preview body.')
  await openPreview(page)
  await expect(previewRegion(page)).toContainText('Original preview body.')
  await expectHealthy(page, errors)
})

test('saves the unsaved draft with Control+S from preview', async ({ page }) => {
  const errors = await openWorkspace(page)
  await createNote(page, 'Playwright-MD-Save.md', 'Draft')
  await replaceEditorText(page, '# Saved from preview\n\nPersisted `preview-save` text.')
  await expect(page.locator('.note-head .eyebrow')).toContainText('unsaved')
  await openPreview(page)
  await expect(previewRegion(page).getByRole('heading', { name: 'Saved from preview' })).toBeVisible()
  await previewRegion(page).click()
  await page.keyboard.press('Control+S')
  await expect(page.locator('.note-head .eyebrow')).not.toContainText('unsaved')
  await page.reload()
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await expect(page.locator('.note-path')).toHaveText('Playwright-MD-Save.md')
  await waitForEditor(page)
  await expect(page.locator('.note-editor .cm-content')).toContainText('Saved from preview')
  await expect(page.locator('.note-editor .cm-content')).toContainText('preview-save')
  await openPreview(page)
  await expect(previewRegion(page).getByRole('heading', { name: 'Saved from preview' })).toBeVisible()
  await expect(previewRegion(page).locator('.note-preview-inline')).toHaveText('preview-save')
  await expectHealthy(page, errors)
})

test('opens the resolved wiki target from preview', async ({ page }) => {
  const errors = await openWorkspace(page)
  await createNote(page, 'Playwright-MD-Target.md', 'Unique preview target body.')
  await createNote(page, 'Playwright-MD-Source.md', 'See [[Playwright-MD-Target]] from preview.')
  await openPreview(page)
  await previewRegion(page).getByRole('button', { name: 'Playwright-MD-Target' }).click()
  await expect(page.locator('.note-path')).toHaveText('Playwright-MD-Target.md')
  await expect(page.locator('.note-title')).toHaveText('Playwright-MD-Target')
  await waitForEditor(page)
  await expect(page.locator('.note-editor .cm-content')).toContainText('Unique preview target body.')
  await expectHealthy(page, errors)
})

test('does not navigate missing or ambiguous preview wiki links', async ({ page }) => {
  const errors = await openWorkspace(page)
  await createNote(page, 'Playwright-MD-A/PreviewDup.md', 'First duplicate.')
  await createNote(page, 'Playwright-MD-B/PreviewDup.md', 'Second duplicate.')
  await createNote(page, 'Playwright-MD-Unresolved.md', 'Go [[Playwright-MD-Missing]] and [[PreviewDup]].')
  await openPreview(page)
  const preview = previewRegion(page)
  await preview.getByRole('button', { name: 'Playwright-MD-Missing, missing' }).click()
  await expect(page.locator('.toast.error')).toContainText('No note found for Playwright-MD-Missing')
  await expect(page.locator('.note-path')).toHaveText('Playwright-MD-Unresolved.md')
  await expect(previewRegion(page)).toBeVisible()
  await page.getByRole('button', { name: 'Dismiss' }).click()
  await expect(page.locator('.toast.error')).toHaveCount(0)
  await preview.getByRole('button', { name: 'PreviewDup, ambiguous' }).click()
  await expect(page.locator('.toast.error')).toContainText('Multiple notes match PreviewDup')
  await expect(page.locator('.note-path')).toHaveText('Playwright-MD-Unresolved.md')
  await expect(page.locator('.note-title')).toHaveText('Playwright-MD-Unresolved')
  await expect(previewRegion(page)).toBeVisible()
  await page.getByRole('button', { name: 'Dismiss' }).click()
  await expectHealthy(page, errors)
})

async function mockClipboard(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const writes: string[] = []
    Object.defineProperty(window, '__synapseClipboardWrites', {
      configurable: true,
      value: writes,
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          writes.push(String(value))
        },
        readText: async () => writes[writes.length - 1] ?? '',
      },
    })
    const exec = Document.prototype.execCommand
    Document.prototype.execCommand = function (command: string, showUi?: boolean, value?: string) {
      if (String(command).toLowerCase() === 'copy') {
        const active = document.activeElement
        if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
          writes.push(active.value)
        }
        return true
      }
      return exec.call(this, command, showUi, value)
    }
  })
}

async function clipboardWrites(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const writes = (window as unknown as { __synapseClipboardWrites?: string[] }).__synapseClipboardWrites
    return writes ? [...writes] : []
  })
}

test('copies exact preview code including markup without the system clipboard', async ({ page }) => {
  await mockClipboard(page)
  const errors = await openWorkspace(page)
  const source = [
    '<div onclick="alert(1)">keep-markup</div>',
    '[[Git parser]]',
    'const n = 1',
  ].join('\n')
  await createNote(page, 'Playwright-MD-Copy.md', [
    '```html',
    source,
    '```',
  ].join('\n'))
  await openPreview(page)
  const preview = previewRegion(page)
  const copy = preview.locator('.note-preview-copy')
  await expect(preview.getByLabel('html code')).toContainText('<div onclick="alert(1)">keep-markup</div>')
  await expect(preview.getByLabel('html code')).toContainText('[[Git parser]]')
  await expect(preview.getByRole('button', { name: 'Git parser' })).toHaveCount(0)
  await expect(copy).toHaveAccessibleName('Copy code html')
  await copy.focus()
  await copy.click()
  await expect(copy).toHaveAccessibleName('Copied html')
  await expect(preview.locator('.note-preview-live')).toHaveText('Copied')
  await expect(copy).toBeFocused()
  await expect.poll(async () => clipboardWrites(page)).toEqual([source])
  await expectHealthy(page, errors)
})

test('keeps preview usable on a narrow note layout', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.setViewportSize({ width: 960, height: 800 })
  await createNote(page, 'Playwright-MD-Narrow.md', '# Narrow preview\n\nStacked note layout.')
  const linksToggle = page.locator('.note-pane').getByRole('button', { name: 'Hide links' })
  await expect(linksToggle).toBeVisible()
  await openPreview(page)
  await expect(previewRegion(page).getByRole('heading', { name: 'Narrow preview' })).toBeVisible()
  await expect(noteView(page).getByRole('button', { name: 'Edit' })).toBeVisible()
  await linksToggle.click()
  await expect(page.locator('.note-pane').getByRole('button', { name: 'Show links' })).toBeVisible()
  await expect(page.locator('.note-links-body')).toBeHidden()
  await expect(previewRegion(page)).toContainText('Stacked note layout.')
  await openEdit(page)
  await expect(page.locator('.note-editor .cm-content')).toContainText('Stacked note layout.')
  await expectHealthy(page, errors)
})

test('compact notes keep file actions together and preserve all task controls', async ({page})=>{
  const errors = await openWorkspace(page)
  await page.getByRole('button',{name:'Project map'}).click()
  await createNote(page,'Checks/Regression/Unicode-ä-文件-and-a-long-filename.md','# Compact task')
  const head = page.locator('.note-head')
  await head.getByLabel('Note type').selectOption('task')
  await openPreview(page)
  for (const width of [320,375,390,480,768,960,1280]) {
    await page.setViewportSize({width,height:700})
    for (const name of ['Rename','Move to trash','Edit','Preview','Mark done','Save','Run']) {
      await expect(head.getByRole('button',{name,exact:true})).toBeInViewport()
    }
    const layout = await head.evaluate(el=>{
      const rect = (selector:string) => el.querySelector(selector)!.getBoundingClientRect()
      return {
        overflow:el.scrollWidth-el.clientWidth,
        sameFileRow:rect('.note-file-actions').top < rect('.note-head-id').bottom,
        sameToolRow:rect('.note-mode').top < rect('.note-run').bottom && rect('.note-run').top < rect('.note-mode').bottom,
      }
    })
    expect(layout, 'Note header at ' + width + 'px').toEqual({overflow:0,sameFileRow:true,sameToolRow:true})
  }
  await page.setViewportSize({width:320,height:650})
  await head.getByRole('button',{name:'Mark done'}).click()
  await expect(head.getByRole('button',{name:'Done',exact:true})).toHaveAttribute('aria-pressed','true')
  await head.getByRole('button',{name:'Save',exact:true}).click()
  await expect(head.getByRole('status')).not.toContainText('unsaved')
  await expect(previewRegion(page)).toContainText('Compact task')
  await expectHealthy(page,errors)
})
