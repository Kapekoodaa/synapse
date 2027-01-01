import {browserCheck} from './browserCheck'
import {homedir} from 'node:os'
import {frameSummary,type Verification,type VisualEvidence} from '../../../packages/shared/src/verification'
import {visualProbe} from './visualProbe'
import {spawn} from 'node:child_process'
import {lstat,stat} from 'node:fs/promises'
import {join} from 'node:path'

export type CheckResult = {status:'passed'|'failed'|'unavailable'; summary:string}
type Command = {name:string; args:string[]; executable?:string; browser?:boolean; playwright?:boolean; frames?:VisualEvidence[]}

// The preview and its dependencies are project code. Only allow known axe
// identifiers in agent feedback. Never include selectors, page content or logs.
const knownRules = new Set([
  'aria-allowed-attr','aria-hidden-focus','aria-input-field-name','aria-required-attr',
  'aria-required-children','aria-required-parent','aria-roles','aria-valid-attr',
  'aria-valid-attr-value','button-name','color-contrast','document-title','duplicate-id-aria',
  'frame-title','html-has-lang','html-lang-valid','image-alt','input-button-name',
  'input-image-alt','label','link-name','meta-viewport','nested-interactive','scrollable-region-focusable',
  'select-name','svg-img-alt','valid-lang',
])

// Only explicit argument vectors, never shell strings or the caller's environment.
// Never give tests a writable checkout or retry outside the sandbox.
async function execute(command:Command, checkout:string, modules:string, signal:AbortSignal):Promise<CheckResult> {
  signal.throwIfAborted()
  const cargo = command.executable==='/usr/bin/cargo'
  return new Promise(resolve => {
    const child = spawn('/usr/bin/bwrap', [
      '--die-with-parent','--unshare-all','--new-session','--clearenv',
      '--ro-bind','/usr','/usr','--ro-bind','/lib','/lib','--ro-bind-try','/lib64','/lib64',
      '--symlink','usr/bin','/bin','--proc','/proc','--dev','/dev','--tmpfs','/tmp',
      '--ro-bind',process.execPath,'/node','--ro-bind',checkout,'/work',
      ...modules?['--ro-bind',modules,'/node_modules']:[],
      ...cargo?['--setenv','CARGO_NET_OFFLINE','true']:[],
      ...command.browser?['--ro-bind',join(homedir(),'.cache/ms-playwright'),'/browsers',
        '--setenv','PLAYWRIGHT_BROWSERS_PATH','/browsers','--ro-bind-try','/etc/fonts','/etc/fonts',
        '--ro-bind-try','/etc/ld.so.cache','/etc/ld.so.cache','--tmpfs','/dev/shm']:[],
      '--chdir','/work',
      '--setenv','HOME','/tmp','--setenv','PATH','/usr/bin','--setenv','NO_COLOR','1',
      command.executable??'/node',...command.args,
    ], {env:{},cwd:'/',stdio:['ignore','pipe','pipe']})
    const cap=command.frames?1800000:32768
    let output = ''
    const read = (data:Buffer) => {
      if (output.length < cap) output += data.toString('utf8').slice(0,cap-output.length)
    }
    child.stdout.on('data',read)
    child.stderr.on('data',read)
    const stop = () => { child.kill('SIGKILL') }
    const timer = setTimeout(stop, (command.playwright||cargo)?600000:90000)
    signal.addEventListener('abort',stop,{once:true})
    child.once('error',()=>resolve({status:'unavailable',summary:command.name+' sandbox unavailable'}))
    child.once('close',code=>{
      clearTimeout(timer)
      signal.removeEventListener('abort',stop)
      let success = code===0
      const count=command.playwright?output.match(/^SYNAPSE_PLAYWRIGHT_PASSED ([1-9]\d{0,6})$/m)?.[1]:undefined
      if(command.playwright&&!count)success=false
      const failed=command.playwright&&output.match(/^SYNAPSE_PLAYWRIGHT_FAILED (\d{1,7}) (\d{1,7}) (\d{1,7})$/m)
      const details=failed?[failed[1]+' failed, '+failed[2]+' skipped, '+failed[3]+' flaky']:
        command.playwright&&output.includes('SYNAPSE_PLAYWRIGHT_MISSING')?['A changed spec did not run.']:[]
      if(command.frames){
        for(const line of output.split('\n')){
          if(!line.startsWith('SYNAPSE_FRAME ')||command.frames.length>=2)continue
          try{
            const {width,height,errors,overflow,violations,image,rules,pageErrors,overflowPx}=JSON.parse(line.slice(14))
            if(!((width===1280&&height===800)||(width===390&&height===844))||!Number.isSafeInteger(errors)||errors<0||
              (violations!==null&&(!Number.isSafeInteger(violations)||violations<0))||typeof overflow!=='boolean'||typeof image!=='string'||image.length>800000||!/^\/9j\/[a-zA-Z0-9+/]+=*$/.test(image))continue
            command.frames.push({width,height,errors,overflow,violations,image,
              pageErrors:Number.isSafeInteger(pageErrors)&&pageErrors>=0&&pageErrors<=errors?pageErrors:undefined,
              overflowPx:Number.isSafeInteger(overflowPx)&&overflowPx>1&&overflow?overflowPx:undefined,
              rules:Array.isArray(rules)&&violations?rules.filter(rule=>knownRules.has(rule)).slice(0,4):[],
            })
          }catch{/* malformed evidence is never accepted */}
        }
        success=success&&new Set(command.frames.map(f=>f.width)).size===2&&command.frames.every(f=>!f.errors&&!f.overflow&&!f.violations)
      }
      const missingPytest=command.name==='pytest'&&code!==0&&/No module named pytest/.test(output)
      const missingCrates=cargo&&!success&&/no matching package named|attempting to make an HTTP request|offline mode was specified|can't checkout .*offline/i.test(output)
      if(missingCrates)details.push('Offline dependencies missing. Vendor dependencies inside the checkout.')
      if(cargo&&!success){
        for(const match of output.matchAll(/^error\[(E\d{4})\]/gm)){
          if(details.length>=6)break
          details.push(match[1])
        }
      }
      const unavailable = missingPytest || missingCrates || code===null || /^bwrap:/m.test(output)
      // Only expose diagnostic codes and line numbers. Test logs may include secrets.
      const codes = [...output.matchAll(/\((\d{1,7}),(\d{1,7})\): error (TS\d{3,6})/g)]
        .slice(0,6).map(m=>m[3]+' at '+m[1]+','+m[2])
      const locations = command.name.startsWith('Changed') && !success
        ? [...output.matchAll(/\.test\.[cm]?[jt]sx?:(\d{1,7}):(\d{1,7})/g)].slice(0,4).map(m=>'at '+m[1]+','+m[2])
        : []
      const status = unavailable ? 'unavailable' : success ? 'passed' : 'failed'
      const evidence=command.frames?.map(f=>f.width+'px '+frameSummary(f))??[]
      if(command.frames&&new Set(command.frames.map(f=>f.width)).size!==2)
        evidence.push('Incomplete screenshots. Check the Vite build, preview startup and Chromium installation.')
      resolve({status,summary:[command.name,status,...count?['('+count+' tests)']:[],...details,...codes,...locations,...evidence].join(' ')})
    })
  })
}

function changedSpecs(paths:string[]){
  return paths.filter(path=>/\.spec\.[cm]?[jt]sx?$/.test(path))
}

async function browserTests(checkout:string,modules:string,signal:AbortSignal,files:string[],full=false){
  if(process.platform!=='linux'||!modules||!(await lstat(join(modules,'@playwright/test/cli.js')).catch(()=>null))?.isFile())
    return {status:'unavailable' as const,summary:'Playwright unavailable. Install @playwright/test and Chromium.'}
  return execute({name:full?'Playwright':'Changed Playwright specs',browser:true,playwright:true,
    args:['-e',browserCheck,'--',full?'full':'changed',...files]},checkout,modules,signal)
}

export async function milestoneChecks(root:string, checkout:string, paths:string[], signal:AbortSignal,fullBrowser=false):Promise<CheckResult> {
  const modules = join(root,'node_modules')
  const specs=changedSpecs(paths)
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
  if(specs.length&&!fullBrowser&&results.every(r=>r.status==='passed')){
    results.push(await browserTests(checkout,modules,signal,specs))
    signal.throwIfAborted()
  }
  return {
    status:results.some(r=>r.status==='unavailable') ? 'unavailable' : results.some(r=>r.status==='failed') ? 'failed' : 'passed',
    summary:results.map(r=>r.summary).join('. ') + (tests.length ? '.' : '. No changed unit tests selected.'),
  }
}

export function customArgs(value:string){
  const words=value.trim().split(/\s+/)
  if(words.length<2||words.length>24||!['node','python3','cargo'].includes(words[0])||
    words.some(arg=>!/^[-a-zA-Z0-9_./:=]+$/.test(arg)||arg.startsWith('/')||arg.includes('..')))return
  const [tool,...args]=words
  return {executable:tool==='node'?'/node':'/usr/bin/'+tool,args}
}

// Cargo has no access to the user's config, credentials or registry. All
// dependencies must be local to the checkout, including any vendor directory.
const cargoArgs=['--workspace','--locked','--offline','--target-dir','/tmp/target']
const rustChecks={
  rustFmt:{name:'Cargo fmt',args:['fmt','--all','--','--check'],tools:['cargo-fmt','rustfmt']},
  rustBuild:{name:'Cargo build',args:['build',...cargoArgs],tools:['rustc']},
  rustClippy:{name:'Cargo clippy',args:['clippy',...cargoArgs,'--all-targets','--','-D','warnings'],tools:['rustc','cargo-clippy','clippy-driver']},
  rust:{name:'Cargo test',args:['test',...cargoArgs],tools:['rustc']},
}

function isRustCheck(tool:Verification):tool is keyof typeof rustChecks{
  return Object.hasOwn(rustChecks,tool)
}

async function rustCheck(key:keyof typeof rustChecks,checkout:string,signal:AbortSignal):Promise<CheckResult>{
  signal.throwIfAborted()
  const {name,args,tools}=rustChecks[key]
  const unavailable=(reason:string):CheckResult=>({status:'unavailable',summary:name+' unavailable. '+reason})
  if(process.platform!=='linux')return unavailable('Requires Linux and bubblewrap.')
  for(const file of key==='rustFmt'?['Cargo.toml']:['Cargo.toml','Cargo.lock']){
    if(!(await lstat(join(checkout,file)).catch(()=>null))?.isFile())return unavailable('Requires '+file+' at the project root.')
  }
  for(const tool of ['cargo',...tools]){
    if(!(await stat('/usr/bin/'+tool).catch(()=>null))?.isFile())return unavailable('Requires /usr/bin/'+tool+'.')
  }
  return execute({name,args,executable:'/usr/bin/cargo'},checkout,'',signal)
}

export async function verifySelection(root:string, checkout:string, paths:string[],signal:AbortSignal,
  tools:Verification[]=['typescript'],custom='',frames:VisualEvidence[]=[]):Promise<CheckResult>{
  if(!tools.length)return {status:'unavailable',summary:'Choose a verification tool.'}
  const modules=join(root,'node_modules')
  const installed=(await lstat(modules).catch(()=>null))?.isDirectory()
  const results:CheckResult[]=[]
  for(const tool of tools){
    if(tool==='typescript'){results.push(await milestoneChecks(root,checkout,paths,signal,tools.includes('playwright')));continue}
    if(tool==='playwright'){results.push(await browserTests(checkout,installed?modules:'',signal,changedSpecs(paths),true));signal.throwIfAborted();continue}
    if(isRustCheck(tool)){
      results.push(await rustCheck(tool,checkout,signal))
      signal.throwIfAborted()
      continue
    }
    const source=paths.filter(path=>/\.[cm]?[jt]sx?$/.test(path)).map(p=>'./'+p)
    const commands:Record<Exclude<Verification,'typescript'|'playwright'|keyof typeof rustChecks>,Command|undefined>={
      eslint:source.length?{name:'ESLint',args:['/node_modules/eslint/bin/eslint.js',...source]}:undefined,
      vite:{name:'Vite build',args:['/node_modules/vite/bin/vite.js','build','--configLoader','native','--outDir','/tmp/build']},
      python:{name:'pytest',executable:'/usr/bin/python3',args:['-B','-m','pytest','-q','-p','no:cacheprovider']},
      visual:{name:'Visual check',browser:true,frames,args:['-e',visualProbe]},
      custom:customArgs(custom)?{name:'Custom check',...customArgs(custom)!}:undefined,
    }
    const command=commands[tool]
    const needsModules=['eslint','vite','visual'].includes(tool)
    const required=tool==='visual'?['vite/dist/node/index.js','@playwright/test/package.json']:command?.args.slice(0,1)??[]
    const available=!needsModules||installed&&(await Promise.all(required.map(file=>
      lstat(join(modules,file.replace(/^\/node_modules\//,''))).then(stat=>stat.isFile(),()=>false)))).every(Boolean)
    if(!command||process.platform!=='linux'||!available){
      results.push({status:'unavailable',summary:tool+' unavailable'})
    }else results.push(await execute(command,checkout,installed?modules:'',signal))
    signal.throwIfAborted()
  }
  return {status:results.some(r=>r.status==='failed')?'failed':results.some(r=>r.status==='unavailable')?'unavailable':'passed',
    summary:results.map(r=>r.summary).join(' ').slice(0,800)}
}
