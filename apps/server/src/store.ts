import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Entry, Note, Point, Project, Provider, Session, Snapshot } from '../../../packages/shared/src/model'
import { readVault, writeNote, moveNote, trashNote, Conflict } from './files'
import { providers } from '../../../packages/shared/src/model'
import { starter, agentLayout } from './starter'

export class Store {
  readonly db: DatabaseSync
  private notes = new Map<string,Note[]>()
  private warnings = new Map<string,string[]>()
  constructor(readonly folder:string) {
    mkdirSync(folder,{recursive:true,mode:0o700})
    this.db = new DatabaseSync(join(folder,'synapse.db'))
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, sessionId TEXT NOT NULL, time INTEGER, type TEXT, text TEXT);
      CREATE INDEX IF NOT EXISTS events_by_session ON events(sessionId,id);
      CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, project TEXT, path TEXT, kind TEXT, source TEXT, done INTEGER, UNIQUE(project,path));
      CREATE TABLE IF NOT EXISTS positions(id TEXT PRIMARY KEY, x REAL, y REAL);
      CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(id UNINDEXED, title, body);
      PRAGMA user_version=1;
    `)
    for(const s of this.sessions()){
      if(s.status==='running'||s.status==='waiting'){
        this.saveSession({...s,status:'disconnected'})
        this.append(s.id,'info','The server restarted. Check the last result before sending a follow-up.')
      }
    }
    if(!this.projects().length) this.seed()
    this.db.exec('DELETE FROM search')
    for(const p of this.projects()) this.refresh(p)
  }

  private seed(){
    const root=join(this.folder,'welcome')
    const vault=join(root,'Notes')
    mkdirSync(vault,{recursive:true})
    const project:Project={id:'welcome',name:'Atlas',root,vault,description:'A field guide for an independent travel journal, from early research to the first issue.',remote:'',remotePath:''}
    for(const [index,n] of starter.entries()){
      const path=n.title+'.md'
      try{writeNote(project,path,n.body,null)}catch(err){if(!(err instanceof Conflict)) throw err}
      const id='atlas-'+index
      this.db.prepare('INSERT OR IGNORE INTO notes VALUES(?,?,?,?,?,?)').run(id,project.id,path,n.kind,null,0)
      this.position(id,n.point)
    }
    for(const [key,point] of Object.entries(agentLayout))this.position(project.id+':'+key,point)
    this.saveProject(project)
  }

  private rows<T>(table:'projects'|'sessions'):T[]{
    return this.db.prepare('SELECT data FROM '+table+' ORDER BY rowid').all().map(row=>JSON.parse(String(row.data)))
  }
  projects(){return this.rows<Project>('projects')}
  sessions(){return this.rows<Session>('sessions').sort((a,b)=>b.updated-a.updated)}
  project(id:string){
    const p=this.projects().find(p=>p.id===id)
    if(!p)throw new Error('Unknown project')
    return p
  }
  saveProject(p:Project){
    this.db.prepare('INSERT OR REPLACE INTO projects VALUES(?,?)').run(p.id,JSON.stringify(p))
  }
  addProject(input:Omit<Project,'id'>){
    const id=randomUUID()
    const base=join(this.folder,'projects',id)
    if(!input.root) mkdirSync(base,{recursive:true})
    const root=realpathSync(input.root||base)
    if(!statSync(root).isDirectory())throw new Error('Choose a project directory.')
    const p={...input, id, root, vault: input.vault?realpathSync(input.vault):join(base,'Notes')}
    if(this.projects().some(x=>x.vault===p.vault))throw new Error('This notes folder is already open.')
    if(!input.vault)mkdirSync(p.vault,{recursive:true})
    if(!statSync(p.vault).isDirectory())throw new Error('Choose a notes folder.')
    this.refresh(p)
    this.saveProject(p)
    return p
  }
  saveSession(s:Session){
    this.db.prepare('INSERT OR REPLACE INTO sessions VALUES(?,?)').run(s.id,JSON.stringify(s))
  }
  append(sessionId:string,type:Entry['type'],text:string):Entry{
    const time=Date.now()
    const saved=text.length>120000?text.slice(0,120000)+'\n… truncated':text
    const id=Number(this.db.prepare('INSERT INTO events(sessionId,time,type,text) VALUES(?,?,?,?)').run(sessionId,time,type,saved).lastInsertRowid)
    return {id,time,sessionId,type,text:saved}
  }
  events(id:string):Entry[]{
    return this.db.prepare('SELECT * FROM events WHERE sessionId=? ORDER BY id').all(id) as unknown as Entry[]
  }
  position(id:string,p:Point){
    this.db.prepare('INSERT OR REPLACE INTO positions VALUES(?,?,?)').run(id,p.x,p.y)
  }
  resetPositions(p:Project){
    const del=this.db.prepare('DELETE FROM positions WHERE id=?')
    del.run(p.id)
    for(const n of this.notes.get(p.id)??[])del.run(n.id)
    for(const s of this.sessions().filter(s=>s.projectId===p.id)){
      del.run(s.id)

    }
    for (const provider of providers) del.run(p.id+':'+provider)
    if(p.id==='welcome'){
      starter.forEach((s,i)=>this.position('atlas-'+i,s.point))
      for(const [key,point] of Object.entries(agentLayout))this.position(p.id+':'+key,point)
    }
  }
  refresh(p:Project){
    const {files,warnings}=readVault(p)
    const previous=this.notes.get(p.id)??[]
    const meta=this.db.prepare('SELECT * FROM notes WHERE project=?').all(p.id)
    const index=new Map(meta.map(r=>[String(r.path),r]))
    const notes:Note[]=[]
    const insert=this.db.prepare('INSERT INTO notes VALUES(?,?,?,?,?,?)')
    this.db.exec('BEGIN')
    try{
      const remove=this.db.prepare('DELETE FROM search WHERE id=?')
      const add=this.db.prepare('INSERT INTO search VALUES(?,?,?)')
      const old=new Map(previous.map(n=>[n.id,n]))
      for(const file of files){
        const row=index.get(file.path)
        const id=row?String(row.id):randomUUID()
        if(!row)insert.run(id,p.id,file.path,'note',null,0)
        const title=basename(file.path).slice(0,-3)
        const note:Note={id,projectId:p.id,title,kind:(row?.kind??'note') as Note['kind'],done:!!row?.done,source:row?.source?String(row.source):undefined,...file}
        notes.push(note)
        if(old.get(id)?.revision!==file.revision||old.get(id)?.title!==title){
          if(old.has(id))remove.run(id)
          add.run(id,title,file.body)
        }
        old.delete(id)
      }
      for(const id of old.keys())remove.run(id)
      this.db.exec('COMMIT')
    }catch(error){this.db.exec('ROLLBACK');throw error}
    this.notes.set(p.id,notes)
    this.warnings.set(p.id,warnings)
  }
  note(id:string){
    for(const list of this.notes.values()){
      const note=list.find(n=>n.id===id)
      if(note)return note
    }
    throw new Conflict('Note no longer available. Reload the workspace.')
  }
  create(p:Project,path:string,body:string,kind:Note['kind'],source?:string){
    const id=randomUUID()
    writeNote(p,path,body,null)
    this.db.prepare('INSERT OR REPLACE INTO notes VALUES(?,?,?,?,?,0)').run(id,p.id,path,kind,source??null)
    this.refresh(p)
    return this.note(id)
  }
  update(id:string,revision:string,body:string,kind:Note['kind'],done:boolean){
    const n=this.note(id),p=this.project(n.projectId)
    writeNote(p,n.path,body,revision)
    this.db.prepare('UPDATE notes SET kind=?,done=? WHERE id=?').run(kind,Number(done),id)
    this.refresh(p)
    return this.note(id)
  }
  rename(id:string,revision:string,path:string){
    const n=this.note(id),p=this.project(n.projectId)
    if(n.path===path)return n
    moveNote(p,n.path,path,revision)
    this.db.prepare('UPDATE OR REPLACE notes SET path=? WHERE id=?').run(path,id)
    this.refresh(p)
    return this.note(id)
  }
  trash(id:string,revision:string){
    const n=this.note(id),p=this.project(n.projectId)
    trashNote(p,n.path,revision)
    this.refresh(p)
  }
  search(query:string){
    const terms=query.trim().split(/\s+/).filter(Boolean).map(t=>'"'+t.replaceAll('"','""')+'"*')
    if(!terms.length)return []
    return this.db.prepare('SELECT id FROM search WHERE search MATCH ? ORDER BY rank LIMIT 100').all(terms.join(' ')).map(row=>row.id)
  }
  snapshot(providers:Record<Provider,boolean>):Snapshot{
    const positions:Record<string,Point>={}
    for(const row of this.db.prepare('SELECT * FROM positions').all())positions[String(row.id)]={x:Number(row.x),y:Number(row.y)}
    return {projects:this.projects(),notes:[...this.notes.values()].flat(),sessions:this.sessions(),positions,warnings:[...this.warnings.values()].flat(),providers}
  }
}
