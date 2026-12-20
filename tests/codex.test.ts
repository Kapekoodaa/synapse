import {chmod,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {runCodex} from '../apps/server/src/codex'
import type {Hooks,Job,Project,Session} from '../packages/shared/src/model'

interface ClientMsg{id?:number|string;method?:string;params?:{threadId?:string;sandbox?:string;approvalPolicy?:string;cwd?:string};result?:{decision?:string}}
const STUB=`#!/usr/bin/env node
'use strict'
const {createInterface}=require('node:readline')
const {appendFileSync,writeFileSync}=require('node:fs')
const mode=process.env.CODEX_STUB_MODE||'ok'
const logFile=process.env.CODEX_STUB_LOG
const readyFile=process.env.CODEX_STUB_READY
const replyThread=process.env.CODEX_STUB_REPLY_THREAD||'thr-1'
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n')
const log=o=>{if(logFile)appendFileSync(logFile,JSON.stringify(o)+'\\n')}
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);log(m)
  if(m.method==='initialize')send({id:1})
  else if(m.method==='thread/start'||m.method==='thread/resume')send({id:2,result:{thread:{id:replyThread}}})
  else if(m.method==='turn/start'){
    send({id:3,result:{turn:{id:'turn-1'}}})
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
let dir='',stub='',logPath='',readyPath=''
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
async function waitReady(ms=5000){
  const start=Date.now()
  while(Date.now()-start<ms){try{await readFile(readyPath);return}catch{await new Promise(r=>setTimeout(r,20))}}
  throw new Error('stub did not start turn')
}
beforeEach(async()=>{
  dir=await mkdtemp(join(tmpdir(),'codex-stub-'))
  stub=join(dir,'codex-stub');logPath=join(dir,'in.jsonl');readyPath=join(dir,'ready')
  await writeFile(stub,STUB);await chmod(stub,0o755)
  vi.stubEnv('SYNAPSE_CODEX',stub);vi.stubEnv('CODEX_STUB_LOG',logPath);vi.stubEnv('CODEX_STUB_READY',readyPath)
  vi.stubEnv('CODEX_STUB_MODE','ok');vi.stubEnv('CODEX_STUB_REPLY_THREAD','thr-1')
})
afterEach(async()=>{vi.unstubAllEnvs();if(dir)await rm(dir,{recursive:true,force:true});dir=''})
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
    await waitReady()
    await new Promise(r=>setTimeout(r,80))
    ac.abort()
    await expect(pending).rejects.toThrow('Stopped')
    expect((await readLog()).some(m=>m.method==='turn/interrupt')).toBe(true)
  },10000)
})
