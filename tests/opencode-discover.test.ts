import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Project } from '../packages/shared/src/model'

type ExecCall = { file: string; args: string[]; options: { cwd?: string; windowsHide?: boolean; shell?: boolean; timeout?: number } }

const executeState = vi.hoisted(() => ({
  calls: [] as ExecCall[],
  stdout: '[]',
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const execFile = Object.assign(
    (
      file: string,
      args: readonly string[] = [],
      options: ExecCall['options'] | ((error: Error | null, stdout: string, stderr: string) => void) = {},
      cb?: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      const opts = typeof options === 'function' ? {} : options
      const done = typeof options === 'function' ? options : cb
      executeState.calls.push({ file, args: [...args], options: opts })
      done?.(null, executeState.stdout, '')
    },
    {
      [promisify.custom]: (file: string, args: readonly string[] = [], options: ExecCall['options'] = {}) => {
        executeState.calls.push({ file, args: [...args], options: { ...options } })
        return Promise.resolve({ stdout: executeState.stdout, stderr: '' })
      },
    },
  )
  return { ...actual, execFile }
})

const { discover } = await import('../apps/server/src/discover')
const { resolveCli } = await import('../apps/server/src/cli')

let dir = ''
let bin = ''
let previousPath = ''
let previousHome = ''
let previousProfile = ''

function cliFile(name: string): string {
  return process.platform === 'win32' && !name.toLowerCase().endsWith('.exe') ? name + '.exe' : name
}

async function placeCli(name: string): Promise<string> {
  const path = join(bin, cliFile(name))
  await writeFile(path, 'synthetic-cli\n')
  await chmod(path, 0o755)
  return path
}

function project(over: Partial<Project> = {}): Project {
  return { id: 'p1', name: 'P', root: dir, vault: dir, description: '', remote: '', remotePath: '', ...over }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'synapse-discover-'))
  bin = join(dir, 'Program Files', 'OpenCode')
  await mkdir(bin, { recursive: true })
  previousPath = process.env.PATH ?? ''
  previousHome = process.env.HOME ?? ''
  previousProfile = process.env.USERPROFILE ?? ''
  process.env.PATH = `"${bin}"`
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  executeState.calls.length = 0
  executeState.stdout = '[]'
  await placeCli('opencode')
  await placeCli('ssh')
})

afterEach(async () => {
  process.env.PATH = previousPath
  process.env.HOME = previousHome
  process.env.USERPROFILE = previousProfile
  executeState.calls.length = 0
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = ''
})

it('lists local OpenCode sessions with a hidden native executable', async () => {
  executeState.stdout = JSON.stringify([
    { id: 'ses_local1', title: 'Local', directory: dir, updated: 2000 },
    { id: 'ses_other', title: 'Other', directory: join(dir, 'other'), updated: 3000 },
  ])
  const threads = await discover(project(), 'opencode')
  expect(threads).toEqual([{ externalId: 'ses_local1', title: 'Local', updated: 2000, active: false }])
  expect(executeState.calls).toHaveLength(1)
  expect(executeState.calls[0]?.file).toBe(resolveCli('opencode'))
  expect(executeState.calls[0]?.file).toBe(join(bin, cliFile('opencode')))
  expect(executeState.calls[0]?.args).toEqual(['session', 'list', '--format', 'json', '--max-count', '100'])
  expect(executeState.calls[0]?.options.cwd).toBe(dir)
  expect(executeState.calls[0]?.options.shell).toBe(false)
  expect(executeState.calls[0]?.options.windowsHide).toBe(true)
})

it('lists remote OpenCode sessions through ssh and keeps the POSIX directory', async () => {
  const remotePath = '/srv/alpha'
  executeState.stdout = JSON.stringify([
    { id: 'ses_remote1', title: 'Remote', directory: remotePath, updated: 4000 },
    { id: 'ses_win', title: 'Windows', directory: 'C:\\srv\\alpha', updated: 5000 },
  ])
  const threads = await discover(project({ remote: 'kape@example.invalid', remotePath }), 'opencode')
  expect(threads).toEqual([{ externalId: 'ses_remote1', title: 'Remote', updated: 4000, active: false }])
  expect(executeState.calls).toHaveLength(1)
  expect(executeState.calls[0]?.file).toBe(resolveCli('ssh'))
  expect(executeState.calls[0]?.file).toBe(join(bin, cliFile('ssh')))
  expect(executeState.calls[0]?.args.at(-1)).toContain("cd '/srv/alpha'")
  expect(executeState.calls[0]?.options.shell).toBe(false)
  expect(executeState.calls[0]?.options.windowsHide).toBe(true)
  expect(delimiter).toBe(process.platform === 'win32' ? ';' : ':')
})
