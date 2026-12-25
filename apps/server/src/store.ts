import {readChecks} from '../../../packages/shared/src/brief'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { DraftRecord, Preferences, Entry, Note, Point, Project, Provider, Session, Snapshot, WorkspaceResponse } from '../../../packages/shared/src/model'
import {
  MAX_TOTAL, MAX_FILES, MAX_FILE, readVault, writeNote, moveNote, checkMoveTarget, trashNote,
  BusyNoteMove, Conflict, bodyHash, currentBodyHash, isBusyReplacement, replacementBudget, replacementDelays, saveWithRetry,
} from './files'
import { planRename } from '../../../packages/shared/src/rename'
import { redact } from './redact'
import { active, matchesNote, providers } from '../../../packages/shared/src/model'
import { starter, agentLayout } from './starter'
import { normalizeChangedFiles } from './sessionPaths'
import { dropOpenPhaseTimes } from './phaseTimes'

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

// Disk checks compare actual Markdown bytes. Editor revisions also cover metadata
// stored separately in SQLite, and the path at which the note was opened.
function editorRevision(path:string, hash:string, kind:Note['kind'], done:boolean) {
  return bodyHash(JSON.stringify([path,hash,kind,done]))
}

// FTS5's id column is unindexed. Share the metadata rowid so updating one
// note never scans the bodies of every other note. The index is rebuilt on open.
const indexNote = 'INSERT OR REPLACE INTO search(rowid,id,title,body) SELECT rowid,id,?,? FROM notes WHERE id=?'

export class DraftConflict extends Conflict {
  constructor(){super('The draft changed in another window. Save your edits as a new note.')}
}

const busyLinkMessage = 'A linked note is in use. Close it in the other app and try again.'

export class Store {
  readonly db: DatabaseSync
  private notes = new Map<string,Note[]>()
  private notesVersion = randomUUID()
  private vaultBytes = new Map<string,number>()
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
      CREATE TABLE IF NOT EXISTS composers(key TEXT PRIMARY KEY, version TEXT NOT NULL, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS projectPlans(project TEXT PRIMARY KEY, revision INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS checkpoints(session TEXT PRIMARY KEY, version INTEGER NOT NULL, turn INTEGER NOT NULL, evidence TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, version TEXT NOT NULL, data TEXT NOT NULL);
      PRAGMA user_version=2;
      COMMIT;
    `)
    for(const s of this.sessions()){
      if(s.status==='running'||s.status==='waiting'){
        if(s.team)delete s.team.phase
        if(s.team?.checkpoint)dropOpenPhaseTimes(s.team.checkpoint)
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

  // An atomic save also triggers a watcher event. Only skip the duplicate
  // rescan after checking the actual file, never on a timer or path alone.
  matchesDisk(p:Project, paths:ReadonlySet<string>):boolean {
    if(!paths.size || this.unavailable.has(p.id))return false
    const notes=this.notes.get(p.id)
    if(!notes)return false
    try {
      for(const path of paths){
        const note=notes.find(n=>n.path===path)
        if(!note || currentBodyHash(p,path)!==bodyHash(note.body))return false
      }
      return true
    } catch { return false }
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
    if(!row)return {version:'',draft:null}
    const draft:NonNullable<DraftRecord['draft']>=JSON.parse(String(row.data))
    // Older profiles stored only the file hash as the base revision. Upgrade
    // on read when the original file and task state still agree. A newer
    // editor revision or a real conflict must never be silently rebased.
    for (const list of this.notes.values()) {
      const note=list.find(n=>n.id===id)
      if(!note)continue
      if(draft.revision!==note.revision && draft.kind===note.kind && draft.done===!!note.done && draft.revision===bodyHash(note.body)){
        draft.revision=note.revision
      }
      break
    }
    return {version:String(row.version),draft}
  }

  private checkDraft(id:string, version:string) {
    const current=this.db.prepare('SELECT version FROM drafts WHERE id=?').get(id)
    if ((current?.version ?? '') !== version) throw new DraftConflict()
  }

  setDraft(id:string, next:DraftRecord):DraftRecord {
    this.checkDraft(id,next.version)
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
    const project:Project={id:'welcome',name:'Atlas',root,vault,description:'A small Git changes viewer, from status parsing to the first review pass.',remote:'',remotePath:''}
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
  private normalizeSession(session:Session):Session {
    if(session.changedFiles===undefined)return session
    return {...session,changedFiles:normalizeChangedFiles(session.changedFiles)}
  }
  projects(){return this.rows<Project>('projects')}
  sessions(){return this.rows<Session>('sessions').map(session=>this.normalizeSession(session)).sort((a,b)=>b.updated-a.updated)}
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
  private readSession(id:string):Session|undefined {
    const row=this.db.prepare('SELECT data FROM sessions WHERE id=?').get(id)
    return row ? this.normalizeSession(JSON.parse(String(row.data)) as Session) : undefined
  }
  session(id: string): Session {
    const session = this.readSession(id)
    if (!session) throw new Error('Unknown session')
    return session
  }
  finalAnswer(id: string): string {
    const row = this.db.prepare("SELECT text FROM events WHERE sessionId=? AND type='agent' ORDER BY id DESC LIMIT 1").get(id)
    return typeof row?.text === 'string' ? row.text : ''
  }
  private writeSession(s:Session){
    this.db.prepare('INSERT OR REPLACE INTO sessions VALUES(?,?)').run(s.id,JSON.stringify(this.normalizeSession(s)))
  }
  // Provider writes replace status and run metadata. Title, pin and archive
  // belong to the organizer, so a stale in-memory session cannot clobber them.
  private withOrganizerState(stored:Session|undefined, incoming:Session):Session {
    if(!stored)return incoming
    const next:Session={...incoming,title:stored.title}
    if(stored.pinned!==undefined)next.pinned=stored.pinned
    else delete next.pinned
    if(active(incoming) && stored.archived) next.archived=false
    else if(stored.archived!==undefined)next.archived=stored.archived
    else delete next.archived
    return next
  }
  saveSession(s:Session){
    this.writeSession(this.withOrganizerState(this.readSession(s.id),s))
  }
  organizeSession(id:string,changes:{title?:string;pinned?:boolean;archived?:boolean}):Session {
    if(typeof id!=='string' || !id || id.length>128 || /[\0\r\n]/.test(id))throw new Error('Invalid session id.')
    if(typeof changes!=='object' || changes===null || Array.isArray(changes))throw new Error('Invalid session organization.')
    const stored=this.readSession(id)
    if(!stored)throw new Error('Unknown session')
    const hasTitle=Object.prototype.hasOwnProperty.call(changes,'title')
    const hasPinned=Object.prototype.hasOwnProperty.call(changes,'pinned')
    const hasArchived=Object.prototype.hasOwnProperty.call(changes,'archived')
    if(!hasTitle && !hasPinned && !hasArchived)throw new Error('Invalid session organization.')
    if(hasTitle && typeof changes.title!=='string')throw new Error('Enter a session title.')
    if(hasPinned && typeof changes.pinned!=='boolean')throw new Error('Invalid session organization.')
    if(hasArchived && typeof changes.archived!=='boolean')throw new Error('Invalid session organization.')
    if(changes.pinned===true && changes.archived===true)throw new Error('A session cannot be pinned and archived together.')
    const next:Session={...stored}
    if(hasTitle){
      const raw=changes.title as string
      const title=raw.trim()
      if(!title)throw new Error('Enter a session title.')
      if(title.length>100 || /[\r\n]/.test(raw))throw new Error('Session title must be a single line of at most 100 characters.')
      next.title=title
    }
    if(hasPinned)next.pinned=changes.pinned
    if(hasArchived)next.archived=changes.archived
    if(changes.pinned===true)next.archived=false
    if(changes.archived===true){
      if(active(stored))throw new Error('Stop the session before archiving it.')
      next.pinned=false
    }
    this.writeSession(next)
    return next
  }
  append(sessionId:string,type:Entry['type'],text:string):Entry{
    const time=Date.now()
    text=redact(text)
    const saved=text.length>120000?text.slice(0,120000)+'\n… truncated':text
    const id=Number(this.db.prepare('INSERT INTO events(sessionId,time,type,text) VALUES(?,?,?,?)').run(sessionId,time,type,saved).lastInsertRowid)
    if(type==='user'){
      const checks=readChecks(saved)
      if(checks.length && this.db.prepare("SELECT min(id) AS first FROM events WHERE sessionId=? AND type='user'").get(sessionId)?.first===id){
        this.db.prepare('INSERT OR IGNORE INTO checkpoints(session,version,turn,evidence) VALUES(?,0,?,?)')
          .run(sessionId,id,JSON.stringify(checks.map(()=>'')))
      }
    }
    return {id,time,sessionId,type,text:saved}
  }
  events(id:string,recent=false):Entry[]{
    if(recent)return (this.db.prepare('SELECT * FROM events WHERE sessionId=? ORDER BY id DESC LIMIT 100').all(id) as unknown as Entry[]).reverse()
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
    let size=0
    let changed=previous.length!==files.length
    const meta=this.db.prepare('SELECT * FROM notes WHERE project=?').all(p.id)
    const index=new Map(meta.map(r=>[String(r.path),r]))
    const notes:Note[]=[]
    const insert=this.db.prepare('INSERT INTO notes VALUES(?,?,?,?,?,?)')
    this.db.exec('BEGIN')
    try{
      const remove=this.db.prepare('DELETE FROM search WHERE id=?')
      const add=this.db.prepare(indexNote)
      const old=new Map(previous.map(n=>[n.id,n]))
      for(const file of files){
        const row=index.get(file.path)
        const id=row?String(row.id):randomUUID()
        if(!row)insert.run(id,p.id,file.path,'note',null,0)
        const title=basename(file.path).slice(0,-3)
        const note:Note={id,projectId:p.id,title,kind:(row?.kind??'note') as Note['kind'],done:!!row?.done,source:row?.source?String(row.source):undefined,...file}
        note.revision=editorRevision(file.path,file.revision,note.kind,!!note.done)
        size+=Buffer.byteLength(note.body)
        const prior=old.get(id)
        if(!prior || prior.revision!==note.revision || prior.updated!==note.updated || prior.source!==note.source)changed=true
        notes.push(note)
        if(prior?.body!==file.body||prior.title!==title)add.run(title,file.body,id)
        old.delete(id)
      }
      for(const id of old.keys())remove.run(id)
      this.db.exec('COMMIT')
    }catch(error){this.db.exec('ROLLBACK');throw error}
    this.unavailable.delete(p.id)
    if(changed)this.notesVersion=randomUUID()
    this.vaultBytes.set(p.id,size)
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
    const size = (this.vaultBytes.get(p.id)??0) + Buffer.byteLength(body) - (prior ? Buffer.byteLength(prior.body) : 0)
    if ((!prior && existing.length >= MAX_FILES) || size > MAX_TOTAL || this.warnings.get(p.id)?.some(m=>m.includes('limit):'))) {
      throw new Error('This folder exceeds the vault limit of 10,000 notes or 20 MiB. Move some notes out and refresh.')
    }
    return size
  }
  private checkedNote(id:string, revision:string) {
    const note=this.note(id)
    if(note.revision!==revision)throw new Conflict('This note has changed. Check the latest version before saving.')
    return note
  }
  create(p:Project,path:string,body:string,kind:Note['kind'],source?:string,done=false){
    const id=randomUUID()
    this.checkSize(p,body)
    if(source && !this.sessions().some(s=>s.id===source && s.projectId===p.id))throw new Error('Memory source belongs to a different project.')
    if(this.db.prepare('SELECT 1 FROM notes JOIN drafts USING(id) WHERE project=? AND path=?').get(p.id,path)){
      throw new Conflict('This path has a saved draft. Restore the original note or choose another name.')
    }
    writeNote(p,path,body,null)
    this.db.prepare('INSERT OR REPLACE INTO notes VALUES(?,?,?,?,?,?)').run(id,p.id,path,kind,source??null,Number(done))
    this.refresh(p)
    return this.note(id)
  }
  update(id:string,revision:string,body:string,kind:Note['kind'],done:boolean,draftVersion?:string){
    return saveWithRetry(()=>this.updateOnce(id,revision,body,kind,done,draftVersion))
  }
  private updateOnce(id:string,revision:string,body:string,kind:Note['kind'],done:boolean,draftVersion?:string){
    const n=this.checkedNote(id,revision),p=this.project(n.projectId)
    if(draftVersion!==undefined)this.checkDraft(id,draftVersion)
    const size=this.checkSize(p,body,n)
    const updated=writeNote(p,n.path,body,bodyHash(n.body),'once')
    const next={...n,body,kind,done,updated,revision:editorRevision(n.path,bodyHash(body),kind,done)}
    this.db.exec('BEGIN')
    try {
      this.db.prepare('UPDATE notes SET kind=?,done=? WHERE id=?').run(kind,Number(done),id)
      if(draftVersion)this.db.prepare('DELETE FROM drafts WHERE id=?').run(id)
      if(body!==n.body)this.db.prepare(indexNote).run(n.title,body,id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      this.rescan(p)
      throw error
    }
    const list=this.notes.get(p.id)!
    list[list.indexOf(n)]=next
    this.vaultBytes.set(p.id,size)
    this.notesVersion=randomUUID()
    return next
  }
  async rename(id:string,revision:string,path:string,reviewed:{id:string;revision:string}[]=[]){
    const expected=new Map(reviewed.map(entry=>[entry.id,entry.revision]))
    if(expected.size!==reviewed.length)throw new Conflict('Linked notes changed. Refresh and review the rename again.')
    let first: string | undefined
    // One finite wait budget for the request, including any reordering.
    for(const ms of [0,...replacementDelays]){
      if(ms)await delay(ms)
      const result=this.renameOnce(id,revision,path,expected,first)
      if(!('retryFirst' in result))return result
      first=result.retryFirst
    }
    if(!expected.size)throw new BusyNoteMove()
    throw new Conflict(busyLinkMessage)
  }
  private renameOnce(
    id:string, revision:string, path:string, expected:ReadonlyMap<string,string>, first?:string,
  ): Note | {retryFirst: string | undefined} {
    const p=this.project(this.checkedNote(id,revision).projectId)
    // Rebuild both indexes from disk before approving writes to other notes.
    this.refresh(p)
    const n=this.checkedNote(id,revision)
    if(n.path===path)return n
    checkMoveTarget(p,path)
    if(this.db.prepare('SELECT 1 FROM notes WHERE project=? AND path=?').get(p.id,path)){
      throw new Conflict('Another note owns this path. Restore it or choose another name.')
    }
    const notes=this.notes.get(p.id)!
    const edits=planRename(notes,id,path)
    if(expected.size!==edits.length || edits.some(e=>expected.get(e.id)!==e.revision)){
      throw new Conflict('Linked notes changed. Refresh and review the rename again.')
    }
    if(first){
      const index=edits.findIndex(edit=>edit.id===first)
      if(index>0)edits.unshift(...edits.splice(index,1))
    }
    const original=new Map(notes.map(note=>[note.id,note]))
    let size=this.vaultBytes.get(p.id)??0
    for(const edit of edits){
      const old=original.get(edit.id)!
      const bytes=Buffer.byteLength(edit.body)
      if(bytes>MAX_FILE)throw new Error('Updating links would exceed the note size limit.')
      size+=bytes-Buffer.byteLength(old.body)
    }
    if(size>MAX_TOTAL)throw new Error('Updating links would exceed the vault size limit.')
    const applied:typeof edits=[]
    const movedBody=edits.find(edit=>edit.id===id)?.body??n.body
    let moved=false
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // Undo can leave an autosave identical to the file, invisible in the
      // editor. Discard it only if the whole rename succeeds.
      const checkDraft = (note: Note) => {
        const {draft}=this.draft(note.id)
        if(!draft)return
        if(!matchesNote(draft,note))throw new Conflict('Save or resolve the draft in '+note.path+' before renaming.')
        this.db.prepare('DELETE FROM drafts WHERE id=?').run(note.id)
      }
      checkDraft(n)
      for(const edit of edits)if(edit.id!==id)checkDraft(original.get(edit.id)!)
      this.db.prepare('UPDATE notes SET path=? WHERE id=?').run(path,id)
      // Keep the original file at its indexed path until all the link edits
      // succeed. An external edit during a failed rewrite retains the note ID.
      const writes = replacementBudget()
      for(const edit of edits){
        const old=original.get(edit.id)!
        writeNote(p,old.path,edit.body,bodyHash(old.body),applied.length ? writes : 'once')
        applied.push(edit)
      }
      moveNote(p,n.path,path,bodyHash(movedBody))
      moved=true
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      // A simple move can yield only after both paths are verified clean.
      if(!edits.length && !moved && error instanceof BusyNoteMove)return {retryFirst:first}
      // A commit failure or incomplete rollback must never restart a rename.
      const blocked=!moved && isBusyReplacement(error) ? edits[applied.length] : undefined
      if(blocked && !applied.length)return {retryFirst:first}
      // Revert only our own revisions. A concurrent external edit must survive.
      let restored=true
      if(moved){
        try { moveNote(p,path,n.path,currentBodyHash(p,path)) }
        catch { restored=false }
      }
      const rollback = replacementBudget()
      for(const edit of applied.reverse()){
        const old=original.get(edit.id)!
        try { writeNote(p,old.path,old.body,bodyHash(edit.body),rollback) }
        catch { restored=false }
      }
      this.rescan(p)
      if(!restored)throw new Conflict('Rename was interrupted. Check both file names and linked notes before continuing.')
      // After a complete rollback, put the busy file first exactly once. It
      // can then wait without repeatedly touching the other files. Every
      // attempt rechecks the original review and all drafts outside the wait.
      if(blocked && !first)return {retryFirst:blocked.id}
      if(blocked)throw new Conflict(busyLinkMessage)
      throw error
    }
    this.refresh(p)
    return this.note(id)
  }
  trash(id:string,revision:string,draftVersion=''){
    const n=this.checkedNote(id,revision),p=this.project(n.projectId)
    this.checkDraft(id,draftVersion)
    trashNote(p,n.path,bodyHash(n.body))
    if(draftVersion)this.db.prepare('DELETE FROM drafts WHERE id=?').run(id)
    this.db.prepare('DELETE FROM notes WHERE id=?').run(id)
    this.refresh(p)
  }
  search(query:string){
    const terms=query.trim().split(/\s+/).filter(Boolean).map(t=>'"'+t.replaceAll('"','""')+'"*')
    if(!terms.length)return []
    return this.db.prepare('SELECT id FROM search WHERE search MATCH ? ORDER BY rank LIMIT 100').all(terms.join(' ')).map(row=>row.id)
  }
  workspace(providers:Record<Provider,boolean>, cached?:string):WorkspaceResponse {
    const {notes, ...rest}=this.snapshot(providers)
    const notesVersion=this.notesVersion
    return cached===notesVersion ? {...rest,notesVersion} : {...rest,notesVersion,notes}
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
