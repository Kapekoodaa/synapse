import { chromium } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SIZES = [100, 1000, 10000]
const TIMEOUT = 60000
const TARGET = 'BenchTarget'

function redact(text) {
  return String(text).replace(/https?:\/\/[^\s]+/gi, '[url]').replace(/token=[^\s&#]+/gi, 'token=[redacted]')
}

function readAppUrl(child) {
  const stdout = child.stdout
  if (!stdout) return Promise.reject(new Error('server stdout is not piped'))
  return new Promise((resolve, reject) => {
    let buffer = ''
    let settled = false
    const finish = (error, url) => {
      if (settled) return
      settled = true
      stdout.off('data', onData)
      if (error) reject(error)
      else resolve(url)
    }
    const onData = (chunk) => {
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
    child.once('error', () => finish(new Error('server failed to start')))
    child.once('exit', () => finish(new Error('server exited before printing a URL')))
  })
}

async function withTimeout(work, label) {
  let timer
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), TIMEOUT)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function writeVault(dir, n) {
  await mkdir(dir, { recursive: true })
  const pending = []
  for (let i = 0; i < n; i += 1) {
    const title = i === 0 ? TARGET : `Note-${String(i).padStart(5, '0')}`
    pending.push(writeFile(join(dir, `${title}.md`), `# ${title}\n\nGenerated benchmark note ${i}.\n`))
    if (pending.length >= 200) {
      await Promise.all(pending)
      pending.length = 0
    }
  }
  if (pending.length) await Promise.all(pending)
}

async function createProject(origin, token, name, vault) {
  const response = await fetch(`${origin}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ name, description: '', root: '', vault, remote: '', remotePath: '' }),
  })
  if (!response.ok) throw new Error(`project create failed (${response.status})`)
  return response.json()
}

async function waitGraph(page) {
  await page.getByText('Loading workspace…').waitFor({ state: 'hidden' })
  await page.locator('.graph').waitFor({ state: 'visible' })
}

async function collectPanZoom(page, kind) {
  const box = await page.locator('.graph').boundingBox()
  if (!box) throw new Error('graph is not laid out')
  const x = box.x + box.width * 0.5
  const y = box.y + box.height * 0.5
  await page.evaluate(() => {
    const stamps = []
    window.__benchFrames = stamps
    const tick = (now) => {
      stamps.push(now)
      if (stamps.length < 60) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await page.mouse.move(x, y)
  if (kind === 'pan') await page.mouse.down()
  let step = 0
  while ((await page.evaluate(() => window.__benchFrames.length)) < 60) {
    step += 1
    if (kind === 'pan') await page.mouse.move(x + (step % 40) * 3, y + ((step % 10) - 5) * 3)
    else await page.mouse.wheel(0, step % 2 === 0 ? -90 : 90)
  }
  if (kind === 'pan') await page.mouse.up()
  return page.evaluate(() => {
    const stamps = window.__benchFrames
    const deltas = []
    for (let i = 1; i < stamps.length; i += 1) deltas.push(stamps[i] - stamps[i - 1])
    deltas.sort((a, b) => a - b)
    const at = (q) => deltas[Math.min(deltas.length - 1, Math.floor(q * (deltas.length - 1)))]
    return { p50: at(0.5), p95: at(0.95) }
  })
}

async function searchTarget(page) {
  const started = performance.now()
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog', { name: 'Quick find' })
  await dialog.waitFor({ state: 'visible' })
  await dialog.getByRole('combobox', { name: 'Quick find' }).fill(TARGET)
  await dialog.locator('.palette-item').filter({ hasText: TARGET }).first().click()
  await page.locator('.note-pane').waitFor({ state: 'visible' })
  const title = await page.locator('.note-title').innerText()
  if (title.trim() !== TARGET) throw new Error('search did not open the target note')
  await page.locator('.note-editor .cm-content').waitFor({ state: 'visible' })
  return performance.now() - started
}

async function stopServer(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise((resolve) => child.once('exit', () => resolve()))
  child.kill('SIGTERM')
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))])
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
}

let server
let browser
let home = ''
let vaultRoot = ''

try {
  const boot = performance.now()
  home = await mkdtemp(join(tmpdir(), 'synapse-bench-'))
  vaultRoot = await mkdtemp(join(tmpdir(), 'synapse-vault-'))
  server = spawn(process.execPath, ['dist/server.mjs'], {
    cwd: process.cwd(),
    windowsHide: true,
    env: { ...process.env, SYNAPSE_HOME: home, SYNAPSE_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stderr?.resume()
  const appUrl = await withTimeout(readAppUrl(server), 'server start')
  server.stdout?.resume()
  const parsed = new URL(appUrl)
  const token = new URLSearchParams(parsed.hash.slice(1)).get('token')
  if (!token) throw new Error('server did not print an authenticated URL')

  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1536, height: 864 } })
  page.setDefaultTimeout(TIMEOUT)
  await page.goto(appUrl)
  await page.getByRole('button', {name:'Project map', exact:true}).click()
  await waitGraph(page)
  console.log(`startup ${(performance.now() - boot).toFixed(0)}ms`)

  for (const n of SIZES) {
    await withTimeout((async () => {
      const vault = join(vaultRoot, `n${n}`)
      await writeVault(vault, n)
      const name = `Bench ${n}`
      const project = await createProject(parsed.origin, token, name, vault)
      const loaded = performance.now()
      const select = page.locator('.project-switch select')
      try {
        await select.selectOption(typeof project.id === 'string' ? project.id : { label: name })
      } catch {
        await select.selectOption({ label: name })
      }
      await page.getByRole('button', { name: 'Project map', exact: true }).click()
      await waitGraph(page)
      await page.locator('.graph').getByRole('button', { name: 'Fit' }).click()
      const count = (await page.locator('.graph-count').innerText()).trim()
      if (count !== String(n + 4)) throw new Error(`graph count ${count} != ${n + 4}`)
      const loadMs = performance.now() - loaded
      const pan = await collectPanZoom(page, 'pan')
      const zoom = await collectPanZoom(page, 'zoom')
      const searchMs = await searchTarget(page)
      console.log(
        `n=${n} load=${loadMs.toFixed(0)}ms pan=${pan.p50.toFixed(1)}/${pan.p95.toFixed(1)}ms zoom=${zoom.p50.toFixed(1)}/${zoom.p95.toFixed(1)}ms search=${searchMs.toFixed(0)}ms`,
      )
    })(), `n=${n}`)
  }
} catch (error) {
  console.error(redact(error instanceof Error ? error.message : error))
  process.exitCode = 1
} finally {
  if (browser) await browser.close().catch(() => {})
  await stopServer(server)
  if (home) await rm(home, { recursive: true, force: true })
  if (vaultRoot) await rm(vaultRoot, { recursive: true, force: true })
}
