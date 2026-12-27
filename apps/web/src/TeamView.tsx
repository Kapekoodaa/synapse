import {useLayoutEffect, useState, type RefObject} from 'react'
import {active, type Entry, type Session} from '../../../packages/shared/src/model'
import {AgentWall} from './AgentWall'
import {TeamResources} from './TeamResources'
import {api} from './api'

export type WallListener = {ids:Set<string>; append:(entry:Entry)=>void}

export function TeamView({lead, sessions, listener, streams, streamMeta, connected, onOpen, onReview, onResume, onError}: {
  lead: Session
  sessions: Session[]
  listener: RefObject<WallListener | null>
  streams: Map<string,string>
  streamMeta: ReadonlyMap<string,{time:number}>
  connected: boolean
  onOpen: (id:string)=>void
  onReview: (id:string)=>void
  onResume: ()=>void
  onError: (message:string)=>void
}) {
  const members = sessions.filter(s=>s.team?.leadId===lead.id && s.id!==lead.id).sort((a,b)=>a.team!.index-b.team!.index)
  const team = [lead,...members]
  const roster = team.map(s=>s.id).join(',')
  const [events,setEvents] = useState<Record<string,Entry[]>>({})
  // Use the workspace socket. A history request can finish after a more recent
  // socket event, including while a worker is joining or reconnecting.
  useLayoutEffect(()=>{
    let current = true
    const ids = new Set(roster.split(','))
    listener.current = {ids, append:entry=>{
      const id = entry.sessionId
      if(!ids.has(id))return
      setEvents(previous=>{
        const log = previous[id] ?? []
        if((log.at(-1)?.id??0)>=entry.id)return previous
        return {...previous,[id]:[...log.slice(-99),entry]}
      })
    }}
    for(const id of ids){
      void api<Entry[]>('events/'+id+'?recent=1').then(history=>{
        if(!current)return
        const last = history.at(-1)?.id ?? 0
        setEvents(previous=>({...previous,[id]:[...history,...(previous[id]??[]).filter(e=>e.id>last)].slice(-100)}))
      }).catch(()=>{if(current)onError('Could not load team activity. Reopen the agent wall to retry.')})
    }
    return ()=>{current = false; listener.current = null}
  },[roster,connected,listener,onError])

  function act(path:string,body:object) {
    void api('sessions/'+path,body).catch(error=>onError(error instanceof Error ? error.message : 'Action failed.'))
  }
  return <AgentWall lead={lead} members={members} events={events}
    streams={Object.fromEntries(team.map(s=>[s.id,streams.get(s.id)??'']))}
    streamTimes={Object.fromEntries(team.map(s=>[s.id,streamMeta.get(s.id)?.time ?? 0]))}
    resources={<><TeamResources sessions={team}/>{lead.team?.roadmap&&<button type="button" className="btn sm" onClick={onResume}>Mission Control</button>}</>}
    onOpen={onOpen} onReview={onReview} onStop={id=>act(id+'/stop',{})}
    onResume={!lead.team?.roadmap && !active(lead) && lead.team?.checkpoint ? onResume : undefined}
    onApprove={(id,entryId,allow)=>act(id+'/approve',{entryId,allow})}/>
}
