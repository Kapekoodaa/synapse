// Build with pnpm package:windows on Windows x64, using Rust's MSVC toolchain.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {homedir} from 'node:os'
import {join, resolve} from 'node:path'

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Use a Windows x64 build host.')
const root = resolve(import.meta.dirname, '..')
const desktop = join(root, 'apps', 'desktop')
const target = resolve(desktop, process.env.CARGO_TARGET_DIR || 'target')
const release = join(root, 'release')
const tar = join(process.env.SystemRoot, 'System32', 'tar.exe')
const require = createRequire(import.meta.url)
const {version} = require('../package.json')
const name = 'synapse-' + version + '-windows-x64.zip'
const dist = 'node-v24.24.0-win-x64'
const expected = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
const hash = data => createHash('sha256').update(data).digest('hex')
const options = {cwd:root, windowsHide:true, shell:false}

async function nodeArchive() {
  const file = join(target, dist + '.zip')
  if (existsSync(file) && hash(readFileSync(file)) === expected) return file
  const response = await fetch('https://nodejs.org/dist/v24.24.0/' + dist + '.zip', {signal:AbortSignal.timeout(120000)})
  if (!response.ok) throw new Error('Node download failed with HTTP ' + response.status)
  const data = Buffer.from(await response.arrayBuffer())
  if (hash(data) !== expected) throw new Error('Node runtime checksum mismatch')
  writeFileSync(file, data)
  return file
}

function notices(script) {
  return execFileSync(process.execPath, ['scripts/' + script], {
    ...options, stdio:['ignore','pipe','inherit'], encoding:'utf8', maxBuffer:16 * 1024 * 1024,
  })
}

const paths = [homedir(), root]
const env = {...process.env}
const flags = env.CARGO_ENCODED_RUSTFLAGS || env.RUSTFLAGS?.trim().split(/\s+/).join('\x1f')
env.CARGO_ENCODED_RUSTFLAGS = [flags, '--remap-path-prefix=' + paths[0] + '=/build/home',
  '--remap-path-prefix=' + root + '=/build/synapse'].filter(Boolean).join('\x1f')
env.CARGO_BUILD_JOBS ||= '4'
execFileSync(process.execPath, [require.resolve('@tauri-apps/cli/tauri.js'), 'build', '--no-bundle', '--', '--locked'],
  {...options, cwd:desktop, env, stdio:'inherit'})

const exe = join(target, 'release', 'synapse.exe')
const binary = readFileSync(exe)
for (const path of paths.flatMap(path => [path, path.replaceAll('\\','/')])) {
  if (binary.includes(path) || binary.includes(Buffer.from(path, 'utf16le'))) {
    throw new Error('Build path remained in the native executable.')
  }
}
mkdirSync(release, {recursive:true})
const work = mkdtempSync(join(release, '.windows-'))
try {
  const app = join(work, 'Synapse')
  const runtime = join(app, 'runtime')
  mkdirSync(runtime, {recursive:true})
  const archive = await nodeArchive()
  execFileSync(tar, ['-xf', archive, '-C', work, dist + '/node.exe', dist + '/LICENSE'], options)
  copyFileSync(join(work, dist, 'node.exe'), join(runtime, 'node.exe'))
  copyFileSync(join(work, dist, 'LICENSE'), join(runtime, 'LICENSE.node'))
  copyFileSync(exe, join(app, 'Synapse.exe'))
  copyFileSync(join(root, 'dist', 'server.mjs'), join(runtime, 'server.mjs'))
  cpSync(join(root, 'dist', 'web'), join(runtime, 'web'), {recursive:true})
  copyFileSync(join(root, 'README.md'), join(app, 'README.md'))
  writeFileSync(join(app, 'THIRD_PARTY_NOTICES.md'), [
    '# Synapse third-party notices', 'The bundled Node runtime has its own license in runtime/LICENSE.node.',
    notices('notices.mjs'), notices('native-notices.mjs'),
  ].join('\n\n'))
  const zip = join(work, name)
  execFileSync(tar, ['-acf', zip, '-C', work, 'Synapse'], options)
  writeFileSync(zip + '.sha256', hash(readFileSync(zip)) + '  ' + name + '\n')
  execFileSync(process.execPath, ['scripts/test-package-windows.mjs', zip], {...options, stdio:'inherit'})
  for (const suffix of ['', '.sha256']) renameSync(zip + suffix, join(release, name + suffix))
  console.log('Verified release/' + name)
} finally {
  rmSync(work, {recursive:true, force:true, maxRetries:5})
}
