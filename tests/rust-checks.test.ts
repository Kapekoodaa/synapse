import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { verifySelection } from '../apps/server/src/milestoneChecks'
import { roadmapPlan } from '../apps/server/src/roadmaps'
import { tools, type Verification } from '../packages/shared/src/verification'

const checks: Verification[] = ['rustFmt', 'rustBuild', 'rustClippy', 'rust']
const manifest = '[package]\nname = "sample"\nversion = "0.1.0"\nedition = "2021"\n'
const lock = 'version = 3\n\n[[package]]\nname = "sample"\nversion = "0.1.0"\n'
const linux = process.platform === 'linux'
const supported = linux && ['cargo', 'rustc', 'cargo-fmt', 'rustfmt', 'clippy-driver', 'cargo-clippy']
  .every(name => existsSync('/usr/bin/' + name)) &&
  spawnSync('/usr/bin/bwrap', ['--unshare-all', '--ro-bind', '/', '/', '/usr/bin/true']).status === 0

it('accepts all check choices together and rejects unknown Rust commands', () => {
  const plan = {
    goal: 'Build a tool', provider: 'grok', model: 'grok-4.7', capacity: 4, runChecks: true,
    autoApply: false, tokenBudget: 0, runtimeMinutes: 3, repairLimit: 0, custom: 'node check.js',
    steps: [{ text: 'Build', after: [], tests: false, checkpoint: false }],
  }
  expect(roadmapPlan.parse({ ...plan, checksToRun: Object.keys(tools) }).checksToRun)
    .toEqual(expect.arrayContaining(checks))
  expect(roadmapPlan.safeParse({ ...plan, checksToRun: ['rustPublish'] }).success).toBe(false)
})

it.skipIf(!linux)('reports unavailable Rust prerequisites and honors cancellation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'synapse-cargo-'))
  const controller = new AbortController()
  const check = () => verifySelection(root, root, [], controller.signal, ['rustBuild'])
  try {
    expect(await check()).toMatchObject({ status: 'unavailable', summary: expect.stringContaining('Cargo.toml') })
    await writeFile(join(root, 'Cargo.toml'), manifest)
    expect(await check()).toMatchObject({ status: 'unavailable', summary: expect.stringContaining('Cargo.lock') })
    controller.abort()
    await expect(check()).rejects.toMatchObject({ name: 'AbortError' })
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.skipIf(!supported)('runs all four Rust checks offline, without editing the checkout or exposing logs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'synapse-cargo-'))
  const source = join(root, 'src/lib.rs')
  const check = (...selected: Verification[]) => verifySelection(root, root, [], new AbortController().signal, selected)
  try {
    await mkdir(join(root, 'src'))
    await writeFile(join(root, 'Cargo.toml'), manifest)
    await writeFile(join(root, 'Cargo.lock'), lock)
    await writeFile(source, `#[test]
fn isolated() {
    assert_eq!(std::env::var("HOME").unwrap(), "/tmp");
    assert_eq!(std::env::var("CARGO_NET_OFFLINE").unwrap(), "true");
    assert!(std::fs::write("unexpected", "changed").is_err());
}
`)
    const result = await check(...checks)
    expect(result.status, result.summary).toBe('passed')
    for (const name of ['fmt', 'build', 'clippy', 'test']) expect(result.summary).toContain('Cargo ' + name + ' passed')
    expect((await readdir(root)).sort()).toEqual(['Cargo.lock', 'Cargo.toml', 'src'])

    const unformatted = 'pub fn f( ){}\n'
    await writeFile(source, unformatted)
    expect((await check('rustFmt')).status).toBe('failed')
    expect(await readFile(source, 'utf8')).toBe(unformatted)

    await writeFile(source, 'pub fn f() -> bool { 123 }\n')
    expect(await check('rustBuild')).toMatchObject({ status: 'failed', summary: expect.stringContaining('E0308') })
    await writeFile(source, 'pub fn f(b: bool) -> bool { b == true }\n')
    expect((await check('rustClippy')).status).toBe('failed')
    await writeFile(source, '#[test] fn fail() { panic!("private fixture text"); }\n')
    const failed = await check('rust')
    expect(failed.status).toBe('failed')
    expect(failed.summary).not.toContain('private fixture text')

    await writeFile(join(root, 'Cargo.toml'), manifest + '[dependencies]\nmissing_fixture_crate = "1"\n')
    const offline = await check('rustBuild')
    expect(offline.status).toBe('unavailable')
    expect(offline.summary).toContain('Offline dependencies missing')
    expect(offline.summary).not.toContain('missing_fixture_crate')
  } finally { await rm(root, { recursive: true, force: true }) }
}, 60_000)
