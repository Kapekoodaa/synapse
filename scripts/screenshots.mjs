import { chromium } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Use the unmodified Atlas fixture. Do not capture the user's desktop or profile.
const output = resolve(process.argv[2] ?? 'release/screenshots')
await mkdir(output, {recursive:true})
const folder = await mkdtemp(join(tmpdir(), 'synapse-screens-'))
const server = spawn(process.execPath, ['dist/server.mjs'], {
  env:{...process.env, SYNAPSE_HOME: folder, SYNAPSE_PORT:'0'},
  stdio:['ignore','pipe','inherit'],
})
let browser
try {
  const [line] = await once(server.stdout, 'data', {signal:AbortSignal.timeout(20000)})
  browser = await chromium.launch()
  const page = await browser.newPage({viewport:{width:1536,height:864},reducedMotion:'reduce'})
  const errors = []
  page.on('pageerror', err => errors.push(err))
  await page.goto(line.toString().trim())
  const graph = page.locator('.graph')
  await graph.waitFor()
  await page.evaluate(() => document.fonts.ready)
  const capture = name => page.screenshot({path:join(output, 'Synapse-'+name+'.png'),animations:'disabled'})
  for (const [width, height] of [[1024,720],[1280,800],[1536,864]]) {
    await page.setViewportSize({width,height})
    await graph.getByRole('button',{name:'Fit'}).click()
    await graph.locator('button.vertex').filter({hasText:'Helsinki'}).waitFor()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await capture(width === 1536 ? 'graph-preview' : 'graph-'+width)
  }
  await graph.locator('button.vertex').filter({hasText:'Helsinki'}).dblclick()
  await page.locator('.note-editor .cm-content').waitFor()
  await capture('editor')
  await page.keyboard.press('Control+k')
  await page.getByRole('dialog',{name:'Quick find'}).waitFor()
  await capture('quick-find')
  if (errors.length) throw new Error('The Atlas fixture reported a page error.')
} finally {
  await browser?.close()
  if (server.exitCode === null && server.signalCode === null) {
    const exit = once(server, 'exit')
    server.kill()
    await exit
  }
  await rm(folder,{recursive:true,force:true})
}
