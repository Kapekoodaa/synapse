import AxeBuilder from '@axe-core/playwright'
import {expect, test as base, type Locator, type Page} from '@playwright/test'
import {execFile} from 'node:child_process'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {sanitizedGitEnv} from '../apps/server/src/gitEnv'
import {serve} from '../apps/server/src/server'
import {Store} from '../apps/server/src/store'

// Real disposable project and workspace API. No provider is invoked by these tests.
const test = base.extend<{workspace: Page}>({
  workspace: async ({page}, use) => {
    const home = await mkdtemp(join(tmpdir(), 'synapse-transition-'))
    let live: Awaited<ReturnType<typeof serve>> | undefined
    try {
      const store = new Store(home)
      try {
        for (const [id, title] of [['one','Review Git parser'],['two','Check Unicode']]) {
          store.saveSession({
            id, title, provider:'codex', projectId:'welcome', model:'', externalId:'test-'+id,
            status:'complete', context: id==='one'?['atlas-1']:[], writable:false,
            changedFiles:id==='one'?Array.from({length:8},(_,i)=>'src/module'+i+'.ts'):[],
            location:store.project('welcome').root, updated:Date.now(),
          })
          store.append(id,'user', 'Request for '+title)
          store.append(id,'tool','Review Git parser · tool entry')
          store.append(id,'tool','Read tests/git.test.ts')
          store.append(id,'tool','Run focused tests')
          store.append(id,'agent', 'Reply for '+title + (id==='two'?'\nDecision: Keep Unicode normalization local.\nNext: Review character handling.':''))
          if (id === 'one') store.append(id,'diff', [
            'diff --git a/src/git.ts b/src/git.ts',
            '--- a/src/git.ts',
            '+++ b/src/git.ts',
            '@@ -1 +1,2 @@ export function parseStatusFromRepository(raw: string, includeRenames: boolean) {',
            '-const name = first',
            '+const name = second',
            '+const path = name',
            'diff --git a/tests/git.test.ts b/tests/git.test.ts',
            '--- a/tests/git.test.ts',
            '+++ b/tests/git.test.ts',
            '@@ -2,0 +3 @@',
            '+expect(name).toBe(second)'
          ].join('\n'))
        }
      } finally {store.db.close()}
      await prepareWelcomeGit(join(home, 'welcome'))
      live = await serve(home, join(process.cwd(), 'dist/web'), 0)
      await page.route('**/api/workspace', async route=>{
        const response = await route.fetch()
        const data = await response.json()
        await route.fulfill({response, json:{...data, providers:{codex:true, grok:true, opencode:false}}})
      })
      await page.route(/\/api\/sessions(?:\/[^/]+\/turn)?$/, route => route.abort())
      await page.goto(live.origin+'/#token='+live.token)
      await expect(page.locator('.graph')).toBeVisible()
      await use(page)
    } finally {
      // Let in-flight workspace responses finish before disposing their request context.
      await page.unrouteAll({behavior:'wait'})
      await page.close()
      await live?.close()
      await rm(home,{recursive:true,force:true,maxRetries:5})
    }
  }
})

function recent(page:Page, title:string) {
  return page.getByRole('navigation',{name:'Project conversations'}).locator('.recent-open').filter({hasText:title})
}

function gate() {
  let open!:()=>void
  const wait = new Promise<void>(resolve=>{open = resolve})
  return {open,wait}
}

async function prepareWelcomeGit(root:string) {
  const git = (...args:string[])=>promisify(execFile)('git',args,{
    cwd:root, windowsHide:true, timeout:10_000,
    env:{...sanitizedGitEnv(),GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(root,'.git','test-global')},
  })
  await mkdir(join(root,'src'), {recursive:true})
  const file = join(root,'src','parser.ts')
  await writeFile(file, 'const name = first\n')
  await git('init','-q','--template=')
  await git('add','--','src/parser.ts')
  await git('-c','user.email=test@example.com','-c','user.name=Test','commit','-q','-m','init')
  await writeFile(file, 'const name = second\nconst path = name\nexport const line = "'+'n'.repeat(160)+'"\n')
}

async function boxStyle(target:Locator) {
  return target.evaluate(node => {
    const style = getComputedStyle(node)
    return {
      radius: style.borderTopLeftRadius,
      overflowX: style.overflowX,
      overflowY: style.overflowY,
      border: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
      shadow: style.boxShadow,
      background: style.backgroundColor,
      image: style.backgroundImage,
    }
  })
}

function rounded(radius:string) {
  return Number.parseFloat(radius) > 0
}

function clippedOrScrollable(overflow:string) {
  return overflow === 'hidden' || overflow === 'clip' || overflow === 'auto' || overflow === 'scroll'
}

function ringed(border:string[]) {
  return border.some(width => Number.parseFloat(width) > 0)
}

async function expectHunkAtTop(diff:Locator) {
  const hunk = diff.locator('.changes-line.is-hunk').first()
  await expect(hunk).toBeVisible()
  await expect(diff.locator('.changes-lines > *').first()).toHaveClass(/is-hunk/)
  await expect.poll(async () => {
    const outer = await diff.boundingBox()
    const top = await hunk.boundingBox()
    return !!outer && !!top && Math.abs(top.y - outer.y) <= 1.5
  }).toBe(true)
}

async function expectSingleDiffFrame(frame:Locator, inner:Locator) {
  await expect(frame).toBeVisible()
  await expect(inner).toBeVisible()
  const outer = await boxStyle(frame)
  const nested = await boxStyle(inner)
  expect(rounded(outer.radius)).toBe(true)
  expect(clippedOrScrollable(outer.overflowX) && clippedOrScrollable(outer.overflowY)).toBe(true)
  expect(ringed(outer.border)).toBe(true)
  expect(rounded(nested.radius)).toBe(false)
  expect(ringed(nested.border)).toBe(false)
  expect(nested.shadow).toBe('none')
}

test('one project draft survives sidebar switches, note launch and a separate handoff', async ({workspace:page})=>{
  const prompt = page.getByLabel('Prompt',{exact:true})
  const launch = page.getByRole('dialog',{name:'Run agent'})
  const start = page.getByRole('button',{name:'New session',exact:true})
  const choose = page.locator('.sidebar .agent-row')
  const permissions = page.getByRole('button',{name:/^Permissions ·/})
  await start.click()
  await prompt.fill('Review the existing draft')
  await permissions.click()
  await page.getByRole('button',{name:/Request write access/}).click()
  await expect(permissions).toHaveAccessibleName('Permissions · Write requested')
  await choose.filter({hasText:'Grok Build'}).click()
  await expect(launch).toHaveCount(0)
  await expect(prompt).toHaveValue('Review the existing draft')
  await expect(page.getByRole('button',{name:'Agent · Grok Build'})).toBeVisible()
  await expect(permissions).toHaveAccessibleName('Permissions · Plan mode')
  await page.getByRole('button',{name:'Map view'}).click()
  await choose.filter({hasText:'Codex'}).click()
  await expect(launch).toBeVisible()
  await expect(launch.getByRole('button',{name:'Agent · Codex'})).toBeVisible()
  await expect(permissions).toHaveAccessibleName('Permissions · Read only')
  await expect(prompt).toHaveValue('Review the existing draft')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox',{name:'Quick find'}).fill('Git parser')
  await page.keyboard.press('Enter')
  await page.locator('.note-pane').getByRole('button',{name:'Run',exact:true}).click()
  await expect(prompt).toHaveValue('Review the existing draft')
  await expect(page.getByRole('list',{name:'Selected context'})).toContainText('Git parser')
  await prompt.fill('Compare the Git parser')
  await page.keyboard.press('Escape')

  const hold = gate()
  await page.route('**/api/events/one', async route=>{await hold.wait;await route.continue()})
  await recent(page,'Review Git parser').click()
  const handoff = page.getByRole('button',{name:'Hand off to another agent'})
  try {await expect(handoff).toBeDisabled()} finally {hold.open()}
  await handoff.click()
  expect(await prompt.inputValue()).toContain('Reply for Review Git parser')
  await prompt.fill('Transfer draft')
  await page.keyboard.press('Escape')
  await handoff.click()
  await expect(prompt).toHaveValue('Transfer draft')
  await page.keyboard.press('Escape')
  await start.click()
  await expect(prompt).toHaveValue('Compare the Git parser')
  await expect(page.getByRole('list',{name:'Selected context'})).toContainText('Git parser')
})

test('removing all context stays removed and pending follow-ups settle across navigation', async ({workspace:page})=>{
  const first = recent(page,'Review Git parser')
  const other = recent(page,'Check Unicode')
  const follow = page.getByLabel('Follow up',{exact:true})
  const submit = page.getByRole('button',{name:'Send follow-up'})
  await first.click()
  await page.locator('.context-selector').click()
  await page.locator('.session-composer input[type=checkbox]:checked').uncheck()
  await page.keyboard.press('Escape')
  await other.click()
  await first.click()
  await expect(page.locator('.context-selector')).toHaveText('0 notes')
  const requests:string[][]=[]
  const release = [gate(),gate()]
  await page.route('**/api/sessions/one/turn',async route=>{
    const i=requests.length
    const body=route.request().postDataJSON() as {context:string[]}
    requests.push(body.context)
    await release[i]?.wait
    await route.fulfill({json:{ok:true}})
  })
  try {
    await follow.fill('First follow-up')
    await submit.click()
    await expect.poll(()=>requests.length).toBe(1)
    await other.click()
    await first.click()
    await expect(submit).toBeDisabled()
    release[0].open()
    await expect(follow).toHaveValue('')
    await follow.fill('Second follow-up')
    await submit.click()
    await expect.poll(()=>requests.length).toBe(2)
    await other.click()
    await first.click()
    await follow.fill('Keep this next draft')
    release[1].open()
    await expect(submit).toBeEnabled()
    await other.click()
    await first.click()
    await expect(follow).toHaveValue('Keep this next draft')
    expect(requests).toEqual([[],[]])
  } finally {for(const item of release)item.open()}
})

test('searches messages, switches recorded files and returns from local review', async ({workspace:page})=>{
  await recent(page,'Review Git parser').click()
  const follow=page.getByLabel('Follow up',{exact:true})
  const tools=page.locator('details.tool-group')
  await expect(tools.locator('summary')).toContainText('3 tool updates')
  await expect(tools.locator('.tool-list')).toBeHidden()
  await tools.locator('summary').click()
  await expect(tools.locator('.tool-list code')).toHaveText(['Review Git parser · tool entry','Read tests/git.test.ts','Run focused tests'])
  await follow.fill('Existing unsent review')
  await expect(tools.locator('.tool-list')).toBeVisible()
  await page.keyboard.press('Control+f')
  const find=page.getByRole('textbox',{name:'Find in session'})
  await expect(find).toBeFocused()
  await find.fill('Review Git parser')
  await expect(page.locator('.conversation-search-count')).toHaveText('1 / 2')
  await expect(page.locator('.current-match')).toContainText('Request for')
  await page.keyboard.press('Enter')
  await expect(page.locator('.current-match')).toContainText('Reply for')
  await page.keyboard.press('Shift+Enter')
  await expect(page.locator('.current-match')).toContainText('Request for')
  await page.keyboard.press('Escape')
  await expect(follow).toBeFocused()
  const patch=page.getByRole('region',{name:'Recorded changes'})
  await expect(patch.getByRole('region',{name:'Recorded diff for src/git.ts'})).toContainText('const name = second')
  await expect(patch.locator('.changes-counts')).toHaveText('+2−1')
  await expect(page.locator('.turn-diff')).toHaveCount(1)
  await expectSingleDiffFrame(patch, patch.locator('.changes-diff'))
  await expectHunkAtTop(patch.locator('.changes-diff'))
  await patch.getByRole('button',{name:'tests/git.test.ts'}).click()
  await expect(patch.locator('.changes-counts')).toHaveText('+1−0')
  await expect(patch).toContainText('expect(name).toBe(second)')
  await expectHunkAtTop(patch.locator('.changes-diff'))
  await patch.getByRole('button',{name:'Show raw diff'}).click()
  await expect(patch.locator('pre')).toContainText('diff --git a/tests/git.test.ts')
  await patch.getByRole('button',{name:'Local changes'}).click()
  const review = page.getByRole('complementary',{name:'Review alongside conversation'})
  await expect(review).toBeVisible()
  await expect(review.getByRole('region',{name:'Changed files'})).toBeVisible()
  await expect(review.locator('.changes-review')).toHaveCount(1)
  await expectSingleDiffFrame(review.locator('.changes-review'), review.locator('.changes-diff'))
  await page.keyboard.press('Escape')
  await expect(review).toHaveCount(0)
  await expect(follow).toHaveValue('Existing unsent review')
})

test('checkout review, selected change rows and project files keep one clipped edge', async ({workspace:page})=>{
  await page.getByRole('button',{name:'Changes',exact:true}).click()
  const files = page.getByRole('region',{name:'Changed files'})
  const parser = files.getByRole('button',{name:/parser\.ts/})
  await expect(parser).toBeVisible()
  await parser.click()
  await expect(parser).toHaveAttribute('aria-pressed','true')
  await page.mouse.move(0,0)
  const selected = await boxStyle(parser)
  const idle = files.locator('.changes-file[aria-pressed="false"]').first()
  await expect(idle).toBeVisible()
  const idleStyle = await boxStyle(idle)
  expect(selected.background).not.toBe(idleStyle.background)
  expect(selected.shadow).toBe('none')
  expect(selected.image).toBe('none')
  expect(selected.border[0]).toBe(selected.border[3])
  const review = page.locator('.changes-review')
  await expect(page.locator('.changes-review')).toHaveCount(1)
  await expectSingleDiffFrame(review, review.locator('.changes-diff'))
  await expectHunkAtTop(review.locator('.changes-diff'))
  await expect(review.getByRole('region',{name:'Diff for src/parser.ts'})).toContainText('const name = second')

  await page.getByRole('button',{name:'Project files'}).click()
  const picker = page.getByRole('dialog',{name:'Project files'})
  await expect(picker.getByRole('option',{name:'parser.ts'})).toBeVisible()
  const body = picker.locator('.sp-body')
  const bodyStyle = await boxStyle(body)
  expect(rounded(bodyStyle.radius)).toBe(true)
  expect(bodyStyle.overflowX === 'hidden' || bodyStyle.overflowX === 'clip').toBe(true)
  expect(bodyStyle.overflowY === 'hidden' || bodyStyle.overflowY === 'clip').toBe(true)
  await expect.poll(async () => {
    const outer = await body.boundingBox()
    const list = await picker.locator('.sp-list-pane').boundingBox()
    const preview = await picker.locator('.sp-preview-pane').boundingBox()
    if (!outer || !list || !preview) return false
    return list.x >= outer.x-1 && preview.x+preview.width <= outer.x+outer.width+1
      && list.y >= outer.y-1 && preview.y+preview.height <= outer.y+outer.height+1
  }).toBe(true)
  await page.keyboard.press('Escape')
  await expect(picker).toHaveCount(0)

  for (const [width,height] of [[1093,614],[390,844],[320,640]] as const) {
    await page.setViewportSize({width,height})
    await expect(review).toBeVisible()
    const frame = await boxStyle(review)
    expect(rounded(frame.radius)).toBe(true)
    expect(clippedOrScrollable(frame.overflowX) && clippedOrScrollable(frame.overflowY)).toBe(true)
    await expect(review.locator('.changes-diff')).toBeVisible()
    await expectHunkAtTop(review.locator('.changes-diff'))
    if (width <= 390) {
      expect(await review.locator('.changes-diff').evaluate(el=>el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    }
  }
})

test('compact views keep write permissions, provider names and long patch headers visible', async ({workspace:page})=>{
  await recent(page,'Review Git parser').click()
  await page.setViewportSize({width:320,height:640})
  const diff = page.locator('.turn-diff .changes-diff')
  await expect(diff.locator('.is-hunk')).toContainText('includeRenames: boolean')
  expect(await diff.evaluate(el=>el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await expect(page.locator('.session-mode')).toBeVisible()
  await page.getByRole('button',{name:'Open sidebar'}).click()
  const agents = page.getByRole('group',{name:'Agent shortcuts'})
  await expect(agents.locator('.agent-name')).toHaveText(['Codex','Grok Build','OpenCode'])
  for (const row of await agents.locator('.agent-row').all()) {
    const mark = await row.locator('svg').first().boundingBox()
    const badge = await row.locator('svg').last().boundingBox()
    const label = await row.locator('.agent-name').boundingBox()
    expect(mark && badge && mark.x+mark.width < badge.x).toBeTruthy()
    expect(label?.width).toBeGreaterThan(20)
  }
  await page.getByRole('button',{name:'New session',exact:true}).click()
  await page.locator('.access-option').click()
  await page.getByRole('button',{name:/Request write access/}).click()
  await expect(page.getByText('Write requested',{exact:true})).toBeVisible()
  await expect(page.locator('.compose-inputs').getByText('Notes',{exact:true})).toBeVisible()
  expect(await page.locator('.compose-controls').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true)
})

test('changing projects from the composer keeps both drafts and restores the last conversation from the sidebar', async ({workspace:page})=>{
  await recent(page,'Review Git parser').click()
  await expect(page.getByRole('log')).toContainText('Reply for Review Git parser')
  await page.getByRole('button',{name:'New session',exact:true}).click()
  const prompt = page.getByLabel('Prompt',{exact:true})
  await expect(page.getByText('Sample project',{exact:true})).toBeVisible()
  await expect(page.getByRole('button',{name:'Open your project'})).toBeVisible()
  await prompt.fill('Review the original branch')
  await page.getByRole('button',{name:'Add project'}).click()
  const dialog = page.getByRole('dialog',{name:'Add project'})
  await dialog.getByLabel('Name',{exact:true}).fill('Second repository')
  await dialog.getByRole('button',{name:'Create project'}).click()
  const picker = page.getByRole('combobox',{name:'Session project'})
  await expect(picker.locator('option:checked')).toHaveText('Second repository')
  await expect(page.getByText('Sample project',{exact:true})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Open your project'})).toHaveCount(0)
  await expect(prompt).toBeFocused()
  await expect(prompt).toHaveValue('')
  await prompt.fill('Only for the second project')
  await picker.selectOption('welcome')
  await expect(prompt).toHaveValue('Review the original branch')
  await picker.selectOption({label:'Second repository'})
  await expect(prompt).toHaveValue('Only for the second project')
  await page.getByRole('combobox',{name:'Project',exact:true}).selectOption('welcome')
  await expect(page.getByRole('log')).toContainText('Reply for Review Git parser')
})

test('prompt starters are editable and the preview shows only selected project context', async ({workspace:page})=>{
  const sent:string[]=[]
  await page.route('**/api/sessions',async route=>{
    sent.push(route.request().method())
    await route.abort()
  })
  await page.getByRole('button',{name:'New session',exact:true}).click()
  const prompt = page.getByLabel('Prompt',{exact:true})
  await page.getByRole('button',{name:'Explain codebase'}).click()
  await expect(prompt).toHaveValue(/^Explain how this codebase/)
  await expect(prompt).toBeFocused()
  await prompt.clear()
  await page.getByRole('button',{name:'Start from a task'}).click()
  const context = page.getByRole('dialog',{name:/Context notes/})
  await expect(context.getByRole('button',{name:'Tasks'})).toHaveAttribute('aria-pressed','true')
  await context.getByRole('checkbox',{name:/Test renames/}).check()
  await context.getByRole('button',{name:'Done'}).click()
  await prompt.fill('Review this test setup')
  await page.getByRole('button',{name:'Full prompt preview'}).click()
  const preview=page.getByRole('dialog',{name:'Full prompt preview'})
  await expect(preview).toContainText('Review this test setup')
  await expect(preview).toContainText('Test renames')
  await expect(preview).not.toContainText('Each record is two status letters')
  await page.keyboard.press('Escape')
  await page.getByRole('button',{name:'Remove Test renames'}).click()
  await expect(page.getByRole('button',{name:'Context notes (0)'})).toBeVisible()
  await page.getByRole('button',{name:'Agent · Codex'}).click()
  await page.getByRole('group',{name:'Provider'}).getByRole('button',{name:/Grok Build/}).click()
  await expect(page.getByRole('button',{name:'Agent · Grok Build'})).toBeVisible()
  await expect(prompt).toHaveValue('Review this test setup')
  expect(sent).toEqual([])
})

test('refresh returns to the composer without restoring write access or sending a draft', async ({workspace:page})=>{
  let submissions=0
  await page.route('**/api/sessions',route=>{submissions++;return route.abort()})
  const prompt = page.getByLabel('Prompt',{exact:true})
  await page.getByRole('button',{name:'New session',exact:true}).click()
  await prompt.fill('Describe the rename parser.')
  await page.getByRole('button',{name:'Permissions · Read only'}).click()
  await page.getByRole('button',{name:/Request write access/}).click()
  await expect(page.getByRole('button',{name:'Permissions · Write requested'})).toBeVisible()
  await page.reload()
  await expect(prompt).toHaveValue('Describe the rename parser.')
  await expect(page.getByRole('button',{name:'Permissions · Read only'})).toBeVisible()
  await page.getByRole('button',{name:'Sessions',exact:true}).click()
  await expect(prompt).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.session-index')).toBeVisible()
  await expect(prompt).toHaveCount(0)
  await page.getByRole('button',{name:'New session',exact:true}).first().click()
  await expect(prompt).toHaveValue('Describe the rename parser.')
  expect(submissions).toBe(0)
})

test('missing CLI setup checks detection without sending or losing the prompt', async ({workspace:page})=>{
  let detected=false
  let sent=0
  const providers=()=>({codex:false, grok:detected, opencode:false})
  await page.route('**/api/workspace',async route=>{
    const response=await route.fetch()
    await route.fulfill({response,json:{...await response.json(),providers:providers()}})
  })
  await page.route('**/api/providers/refresh',async route=>{
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON()).toEqual({})
    detected=true
    await route.fulfill({json:providers()})
  })
  await page.route('**/api/sessions',route=>{sent++;return route.abort()})
  await page.reload()
  await page.getByRole('button',{name:'New session',exact:true}).click()
  const prompt=page.getByLabel('Prompt',{exact:true})
  await prompt.fill('Review a change when ready')
  const run=page.getByRole('button',{name:'Run',exact:true})
  await expect(run).toBeDisabled()
  await page.getByRole('button',{name:'Set up agents'}).click()
  const setup=page.getByRole('dialog',{name:'Set up agents'})
  await expect(setup.getByText('Not found')).toHaveCount(3)
  await setup.getByText('Where Synapse looks').click()
  await expect(setup.getByText('grok.exe',{exact:true})).toBeVisible()
  await setup.getByRole('button',{name:'Check again'}).click()
  await expect(setup.getByRole('status')).toContainText('1 of 3 detected')
  await setup.getByRole('button',{name:'Done'}).click()
  await expect(prompt).toHaveValue('Review a change when ready')
  await expect(page.getByRole('button',{name:'Agent · Grok Build'})).toBeVisible()
  await expect(page.getByRole('button',{name:'Permissions · Plan mode'})).toBeVisible()
  await expect(run).toBeEnabled()
  expect(sent).toBe(0)
})

test('context picker stays clear of the prompt and restores pointer and keyboard focus', async ({workspace:page})=>{
  await page.getByRole('button',{name:'New session',exact:true}).click()
  const prompt=page.getByLabel('Prompt',{exact:true})
  await prompt.fill('Compare the parser with the test plan.')
  const notes=page.getByRole('button',{name:/Context notes/})
  const dialog=page.getByRole('dialog',{name:/Context notes/})
  for(const [width,height] of [[1440,900],[1093,614],[390,844],[320,568]] as const) {
    await page.setViewportSize({width,height})
    await notes.click()
    await expect(dialog.getByRole('searchbox')).toBeFocused()
    await expect.poll(async ()=>{
      const a=await prompt.boundingBox(),b=await dialog.boundingBox()
      return !!a && !!b && (b.y+b.height<=a.y || a.y+a.height<=b.y)
    }).toBe(true)
    await page.keyboard.press('Escape')
    await expect(notes).toBeFocused()
    await notes.press('Enter')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('checkbox',{name:/Test renames/}).click()
    await page.keyboard.press('Escape')
    await expect(notes).toBeFocused()
    await expect(prompt).toHaveValue('Compare the parser with the test plan.')
  }
})

test('switching popovers keeps focus, and both motion preferences cover portal menus', async ({workspace:page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.getByRole('button',{name:'New session',exact:true}).click()
  const provider = page.getByRole('button',{name:/^Agent · Codex/})
  const menu = page.getByRole('dialog',{name:/^Agent · Codex/})
  const preview = page.getByRole('button',{name:'Full prompt preview'})
  await preview.click()
  await expect(page.getByRole('dialog',{name:'Full prompt preview'})).toBeVisible()
  await page.keyboard.press('Escape')
  await provider.click()
  await expect(menu).toBeVisible()
  await expect(menu).not.toHaveCSS('animation-name','none')
  await expect(menu.getByRole('button',{name:/Codex/})).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(provider).toBeFocused()
  await page.emulateMedia({reducedMotion:'reduce'})
  await provider.click()
  await expect(menu).toHaveCSS('animation-name','none')
  await page.keyboard.press('Escape')
  await expect(provider).toBeFocused()
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.getByRole('button',{name:'Settings'}).click()
  const settings = page.getByRole('dialog',{name:'Settings'})
  await settings.getByRole('checkbox',{name:'Reduced motion'}).check()
  await expect(settings).toHaveCSS('animation-name','none')
  await page.keyboard.press('Escape')
  await provider.click()
  await expect(menu).toHaveCSS('animation-name','none')
  await page.keyboard.press('Escape')
  await expect(provider).toBeFocused()
})

test('composer menus return focus on close and continue tab order across the portal', async ({workspace:page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.getByRole('button',{name:'New session',exact:true}).click()
  const notes = page.getByRole('button',{name:/^Context notes/})
  const agent = page.getByRole('button',{name:/^Agent · Codex/})
  const access = page.getByRole('button',{name:/^Permissions ·/})
  const location = page.getByRole('button',{name:/Working directory/})
  const preview = page.getByRole('button',{name:'Full prompt preview'})
  await notes.click()
  await page.getByRole('button',{name:'Done',exact:true}).click()
  await page.keyboard.press('Tab')
  await expect(agent).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog',{name:/^Agent ·/})).toBeVisible()
  await page.getByRole('dialog',{name:/^Agent ·/}).getByRole('button',{name:'Done'}).focus()
  await page.keyboard.press('Tab')
  await expect(access).toBeFocused()
  await expect(agent).toHaveAttribute('aria-expanded','false')
  await page.keyboard.press('Enter')
  await page.getByRole('button',{name:/Request write access/}).click()
  await expect(access).toBeFocused()
  await location.focus()
  await page.keyboard.press('Enter')
  const menu = page.getByRole('dialog',{name:/Working directory/})
  await expect(menu).toBeFocused()
  await expect(menu).toHaveCSS('outline-style','solid')
  await page.keyboard.press('Tab')
  const team = page.getByRole('button',{name:'Team', exact:true})
  await expect(team).toBeFocused()
  await expect(team).toHaveAttribute('aria-pressed','false')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button',{name:'Milestone',exact:true})).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(preview).toBeFocused()
  await page.keyboard.press('Enter')
  await page.getByRole('button',{name:'Close preview'}).click()
  await expect(preview).toBeFocused()
  await notes.click()
  await expect(page.getByRole('searchbox',{name:'Filter context'})).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(page.getByRole('button',{name:'Attach code'})).toBeFocused()
  await expect(notes).toHaveAttribute('aria-expanded','false')
})

test('copying a tracked excerpt inside a dialog uses the selection fallback and returns focus', async ({workspace:page})=>{
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true})
    document.execCommand = command=>{
      const active = document.activeElement
      if (command !== 'copy' || !(active instanceof HTMLTextAreaElement)) return false
      document.documentElement.dataset.lastCopied = active.value.slice(active.selectionStart,active.selectionEnd)
      return true
    }
  })
  await page.getByRole('button',{name:'Project files'}).click()
  const files = page.getByRole('dialog',{name:'Project files'})
  await files.getByRole('option',{name:'parser.ts'}).click()
  await files.locator('[data-line="1"]').first().click()
  const copy = files.getByRole('button',{name:'Copy selection'})
  await copy.focus()
  await copy.press('Enter')
  await expect(files.getByRole('status')).toContainText('Copied lines 1–1')
  await expect(copy).toBeFocused()
  expect(await page.evaluate(()=>document.documentElement.dataset.lastCopied)).toBe('const name = first')
  await expect(files.locator('textarea[readonly]')).toHaveCount(0)
})

test('a session opens its real connections, with paging and an untouched full overview', async ({workspace:page})=>{
  await page.setViewportSize({width:1400,height:840})
  await recent(page,'Review Git parser').click()
  await page.getByRole('button',{name:'Map view'}).click()
  const map = page.locator('.graph')
  await expect(map.locator('.vertex.selected')).toContainText('Review Git parser')
  await expect(map.getByRole('button',{name:'Overview'})).toBeVisible()
  await expect(map.locator('.vertex')).toHaveCount(7)
  const next=map.getByRole('button',{name:'Next connections'})
  await next.click()
  await expect(next).toBeDisabled()
  await expect(map.getByRole('button',{name:'module7.ts File'})).toBeVisible()
  await map.getByRole('button',{name:'Previous connections'}).click()
  await map.getByRole('button',{name:'Git parser Note'}).click()
  await expect(map.locator('.vertex.selected')).toContainText('Git parser')
  await expect(map.getByRole('button',{name:'Review Git parser Session'})).toBeVisible()
  await map.getByRole('button',{name:'Overview'}).click()
  await expect(map.locator('.graph-title-kicker')).toHaveText('Technical map')
  await map.getByRole('button',{name:'Focus',exact:true}).click()
  await expect(map.locator('.vertex.selected')).toContainText('Git parser')
  await map.getByRole('button',{name:'Git parser Note'}).click()
  await expect(page.locator('.note-title')).toHaveText('Git parser')
})

test('keyboard navigation and accessible controls across the development workspace', async ({workspace:page})=>{
  test.setTimeout(60_000)
  const check = async (screen:string)=>{
    const result = await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','best-practice']).analyze()
    const issues = result.violations.map(item=>({rule:item.id, targets:item.nodes.slice(0,4).map(n=>n.target)}))
    expect.soft(issues,screen).toEqual([])
  }
  await check('Project map')
  const quick=page.getByRole('button',{name:/Quick find/})
  await quick.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('combobox',{name:'Quick find'})).toBeFocused()
  await check('Quick find')
  await page.keyboard.press('Escape')
  await expect(quick).toBeFocused()
  await recent(page,'Review Git parser').click()
  await expect(page.getByRole('log')).toContainText('Reply for Review Git parser')
  await check('Conversation')
  await page.getByRole('button',{name:'Map view'}).click()
  await expect(page.locator('.graph .vertex.selected')).toContainText('Review Git parser')
  await check('Session connections')
  await page.route('**/api/git/welcome/branch',route=>route.fulfill({json:{branch:'feat/parse-renames'}}))
  await page.keyboard.press('Control+Shift+j')
  await expect(page.getByLabel('Prompt',{exact:true})).toBeFocused()
  await expect(page.getByRole('button',{name:'Local feat/parse-renames · Working directory'})).toBeVisible()
  await check('New session')
  await page.getByRole('button',{name:'Notes',exact:true}).click()
  await check('Notes')
  await page.setViewportSize({width:390,height:844})
  await page.getByRole('button',{name:'Open sidebar'}).click()
  await check('Narrow drawer')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button',{name:'Open sidebar'})).toBeFocused()
  await page.keyboard.press('Control+m')
  await expect(page.locator('.graph')).toBeVisible()
  await check('Narrow map')
})


test('prompt review preserves the original, stages a read-only team and works in compact windows',async({workspace:page})=>{
  await page.getByRole('button',{name:'New session',exact:true}).click()
  const prompt=page.getByLabel('Prompt',{exact:true})
  const original='Upgrade my prompt: Redesign the dashboard and API without changing prices.'
  await prompt.fill(original)
  await prompt.press('Control+Enter')
  const dialog=page.getByRole('dialog',{name:'Prompt Engineer'})
  await expect(dialog.getByLabel('Original request')).toHaveValue(original)
  await expect(dialog.getByLabel('Proposed prompt')).toHaveValue(/without changing prices/)
  await dialog.getByLabel(/Set up a team/).check()
  await expect(dialog.getByText('Frontend',{exact:true})).toBeVisible()
  await expect(dialog.getByText('Backend',{exact:true})).toBeVisible()
  const audit=await new AxeBuilder({page}).include('.engineer').analyze()
  expect(audit.violations.map(v=>v.id)).toEqual([])
  for(const [width,height] of [[1280,800],[960,680],[390,760],[320,568]] as const){
    await page.setViewportSize({width,height})
    await expect(dialog.getByRole('button',{name:'Use draft'})).toBeInViewport({ratio:1})
    expect(await dialog.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThan(2)
  }
  await page.keyboard.press('Escape')
  await expect(prompt).toHaveValue(original)
  await page.getByRole('button',{name:'Prompt Engineer'}).click()
  await dialog.getByLabel(/Set up a team/).check()
  await dialog.getByRole('button',{name:'Use draft'}).click()
  await expect(prompt).toHaveValue(/## Acceptance checks/)
  await expect(page.getByLabel('Role for worker 3')).toHaveValue('Verification')
  await expect(page.getByLabel('Allow edits in a separate worktree for worker 1')).not.toBeChecked()
  await page.reload()
  await expect(page.getByLabel('Role for worker 1')).toHaveValue('Frontend')
  await expect(prompt).toHaveValue(/without changing prices/)
})

test('plan first stages a single read-only draft and honors the project profile',async({workspace:page})=>{
  await page.getByRole('button',{name:'New session',exact:true}).click()
  const prompt=page.getByLabel('Prompt',{exact:true})
  await prompt.fill('Plan first: change the parser')
  await page.getByRole('button',{name:'Team',exact:true}).click()
  await page.getByLabel('Allow edits in a separate worktree for worker 1').check()
  await page.getByRole('button',{name:'Run team',exact:true}).click()
  const dialog=page.getByRole('dialog',{name:'Prompt Engineer'})
  await expect(dialog.getByLabel('Prompt mode')).toHaveValue('Plan first')
  await dialog.getByRole('button',{name:'Instruction profile'}).click()
  await dialog.getByLabel('Operating instructions').fill('Keep the parser API stable.')
  await dialog.getByText('Save instructions').click()
  await expect(dialog.getByLabel('Proposed prompt')).toHaveValue(/Keep the parser API stable/)
  await dialog.getByText('Use draft').click()
  await expect(prompt).toHaveValue(/Wait for explicit approval/)
  await expect(page.getByRole('button',{name:'Team',exact:true})).toHaveAttribute('aria-pressed','false')
  await expect(page.getByRole('button',{name:/Permissions · Read only/})).toBeVisible()
})

test('Codex LB settings separate connecting from routing and expose accessible quota gauges',async({workspace:page})=>{
  let approved=false
  await page.route('**/api/balancer/device',route=>{
    approved=route.request().postDataJSON().check
    return route.fulfill({json:approved?{connected:true}:{url:'https://example.test/authorize?code=demo'}})
  })
  await page.route('**/api/balancer',route=>{
    if(route.request().method()==='POST')return route.fulfill({json:route.request().postDataJSON()})
    return route.fulfill({contentType:'application/json',body:JSON.stringify(approved?{
      server:'https://example.test',mode:'direct',preferred:null,
      accounts:[{accountId:'A',displayName:'Development',planType:'Plus',status:'active',primaryRemainingPercent:12,secondaryRemainingPercent:60}],
    }:null)})
  })
  await page.getByRole('button',{name:'Settings',exact:true}).click()
  await page.getByText('Codex LB',{exact:true}).click()
  await page.getByText('Connect Codex LB',{exact:true}).click()
  await expect(page.getByLabel('Approval address')).toHaveValue(/example\.test/)
  await page.getByText('Check approval',{exact:true}).click()
  const routing=page.getByLabel('Codex routing')
  await expect(routing).toHaveValue('direct')
  await routing.selectOption('pin:A')
  await expect(routing).toHaveValue('pin:A')
  await expect(page.getByLabel('Primary remaining')).toHaveAttribute('value','12')
  const audit=await new AxeBuilder({page}).include('.settings-form').analyze()
  expect(audit.violations.map(v=>v.id)).toEqual([])
})

test('a project goal survives reload and only enters the draft on request',async({workspace:page})=>{
  await page.getByRole('button',{name:'New session',exact:true}).click()
  await page.getByText('Project goal',{exact:true}).click()
  await page.getByText('Edit plan',{exact:true}).click()
  await page.getByLabel('Goal',{exact:true}).fill('Review parser')
  await page.getByLabel(/Milestones/).fill('Check input\nVerify output')
  const planSaved=()=>page.waitForResponse(r=>r.url().includes('/api/plan/')&&r.request().method()==='POST'&&r.ok())
  await Promise.all([planSaved(),page.getByText('Save plan',{exact:true}).click()])
  const step = page.getByRole('checkbox',{name:'Check input',exact:true})
  await Promise.all([planSaved(),step.check()])
  await expect(page.getByText('1/2 complete')).toBeVisible()
  await page.reload()
  await page.getByText('1/2 complete').click()
  const prompt=page.getByLabel('Prompt',{exact:true})
  await expect(prompt).toHaveValue('')
  await page.getByText('Insert in prompt').click()
  await expect(prompt).toHaveValue('Goal: Review parser\n[x] Check input\n[ ] Verify output')
})

test('switching a worker provider clears edits and saves the mixed team draft',async({workspace:page})=>{
  await page.getByRole('button',{name:'New session',exact:true}).click()
  await page.getByRole('button',{name:'Team',exact:true}).click()
  const worker=page.getByLabel('Provider for worker 1')
  const edits=page.getByLabel('Allow edits in a separate worktree for worker 1')
  await expect(worker.locator('option[value="opencode"]')).toBeDisabled()
  await edits.check()
  const saved=page.waitForResponse(r=>r.url().endsWith('/api/composers') && r.request().postData()?.includes('grok')===true && r.ok())
  await worker.selectOption('grok')
  await expect(edits).not.toBeChecked()
  await saved
  await page.reload()
  await expect(worker).toHaveValue('grok')
  await expect(edits).not.toBeChecked()
})

test('reviews a proposed memory, saves edits, and explicitly attaches it to a new draft',async({workspace:page})=>{
  await recent(page,'Check Unicode').click()
  await page.getByText('Suggested project memory',{exact:true}).click()
  const proposal=page.getByLabel('Suggested memory',{exact:true})
  await expect(proposal).toHaveValue(/Decision: Keep Unicode/)
  await proposal.fill('# Normalization rules\nPreserve grapheme boundaries during rename.')
  await page.getByRole('button',{name:'Save memory',exact:true}).click()
  await expect(page.locator('.note-editor .cm-content')).toContainText('grapheme boundaries')
  await page.getByRole('button',{name:'New session',exact:true}).click()
  await page.getByLabel('Prompt',{exact:true}).fill('Review grapheme boundaries')
  await page.getByText(/Related memories ·/).click()
  await expect(page.getByRole('list',{name:'Selected context'})).toHaveCount(0)
  await page.getByRole('button',{name:'Attach memory'}).first().click()
  await expect(page.getByRole('list',{name:'Selected context'})).toContainText('Normalization rules')
})

test('accepting a reviewed milestone clears permissions and keeps the selected workflow', async ({workspace:page})=>{
  await page.getByRole('button',{name:'New session',exact:true}).click()
  const milestone = page.getByRole('button',{name:'Milestone',exact:true})
  await milestone.click()
  const prompt = page.getByLabel('Prompt',{exact:true})
  await prompt.fill('Upgrade my prompt: Fix the parser and add tests.')
  const write = page.getByLabel(/Allow Builder to edit/)
  const repair = page.getByLabel(/Allow one repair/)
  await write.check()
  await repair.check()
  await prompt.press('Control+Enter')
  const dialog = page.getByRole('dialog',{name:'Prompt Engineer'})
  await dialog.getByLabel(/Set up a team/).uncheck()
  await dialog.getByRole('button',{name:'Use draft'}).click()
  await expect(milestone).toHaveAttribute('aria-pressed','true')
  await expect(write).not.toBeChecked()
  await expect(repair).not.toBeChecked()
  await expect(page.getByRole('button',{name:'Run milestone',exact:true})).toBeDisabled()
  await write.check()
  await page.reload()
  await expect(milestone).toHaveAttribute('aria-pressed','true')
  await expect(write).not.toBeChecked()
})
