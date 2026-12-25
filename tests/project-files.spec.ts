import {expect, test, type Page} from '@playwright/test'
import {spawn} from 'node:child_process'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {serve} from '../apps/server/src/server'
import type {Project} from '../packages/shared/src/model'

const PROJECT = 'Source Demo'
const FILE = 'src dir/hello 源.ts'
const FILE_NAME = 'hello 源.ts'
const PREFIX = 'Keep this prompt.'
const STAGED_LINES = [
  'STAGED-LINE-1',
  'STAGED-LINE-2 keep',
  'STAGED-LINE-3 pick',
  'STAGED-LINE-4',
]
const STAGED = STAGED_LINES.join('\n') + '\n'
const DISK = 'DISK-ONLY-UNSTAGED\nDISK-ONLY-UNSTAGED-2\n'
const UNTRACKED_FILE = 'fresh.ts'
const UNTRACKED = 'UNTRACKED-ONLY\n'
const EXCERPT_MARK = FILE + ':2-3'

let live: Awaited<ReturnType<typeof serve>> | undefined
let fixtureHome = ''
let repo = ''
let appUrl = ''
let projectId = ''

function runGit(cwd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd,
      stdio: 'ignore',
      windowsHide: true,
      env: {...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0'},
    })
    child.on('error', reject)
    child.on('close', code => {
      if (code === 0) resolve()
      else reject(new Error('git ' + args.join(' ') + ' exited ' + String(code)))
    })
  })
}

function sessionToken(): string {
  if (!live) throw new Error('server closed')
  return live.token
}

function apiOrigin(): string {
  if (!live) throw new Error('server closed')
  return live.origin
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(apiOrigin() + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: 'Bearer ' + sessionToken(),
      ...(body === undefined ? {} : {'content-type': 'application/json'}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) throw new Error(path + ' failed')
  return await response.json() as T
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

function countMark(text: string, mark: string): number {
  return text.split(mark).length - 1
}

test.use({viewport: {width: 1536, height: 864}})

test.afterEach(async ({page}) => {
  await page.unrouteAll({behavior:'wait'})
})

test.beforeAll(async () => {
  fixtureHome = await mkdtemp(join(tmpdir(), 'synapse-project-files-'))
  repo = await mkdtemp(join(tmpdir(), 'synapse-project-repo-'))
  const vault = join(fixtureHome, 'vault')
  await mkdir(vault, {recursive: true})
  await mkdir(join(repo, 'src dir'), {recursive: true})
  await runGit(repo, ['init', '-q'])
  await runGit(repo, ['config', 'core.quotepath', 'false'])
  await writeFile(join(repo, 'src dir', FILE_NAME), STAGED)
  await writeFile(join(repo, 'src dir', 'hello 源.test.ts'), "import './hello 源'\n")
  await runGit(repo, ['add', '--', FILE, 'src dir/hello 源.test.ts'])
  await writeFile(join(repo, 'src dir', FILE_NAME), DISK)
  await writeFile(join(repo, UNTRACKED_FILE), UNTRACKED)
  live = await serve(fixtureHome, join(process.cwd(), 'dist/web'), 0)
  appUrl = live.origin + '/#token=' + live.token
  const created = await api<Project>('/api/projects', {
    name: PROJECT,
    description: '',
    root: repo,
    vault,
    remote: '',
    remotePath: '',
  })
  projectId = created.id
})

test.afterAll(async () => {
  const current = live
  live = undefined
  if (current) await current.close()
  if (fixtureHome) {
    await rm(fixtureHome, {recursive: true, force: true})
    fixtureHome = ''
  }
  if (repo) {
    await rm(repo, {recursive: true, force: true})
    repo = ''
  }
})

test('inserts only the selected staged excerpt into the Run agent prompt', async ({page}) => {
  const sessionPosts: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/sessions') {
      sessionPosts.push(request.method())
    }
  })

  // Keep the composer test independent of provider installations on the host.
  await page.route('**/api/workspace', async route => {
    const response = await route.fetch()
    const workspace = await response.json()
    await route.fulfill({response, json:{...workspace,providers:{codex:true,grok:false,opencode:false}}})
  })
  await page.route('**/api/sessions', route => route.abort())
  const errors = await openWorkspace(page)
  await page.getByLabel('Project', {exact: true}).selectOption(projectId)
  await expect(page.locator('.topbar-crumb')).toContainText(PROJECT)

  await page.locator('.topbar').getByRole('button', {name: 'Run agent'}).click()
  const run = page.getByRole('dialog', {name: 'Run agent'})
  await expect(run).toBeVisible()
  const prompt = run.getByRole('textbox', {name:'Prompt', exact:true})
  await prompt.fill(PREFIX)
  await expect(prompt).toHaveValue(PREFIX)

  await run.getByRole('button', {name: 'Attach code'}).click()
  const picker = page.getByRole('dialog', {name: 'Project files'})
  await expect(picker).toBeVisible()
  await expect(picker.getByText('Loading files…')).toHaveCount(0)
  await expect(picker.getByRole('listbox', {name: 'Tracked files'})).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(picker).toHaveCount(0)
  await expect(run).toBeVisible()
  await expect(prompt).toHaveValue(PREFIX)

  await run.getByRole('button', {name: 'Attach code'}).click()
  await expect(picker).toBeVisible()
  await expect(picker.getByText('Loading files…')).toHaveCount(0)
  await expect(picker.getByRole('option', {name: FILE_NAME})).toBeVisible()
  await expect(picker.getByRole('option', {name: UNTRACKED_FILE})).toHaveCount(0)
  await picker.getByRole('option', {name: FILE_NAME}).click()
  await expect(picker.getByRole('region', {name: 'Preview of ' + FILE})).toBeVisible()
  await expect(picker.locator('.sp-code').filter({hasText: STAGED_LINES[0]})).toBeVisible()
  await expect(picker.locator('.sp-code').filter({hasText: 'DISK-ONLY-UNSTAGED'})).toHaveCount(0)
  await expect(picker.locator('.sp-code').filter({hasText: 'UNTRACKED-ONLY'})).toHaveCount(0)

  await picker.getByRole('button', {name: 'Select line 2'}).click()
  await picker.getByRole('button', {name: 'Select line 3'}).click({modifiers: ['Shift']})
  await expect(picker.getByLabel('Start')).toHaveValue('2')
  await expect(picker.getByLabel('End')).toHaveValue('3')
  await picker.getByRole('button', {name: 'Code map'}).click()
  const map = picker.getByRole('region', {name: 'Code map'})
  await map.getByRole('button', {name: /hello 源\.test\.ts.*Possible test/}).click()
  await expect(picker.getByRole('region', {name: 'Preview of src dir/hello 源.test.ts'})).toBeVisible()
  await picker.getByRole('button', {name: 'Code map'}).click()
  await expect(map.getByRole('button', {name: /hello 源\.ts.*Imports/})).toBeVisible()
  await picker.getByRole('button', {name: 'Previous file'}).click()
  await map.getByRole('button', {name: /hello 源\.ts.*View code/}).click()
  await expect(picker.getByLabel('Start')).toHaveValue('2')
  await expect(picker.getByLabel('End')).toHaveValue('3')
  await picker.getByRole('button', {name: 'Insert excerpt'}).click()

  await expect(picker).toHaveCount(0)
  await expect(run).toBeVisible()
  await expect(page.locator('.session-pane')).toHaveCount(0)
  const inserted = await prompt.inputValue()
  expect(inserted.startsWith(PREFIX)).toBe(true)
  expect(inserted).toContain(EXCERPT_MARK)
  expect(inserted).toContain(STAGED_LINES[1])
  expect(inserted).toContain(STAGED_LINES[2])
  expect(inserted).not.toContain(STAGED_LINES[0])
  expect(inserted).not.toContain(STAGED_LINES[3])
  expect(inserted).not.toContain('DISK-ONLY-UNSTAGED')
  expect(inserted).not.toContain('UNTRACKED-ONLY')
  expect(countMark(inserted, EXCERPT_MARK)).toBe(1)
  expect(countMark(inserted, STAGED_LINES[1]!)).toBe(1)
  expect(countMark(inserted, STAGED_LINES[2]!)).toBe(1)

  await prompt.fill(inserted + '\nEdited after insert.')
  await expect(prompt).toHaveValue(inserted + '\nEdited after insert.')
  await expect(run.getByRole('button', {name: 'Run', exact: true})).toBeEnabled()
  await expect(page.locator('.session-pane')).toHaveCount(0)
  expect(sessionPosts).toEqual([])
  await expect(page.locator('.toast.error')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('reviewing a path keeps untracked contents private and opens the indexed version', async ({page})=>{
  await page.goto(appUrl)
  await page.getByRole('combobox',{name:'Project',exact:true}).selectOption(projectId)
  await page.getByRole('button',{name:'Changes',exact:true}).click()
  const review = page.locator('.changes')
  const files = review.getByRole('region',{name:'Changed files'})
  const untracked = files.getByRole('button',{name:/fresh\.ts/})
  await expect(untracked).toBeVisible()
  await expect(untracked).toHaveText(/Untracked/)
  expect((await untracked.innerText()).match(/untracked/gi)).toHaveLength(1)
  await untracked.click()
  await expect(review).toContainText('Only the name')
  await expect(review).not.toContainText('UNTRACKED-ONLY')
  await expect(review.getByRole('button',{name:'Preview index copy'})).toHaveCount(0)
  const staged = files.getByRole('button',{name:/hello 源\.ts/})
  await staged.click()
  // The same toolbar is used in the session side panel and narrow full review.
  const toolbar = review.locator('.changes-toolbar')
  for (const width of [540, 390, 320, 1536]) {
    await page.setViewportSize({width,height:800})
    await expect(toolbar.getByRole('button',{name:'Preview index copy'})).toBeVisible()
    await expect(toolbar.getByRole('button',{name:'Previous file'})).toBeVisible()
    await expect(toolbar.getByRole('button',{name:'Next file'})).toBeVisible()
    await expect(toolbar.locator('strong')).toHaveText(FILE_NAME)
    if (width <= 390) {
      const diff = review.getByRole('region',{name:'Diff for '+FILE})
      await expect(diff).toBeVisible()
      await expect.poll(()=>diff.evaluate(el=>el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      await expect.poll(()=>review.locator('.changes-head').evaluate(el=>el.clientHeight)).toBeLessThan(42)
    }
    await expect.poll(()=>toolbar.evaluate(bar=>{
      const name = bar.querySelector('strong')!
      const extra = bar.querySelector('.changes-path-detail')!
      return bar.scrollWidth <= bar.clientWidth + 1 &&
        name.scrollWidth <= name.clientWidth + 1 && name.clientHeight <= 23 &&
        extra.clientHeight <= 23
    })).toBe(true)
  }
  await review.getByRole('button',{name:'Preview index copy'}).click()
  const picker = page.getByRole('dialog',{name:'Project files'})
  await expect(picker.locator('.sp-code').filter({hasText:'STAGED-LINE-2'})).toBeVisible()
  await expect(picker).not.toContainText('DISK-ONLY-UNSTAGED')
  await page.keyboard.press('Escape')
  await expect(staged).toHaveAttribute('aria-pressed','true')
  await staged.focus()
  await page.keyboard.press('ArrowDown')
  await expect(files.locator('[aria-pressed=true]')).toHaveCount(1)
  await expect(staged).toHaveAttribute('aria-pressed','false')
})
