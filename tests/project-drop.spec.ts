import AxeBuilder from '@axe-core/playwright'
import {expect, test, type Locator, type Page} from '@playwright/test'
import {spawn, type ChildProcess} from 'node:child_process'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const DROP_EVENT = 'synapse-project-folder-drop'
const ROOT_PATH = '/synthetic/drop-root'
const VAULT_PATH = '/synthetic/drop-vault'
const PICKED_ROOT = '/synthetic/picked-root'
const PICKED_VAULT = '/synthetic/picked-vault'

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
  page.on('pageerror', error => {
    errors.push(error.message)
  })
  await page.goto(appUrl)
  // The pending-drop case creates a project and persists its selection.
  await page.getByRole('combobox',{name:'Project',exact:true}).selectOption('welcome')
  await expect(page.locator('.topbar-crumb')).toContainText('Atlas')
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  return errors
}

async function stubDirectoryPicker(page: Page): Promise<void> {
  await page.route('**/api/workspace**', async route => {
    const response = await route.fetch()
    const json = await response.json() as Record<string, unknown>
    await route.fulfill({
      status: response.status(),
      contentType: 'application/json',
      json: {...json, canPickDirectory: true},
    })
  })
}

function projectFolder(dialog: Locator): Locator {
  return dialog.getByRole('textbox', {name: 'Project folder', exact: true})
}

function markdownVault(dialog: Locator): Locator {
  return dialog.getByRole('textbox', {name: 'Markdown vault', exact: true})
}

async function dropOn(page: Page, target: Locator, path: string): Promise<void> {
  const box = await target.boundingBox()
  if (!box) throw new Error('missing drop target')
  await page.evaluate(({eventName, path: dropped, x, y}) => {
    window.dispatchEvent(new CustomEvent(eventName, {detail: {path: dropped, x, y}}))
  }, {
    eventName: DROP_EVENT,
    path,
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  })
}

test.use({viewport: {width: 1536, height: 864}})

test.afterEach(async ({page}) => {
  await page.unrouteAll({behavior:'wait'})
})

test.beforeAll(async () => {
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-project-drop-'))
  server = spawn(process.execPath, ['dist/server.mjs'], {
    cwd: process.cwd(),
    windowsHide: true,
    env: {...process.env, SYNAPSE_HOME: fixtureHome, SYNAPSE_PORT: '0'},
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
  if (fixtureHome) {
    await rm(fixtureHome, {recursive: true, force: true})
    fixtureHome = ''
  }
})

test('fills Add project drop targets from a mock folder event without creating', async ({page}) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Add project'}).click()
  const add = page.getByRole('dialog', {name: 'Add project'})
  await expect(add).toBeVisible()
  await expect(add.locator('[data-drop-target="root"]')).toBeVisible()
  await expect(add.locator('[data-drop-target="vault"]')).toBeVisible()
  await expect(add.getByLabel('Project folder')).toBeVisible()
  await expect(add.getByLabel('Markdown vault')).toBeVisible()
  await add.getByLabel('Name').fill('Typed project name')
  await add.getByLabel('Project folder').fill('/typed/root')
  await add.getByLabel('Markdown vault').fill('/typed/vault')

  let created = 0
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/projects') created += 1
  })

  await dropOn(page, add.locator('[data-drop-target="root"]'), ROOT_PATH)
  await expect(add.getByLabel('Project folder')).toHaveValue(ROOT_PATH)
  await expect(add.getByLabel('Markdown vault')).toHaveValue('/typed/vault')
  await expect(add.getByLabel('Name')).toHaveValue('Typed project name')
  await expect(add.getByRole('status')).toHaveText('Project folder set from the dropped folder.')

  await dropOn(page, add.locator('[data-drop-target="vault"]'), VAULT_PATH)
  await expect(add.getByLabel('Markdown vault')).toHaveValue(VAULT_PATH)
  await expect(add.getByLabel('Project folder')).toHaveValue(ROOT_PATH)
  await expect(add.getByLabel('Name')).toHaveValue('Typed project name')
  await expect(add.getByRole('status')).toHaveText('Markdown vault set from the dropped folder.')
  await expect(add).toBeVisible()
  expect(created).toBe(0)

  await page.evaluate(({eventName}) => {
    window.dispatchEvent(new CustomEvent(eventName, {detail: {path: '/synthetic/miss', x: 8, y: 8}}))
  }, {eventName: DROP_EVENT})
  await expect(add.getByLabel('Project folder')).toHaveValue(ROOT_PATH)
  await expect(add.getByLabel('Markdown vault')).toHaveValue(VAULT_PATH)
  await expect(add.getByRole('status')).toHaveText('Drop a folder onto Project folder or Markdown vault.')

  await page.evaluate(({eventName}) => {
    window.dispatchEvent(new CustomEvent(eventName, {detail: {path: '\\\\server\\share', x: 40, y: 40}}))
  }, {eventName: DROP_EVENT})
  await expect(add.getByLabel('Project folder')).toHaveValue(ROOT_PATH)

  await add.getByLabel('Project folder').fill('/pasted/root')
  await add.getByLabel('Markdown vault').fill('')
  await expect(add.getByLabel('Project folder')).toHaveValue('/pasted/root')
  await expect(add.getByLabel('Markdown vault')).toHaveValue('')
  await expect(add.getByRole('button', {name: 'Create project'})).toBeEnabled()

  const axe = await new AxeBuilder({page}).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(axe.violations, JSON.stringify(axe.violations.map(item => ({id: item.id, targets: item.nodes.map(node => node.target)})))).toEqual([])
  expect(errors).toEqual([])
})

test('ignores folder drops while editing or saving a project', async ({page}) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Settings'}).click()
  await page.getByRole('dialog', {name: 'Settings'}).getByRole('button', {name: 'Edit project'}).click()
  const edit = page.getByRole('dialog', {name: 'Edit project'})
  await expect(edit).toBeVisible()
  await expect(edit.getByLabel('Name')).toHaveValue('Atlas')
  await page.evaluate(({eventName}) => {
    window.dispatchEvent(new CustomEvent(eventName, {detail: {path: '/synthetic/edit-drop', x: 400, y: 300}}))
  }, {eventName: DROP_EVENT})
  await expect(edit.getByLabel('Name')).toHaveValue('Atlas')
  await expect(edit.getByLabel('Project folder')).toHaveCount(0)
  await edit.getByRole('button', {name: 'Close'}).click()

  await page.getByRole('button', {name: 'Add project'}).click()
  const add = page.getByRole('dialog', {name: 'Add project'})
  await add.getByLabel('Name').fill('Pending drop')
  const projectRoot = await mkdtemp(join(fixtureHome, 'typed project '))
  await add.getByLabel('Project folder').fill(projectRoot)
  let release!: () => void
  const submitted = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/projects', async route => {
    if (route.request().method() === 'POST') await submitted
    await route.continue()
  })
  try {
    await add.getByRole('button', {name:'Create project'}).click()
    await expect(add.getByRole('button', {name:'Saving…'})).toBeVisible()
    await dropOn(page, add.locator('[data-drop-target="root"]'), ROOT_PATH)
    await expect(add.getByLabel('Project folder')).toHaveValue(projectRoot)
  } finally {release()}
  await expect(add).toHaveCount(0)
  await page.unroute('**/api/projects')
  expect(errors).toEqual([])
})

test('hides folder chooser buttons unless the workspace can pick a directory', async ({page}) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Add project'}).click()
  const add = page.getByRole('dialog', {name: 'Add project'})
  await expect(add).toBeVisible()
  await expect(add.getByRole('button', {name: 'Choose project folder'})).toHaveCount(0)
  await expect(add.getByRole('button', {name: 'Choose vault folder'})).toHaveCount(0)
  await expect(projectFolder(add)).toBeVisible()
  await expect(markdownVault(add)).toBeVisible()
  expect(errors).toEqual([])
})

test('fills only the chosen Add project field from a mocked directory picker', async ({page}) => {
  await stubDirectoryPicker(page)
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Add project'}).click()
  const add = page.getByRole('dialog', {name: 'Add project'})
  await expect(add.getByRole('button', {name: 'Choose project folder'})).toBeVisible()
  await expect(add.getByRole('button', {name: 'Choose vault folder'})).toBeVisible()
  await projectFolder(add).fill('/typed/root')
  await markdownVault(add).fill('/typed/vault')
  await add.getByLabel('Name').fill('Typed project name')

  let created = 0
  const picks: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/projects') created += 1
  })
  await page.route('**/api/desktop/pick-directory', async route => {
    const body = route.request().postDataJSON() as {target?: string}
    picks.push(String(body.target ?? ''))
    await route.fulfill({
      json: {path: body.target === 'vault' ? PICKED_VAULT : PICKED_ROOT},
    })
  })

  await add.getByRole('button', {name: 'Choose project folder'}).click()
  await expect(projectFolder(add)).toHaveValue(PICKED_ROOT)
  await expect(markdownVault(add)).toHaveValue('/typed/vault')
  await expect(add.getByLabel('Name')).toHaveValue('Typed project name')
  await expect(projectFolder(add)).toBeFocused()
  await expect(add.getByRole('status')).toHaveText('Project folder set from the selected folder.')

  await add.getByRole('button', {name: 'Choose vault folder'}).click()
  await expect(markdownVault(add)).toHaveValue(PICKED_VAULT)
  await expect(projectFolder(add)).toHaveValue(PICKED_ROOT)
  await expect(add.getByLabel('Name')).toHaveValue('Typed project name')
  await expect(markdownVault(add)).toBeFocused()
  await expect(add.getByRole('status')).toHaveText('Markdown vault set from the selected folder.')
  await expect(add).toBeVisible()
  expect(picks).toEqual(['root', 'vault'])
  expect(created).toBe(0)

  await projectFolder(add).fill('/pasted/root')
  await markdownVault(add).fill('')
  await add.getByLabel('Remote OpenCode').check()
  await expect(add.getByLabel('SSH host')).toBeVisible()
  await expect(add.getByLabel('Remote working directory')).toBeVisible()
  await dropOn(page, add.locator('[data-drop-target="root"]'), ROOT_PATH)
  await expect(projectFolder(add)).toHaveValue(ROOT_PATH)
  await expect(add.getByRole('button', {name: 'Create project'})).toBeEnabled()

  const axe = await new AxeBuilder({page}).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(axe.violations, JSON.stringify(axe.violations.map(item => ({id: item.id, targets: item.nodes.map(node => node.target)})))).toEqual([])
  expect(errors).toEqual([])
})

test('suggests a blank project name from a picked root and keeps a typed name', async ({page}) => {
  await stubDirectoryPicker(page)
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Add project'}).click()
  const add = page.getByRole('dialog', {name: 'Add project'})
  await page.route('**/api/desktop/pick-directory', async route => {
    await route.fulfill({json: {path: PICKED_ROOT}})
  })
  await add.getByRole('button', {name: 'Choose project folder'}).click()
  await expect(projectFolder(add)).toHaveValue(PICKED_ROOT)
  await expect(add.getByLabel('Name')).toHaveValue('picked-root')
  await expect(projectFolder(add)).toBeFocused()
  await add.getByLabel('Name').fill('Manual name')
  await add.getByRole('button', {name: 'Choose project folder'}).click()
  await expect(add.getByRole('button', {name: 'Choose project folder'})).toBeEnabled()
  await expect(add.getByLabel('Name')).toHaveValue('Manual name')
  await expect(projectFolder(add)).toBeFocused()
  await add.getByLabel('Name').fill('')
  await add.getByRole('button', {name: 'Choose vault folder'}).click()
  await expect(markdownVault(add)).toHaveValue(PICKED_ROOT)
  await expect(add.getByLabel('Name')).toHaveValue('')
  expect(errors).toEqual([])
})

test('leaves Add project unchanged when the directory picker is canceled', async ({page}) => {
  await stubDirectoryPicker(page)
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Add project'}).click()
  const add = page.getByRole('dialog', {name: 'Add project'})
  await add.getByLabel('Name').fill('Keep this name')
  await projectFolder(add).fill('/typed/root')
  await markdownVault(add).fill('/typed/vault')
  await page.route('**/api/desktop/pick-directory', async route => {
    await route.fulfill({json: {path: null}})
  })
  await add.getByRole('button', {name: 'Choose project folder'}).click()
  await expect(projectFolder(add)).toHaveValue('/typed/root')
  await expect(markdownVault(add)).toHaveValue('/typed/vault')
  await expect(add.getByLabel('Name')).toHaveValue('Keep this name')
  await expect(add.getByRole('alert')).toHaveCount(0)
  await expect(add.getByRole('button', {name: 'Choose project folder'})).toBeFocused()
  await add.getByRole('button', {name: 'Choose vault folder'}).click()
  await expect(markdownVault(add)).toHaveValue('/typed/vault')
  await expect(add.getByRole('button', {name: 'Choose vault folder'})).toBeFocused()
  expect(errors).toEqual([])
})

test('shows a bounded picker error and ignores a late overwrite of typed input', async ({page}) => {
  await stubDirectoryPicker(page)
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Add project'}).click()
  const add = page.getByRole('dialog', {name: 'Add project'})
  await projectFolder(add).fill('/typed/root')
  const longError = 'Picker failed. ' + 'x'.repeat(240)
  await page.route('**/api/desktop/pick-directory', async route => {
    await route.fulfill({status: 503, json: {error: longError}})
  })
  await add.getByRole('button', {name: 'Choose project folder'}).click()
  const alert = add.getByRole('alert')
  await expect(alert).toBeVisible()
  await expect(alert).toHaveText(/Picker failed/)
  expect((await alert.textContent())?.length ?? 0).toBeLessThanOrEqual(180)
  await expect(projectFolder(add)).toHaveValue('/typed/root')
  await expect(add.getByRole('button', {name: 'Choose project folder'})).toBeFocused()
  await page.unroute('**/api/desktop/pick-directory')

  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let picks = 0
  await page.route('**/api/desktop/pick-directory', async route => {
    picks += 1
    await held
    await route.fulfill({json: {path: PICKED_ROOT}})
  })
  try {
    await add.getByRole('button', {name: 'Choose project folder'}).click()
    await expect(add.getByRole('button', {name: 'Choose project folder'})).toBeDisabled()
    await expect(add.getByRole('button', {name: 'Choose vault folder'})).toBeDisabled()
    await projectFolder(add).fill('/typed/during-pick')
    await add.getByRole('button', {name: 'Choose project folder'}).click({force: true})
  } finally {release()}
  await expect(projectFolder(add)).toHaveValue('/typed/during-pick')
  await expect(add.getByRole('button', {name: 'Choose project folder'})).toBeEnabled()
  expect(picks).toBe(1)
  expect(errors).toEqual([])
})

test('keeps edit paths locked and chooser buttons usable in a small window', async ({page}) => {
  await stubDirectoryPicker(page)
  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Settings'}).click()
  await page.getByRole('dialog', {name: 'Settings'}).getByRole('button', {name: 'Edit project'}).click()
  const edit = page.getByRole('dialog', {name: 'Edit project'})
  await expect(edit).toBeVisible()
  await expect(edit.getByRole('button', {name: 'Choose project folder'})).toHaveCount(0)
  await expect(edit.getByRole('button', {name: 'Choose vault folder'})).toHaveCount(0)
  await expect(edit.getByLabel('Project folder')).toHaveCount(0)
  await edit.getByRole('button', {name: 'Close'}).click()

  await page.setViewportSize({width: 850, height: 560})
  await page.getByRole('button', {name:'Open sidebar'}).click()
  await page.getByRole('button', {name: 'Add project'}).click()
  const add = page.getByRole('dialog', {name: 'Add project'})
  await expect(add).toBeVisible()
  await expect(add.getByRole('button', {name: 'Choose project folder'})).toBeVisible()
  await expect(add.getByRole('button', {name: 'Choose vault folder'})).toBeVisible()
  await add.getByRole('button', {name: 'Choose vault folder'}).scrollIntoViewIfNeeded()
  await expect(add.getByRole('button', {name: 'Create project'})).toBeVisible()
  await add.getByLabel('Name').fill('Small window project')
  await expect(projectFolder(add)).toHaveValue('')
  await expect(markdownVault(add)).toHaveValue('')
  expect(errors).toEqual([])
})
