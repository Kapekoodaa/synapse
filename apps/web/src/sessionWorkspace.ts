import {active, names, type Entry, type Session} from '../../../packages/shared/src/model'

export function recentGroups(sessions:Session[], limit=8) {
  const groups: {label:string; items:Session[]}[] = [
    {label:'Approval needed',items:[]},
    {label:'Running',items:[]},
    {label:'Pinned',items:[]},
    {label:'Recent',items:[]},
  ]
  for (const session of [...sessions].sort((a,b)=>b.updated-a.updated)) {
    if (session.status==='waiting') groups[0].items.push(session)
    else if (active(session)) groups[1].items.push(session)
    else if (!session.archived) {
      if(session.pinned)groups[2].items.push(session)
      else if(groups[3].items.length<limit)groups[3].items.push(session)
    }
  }
  return groups.filter(group=>group.items.length)
}

// A handoff is a new, editable prompt. Include only visible conversation text.
// Never forward provider IDs, tool results, approval payloads, or live streams.
export function handoffPrompt(session:Session,events:Entry[]) {
  const turns=events.filter(e=>e.sessionId===session.id)
  const start=turns.findLastIndex(e=>e.type==='user')
  const last=turns.slice(Math.max(start,0)).findLast(e=>e.type==='agent')
  const excerpt=(s:string)=>s.length<=6000?s:s.slice(0,6000)+'\n[Excerpt ends here]'
  return [
    'Continue work on “'+session.title+'” from '+names[session.provider]+'.',
    start>=0?'Last request\n'+excerpt(turns[start].text):'',
    last?'Last response\n'+excerpt(last.text):'',
    'Check the current project state before making changes.'
  ].filter(Boolean).join('\n\n')
}

export const fileLeaf = (path:string) => path.split(/[\\/]/).at(-1) || path
