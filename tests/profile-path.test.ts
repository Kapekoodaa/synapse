import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, expect, it} from 'vitest'
import {profileDirectory} from '../apps/server/src/profile'

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'synapse-user Å-')) })
afterEach(() => rmSync(home, {recursive:true, force:true, maxRetries:3}))

it('uses local application data on Windows, even when LOCALAPPDATA is missing', () => {
  const local = join(home, 'Local Data')
  expect(profileDirectory({LOCALAPPDATA:local}, home, 'win32')).toBe(join(local, 'Synapse'))
  expect(profileDirectory({}, home, 'win32')).toBe(join(home, 'AppData', 'Local', 'Synapse'))
})

it('keeps an existing Windows profile and the Linux default in place', () => {
  const legacy = join(home, '.local', 'share', 'synapse')
  expect(profileDirectory({}, home, 'linux')).toBe(legacy)
  mkdirSync(legacy, {recursive:true})
  expect(profileDirectory({}, home, 'win32')).not.toBe(legacy)
  writeFileSync(join(legacy, 'synapse.db'), '')
  expect(profileDirectory({}, home, 'win32')).toBe(legacy)
})

it.each(['linux','win32'] as const)('respects explicit profile paths on %s', platform => {
  const xdg = join(home, 'Custom storage')
  const profile = join(home, 'My profile')
  expect(profileDirectory({XDG_DATA_HOME:xdg}, home, platform)).toBe(join(xdg, 'synapse'))
  expect(profileDirectory({SYNAPSE_HOME:profile, XDG_DATA_HOME:xdg}, home, platform)).toBe(profile)
})
