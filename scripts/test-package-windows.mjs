#!/usr/bin/env node
// Run only on a trusted local build. Its sidecar detects damage during copying.
import {execFileSync, spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import {copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename, join, resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as delay} from 'node:timers/promises'

const required = ['Synapse.exe', 'README.md', 'THIRD_PARTY_NOTICES.md',
  'runtime/node.exe', 'runtime/LICENSE.node', 'runtime/server.mjs', 'runtime/web/index.html']
const options = {shell:false, windowsHide:true}
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const limit = 1024 ** 3
class PackageError extends Error {}
function check(ok, message) {
  if (!ok) throw new PackageError(message)
}

function unpack(archive, work) {
  const size = lstatSync(archive)
  check(size.isFile() && size.size > 0 && size.size < limit, 'invalid archive size or type')
  const name = basename(archive)
  const copy = join(work, name)
  const expected = sha256(archive)
  copyFileSync(archive, copy)
  copyFileSync(archive + '.sha256', copy + '.sha256')
  check(readFileSync(copy + '.sha256', 'utf8').trimEnd() === expected + '  ' + name &&
    sha256(copy) === expected, 'archive checksum mismatch')

  // Use the same Windows ZIP reader for inspection and extraction. The package
  // contains only ordinary files and directories with simple asset names.
  const tar = join(process.env.SystemRoot, 'System32', 'tar.exe')
  const list = flag => execFileSync(tar, [flag, copy], {...options, encoding:'utf8'}).trimEnd().split(/\r?\n/)
  const names = list('-tf')
  const details = list('-tvf')
  const seen = new Set()
  let bytes = 0
  check(names.length === details.length && names.length < 4096, 'invalid archive listing')
  for (const [i, entry] of names.entries()) {
    const key = entry.replace(/\/$/, '').toLowerCase()
    const parts = key.split('/')
    const meta = /^([-d])\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s/.exec(details[i])
    check(meta && (meta[1] === 'd') === entry.endsWith('/'), 'unexpected archive entry type')
    bytes += Number(meta[2])
    check(bytes <= limit && !seen.has(key) && parts[0] === 'synapse' && parts.every(part =>
      /^[a-z0-9_-][a-z0-9_.-]*$/.test(part) && !part.endsWith('.') && part !== 'node_modules' &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/.test(part)), 'invalid archive path or size')
    seen.add(key)
  }
  const dest = join(work, 'Unpacked café')
  mkdirSync(dest)
  execFileSync(tar, ['-xf', copy, '-C', dest], options)
  const app = join(dest, 'Synapse')
  for (const path of required) {
    check(seen.has('synapse/' + path.toLowerCase()), 'missing ' + path)
    const stat = lstatSync(join(app, path))
    check(stat.isFile() && stat.size > 0, 'invalid ' + path)
  }
  return app
}

async function withBackend(app, cwd, env, run) {
  const runtime = join(app, 'runtime')
  const child = spawn(join(runtime, 'node.exe'), [join(runtime, 'server.mjs')],
    {...options, cwd, env, stdio:['pipe', 'pipe', 'ignore']})
  const closed = once(child, 'close').then(([code]) => code, () => -1)
  const lines = createInterface({input:child.stdout})
  try {
    const line = await Promise.race([
      once(lines, 'line').then(([line]) => line), closed.then(() => ''), delay(15000, '', {ref:false}),
    ])
    const match = /^(http:\/\/127\.0\.0\.1:[1-9]\d{0,4})\/#token=([0-9a-f]{64})$/.exec(line)
    check(match, 'backend failed to return an authenticated loopback address')
    const [, origin, token] = match
    const get = path => fetch(origin + path, {signal:AbortSignal.timeout(10000), redirect:'error'})
    const api = async (path, body) => {
      const response = await fetch(origin + '/api/' + path, {
        method:body ? 'POST' : 'GET', body:JSON.stringify(body), signal:AbortSignal.timeout(10000),
        redirect:'error', headers:{authorization:'Bearer ' + token, 'content-type':'application/json'},
      })
      check(response.ok, 'API request failed for ' + path)
      return response.json()
    }
    return await run(get, api)
  } finally {
    lines.close()
    child.stdin.end()
    const code = await Promise.race([closed, delay(8000, 'timeout', {ref:false})])
    if (code === 'timeout') {
      child.kill()
      await closed
    }
    check(code === 0, 'backend did not shut down cleanly on stdin close')
  }
}

async function exercise(app, work) {
  const home = join(work, 'Test User')
  const cwd = join(work, 'Unrelated folder Å')
  const vault = join(work, 'Notes café')
  const local = join(home, 'AppData', 'Local')
  const roaming = join(home, 'AppData', 'Roaming')
  for (const path of [cwd, vault, local, roaming]) mkdirSync(path, {recursive:true})
  const env = {
    SystemRoot:process.env.SystemRoot, PATH:join(process.env.SystemRoot, 'System32'),
    HOME:home, USERPROFILE:home, APPDATA:roaming, LOCALAPPDATA:local, TEMP:work, TMP:work,
    SYNAPSE_DESKTOP:'1', SYNAPSE_PORT:'0',
  }
  const path = 'Notes/office.md'
  const body = 'Saved note · café'
  const id = await withBackend(app, cwd, env, async (get, api) => {
    const page = await get('/')
    check(page.ok && (await page.text()).includes('<html'), 'web client missing')
    check((await get('/api/workspace')).status === 401, 'unauthenticated workspace request succeeded')
    const project = await api('projects', {name:'Office', vault})
    const note = await api('notes', {projectId:project.id, kind:'note', path, body})
    check(note.id && readFileSync(join(vault, path), 'utf8') === body, 'note was not saved to disk')
    return note.id
  })
  check(lstatSync(join(local, 'Synapse', 'synapse.db')).isFile(), 'Windows profile missing')
  await withBackend(app, cwd, env, async (_, api) => {
    const {notes} = await api('workspace')
    check(notes.some(note => note.id === id && note.path === path && note.body === body), 'saved note missing after restart')
  })
}

async function main() {
  check(process.platform === 'win32' && process.argv.length === 3 && /\.zip$/i.test(process.argv[2]),
    'Usage on Windows: node scripts/test-package-windows.mjs <trusted-archive.zip>')
  const work = mkdtempSync(join(tmpdir(), 'synapse pkg test '))
  try {
    await exercise(unpack(resolve(process.argv[2]), work), work)
    console.log('Windows ZIP passed copy, checksum, authentication, save, shutdown and restart checks.')
  } finally {
    rmSync(work, {recursive:true, force:true, maxRetries:5})
  }
}

main().catch(error => {
  // Avoid printing process output, payloads or authenticated URLs.
  console.error(error instanceof PackageError ? error.message : 'Windows package test failed (' + (error.code || error.name) + ')')
  process.exitCode = 1
})
