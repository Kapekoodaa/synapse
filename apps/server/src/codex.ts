import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Job } from '../../../packages/shared/src/model'

interface Message {
  id?:number|string
  method?:string
  result?: {thread?:{id:string}, turn?:{id:string}}
  error?:{message:string}
  params?:{
    item?:{id:string;type:string;status?:string;text?:string;command?:string;changes?:{path:string}[];tool?:string}
    turn?:{status:string;error?:{message:string}}
    command?:string;reason?:string;delta?:string;itemId?:string;diff?:string
  }
}

// Run a separate app-server per active turn. Closing the process never deletes the provider's thread.
export async function runCodex({hooks,session,project,signal,prompt}:Job){
  signal.throwIfAborted()
  const child=spawn(process.env.SYNAPSE_CODEX || 'codex',['app-server'],{
    cwd:project.root,stdio:['pipe','pipe','pipe']
  })
  let stderr=''
  let interruptDeadline:ReturnType<typeof setTimeout>|undefined
  const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()))
  let complete=false
  let turnId=''
  let threadId=session.externalId
  let retries=0
  const resume=()=>send({id:2,method:"thread/resume",params:{threadId,cwd:project.root,approvalPolicy:"on-request",sandbox:session.writable?"workspace-write":"read-only"}})
  child.stderr.on('data',data=>{stderr=(stderr+data).slice(-600)})
  const lines=createInterface({input:child.stdout})
  let failure:Error|undefined
  const fail=(e:Error)=>{failure=e;lines.close()}
  child.once('error',fail)
  child.stdin.on('error',fail)
  function send(message:object){
    if(child.stdin.writable)child.stdin.write(JSON.stringify(message)+'\n')
  }
  const startup=setTimeout(()=>fail(new Error('Codex did not start in time. Check codex login status.')),45000)
  const cancel=()=>{
    if(turnId)send({id:4,method:'turn/interrupt',params:{threadId,turnId}})
    if(!threadId)return fail(new Error('Stopped'))
    interruptDeadline=setTimeout(()=>fail(new Error('Stopped')),900)
  }
  signal.addEventListener('abort',cancel,{once:true})
  const partial=new Map<string,string>()
  send({id:1,method:'initialize',params:{clientInfo:{name:'synapse',title:'Synapse',version:'0.1.0'}}})
  try{
    for await(const line of lines){
      const m:Message=JSON.parse(line)
      if(signal.aborted){
        if(!m.method && m.id===3 && m.result?.turn?.id)send({id:4,method:'turn/interrupt',params:{threadId,turnId:m.result.turn.id}})
        if(m.method==='turn/completed'||m.error) throw new Error('Stopped')
        continue
      }
      if(m.id===2&&m.error?.message.includes("already has an active writer")&&retries++<4){
        await new Promise(resolve=>setTimeout(resolve,750))
        if(!signal.aborted)resume()
        continue
      }
      if(m.error)throw new Error(m.error.message)
      const args=m.params??{}
      if(!m.method){
        if(m.id===1){
          send({method:'initialized'})
          const config={cwd:project.root,approvalPolicy:'on-request',sandbox:session.writable?'workspace-write':'read-only'}
          send(threadId?{id:2,method:'thread/resume',params:{...config,threadId}}:{id:2,method:'thread/start',params:config})
        }
        if(m.id===2){
          const id=m.result?.thread?.id
          if(!id||(threadId&&id!==threadId)) throw new Error('Unexpected Codex conversation ID')
          threadId=id
          hooks.identify(id)
          send({id:3,method:'turn/start',params:{threadId,input:[{type:'text',text:prompt,text_elements:[]}]}})
        }
        if(m.id===3){
          clearTimeout(startup)
          turnId=m.result?.turn?.id??''
        }
        continue
      }
      if(m.id!==undefined){
        if(m.method==='item/commandExecution/requestApproval'||m.method==='item/fileChange/requestApproval'){
          const description=[args.reason,args.command].filter(Boolean).join('\n')||'Allow this operation on project files?'
          const allowed=await Promise.race([hooks.permission(description),exited.then(()=>{throw new Error('Codex exited while waiting for permission.')})])
          send({id:m.id,result:{decision:allowed?'accept':'decline'}})
        }else{
          hooks.event('info','Unsupported provider request declined: '+m.method)
          send({id:m.id,error:{code:-32601,message:'Unsupported request'}})
        }
        continue
      }
      const item=args.item
      if(m.method==='item/started'&&item){
        if(item.type==='commandExecution')hooks.event('tool',(item.command||'Command').slice(0,600))
        if(item.type==='fileChange')hooks.event('tool','Editing project files')
        if(item.type==='mcpToolCall')hooks.event('tool',item.tool||'Tool call')
      }
      if(m.method==='item/agentMessage/delta'&&args.itemId&&args.delta){
        const text=(partial.get(args.itemId)||'')+args.delta
        partial.set(args.itemId,text)
        hooks.stream(text)
      }
      if(m.method==='item/completed'&&item){
        if(item.type==='agentMessage'){
          const text=item.text||partial.get(item.id)
          if(text)hooks.message(text)
          partial.delete(item.id)
        }
        if(item.type==='fileChange' && item.status==='completed')for(const c of item.changes||[]){
          hooks.changed?.(c.path)
          hooks.event('tool','Changed '+c.path)
        }
      }
      if(m.method==='turn/diff/updated'&&args.diff)hooks.event('diff',args.diff)
      if(m.method==='turn/completed'){
        if(args.turn?.status!=='completed')throw new Error(args.turn?.error?.message||'Codex turn interrupted')
        complete=true
        break
      }
    }
    if(signal.aborted)throw new Error('Stopped')
    if(!complete)throw failure||new Error(stderr.trim()||'Codex disconnected before the response finished')
  }finally{
    clearTimeout(startup)
    clearTimeout(interruptDeadline)
    signal.removeEventListener('abort',cancel)
    lines.close()
    child.stdin.end()
    if(child.pid && child.exitCode===null && child.signalCode===null){
      await new Promise<void>(resolve=>{
        const kill=setTimeout(()=>child.kill('SIGTERM'),500)
        const deadline=setTimeout(()=>{child.kill('SIGKILL');resolve()},3000)
        child.once('exit',()=>{clearTimeout(kill);clearTimeout(deadline);resolve()})
      })
    }
  }
}
