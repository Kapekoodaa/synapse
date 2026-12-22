import type {ChildProcess} from 'node:child_process'
import {rm, writeFile} from 'node:fs/promises'
import {isAbsolute, join} from 'node:path'

const STOP_MS = 5000

// Use the same allowlist in every subprocess. Never write prompts, tool
// arguments, or full protocol messages to disk, even in a disposable profile.
export const protocolLog = String.raw`
function log({id, method, params, result}) {
  const file = process.env.CODEX_STUB_LOG
  if (!file) return
  const {threadId, cwd, sandbox, approvalPolicy} = params || {}
  const item = {id, method, params:{threadId, cwd, sandbox, approvalPolicy}, result:{decision:result?.decision}}
  require('node:fs').appendFileSync(file, JSON.stringify(item)+'\n')
}
`

export function jsonLiteral(value: string): string {
  return JSON.stringify(value)
}

export async function writeCodexStub(dir: string, source: string): Promise<string> {
  const stub = join(dir, 'codex.cjs')
  if (!isAbsolute(stub) || !stub.toLowerCase().endsWith('.cjs')) {
    throw new Error('Codex stub path must be an absolute .cjs file')
  }
  const body = source.endsWith('\n') ? source : source + '\n'
  await writeFile(stub, body, {encoding: 'utf8'})
  return stub
}

export function codexServerEnv(input: {
  home: string
  stub: string
  logPath: string
  extra?: Record<string, string>
}): NodeJS.ProcessEnv {
  if (!isAbsolute(input.stub) || !input.stub.toLowerCase().endsWith('.cjs')) {
    throw new Error('SYNAPSE_CODEX must be an absolute .cjs path')
  }
  return {
    ...process.env,
    ...input.extra,
    SYNAPSE_HOME: input.home,
    SYNAPSE_PORT: '0',
    SYNAPSE_CODEX: input.stub,
    CODEX_STUB_LOG: input.logPath,
  }
}

export async function stopChild(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>(resolve => {
    const timer = setTimeout(() => child.kill('SIGKILL'), STOP_MS)
    child.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
    child.kill('SIGTERM')
  })
}

export async function removeTree(path: string): Promise<void> {
  if (!path) return
  await rm(path, {recursive: true, force: true, maxRetries: 8, retryDelay: 50})
}
