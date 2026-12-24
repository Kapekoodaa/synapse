import {useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent} from 'react'
import {BookOpen, CodeXml, FlaskConical, GitBranch, Plus, ScanSearch, UserRound, X} from 'lucide-react'
import {names, providers, type Assignment, type Provider} from '../../../packages/shared/src/model'
import {initialWorkers, MAX_BRIEF, MAX_ROLE, MAX_WORKERS, MIN_WORKERS} from '../../../packages/shared/src/team'
import './teamSetup.css'

const EXTRA_WORKERS: Assignment[] = [
  {role: 'Research', brief: 'Find relevant constraints and dependencies. Flag any open questions.', writable: false},
  {role: 'Review', brief: 'Review the approach for correctness and risks. Flag anything the lead should resolve.', writable: false},
]

function usedRoles(workers: readonly Assignment[]) {
  const used = new Set(['lead'])
  for (const worker of workers) used.add(worker.role.trim().toLowerCase())
  return used
}

function nextWorker(workers: readonly Assignment[]): Assignment {
  const used = usedRoles(workers)
  for (const preset of [...initialWorkers(), ...EXTRA_WORKERS]) {
    if (!used.has(preset.role.toLowerCase())) return {...preset, writable: false}
  }
  let n = workers.length + 1
  while (used.has(('worker ' + n).toLowerCase())) n += 1
  return {
    role: 'Worker ' + n,
    brief: 'Complete this assignment. Edit files only if edits are enabled.',
    writable: false,
  }
}

function roleIcon(role: string) {
  switch (role.toLowerCase().trim()) {
    case 'implementation': return CodeXml
    case 'verification': return FlaskConical
    case 'research': return BookOpen
    case 'review': return ScanSearch
    default: return UserRound
  }
}

function stopFormEnter(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.nativeEvent.isComposing) event.preventDefault()
}

function roleText(value: string) {
  return value.replace(/[\x00-\x1f\x7f]/g, '').slice(0, MAX_ROLE)
}

function briefText(value: string) {
  return value.replace(/\0/g, '').slice(0, MAX_BRIEF)
}

export function TeamSetup({workers, onChange, provider, installed, disabled}: {workers: Assignment[]; onChange: (workers: Assignment[]) => void; provider: Provider; installed: Record<Provider, boolean>; disabled: boolean}) {
  const uid = useId()
  const helpId = uid + 'help'
  const writeHelpId = uid + 'write-help'
  const addRef = useRef<HTMLButtonElement>(null)
  const pendingFocus = useRef<{kind: 'role' | 'add'; index: number} | null>(null)
  const [notice, setNotice] = useState('')
  const canAdd = !disabled && workers.length < MAX_WORKERS
  const canRemove = !disabled && workers.length > MIN_WORKERS

  useLayoutEffect(() => {
    const pending = pendingFocus.current
    if (!pending) return
    pendingFocus.current = null
    if (pending.kind === 'add') {
      addRef.current?.focus()
      return
    }
    document.getElementById(uid + 'role-' + pending.index)?.focus()
  }, [uid, workers])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 4000)
    return () => window.clearTimeout(timer)
  }, [notice])

  function patch(index: number, next: Partial<Assignment>) {
    if (disabled) return
    onChange(workers.map((worker, i) => i === index ? {...worker, ...next} : worker))
  }

  function addWorker() {
    if (!canAdd) return
    const added = nextWorker(workers)
    pendingFocus.current = {kind: 'role', index: workers.length}
    onChange([...workers, added])
    setNotice('Added ' + added.role + '.')
  }

  function removeWorker(index: number) {
    if (!canRemove) return
    const removed = workers[index]
    const next = workers.filter((_, i) => i !== index)
    const focusIndex = Math.min(index, next.length - 1)
    pendingFocus.current = next.length ? {kind: 'role', index: focusIndex} : {kind: 'add', index: 0}
    onChange(next)
    setNotice('Removed ' + (removed?.role.trim() || 'worker') + '.')
  }

  const editing = workers.filter(w => w.writable).length
  return (
    <fieldset className="team-setup" disabled={disabled} aria-describedby={helpId + ' ' + writeHelpId}>
      <legend>Workers</legend>
      <div className="assignment-heading">
        <p id={helpId}>Each worker gets your prompt and context. A {provider === 'codex' ? 'read-only' : 'plan-mode'} lead combines their answers.</p>
        <button ref={addRef} type="button" className="btn ghost sm" disabled={!canAdd} onClick={addWorker}>
          <Plus size={15} aria-hidden/>Add worker
        </button>
      </div>
      <ol className="assignment-list">
        {workers.map((worker, index) => {
          const n = index + 1
          const Icon = roleIcon(worker.role)
          return (
            <li key={index}>
              <div className="assignment-title">
                <Icon size={16} aria-hidden/>
                <input id={uid + 'role-' + index} type="text" value={worker.role}
                  placeholder="Worker role" maxLength={MAX_ROLE} autoComplete="off" spellCheck={false}
                  required aria-label={'Role for worker ' + n} onKeyDown={stopFormEnter}
                  onChange={event => patch(index, {role: roleText(event.target.value)})}/>
                {canRemove && <button type="button" className="icon" aria-label={'Remove ' + (worker.role.trim() || 'worker ' + n)}
                  onClick={() => removeWorker(index)}><X size={15} aria-hidden/></button>}
              </div>
              <select aria-label={'Provider for worker ' + n} value={worker.provider ?? ''}
                onChange={event => patch(index, {provider: providers.find(p=>p===event.target.value), writable:false})}>
                <option value="">Follow lead · {names[provider]}</option>
                {providers.map(p=><option key={p} value={p} disabled={!installed[p]}>
                  {names[p]}{installed[p] ? '' : ' · unavailable'}
                </option>)}
              </select>
              <textarea className="scroll" value={worker.brief} maxLength={MAX_BRIEF} rows={3}
                required placeholder="Describe this worker’s assignment…" aria-label={'Assignment for worker ' + n}
                onChange={event => patch(index, {brief: briefText(event.target.value)})}/>
              <div className="assignment-options">
                <label>
                  <input type="checkbox" checked={worker.writable} aria-describedby={writeHelpId}
                    aria-label={'Allow edits in a separate worktree for worker ' + n}
                    onChange={event => patch(index, {writable: event.target.checked})}/>
                  Allow edits in a separate worktree
                </label>
                {worker.brief.length > MAX_BRIEF * .85 && <small>{MAX_BRIEF - worker.brief.length} left</small>}
              </div>
            </li>
          )
        })}
      </ol>
      <p id={writeHelpId} className="assignment-access">
        <GitBranch size={15} aria-hidden/>
        <span>{editing
          ? 'Each writer starts at the latest commit, without local edits. Review and apply changes separately. ' +
            (workers.some(w=>w.writable && (w.provider ?? provider)==='grok') ? 'Grok can edit worktree files without asking.' : 'Each worker’s provider permissions apply.')
          : 'Workers inspect your current checkout. Enable edits to give a worker its own Git worktree.'}</span>
      </p>
      <span className="team-live" role="status">{notice}</span>
    </fieldset>
  )
}
