import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { DraftRecord, Preferences, Entry, Note, Point, Project, Provider, Session, Snapshot } from '../../../packages/shared/src/model'
import { MAX_TOTAL, MAX_FILES, readVault, writeNote, moveNote, trashNote, Conflict } from './files'
import { redact } from './redact'
import { providers } from '../../../packages/shared/src/model'
import { starter, agentLayout } from './starter'

const LEGACY_ATLAS: Record<string, Point> = {
  'atlas-0': { x: -182, y: -102 },
  'atlas-1': { x: -330, y: -176 },
  'atlas-2': { x: -348, y: -38 },
  'atlas-3': { x: -167, y: -254 },
  'atlas-4': { x: -34, y: -180 },
  'atlas-5': { x: 177, y: -88 },
  'atlas-6': { x: 211, y: -246 },
  'atlas-7': { x: 343, y: -168 },
  'atlas-8': { x: 350, y: 8 },
  'atlas-9': { x: -206, y: 132 },
  'atlas-10': { x: -348, y: 207 },
  'atlas-11': { x: -140, y: 252 },
  'atlas-12': { x: 196, y: 148 },
  'atlas-13': { x: 350, y: 191 },
  'atlas-14': { x: 121, y: 266 },
  'welcome:codex': { x: 79, y: -242 },
  'welcome:grok': { x: -45, y: 134 },
  'welcome:opencode': { x: 95, y: 71 },
}

function samePoint(saved: Point | undefined, point: Point): boolean {
  return !!saved && saved.x === point.x && saved.y === point.y
}

function legacyAtlasUntouched(
  positions: Record<string, Point>,
  projects: Project[],
  notes: Note[],
  sessions: Session[],
): boolean {
  if (!projects.some((project) => project.id === 'welcome')) return false
  if (positions.welcome) return false
  const keys = Object.keys(LEGACY_ATLAS)
  if (keys.length !== 18) return false
  for (const key of keys) {
    const legacy = LEGACY_ATLAS[key]
    if (!legacy || !samePoint(positions[key], legacy)) return false
  }
  const owned = new Set<string>(['welcome', ...keys])
  for (const note of notes) if (note.projectId === 'welcome') owned.add(note.id)
  for (const session of sessions) if (session.projectId === 'welcome') owned.add(session.id)
  for (const id of Object.keys(positions)) {
    if (id === 'welcome' || id.startsWith('welcome:') || id.startsWith('atlas-')) owned.add(id)
    if (owned.has(id) && LEGACY_ATLAS[id] === undefined) return false
  }
  return true
}

function presentAtlasPositions(
  positions: Record<string, Point>,
  projects: Project[],
  notes: Note[],
  sessions: Session[],
): Record<string, Point> {
  if (!legacyAtlasUntouched(positions, projects, notes, sessions)) return positions
  const next: Record<string, Point> = { ...positions }
  starter.forEach((note, index) => {
    next[`atlas-${index}`] = { x: note.point.x, y: note.point.y }
  })
  for (const [provider, point] of Object.entries(agentLayout)) {
    next[`welcome:${provider}`] = { x: point.x, y: point.y }
  }
  return next
}

export class Store {
  readonly db: DatabaseSync
  private notes = new Map<string,Note[]>()
  private warnings = new Map<string,string[]>()
  private unavailable = new Set<string>()
  constructor(readonly folder:string) {
    mkdirSync(folder,{recursive:true,mode:0o700})
    this.folder = realpathSync(folder)
    this.db = new DatabaseSync(join(folder,'synapse.db'))
    try {
      // SQLite owns the writer lock. It is released by the OS even after a crash.
      this.db.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA busy_timeout=500; BEGIN EXCLUSIVE; COMMIT')
      const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version)
      if (version > 2) throw new Error('This profile was created by a newer version of Synapse.')
      this.db.exec(`
      PRAGMA journal_mode=WAL;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, sessionId TEXT NOT NULL, time INTEGER, type TEXT, text TEXT);
      CREATE INDEX IF NOT EXISTS events_by_session ON events(sessionId,id);
      CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, project TEXT, path TEXT, kind TEXT, source TEXT, done INTEGER, UNIQUE(project,path));
      CREATE TABLE IF NOT EXISTS positions(id TEXT PRIMARY KEY, x REAL, y REAL);
      CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(id UNINDEXED, title, body);
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, version TEXT NOT NULL, data TEXT NOT NULL);
      PRAGMA user_version=2;
      COMMIT;
    `)
    for(const s of this.sessions()){
      if(s.status==='running'||s.status==='waiting'){
        this.saveSession({...s,status:'disconnected'})
        this.append(s.id,'info','The server restarted. Check the last result before sending a follow-up.')
      }
    }
    if(!this.projects().length) this.seed()
    this.db.exec('DELETE FROM search')
    for(const p of this.projects()) this.rescan(p)
    } catch (error) {
      this.db.close()
      if (error instanceof Error && error.message.includes('database is locked')) {
        throw new Error('Synapse is already using this profile. Open its existing window instead.')
      }
      throw error
    }
  }

  rescan(p:Project) {
    try {
      this.refresh(p)
    } catch (err) {
      if (!(err instanceof Conflict) && !(err instanceof Error && 'code' in err && ['ENOENT','EACCES','ENOTDIR','EPERM','ELOOP'].includes(String(err.code)))) throw err
      this.unavailable.add(p.id)
      this.warnings.set(p.id,[p.name+' · Vault unavailable. Reconnect its folder and refresh.'])
    }
  }

  preferences():Preferences|undefined {
    const row=this.db.prepare("SELECT value FROM settings WHERE key='preferences'").get()
    return row ? JSON.parse(String(row.value)) : undefined
  }

  setPreferences(value:Preferences){
    this.db.prepare("INSERT OR REPLACE INTO settings VALUES('preferences',?)").run(JSON.stringify(value))
  }

  draft(id:string):DraftRecord {
    const row = this.db.prepare('SELECT version,data FROM drafts WHERE id=?').get(id)
    return row ? {version:String(row.version),draft:JSON.parse(String(row.data))} : {version:'',draft:null}
  }

  setDraft(id:string, next:DraftRecord):DraftRecord {
    if (this.draft(id).version !== next.version) throw new Conflict('The draft changed in another window. Save your edits as a new note.')
    if (!next.draft) {
      this.db.prepare('DELETE FROM drafts WHERE id=?').run(id)
      return {version:'',draft:null}
    }
    const version=randomUUID()
    this.db.prepare('INSERT OR REPLACE INTO drafts VALUES(?,?,?)').run(id,version,JSON.stringify(next.draft))
    return {version,draft:next.draft}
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
    this.db.prepare('INSERT INTO projects VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(p.id,JSON.stringify(p))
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
    text=redact(text)
    const saved=text.length>120000?text.slice(0,120000)+'\n… truncated':text
    const id=Number(this.db.prepare('INSERT INTO events(sessionId,time,type,text) VALUES(?,?,?,?)').run(sessionId,time,type,saved).lastInsertRowid)
    return {id,time,sessionId,type,text:saved}
  }
  events(id:string):Entry[]{
    return this.db.prepare('SELECT * FROM events WHERE sessionId=? ORDER BY id').all(id) as unknown as Entry[]
  }
  private storedPositions(): Record<string, Point> {
    const stored: Record<string, Point> = {}
    for (const row of this.db.prepare('SELECT * FROM positions').all()) stored[String(row.id)] = { x: Number(row.x), y: Number(row.y) }
    return stored
  }
  private ownsWelcome(id: string): boolean {
    if (id === 'welcome' || id.startsWith('welcome:') || id.startsWith('atlas-')) return true
    if ((this.notes.get('welcome') ?? []).some((note) => note.id === id)) return true
    return this.sessions().some((session) => session.projectId === 'welcome' && session.id === id)
  }
  position(id:string,p:Point){
    const stored = this.storedPositions()
    const projects = this.projects()
    const notes = [...this.notes.values()].flat()
    const sessions = this.sessions()
    if (this.ownsWelcome(id) && legacyAtlasUntouched(stored, projects, notes, sessions)) {
      const shown = presentAtlasPositions(stored, projects, notes, sessions)
      const put = this.db.prepare('INSERT OR REPLACE INTO positions VALUES(?,?,?)')
      this.db.exec('BEGIN')
      try {
        for (const key of Object.keys(LEGACY_ATLAS)) {
          const point = shown[key]
          if (point) put.run(key, point.x, point.y)
        }
        put.run(id, p.x, p.y)
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
      return
    }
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
    if(warnings.includes('unreadable: .'))throw new Conflict('Cannot read this Markdown vault.')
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
    this.unavailable.delete(p.id)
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
  private checkSize(p:Project, body:string, prior?:Note) {
    if(this.unavailable.has(p.id))throw new Conflict('Vault unavailable. Reconnect its folder and refresh.')
    const existing = this.notes.get(p.id)??[]
    const size = existing.reduce((sum,n) => sum + (n.id === prior?.id ? 0 : Buffer.byteLength(n.body)), Buffer.byteLength(body))
    if ((!prior && existing.length >= MAX_FILES) || size > MAX_TOTAL || this.warnings.get(p.id)?.some(m=>m.includes('limit):'))) {
      throw new Error('This folder exceeds the vault limit of 10,000 notes or 20 MiB. Move some notes out and refresh.')
    }
  }
  create(p:Project,path:string,body:string,kind:Note['kind'],source?:string){
    const id=randomUUID()
    this.checkSize(p,body)
    if(source && !this.sessions().some(s=>s.id===source && s.projectId===p.id))throw new Error('Memory source belongs to a different project.')
    writeNote(p,path,body,null)
    this.db.prepare('INSERT OR REPLACE INTO notes VALUES(?,?,?,?,?,0)').run(id,p.id,path,kind,source??null)
    this.refresh(p)
    return this.note(id)
  }
  update(id:string,revision:string,body:string,kind:Note['kind'],done:boolean){
    const n=this.note(id),p=this.project(n.projectId)
    this.checkSize(p,body,n)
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
    const stored=this.storedPositions()
    const projects=this.projects()
    const notes=[...this.notes.values()].flat()
    const sessions=this.sessions()
    const positions=presentAtlasPositions(stored,projects,notes,sessions)
    return {preferences:this.preferences(),unavailable:[...this.unavailable],projects,notes,sessions,positions,warnings:[...this.warnings.values()].flat(),providers}
  }
}
