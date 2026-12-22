import { expect, test, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

type Box = { x: number; y: number; width: number; height: number }

const DESKTOPS = [
  { width: 1280, height: 800 },
  { width: 1536, height: 864 },
]
const LONG_TITLE = 'Playwright-Long-Label-Shoreline-interview-notes-from-the-morning-ferry'

const CODEX_STUB = `'use strict'
const {createInterface}=require('node:readline')
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n')
createInterface({input:process.stdin}).on('line',line=>{
  try{
    const m=JSON.parse(line)
    if(m.method==='initialize')send({id:m.id||1,result:{}})
    else if(m.id!=null)send({id:m.id,result:{}})
  }catch{}
})
`

let server: ChildProcess | undefined
let fixtureHome = ''
let stubDir = ''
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
      const line = buffer.slice(0, end).replace(/\r$/, '').trim()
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

async function expectCrumb(page: Page, leaf: string): Promise<void> {
  await expect(page.locator('.topbar-crumb span').first()).toHaveText('Atlas')
  await expect(page.locator('.topbar-crumb span').last()).toHaveText(leaf)
}

async function openWorkspace(page: Page): Promise<string[]> {
  const errors: string[] = []
  page.on('pageerror', (error) => {
    errors.push(error.message)
  })
  await page.goto(appUrl)
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await expect(page.locator('.topbar-crumb span').first()).toHaveText('Atlas')
  await expect(page.getByLabel('Project', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Project map', exact: true }).click()
  await expectCrumb(page, 'Project map')
  await expect(page.locator('.graph')).toBeVisible()
  await expect(page.locator('.graph-title-kicker')).toHaveText('Technical map')
  return errors
}

async function expectNoteOpen(page: Page, title: string): Promise<void> {
  await expect(page.locator('.note-pane')).toBeVisible()
  await expect(page.locator('.note-title')).toHaveText(title)
  await expect(page.locator('.graph')).toHaveCount(0)
  await expectCrumb(page, 'Notes')
  await expect(page.locator('.note-path')).toContainText(title)
}

async function expectHealthy(page: Page, errors: string[]): Promise<void> {
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
}

function graphNodes(page: Page) {
  return page.locator('.graph .vertex')
}

function mapNode(page: Page, name: string) {
  return page.locator('.graph').getByRole('button', { name, exact: true })
}

async function fitMap(page: Page): Promise<void> {
  await page.locator('.graph').getByRole('button', { name: 'Fit', exact: true }).click()
  await expect(mapNode(page, 'Note Git parser')).toBeVisible()
}

async function boxesOf(page: Page): Promise<Array<Box & { title: string }>> {
  return graphNodes(page).evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return {
        title: (el.getAttribute('aria-label') || el.textContent || '').trim(),
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
      }
    }),
  )
}

function overlap(a: Box, b: Box): boolean {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 1 && h > 1
}

async function expectFittedNodes(page: Page): Promise<void> {
  const graph = await page.locator('.graph').boundingBox()
  if (!graph) throw new Error('graph is not laid out')
  const nodes = await boxesOf(page)
  const counted = Number.parseInt(await page.locator('.graph-count').innerText(), 10)
  expect(nodes.length).toBe(counted)
  expect(nodes.length).toBeGreaterThan(12)
  for (const node of nodes) {
    expect(node.width).toBeGreaterThan(node.height)
    expect(node.width).toBeLessThan(graph.width * 0.42)
    expect(node.height).toBeLessThan(graph.height * 0.28)
    expect(node.x).toBeGreaterThanOrEqual(graph.x - 1)
    expect(node.y).toBeGreaterThanOrEqual(graph.y - 1)
    expect(node.x + node.width).toBeLessThanOrEqual(graph.x + graph.width + 1)
    expect(node.y + node.height).toBeLessThanOrEqual(graph.y + graph.height + 1)
  }
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      expect(overlap(nodes[i], nodes[j]), `${nodes[i].title} overlaps ${nodes[j].title}`).toBe(false)
    }
  }
}

async function zoomPercent(page: Page): Promise<number> {
  const text = await page.locator('.graph-zoom-value').innerText()
  const value = Number.parseInt(text, 10)
  if (!Number.isFinite(value)) throw new Error('zoom value is not numeric')
  return value
}

async function emptyGraphPoint(page: Page): Promise<{ x: number; y: number }> {
  const point = await page.locator('.graph').evaluate((graph) => {
    const rect = graph.getBoundingClientRect()
    const blockers = [
      ...graph.querySelectorAll(
        '.vertex, .graph-toolbar, .graph-zoom, .graph-actions, .graph-title, .graph-filter, .graph-dense-help',
      ),
    ]
    for (let y = 0.32; y <= 0.68; y += 0.04) {
      for (let x = 0.18; x <= 0.62; x += 0.04) {
        const px = rect.left + rect.width * x
        const py = rect.top + rect.height * y
        const hit = document.elementFromPoint(px, py)
        if (hit && graph.contains(hit) && !blockers.some((blocker) => blocker === hit || blocker.contains(hit))) {
          return { x: px, y: py }
        }
      }
    }
    return null
  })
  if (!point) throw new Error('no empty graph point for pan')
  return point
}

async function removeTree(path: string): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await rm(path, { recursive: true, force: true })
      return
    } catch (error) {
      if (attempt === 7) throw error
      await new Promise((resolveWait) => setTimeout(resolveWait, 40 * (attempt + 1)))
    }
  }
}

async function zoomToDense(page: Page): Promise<void> {
  for (let step = 0; step < 20; step += 1) {
    if ((await zoomPercent(page)) < 50) break
    await page.locator('.graph').getByRole('button', { name: 'Zoom out', exact: true }).click()
  }
  await expect.poll(() => zoomPercent(page)).toBeLessThan(50)
  await expect(page.locator('.graph')).toHaveClass(/dots/)
}

async function expectFocusInGraph(page: Page): Promise<void> {
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const active = document.activeElement
        return Boolean(active && active.closest('.graph'))
      }),
    )
    .toBe(true)
}

test.beforeAll(async () => {
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-map-'))
  stubDir = await mkdtemp(join(tmpdir(), 'synapse-map-codex-'))
  const stub = resolve(join(stubDir, 'codex.cjs'))
  await writeFile(stub, CODEX_STUB)
  const serverEntry = resolve(process.env.SYNAPSE_SERVER || join(process.cwd(), 'dist', 'server.mjs'))
  server = spawn(process.execPath, [serverEntry], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      SYNAPSE_HOME: fixtureHome,
      SYNAPSE_PORT: '0',
      SYNAPSE_CODEX: stub,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  server.stderr?.resume()
  appUrl = await readAppUrl(server)
})

test.afterAll(async () => {
  const child = server
  server = undefined
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise<void>((resolveExit) => {
      child.once('exit', () => resolveExit())
    })
    if (process.platform === 'win32') child.kill()
    else child.kill('SIGTERM')
    const timedOut = await Promise.race([
      exited.then(() => false),
      new Promise<boolean>((resolveWait) => {
        setTimeout(() => resolveWait(true), 8000)
      }),
    ])
    if (timedOut && child.exitCode === null && child.signalCode === null) child.kill()
    await exited
  }
  if (fixtureHome) {
    await removeTree(fixtureHome)
    fixtureHome = ''
  }
  if (stubDir) {
    await removeTree(stubDir)
    stubDir = ''
  }
})

test('fits compact rectangular nodes inside the graph at desktop sizes', async ({ page }) => {
  const errors = await openWorkspace(page)
  for (const viewport of DESKTOPS) {
    await page.setViewportSize(viewport)
    await page.getByRole('button', { name: 'Project map', exact: true }).click()
    await fitMap(page)
    await expect(mapNode(page, 'Project Atlas')).toBeVisible()
    await expectFittedNodes(page)
  }
  await expectHealthy(page, errors)
})

test('selects a map node on click and opens the note', async ({ page }) => {
  const errors = await openWorkspace(page)
  await fitMap(page)
  const node = mapNode(page, 'Note Git parser')
  await expect(node).toBeVisible()
  await expect(node).toHaveClass(/vertex/)
  await node.click()
  await expect(node).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('aside.inspector-dock .inspector-title')).toHaveText('Git parser')
  await node.dblclick()
  await expectNoteOpen(page, 'Git parser')
  await expectHealthy(page, errors)
})

test('moves selection with arrows and opens with Enter', async ({ page }) => {
  const errors = await openWorkspace(page)
  await fitMap(page)
  const node = mapNode(page, 'Note Git parser')
  await node.focus()
  await expect(node).toBeFocused()
  await page.keyboard.press(' ')
  await expect(page.locator('aside.inspector-dock .inspector-title')).toHaveText('Git parser')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('aside.inspector-dock .inspector-title')).not.toHaveText('Git parser')
  await expect(page.locator('.graph .vertex[aria-pressed="true"]')).toHaveCount(1)
  await mapNode(page, 'Note Git parser').focus()
  await page.keyboard.press('Enter')
  await expectNoteOpen(page, 'Git parser')
  await expectHealthy(page, errors)
})

test('zooms and pans the technical map, then Fit restores bounds', async ({ page }) => {
  const errors = await openWorkspace(page)
  await fitMap(page)
  const fitted = await zoomPercent(page)
  await page.locator('.graph').getByRole('button', { name: 'Zoom in', exact: true }).click()
  await expect.poll(() => zoomPercent(page)).toBeGreaterThan(fitted)
  const node = mapNode(page, 'Note Git parser')
  const beforePan = await node.boundingBox()
  if (!beforePan) throw new Error('Git parser node is not laid out')
  const origin = await emptyGraphPoint(page)
  await page.mouse.move(origin.x, origin.y)
  await page.mouse.down()
  await page.mouse.move(origin.x - beforePan.width, origin.y + beforePan.height, { steps: 10 })
  await page.mouse.up()
  const afterPan = await node.boundingBox()
  if (!afterPan) throw new Error('Git parser node is not laid out after pan')
  expect(Math.hypot(afterPan.x - beforePan.x, afterPan.y - beforePan.y)).toBeGreaterThan(beforePan.width * 0.25)
  const beforeWheel = await zoomPercent(page)
  const wheelAt = await emptyGraphPoint(page)
  await page.mouse.move(wheelAt.x, wheelAt.y)
  await page.mouse.wheel(0, -240)
  await expect.poll(() => zoomPercent(page)).toBeGreaterThan(beforeWheel)
  await page.locator('.graph').getByRole('button', { name: 'Zoom out', exact: true }).click()
  await fitMap(page)
  await expect.poll(() => zoomPercent(page)).toBe(fitted)
  await expectFittedNodes(page)
  await expectHealthy(page, errors)
})

test('persists a dragged map node across reload', async ({ page }) => {
  const errors = await openWorkspace(page)
  await fitMap(page)
  const node = mapNode(page, 'Note Git parser')
  const before = await node.boundingBox()
  if (!before) throw new Error('Git parser node is not laid out')
  const originX = before.x + before.width / 2
  const originY = before.y + before.height / 2
  const persisted = page.waitForResponse((response) => response.url().includes('position') && response.ok())
  await page.mouse.move(originX, originY)
  await page.mouse.down()
  await page.mouse.move(originX + before.width, originY + before.height, { steps: 12 })
  await page.mouse.up()
  await persisted
  const dragged = await node.boundingBox()
  if (!dragged) throw new Error('Git parser node is not laid out after drag')
  expect(Math.hypot(dragged.x - before.x, dragged.y - before.y)).toBeGreaterThan(before.width * 0.35)
  await page.reload()
  await expect(page.getByText('Loading workspace…')).toHaveCount(0)
  await expect(page.locator('.topbar-crumb span').first()).toHaveText('Atlas')
  await page.getByRole('button', { name: 'Project map', exact: true }).click()
  await expectCrumb(page, 'Project map')
  await fitMap(page)
  const restored = await mapNode(page, 'Note Git parser').boundingBox()
  if (!restored) throw new Error('Git parser node is not laid out after reload')
  expect(Math.hypot(restored.x - before.x, restored.y - before.y)).toBeGreaterThan(before.width * 0.2)
  await expectHealthy(page, errors)
})

test('keeps a long node label selectable after Fit', async ({ page }) => {
  const errors = await openWorkspace(page)
  await page.getByRole('button', { name: 'New note', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New note' })
  await dialog.getByLabel('Path').fill(`${LONG_TITLE}.md`)
  await dialog.getByLabel('Body').fill('Long label coverage for the technical map.')
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expectNoteOpen(page, LONG_TITLE)
  await page.getByRole('button', { name: 'Project map', exact: true }).click()
  await expectCrumb(page, 'Project map')
  await expect(page.locator('.graph')).toBeVisible()
  await fitMap(page)
  const node = mapNode(page, `Note ${LONG_TITLE}`)
  await expect(node).toBeVisible()
  await expect(node).toHaveClass(/vertex/)
  const graph = await page.locator('.graph').boundingBox()
  const box = await node.boundingBox()
  if (!graph || !box) throw new Error('long-label node is not laid out')
  expect(box.width).toBeGreaterThan(box.height)
  expect(box.width).toBeLessThan(graph.width * 0.5)
  expect(box.x).toBeGreaterThanOrEqual(graph.x - 1)
  expect(box.x + box.width).toBeLessThanOrEqual(graph.x + graph.width + 1)
  const clipped = await node.locator('.node-name').evaluate((el) => el.scrollWidth > el.clientWidth + 1)
  expect(clipped).toBe(true)
  await node.click()
  await expect(page.locator('aside.inspector-dock .inspector-title')).toHaveText(LONG_TITLE)
  await expectFittedNodes(page)
  await expectHealthy(page, errors)
})

test('activates a map card without pointer events', async ({ page }) => {
  const errors = await openWorkspace(page)
  await fitMap(page)
  const node = mapNode(page, 'Note Git parser')
  await node.evaluate(element => (element as HTMLButtonElement).click())
  await expect(node).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('aside.inspector-dock .inspector-title')).toHaveText('Git parser')
  await expectHealthy(page, errors)
})

test('keeps keyboard access and List mode at dense zoom', async ({ page }) => {
  const errors = await openWorkspace(page)
  await fitMap(page)
  const node = mapNode(page, 'Note Git parser')
  await node.focus()
  await expect(node).toBeFocused()
  const graph = await page.locator('.graph').boundingBox()
  if (!graph) throw new Error('graph is not laid out')
  await page.mouse.move(graph.x + graph.width * 0.5, graph.y + graph.height * 0.55)
  for (let step = 0; step < 20; step += 1) {
    if ((await zoomPercent(page)) < 50) break
    await page.mouse.wheel(0, 240)
  }
  await expect.poll(() => zoomPercent(page)).toBeLessThan(50)
  await expect(page.locator('.graph')).toHaveClass(/dots/)
  await expectFocusInGraph(page)
  await expect(page.locator('#graph-dense-help')).toBeVisible()
  await expect(page.locator('#graph-dense-help')).toContainText('List')
  const listButton = page.locator('.graph').getByRole('button', { name: 'List', exact: true })
  await expect(listButton).toBeVisible()
  await expect(listButton).toContainText('List')
  await page.locator('.graph').focus()
  await page.keyboard.press('l')
  await expect(page.locator('.graph-list')).toBeVisible()
  const selectedRow = page.locator('.graph-list-item[aria-selected="true"]')
  await expect(selectedRow).toBeFocused()
  const firstId = await selectedRow.getAttribute('data-list')
  await page.keyboard.press('ArrowDown')
  const focusedRow = page.locator('.graph-list-item:focus')
  await expect(focusedRow).toHaveCount(1)
  await expect(focusedRow).toHaveAttribute('aria-selected', 'true')
  expect(await focusedRow.getAttribute('data-list')).not.toBe(firstId)
  await page.keyboard.press('Escape')
  await expect(page.locator('.graph')).toBeVisible()
  await expect(page.locator('.graph-list')).toHaveCount(0)
  await expectFocusInGraph(page)
  await zoomToDense(page)
  await listButton.focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.graph-list')).toBeVisible()
  await page.getByLabel('Search nodes').fill('Git parser')
  const row = page.locator('.graph-list-item').filter({ has: page.getByText('Git parser', { exact: true }) })
  await expect(row).toBeVisible()
  await page.getByLabel('Search nodes').press('ArrowDown')
  await expect(row).toBeFocused()
  await page.getByLabel('Search nodes').press('ArrowDown')
  await expect(row).toBeFocused()
  await page.keyboard.press(' ')
  await expect(page.locator('aside.inspector-dock .inspector-title')).toHaveText('Git parser')
  await expectHealthy(page, errors)
})

test('restores focus when a focused map card disappears', async ({ page }) => {
  const errors = await openWorkspace(page)
  await fitMap(page)
  await mapNode(page, 'Project Atlas').click()
  await expect(page.locator('aside.inspector-dock .inspector-title')).toHaveText('Atlas')
  await page.locator('.graph').getByRole('button', { name: 'Filter', exact: true }).click()
  const filter = page.getByRole('dialog', { name: 'Filter kinds' })
  await expect(filter).toBeVisible()
  const node = mapNode(page, 'Note Git parser')
  await node.focus()
  await expect(node).toBeFocused()
  await filter.locator('.graph-filter-row').filter({ hasText: 'Note' }).getByRole('checkbox').evaluate((box) => {
    ;(box as HTMLInputElement).click()
  })
  await expect(node).toHaveCount(0)
  await expect(mapNode(page, 'Project Atlas')).toBeFocused()
  await expectFocusInGraph(page)
  await expectHealthy(page, errors)
})
