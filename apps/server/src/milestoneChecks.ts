import {spawn} from 'node:child_process'
import {lstat} from 'node:fs/promises'
import {join} from 'node:path'

export type CheckResult = {status:'passed'|'failed'|'unavailable'; summary:string}
type Command = {name:string; args:string[]}

// Run fixed tools only. Never run package scripts, pass the caller's environment,
// give tests a writable checkout or retry outside the sandbox.
async function execute(command:Command, checkout:string, modules:string, signal:AbortSignal):Promise<CheckResult> {
  signal.throwIfAborted()
  return new Promise(resolve => {
    const child = spawn('/usr/bin/bwrap', [
      '--die-with-parent','--unshare-all','--new-session','--clearenv',
      '--ro-bind','/usr','/usr','--ro-bind','/lib','/lib','--ro-bind-try','/lib64','/lib64',
      '--symlink','usr/bin','/bin','--proc','/proc','--dev','/dev','--tmpfs','/tmp',
      '--ro-bind',process.execPath,'/node','--ro-bind',checkout,'/work',
      '--ro-bind',modules,'/node_modules','--chdir','/work',
      '--setenv','HOME','/tmp','--setenv','PATH','/usr/bin','--setenv','NO_COLOR','1',
      '/node',...command.args,
    ], {env:{},cwd:'/',stdio:['ignore','pipe','pipe']})
    let output = ''
    const read = (data:Buffer) => {
      if (output.length < 32768) output += data.toString('utf8').slice(0,32768-output.length)
    }
    child.stdout.on('data',read)
    child.stderr.on('data',read)
    const stop = () => { child.kill('SIGKILL') }
    const timer = setTimeout(stop, 90000)
    signal.addEventListener('abort',stop,{once:true})
    child.once('error',()=>resolve({status:'unavailable',summary:command.name+' sandbox unavailable'}))
    child.once('close',code=>{
      clearTimeout(timer)
      signal.removeEventListener('abort',stop)
      const success = code===0
      const unavailable = code===null || /^bwrap:/m.test(output)
      // Only expose diagnostic codes and line numbers. Test logs may include secrets.
      const codes = [...output.matchAll(/\((\d{1,7}),(\d{1,7})\): error (TS\d{3,6})/g)]
        .slice(0,6).map(m=>m[3]+' at '+m[1]+','+m[2])
      const locations = command.name.startsWith('Changed') && !success
        ? [...output.matchAll(/\.test\.[cm]?[jt]sx?:(\d{1,7}):(\d{1,7})/g)].slice(0,4).map(m=>'at '+m[1]+','+m[2])
        : []
      const status = unavailable ? 'unavailable' : success ? 'passed' : 'failed'
      resolve({status,summary:[command.name,status,...codes,...locations].join(' ')})
    })
  })
}

export async function milestoneChecks(root:string, checkout:string, paths:string[], signal:AbortSignal):Promise<CheckResult> {
  const modules = join(root,'node_modules')
  const tests = paths.filter(path=>/\.test\.[cm]?[jt]sx?$/.test(path))
  const unavailable:CheckResult = {status:'unavailable',summary:'Checks unavailable. Requires Linux, bubblewrap, local TypeScript, tsconfig.json and Vitest for changed unit tests.'}
  if (process.platform !== 'linux' || !(await lstat(modules).catch(()=>null))?.isDirectory() ||
      !(await lstat(join(checkout,'tsconfig.json')).catch(()=>null))?.isFile() ||
      !(await lstat(join(modules,'typescript/bin/tsc')).catch(()=>null))?.isFile() ||
      (tests.length && !(await lstat(join(modules,'vitest/vitest.mjs')).catch(()=>null))?.isFile())) return unavailable
  const commands:Command[] = [{name:'TypeScript',args:['/node_modules/typescript/bin/tsc','--noEmit','--pretty','false']}]
  if (tests.length) commands.push({name:'Changed Vitest files ('+tests.length+')',args:[
    '/node_modules/vitest/vitest.mjs','run','--configLoader','native','--no-cache','--maxWorkers=1',...tests.map(path=>'./'+path),
  ]})
  const results:CheckResult[] = []
  for (const command of commands) {
    results.push(await execute(command,checkout,modules,signal))
    signal.throwIfAborted()
  }
  return {
    status:results.some(r=>r.status==='unavailable') ? 'unavailable' : results.some(r=>r.status==='failed') ? 'failed' : 'passed',
    summary:results.map(r=>r.summary).join('. ') + (tests.length ? '.' : '. No changed unit tests selected.'),
  }
}
