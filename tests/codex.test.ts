import {chmod,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {runCodex} from '../apps/server/src/codex'
import {protocolLog} from './codex-fixture'
import {discover} from '../apps/server/src/discover'
import type {Hooks,Job,Project,Session} from '../packages/shared/src/model'

interface ClientMsg{id?:number|string;method?:string;params?:{threadId?:string;sandbox?:string;approvalPolicy?:string;cwd?:string};result?:{decision?:string}}
const LISTED='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const STUB=`'use strict'
const {spawn}=require('node:child_process')
const {createInterface}=require('node:readline')
const {writeFileSync}=require('node:fs')
const mode=process.env.CODEX_STUB_MODE||'ok'
const readyFile=process.env.CODEX_STUB_READY
const pidFile=process.env.CODEX_STUB_PID
const replyThread=process.env.CODEX_STUB_REPLY_THREAD||'thr-1'
if(pidFile)writeFileSync(pidFile,String(process.pid))
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n')
${protocolLog}
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);log(m)
  if ((m.method==='thread/start'||m.method==='thread/resume') && m.params.model!=='m') {
    send({id:2,error:{message:'Unexpected model'}})
    return
  }
  if(m.method==='initialize')send({id:1})
  else if(m.method==='thread/start'||m.method==='thread/resume')send({id:2,result:{thread:{id:replyThread}}})
  else if(m.method==='thread/list')send({id:2,result:{data:[{id:'${LISTED}',cwd:(m.params&&m.params.cwd)||'',updatedAt:42,name:'Saved'}]}})
  else if(m.method==='turn/start'){
    send({id:3,result:{turn:{id:'turn-1'}}})
    if(mode==='command'){
      const tool=process.env.CODEX_STUB_TOOL
      const marker=process.env.CODEX_STUB_MARKER
      if(tool&&marker&&readyFile)spawn(process.execPath,[tool,marker,readyFile],{stdio:'ignore',shell:false,windowsHide:true})
      return
    }
    if(readyFile)writeFileSync(readyFile,'1')
    if(mode==='hang')return
    if(mode==='approval'){send({id:99,method:'item/commandExecution/requestApproval',params:{command:'echo hi',reason:'Need approval'}});return}
    send({method:'item/agentMessage/delta',params:{itemId:'a1',delta:'Hi'}})
    send({method:'item/completed',params:{item:{id:'a1',type:'agentMessage',text:'Hi there'}}})
    send({method:'turn/diff/updated',params:{diff:'diff --git a/f b/f'}})
    send({method:'turn/completed',params:{turn:{status:'completed'}}})
  }else if(m.id===99&&m.result)send({method:'turn/completed',params:{turn:{status:'completed'}}})
  else if(m.method==='turn/interrupt')send({method:'turn/completed',params:{turn:{status:'interrupted'}}})
})
`
const TOOL=`'use strict'
const {appendFileSync,writeFileSync}=require('node:fs')
const marker=process.argv[2]
const ready=process.argv[3]
const until=Date.now()+20000
if(process.platform!=='win32')process.on('SIGTERM',()=>{})
const beat=()=>{
  if(Date.now()>until)process.exit(0)
  try{appendFileSync(marker,'.')}catch{process.exit(0)}
}
beat()
writeFileSync(ready,'1')
setInterval(beat,40)
`
let dir='',stub='',tool='',logPath='',readyPath='',pidPath='',markerPath=''
const project=(root:string):Project=>({id:'p1',name:'P',root,vault:root,description:'',remote:'',remotePath:''})
const session=(over:Partial<Session>={}):Session=>({id:'s1',projectId:'p1',title:'T',provider:'codex',model:'m',externalId:'',status:'running',context:[],updated:0,writable:true,location:'',...over})
function hooks(permission=async()=>false){
  const messages:string[]=[],streams:string[]=[],events:{type:string;text:string}[]=[],ids:string[]=[]
  const h:Hooks={message:t=>{messages.push(t)},stream:t=>{streams.push(t)},event:(type,text)=>{events.push({type,text})},identify:id=>{ids.push(id)},permission}
  return {h,messages,streams,events,ids}
}
function job(over:Partial<Job>&Pick<Job,'hooks'|'signal'>):Job{
  return {session:session(),project:project(dir),prompt:'hello',...over}
}
async function readLog():Promise<ClientMsg[]>{
  const raw=await readFile(logPath,'utf8').catch(()=>'')
  return raw.split('\n').filter(Boolean).map(line=>JSON.parse(line) as ClientMsg)
}
async function waitUntil(check:()=>Promise<boolean>,ms:number,message:string){
  const start=Date.now()
  while(Date.now()-start<ms){if(await check())return;await new Promise(r=>setTimeout(r,20))}
  throw new Error(message)
}
async function waitReady(ms=5000){
  await waitUntil(async()=>{try{await readFile(readyPath);return true}catch{return false}},ms,'stub did not start turn')
}
async function readMarker(){
  return (await readFile(markerPath,'utf8').catch(()=>'')).trim()
}
async function stubPid(){
  return Number(await readFile(pidPath,'utf8'))
}
function processAlive(pid:number){
  try{process.kill(pid,0);return true}catch{return false}
}
async function withUnhandled(run:()=>Promise<void>){
  const rejections:unknown[]=[]
  const onReject=(reason:unknown)=>{rejections.push(reason)}
  process.on('unhandledRejection',onReject)
  try{
    await run()
    await new Promise(r=>setTimeout(r,40))
    expect(rejections).toEqual([])
  }finally{process.off('unhandledRejection',onReject)}
}
beforeEach(async()=>{
  dir=await mkdtemp(join(tmpdir(),'codex-stub-'))
  stub=join(dir,'codex-stub.cjs');tool=join(dir,'tool.cjs');logPath=join(dir,'in.jsonl');readyPath=join(dir,'ready');pidPath=join(dir,'pid');markerPath=join(dir,'marker')
  await writeFile(stub,STUB);await writeFile(tool,TOOL);await chmod(stub,0o755)
  vi.stubEnv('SYNAPSE_CODEX',stub);vi.stubEnv('CODEX_STUB_LOG',logPath);vi.stubEnv('CODEX_STUB_READY',readyPath)
  vi.stubEnv('CODEX_STUB_PID',pidPath);vi.stubEnv('CODEX_STUB_TOOL',tool);vi.stubEnv('CODEX_STUB_MARKER',markerPath)
  vi.stubEnv('CODEX_STUB_MODE','ok');vi.stubEnv('CODEX_STUB_REPLY_THREAD','thr-1')
})
afterEach(async()=>{vi.unstubAllEnvs();if(dir)await rm(dir,{recursive:true,force:true,maxRetries:12,retryDelay:50});dir=''})
describe('runCodex protocol',()=>{
  it('initializes a new thread and starts a turn',async()=>{
    const {h,ids}=hooks()
    await runCodex(job({hooks:h,signal:new AbortController().signal}))
    const log=await readLog()
    expect(log[0]).toMatchObject({id:1,method:'initialize'})
    expect(log.some(m=>m.method==='initialized')).toBe(true)
    const start=log.find(m=>m.method==='thread/start')
    expect(start?.params).toMatchObject({cwd:dir,approvalPolicy:'on-request',sandbox:'workspace-write'})
    expect(log.some(m=>m.method==='turn/start')).toBe(true)
    expect(ids).toEqual(['thr-1'])
  },10000)
  it('resumes a follow-up with the exact conversation id',async()=>{
    vi.stubEnv('CODEX_STUB_REPLY_THREAD','thr-keep')
    const {h,ids}=hooks()
    await runCodex(job({hooks:h,signal:new AbortController().signal,session:session({externalId:'thr-keep'})}))
    const log=await readLog()
    expect(log.find(m=>m.method==='thread/resume')?.params?.threadId).toBe('thr-keep')
    expect(log.find(m=>m.method==='turn/start')?.params?.threadId).toBe('thr-keep')
    expect(ids).toEqual(['thr-keep'])
  },10000)
  it('refuses a turn when the resumed id does not match',async()=>{
    vi.stubEnv('CODEX_STUB_REPLY_THREAD','thr-other')
    const {h}=hooks()
    await expect(runCodex(job({hooks:h,signal:new AbortController().signal,session:session({externalId:'thr-keep'})}))).rejects.toThrow('Unexpected Codex conversation ID')
    expect((await readLog()).some(m=>m.method==='turn/start')).toBe(false)
  },10000)
  it('resumes a read-only follow-up with the read-only sandbox',async()=>{
    vi.stubEnv('CODEX_STUB_REPLY_THREAD','thr-keep')
    const {h}=hooks()
    await runCodex(job({hooks:h,signal:new AbortController().signal,session:session({externalId:'thr-keep',writable:false})}))
    expect((await readLog()).find(m=>m.method==='thread/resume')?.params?.sandbox).toBe('read-only')
  },10000)
  it('declines an approval request when permission is refused',async()=>{
    vi.stubEnv('CODEX_STUB_MODE','approval')
    const {h}=hooks(async()=>false)
    await runCodex(job({hooks:h,signal:new AbortController().signal}))
    expect((await readLog()).find(m=>m.id===99)?.result?.decision).toBe('decline')
  },10000)
  it('streams text, records the final message, and emits the diff',async()=>{
    const {h,messages,streams,events}=hooks()
    await runCodex(job({hooks:h,signal:new AbortController().signal}))
    expect(streams).toEqual(['Hi'])
    expect(messages).toEqual(['Hi there'])
    expect(events).toContainEqual({type:'diff',text:'diff --git a/f b/f'})
  },10000)
  it('stops an in-flight turn and interrupts when possible',async()=>{
    vi.stubEnv('CODEX_STUB_MODE','hang')
    const ac=new AbortController()
    const {h}=hooks()
    const pending=runCodex(job({hooks:h,signal:ac.signal}))
    try{
      await waitReady()
      await new Promise(r=>setTimeout(r,80))
      ac.abort()
      await expect(pending).rejects.toThrow('Stopped')
      expect((await readLog()).some(m=>m.method==='turn/interrupt')).toBe(true)
    }catch(error){
      ac.abort()
      await pending.catch(()=>{})
      throw error
    }
  },10000)
  it('cleans up the stub process after a completed turn',async()=>{
    const {h}=hooks()
    await runCodex(job({hooks:h,signal:new AbortController().signal}))
    const pid=await stubPid()
    expect(pid).toBeGreaterThan(0)
    expect(processAlive(pid)).toBe(false)
  },10000)
  it('cleans up the stub process after cancellation',async()=>{
    vi.stubEnv('CODEX_STUB_MODE','hang')
    const ac=new AbortController()
    const {h}=hooks()
    const pending=runCodex(job({hooks:h,signal:ac.signal}))
    await waitReady()
    const pid=await stubPid()
    ac.abort()
    await expect(pending).rejects.toThrow('Stopped')
    expect(processAlive(pid)).toBe(false)
  },10000)
  it('stops a running command tool only after it cannot continue',async()=>{
    vi.stubEnv('CODEX_STUB_MODE','command')
    const ac=new AbortController()
    const {h}=hooks()
    const pending=runCodex(job({hooks:h,signal:ac.signal}))
    try{
      await waitReady(8000)
      const started=await readMarker()
      expect(started).not.toBe('')
      await waitUntil(async()=>{const value=await readMarker();return value!==''&&value!==started},8000,'tool did not keep working')
      ac.abort()
      await expect(pending).rejects.toThrow('Stopped')
      expect((await readLog()).some(m=>m.method==='turn/interrupt')).toBe(true)
      const frozen=await readMarker()
      expect(frozen).not.toBe('')
      await new Promise(r=>setTimeout(r,400))
      expect(await readMarker()).toBe(frozen)
    }catch(error){
      ac.abort()
      await pending.catch(()=>{})
      throw error
    }
  },20000)
  it('fails cleanly when the configured Codex binary is missing',async()=>{
    await withUnhandled(async()=>{
      vi.stubEnv('SYNAPSE_CODEX',join(dir,'missing-codex'))
      const {h}=hooks()
      await expect(runCodex(job({hooks:h,signal:new AbortController().signal}))).rejects.toThrow()
    })
  },10000)
  it('fails cleanly when the configured .cjs fixture is missing',async()=>{
    await withUnhandled(async()=>{
      vi.stubEnv('SYNAPSE_CODEX',join(dir,'missing-codex.cjs'))
      const {h}=hooks()
      await expect(runCodex(job({hooks:h,signal:new AbortController().signal}))).rejects.toThrow()
    })
  },10000)
  it('does not launch a .cmd Codex shim',async()=>{
    await withUnhandled(async()=>{
      const cmd=join(dir,'codex.cmd')
      await writeFile(cmd,'@echo off\r\n')
      vi.stubEnv('SYNAPSE_CODEX',cmd)
      const {h}=hooks()
      await expect(runCodex(job({hooks:h,signal:new AbortController().signal}))).rejects.toThrow('Install Codex and sign in first.')
    })
  },10000)
})
describe('discover Codex launch',()=>{
  it('lists saved threads through the absolute .cjs fixture',async()=>{
    const threads=await discover(project(dir),'codex')
    expect(threads).toEqual([{externalId:LISTED,title:'Saved',updated:42000,active:false}])
    const log=await readLog()
    expect(log.some(m=>m.method==='thread/list')).toBe(true)
    expect(log.find(m=>m.method==='thread/list')?.params?.cwd).toBe(dir)
  },10000)
  it('fails cleanly when listing cannot spawn Codex',async()=>{
    await withUnhandled(async()=>{
      vi.stubEnv('SYNAPSE_CODEX',join(dir,'missing-codex'))
      await expect(discover(project(dir),'codex')).rejects.toThrow('Install Codex and sign in first.')
    })
  },10000)
})
