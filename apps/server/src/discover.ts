import { execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { posix } from 'node:path'
import { promisify } from 'node:util'
import type { LinkProvider, Project, SavedThread } from '../../../packages/shared/src/model'
import { openCodeCommand } from './cli'
import { spawnCodexAppServer } from './codexCommand'
import { stopProviderProcess } from './providerProcess'
import { redact } from './redact'

const execute = promisify(execFile)
const timeout = 20000
const limit = 100
const codexId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const openCodeId = /^ses_[A-Za-z0-9_-]+$/

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Providers may include other directories from the same Git repository.
export function parseThreads(provider: LinkProvider, directory: string, rows: unknown): SavedThread[] {
  if (!Array.isArray(rows)) throw new Error('The provider returned an unsupported session list.')
  const codex = provider === 'codex'
  const ids = new Set<string>()
  const results: SavedThread[] = []
  for (const row of rows) {
    if (!record(row) || row.ephemeral || (codex ? row.cwd : row.directory) !== directory) continue
    const id = row.id
    if (typeof id !== 'string' || id.length > 128 || !(codex ? codexId : openCodeId).test(id) || ids.has(id)) continue
    const timestamp = codex ? row.updatedAt : row.updated
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) continue
    const name = codex ? row.name : row.title
    const title = typeof name === 'string' ? redact(name).trim().split('\n')[0].slice(0, 100) : ''
    ids.add(id)
    results.push({
      externalId: id,
      title: title || (codex ? 'Codex' : 'OpenCode') + ' · ' + id.slice(-8),
      updated: timestamp * (codex ? 1000 : 1),
      active: record(row.status) && row.status.type === 'active',
    })
  }
  return results.sort((a,b) => b.updated - a.updated).slice(0, limit)
}

// One read-only request per temporary app server. Never start or resume a thread here.
export async function readCodex(directory: string, method: 'thread/list' | 'account/rateLimits/read') {
  const child = spawnCodexAppServer(directory, ['pipe','pipe','ignore'])
  const stdin = child.stdin
  const stdout = child.stdout
  if (!stdin || !stdout) {
    await stopProviderProcess(child, 250)
    throw new Error('Could not list Codex threads. Check Codex sign-in and the project folder.')
  }
  const lines = createInterface({input:stdout})
  const stop = () => lines.close()
  const timer = setTimeout(stop, timeout)
  child.on('error', stop)
  stdin.on('error', stop)
  stdout.on('error', stop)
  const send = (message: object) => { if (stdin.writable) stdin.write(JSON.stringify(message) + '\n') }
  try {
    send({id:1,method:'initialize',params:{clientInfo:{name:'synapse',title:'Synapse',version:'0.1.0'}}})
    for await (const line of lines) {
      const message: unknown = JSON.parse(line)
      if (!record(message) || message.method) continue
      if (message.error) break
      if (message.id === 1) {
        send({method:'initialized'})
        send({id:2,method,params:method==='thread/list'?{
          cwd: directory, archived:false, currentAccountOnly:true,
          sourceKinds:['cli','vscode','exec','appServer'], limit,
        }:undefined})
      }
      if (message.id === 2 && record(message.result)) return message.result
    }
  } catch {
    // Drop raw provider output. Only display the non-sensitive diagnostic below.
  } finally {
    clearTimeout(timer)
    lines.close()
    await stopProviderProcess(child, 250)
  }
  throw new Error('Could not list Codex threads. Check Codex sign-in and the project folder.')
}

export async function discover(project: Project, provider: LinkProvider): Promise<SavedThread[]> {
  if (provider === 'codex') {
    if (project.remote) throw new Error('Codex is available for local projects only.')
    return parseThreads('codex',project.root,(await readCodex(project.root,'thread/list')).data)
  }
  const {file,args} = openCodeCommand(project,['session','list','--format','json','--max-count',String(limit)])
  try {
    const {stdout} = await execute(file,args,{cwd:project.root,timeout,maxBuffer:2*1024*1024,windowsHide:true,shell:false})
    const directory = project.remote ? posix.resolve(project.remotePath) : project.root
    return parseThreads(provider,directory,JSON.parse(stdout))
  } catch {
    throw new Error(project.remote
      ? 'Could not list remote sessions. Check the SSH key, host, project path and OpenCode installation.'
      : 'Could not list sessions. Check the OpenCode installation and project folder.')
  }
}
