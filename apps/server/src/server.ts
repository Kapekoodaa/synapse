import Fastify from 'fastify'
import websocket from '@fastify/websocket'
import staticFiles from '@fastify/static'
import { randomBytes } from 'node:crypto'
import { watch } from 'chokidar'
import type { WebSocket } from 'ws'
import { z } from 'zod'
import type { Signal, Project } from '../../../packages/shared/src/model'
import { providers } from '../../../packages/shared/src/model'
import { available } from './cli'
import { Conflict } from './files'
import { Store } from './store'
import { Runs } from './runs'
import { inspectGit } from './git'

const kind=z.enum(['note','task','memory'])
const path=z.string().min(4).max(500).regex(/\.md$/i)
const id=z.string().min(1).max(128)
const revision=z.string().length(64)
const context=z.array(id).max(50)
const prompt=z.string().trim().min(1).max(40000)
const projectSchema=z.object({
 name:z.string().trim().min(1).max(80),description:z.string().max(800).default(''),
 root:z.string().max(2048).regex(/^(\/.*)?$/).default(''),
 vault:z.string().max(2048).regex(/^(\/.*)?$/).default(''),
 remote:z.string().max(240).regex(/^([a-zA-Z0-9._-]+@[a-zA-Z0-9._:-]+)?$/).default(''),
 remotePath:z.string().max(2048).default('')
}).refine(p=>p.remote?p.remotePath.startsWith('/'):!p.remotePath,'Provide an absolute path for the remote project.')
const turn=z.object({prompt,context})

export async function serve(folder:string, assets:string, port=0){
 const store=new Store(folder)
 const token=randomBytes(32).toString('hex')
 const app=Fastify({bodyLimit:2500000,logger:false})
 const peers=new Set<WebSocket>()
 function emit(signal:Signal){
   const data=JSON.stringify(signal)
   for(const socket of peers)if(socket.readyState===1)socket.send(data)
 }
 const runs=new Runs(store,emit)
 const watchers=new Map<string,ReturnType<typeof watch>>()
 function observe(p:Project){
   const watcher=watch(p.vault,{ignored:/(^|[/\\])(\.|node_modules([/\\]|$))/,ignoreInitial:true,followSymlinks:false})
   watchers.set(p.id,watcher)
   let timer:ReturnType<typeof setTimeout>
   watcher.on('all',()=>{
     clearTimeout(timer)
     timer=setTimeout(()=>{
       if(!watchers.has(p.id))return
       try{store.refresh(p);emit({type:'update'})}catch{console.warn('Unable to refresh notes for project',p.id)}
     },250)
   })
   watcher.on('error',()=>console.warn('Note watching unavailable for',p.id))
 }
 store.projects().forEach(observe)
 let origin=''
 app.addHook('onRequest',async (req,reply)=>{
   reply.header('X-Content-Type-Options','nosniff')
    .header('Referrer-Policy','no-referrer')
    .header('Cache-Control','no-store')
    .header('Content-Security-Policy',"default-src 'self'; connect-src 'self' "+origin.replace('http:', 'ws:')+"; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
   if('http://'+req.headers.host!==origin||(req.headers.origin&&req.headers.origin!==origin)){
     return reply.code(403).send({error:'Invalid origin'})
   }
   if(req.routeOptions.url?.startsWith('/api/')){
     const allowed=req.headers.authorization==='Bearer '+token||
       (req.routeOptions.url==='/api/live'&&req.headers['sec-websocket-protocol']===token)
     if(!allowed)return reply.code(401).send({error:'Open Synapse using the link printed by the server.'})
   }
 })
 await app.register(websocket)
 app.get('/api/live',{websocket:true},socket=>{
   peers.add(socket)
   socket.once('close',()=>peers.delete(socket))
   socket.on('error',()=>peers.delete(socket))
   socket.send(JSON.stringify({type:'update'}))
 })
 if(assets)await app.register(staticFiles,{root:assets})
 app.setErrorHandler((err,_,reply)=>{
   const error=err instanceof Error?err:new Error('Request failed')
   const message=error instanceof z.ZodError?error.issues.map(i=>i.path.join('.')+' '+i.message).join(', '):error.message
   reply.code(error instanceof Conflict?409:400).send({error:message})
 })
 const installed={codex:available(process.env.SYNAPSE_CODEX || 'codex'),opencode:available('opencode'),grok:available('grok')}
 app.get('/api/workspace',()=>store.snapshot(installed))
 app.get<{Querystring:{q:string}}>('/api/search',r=>store.search(z.string().max(256).parse(r.query.q)))
 app.get<{Params:{id:string}}>('/api/git/:id',async r=>({git:await inspectGit(store.project(r.params.id).root)}))
 app.get<{Params:{id:string}}>('/api/events/:id',r=>store.events(r.params.id))
 function post<T>(route:string,schema:z.ZodType<T>,handler:(body:T,id:string)=>unknown){
   app.post<{Params:{id:string}}>('/api/'+route,(req)=>{
     const result=handler(schema.parse(req.body),req.params.id)
     emit({type:'update'})
     return result??{ok:true}
   })
 }
 post('projects',projectSchema,input=>{
   const p=store.addProject(input)
   observe(p)
   return p
 })
 post('projects/:id',z.object({name:z.string().trim().min(1).max(80),description:z.string().max(800)}),(input,id)=>{
   const p={...store.project(id),...input}
   store.saveProject(p)
   return p
 })
 post('notes',z.object({projectId:id,kind,path,body:z.string(),source:id.optional()}),input=>store.create(store.project(input.projectId),input.path,input.body,input.kind,input.source))
 post('notes/:id',z.object({revision,body:z.string(),kind,done:z.boolean()}),(b,id)=>store.update(id,b.revision,b.body,b.kind,b.done))
 post('notes/:id/rename',z.object({revision,path}),(b,id)=>store.rename(id,b.revision,b.path))
 post('notes/:id/trash',z.object({revision}),(b,id)=>store.trash(id,b.revision))
 post('position/:id',z.object({x:z.number().min(-1e7).max(1e7),y:z.number().min(-1e7).max(1e7)}),(b,id)=>store.position(id,b))
 post('reset/:id',z.object({}),(_,id)=>store.resetPositions(store.project(id)))
 post('sessions',turn.extend({projectId:id,provider:z.enum(providers),model:z.string().max(128).regex(/^[\w.\/#:-]*$/),writable:z.boolean()}),
  b=>runs.start(b.projectId,b.provider,b.prompt,b.context,b.writable,b.model))
 post('sessions/:id/turn',turn,(b,id)=>runs.turn(id,b.prompt,b.context))
 post('sessions/:id/stop',z.object({}),(_,id)=>runs.stop(id))
 post('sessions/:id/approve',z.object({entryId:z.number().int(),allow:z.boolean()}),(b,id)=>runs.approve(id,b.entryId,b.allow))
 app.addHook('onClose',async()=>{
   const all=[...watchers.values()]
   watchers.clear()
   await Promise.all(all.map(w=>w.close()))
   await runs.close()
   store.db.close()
 })
 origin=await app.listen({host:'127.0.0.1',port})
 return {origin,token,close:()=>app.close()}
}
