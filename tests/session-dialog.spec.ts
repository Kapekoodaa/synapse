import {expect, test, type Page} from '@playwright/test'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {serve} from '../apps/server/src/server'
import type {Session, Snapshot} from '../packages/shared/src/model'

const ALPHA = 'wait-alpha'
const BETA = 'wait-beta'
const ALPHA_TITLE = 'Waiting alpha'
const BETA_TITLE = 'Waiting beta'

let live: Awaited<ReturnType<typeof serve>> | undefined
let fixtureHome = ''
let appUrl = ''

function waitingSession(id: string, title: string, updated: number): Session {
  return {
    id,
    projectId: 'welcome',
    title,
    provider: 'codex',
    model: '',
    externalId: 'thr-' + id,
    status: 'waiting',
    context: [],
    updated,
    writable: false,
    location: 'Atlas',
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

function watchStop(page: Page): Promise<boolean> {
  return page.waitForRequest(
    request => request.method() === 'POST' && /\/api\/sessions\/[^/]+\/stop(?:\?|$)/.test(new URL(request.url()).pathname),
    {timeout: 400},
  ).then(() => true, () => false)
}

test.use({viewport: {width: 1536, height: 864}})

test.afterEach(async ({page}) => {
  await page.unrouteAll({behavior:'wait'})
})

test.beforeAll(async () => {
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-session-dialog-'))
  live = await serve(fixtureHome, join(process.cwd(), 'dist/web'), 0)
  appUrl = live.origin + '/#token=' + live.token
})

test.afterAll(async () => {
  const current = live
  live = undefined
  if (current) await current.close()
  if (fixtureHome) {
    await rm(fixtureHome, {recursive: true, force: true})
    fixtureHome = ''
  }
})

test('Escape dismisses dialogs without stopping a waiting session', async ({page}) => {
  const sessions = [
    waitingSession(ALPHA, ALPHA_TITLE, Date.now()),
    waitingSession(BETA, BETA_TITLE, Date.now() - 1),
  ]
  const stops: string[] = []

  await page.route('**/api/workspace', async route => {
    const response = await route.fetch()
    const snap = await response.json() as Snapshot
    await route.fulfill({
      status: response.status(),
      contentType: 'application/json',
      body: JSON.stringify({...snap, sessions}),
    })
  })
  await page.route('**/api/sessions/*/stop', async route => {
    const match = /\/api\/sessions\/([^/]+)\/stop(?:\?|$)/.exec(new URL(route.request().url()).pathname)
    if (match?.[1]) stops.push(decodeURIComponent(match[1]))
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ok: true}),
    })
  })

  const errors = await openWorkspace(page)
  await page.getByRole('button', {name: 'Sessions'}).click()
  await expect(page.locator('.run-grid-card')).toHaveCount(2)
  await expect(page.getByRole('button', {name: '2 awaiting approval'})).toBeVisible()

  await page.locator('.run-grid-card').filter({hasText: ALPHA_TITLE}).click()
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.locator('.session-title')).toHaveText(ALPHA_TITLE)
  await expect(page.locator('.session-state')).toHaveText('waiting')
  await expect(page.getByRole('button', {name:'Stop',exact:true})).toBeVisible()

  await page.getByRole('button', {name: '2 awaiting approval'}).click()
  const inbox = page.getByRole('dialog', {name: 'Pending approvals'})
  await expect(inbox).toBeVisible()
  let pendingStop = watchStop(page)
  await page.keyboard.press('Escape')
  await expect(inbox).toHaveCount(0)
  await expect(page.locator('.session-pane')).toBeVisible()
  await expect(page.locator('.session-state')).toHaveText('waiting')
  await expect(page.getByRole('button', {name:'Stop',exact:true})).toBeVisible()
  expect(await pendingStop).toBe(false)
  expect(stops).toEqual([])

  await page.keyboard.press('Control+k')
  const palette = page.getByRole('dialog', {name: 'Quick find'})
  await expect(palette).toBeVisible()
  pendingStop = watchStop(page)
  await page.keyboard.press('Escape')
  await expect(palette).toHaveCount(0)
  await expect(page.locator('.session-state')).toHaveText('waiting')
  expect(await pendingStop).toBe(false)
  expect(stops).toEqual([])

  await page.getByRole('button', {name: 'New note'}).click()
  const note = page.getByRole('dialog', {name: 'New note'})
  await expect(note).toBeVisible()
  pendingStop = watchStop(page)
  await page.keyboard.press('Escape')
  await expect(note).toHaveCount(0)
  await expect(page.locator('.session-state')).toHaveText('waiting')
  expect(await pendingStop).toBe(false)
  expect(stops).toEqual([])

  await page.keyboard.press('Escape')
  await expect.poll(() => stops).toEqual([ALPHA])

  await page.getByRole('button', {name: 'Sessions'}).click()
  await page.locator('.run-grid-card').filter({hasText: BETA_TITLE}).click()
  await expect(page.locator('.session-title')).toHaveText(BETA_TITLE)
  await expect(page.locator('.session-state')).toHaveText('waiting')
  await page.getByRole('button', {name:'Stop',exact:true}).click()
  await expect.poll(() => stops).toEqual([ALPHA, BETA])
  expect(stops.filter(id => id === ALPHA)).toHaveLength(1)
  expect(stops.filter(id => id === BETA)).toHaveLength(1)

  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})
