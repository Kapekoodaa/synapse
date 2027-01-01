import { RunHistory } from './RunHistory'
import { RedirectStep, UsageBreakdown, type Redirect } from './MissionInsights'
import { projectIndex, projectSummary, tuneStep, suggestPaths } from './planAssist'
import { RoadmapHandoff } from './RoadmapHandoff'
import { memoryIndex } from './projectMemory'
import { MissionSection } from './MissionSection'
import { matchesRef } from './StepMemories'
import type { Note } from '../../../packages/shared/src/model'
import { BudgetReview, budgetChoice } from './BudgetReview'
import { runAllowance } from '../../../packages/shared/src/runAllowance'
import { LiveAgents } from './LiveAgents'
import { RolePicker, routingLabel } from './RolePicker'
import { VisualGallery } from './VisualGallery'
import { tokenCeiling, creationBrief } from '../../../packages/shared/src/roadmap'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  CirclePause,
  FileDiff,
  Layers,
  Play,
  Sparkles,
  X,
  SlidersHorizontal,
  Activity,
  ShieldCheck,
} from 'lucide-react'
import {
  active,
  names,
  providers,
  type Provider,
  type Session,
  type Entry,
} from '../../../packages/shared/src/model'
import type { Roadmap, RoadmapPlan, RoadmapStep } from '../../../packages/shared/src/roadmap'
import { tools, type Verification, type VisualEvidence } from '../../../packages/shared/src/verification'
import { api, ApiError } from './api'
import { DiffView } from './DiffView'
import { TeamResources } from './TeamResources'
import { WavePreview } from './WavePreview'
import { RoadmapEditor } from './RoadmapEditor'
import { RoadmapProgress } from './RoadmapProgress'
import { parseRoadmapDraft } from './roadmapDraft'
import './mission.css'

interface Review {
  git: { diff: string; files: unknown[] }
  applyRevision?: string
  applyMessage?: string
  localEdits?: boolean
}
type Props = {
  streams: Map<string, string>
  project: string
  name: string
  installed: Record<Provider, boolean>
  onSaveMemory: (body: string) => Promise<string>
  notes: Note[]
  sessions: Session[]
  canCheck: boolean
  onOpen: (id: string) => void
}
const drafts = new Map<string, { goal: string; steps: RoadmapStep[]; planner?: string }>()
const blank = (): RoadmapStep => ({ text: '', after: [], tests: false, checkpoint: false })
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Request failed.')
export default function MissionControl({
  streams,
  project,
  name,
  installed,
  sessions,
  notes,
  onSaveMemory,
  canCheck,
  onOpen,
}: Props) {
  const memories = useMemo(() => memoryIndex(notes, sessions, project), [notes, sessions, project])
  const route = 'roadmap/' + encodeURIComponent(project)
  const [map, setMap] = useState<Roadmap | null>()
  const [overview, setOverview] = useState('')
  const [fresh, setFresh] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [review, setReview] = useState<Review>()
  const [evidence, setEvidence] = useState<{ before: VisualEvidence[]; after: VisualEvidence[] }>()
  const [planner, setPlanner] = useState(drafts.get(project)?.planner)
  const [newTotal, setNewTotal] = useState('')
  const [confirm, setConfirm] = useState<'start' | 'resume' | 'rollback' | 'detach' | 'cancel' | 'apply'>()
  const [plan, setPlan] = useState<RoadmapPlan>(() => ({
    provider: providers.find((p) => installed[p]) ?? 'codex',
    model: '',
    goal: drafts.get(project)?.goal ?? '',
    steps: drafts.get(project)?.steps ?? [blank()],
    mode: 'assisted',
    capacity: 3,
    runChecks: false,
    autoApply: false,
    repairLimit: 1,
    runtimeMinutes: 30,
    tokenBudget: 0,
  }))
  const generation = useRef(0)
  const related = sessions.filter(
    (s) =>
      s.team &&
      map?.steps.some((step) => step.leadId === s.team!.leadId || step.previous?.includes(s.team!.leadId)),
  )
  const retired = related.filter(
    (s) =>
      s.writable &&
      s.team?.base &&
      !active(s) &&
      (map?.status === 'cancelled' || map?.steps.some((step) => step.previous?.includes(s.team!.leadId))),
  )
  const editing = map === null || fresh
  const allowance =
    map &&
    runAllowance(
      map.tokens,
      tokenCeiling(map),
      Math.max(0, map.elapsed - (map.runStartElapsed ?? 0)),
      map.runtimeMinutes,
    )
  const increase = confirm === 'resume' && map?.tokenBudget
    ? budgetChoice(map.tokens, map.tokenBudget, map.reservePercent ?? 0, newTotal)
    : undefined
  const working = map?.status === 'running'
  const checks = plan.checksToRun ?? ['typescript']
  useEffect(() => {
    let live = true
    setEvidence(undefined)
    if (map?.visualReady)
      void api<{ before: VisualEvidence[]; after: VisualEvidence[] }>(route + '/evidence')
        .then((data) => {
          if (live) setEvidence(data)
        })
        .catch((e) => {
          if (live) setError(errorText(e))
        })
    return () => {
      live = false
    }
  }, [route, map?.visualReady, map?.checks, map?.snapshot?.id, map?.status])
  const patch = (changes: Partial<RoadmapPlan>) => {
    setConfirm(undefined)
    setPlan((prev) => ({ ...prev, ...changes }))
  }
  useEffect(() => {
    if (editing) drafts.set(project, { goal: plan.goal, steps: plan.steps, planner })
  }, [project, plan, planner, editing])
  useEffect(() => {
    let live = true
    const load = async () => {
      const i = ++generation.current
      try {
        const data = await api<Roadmap | null>(route)
        if (live && i === generation.current) setMap(data)
      } catch (e) {
        if (live) setError(errorText(e))
      }
    }
    if (!busy) void load()
    const timer = working && !busy ? window.setInterval(load, 1600) : undefined
    return () => {
      live = false
      window.clearInterval(timer)
    }
  }, [route, working, busy])
  useEffect(() => {
    if (!planner) return
    let live = true
    let timer: number
    async function read() {
      try {
        const { sessions: all } = await api<{ sessions: Session[] }>('workspace')
        if (!live) return
        const session = all.find((s) => s.id === planner)
        if (session && active(session)) {
          timer = window.setTimeout(read, 1800)
          return
        }
        if (!session) throw new Error('Planning session unavailable. Retry the draft or edit steps manually.')
        if (session.status === 'stopped') throw new Error('Planning stopped. Your steps are unchanged.')
        const events = await api<Entry[]>('events/' + session.id)
        if (!live) return
        if (session.status !== 'complete') {
          // The provider may emit a generic exit error after the specific cause.
          const reason = events
            .find((e) => e.type === 'error' && e.text.trim())
            ?.text.trim()
            .slice(0, 400)
          const recovery =
            plan.steps.length > 1 && plan.steps.some((step) => !step.text.trim())
              ? 'Fill in the blank steps to tune locally, or retry the draft.'
              : 'Try Tune locally or edit the steps manually.'
          throw new Error((reason || 'Planning ended without a draft.') + ' ' + recovery)
        }
        const steps = parseRoadmapDraft(events.filter((e) => e.type === 'agent').at(-1)?.text ?? '')
        if (live) patch({ steps })
      } catch (e) {
        if (live) setError(errorText(e))
      }
      if (live) setPlanner(undefined)
    }
    void read()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [planner])
  async function act(
    action:
      | 'prepare'
      | 'start'
      | 'pause'
      | 'resume'
      | 'rollback'
      | 'detach'
      | 'cancel'
      | 'review'
      | 'apply'
      | 'propose'
      | 'import'
      | 'tune'
      | 'redirect',
    redirect?: Redirect,
  ) {
    if (busy) return
    generation.current++
    setBusy(true)
    setError('')
    setConfirm(undefined)
    try {
      if (action === 'prepare') {
        if (plan.provider === 'grok' && !plan.routing) {
          const files = await api<{files:string[]}>('code/' + project).then(data => data.files).catch(() => [])
          const index = projectIndex(files)
          patch({steps:plan.steps.map(step => suggestPaths(step,index))})
        }
        setConfirm('start')
      } else if (action === 'tune') {
        const { files, truncated } = await api<{ files: string[]; truncated: boolean }>('code/' + project)
        const index = projectIndex(files)
        setOverview(
          [
            files.length.toLocaleString() +
              (truncated ? '+' : '') +
              (files.length === 1 && !truncated ? ' tracked path' : ' tracked paths'),
            ...projectSummary(files),
          ].join(' · '),
        )
        patch({ steps: plan.steps.map((s) => tuneStep(s, plan.goal, index)) })
      } else if (action === 'import') {
        const data = await api<{ goal: string; steps: { text: string; done: boolean }[] }>('plan/' + project)
        const steps = data.steps
          .filter((s) => !s.done)
          .slice(0, 24)
          .map((s, i) => ({ ...blank(), text: s.text, after: i ? [i] : [] }))
        if (!data.goal && !steps.length)
          throw new Error('Save a project goal or some unfinished steps first.')
        patch({ goal: data.goal || plan.goal, steps: steps.length ? steps : [blank()] })
      } else if (action === 'propose') {
        const session = await api<Session>(route + '/plan', {
          provider: plan.provider,
          model: plan.model,
          goal: plan.goal,
        })
        setPlanner(session.id)
      } else if (action === 'review') {
        setReview(await api<Review>(route + '/review'))
      } else {
        const request = {
          action,
          confirm: true,
          ...(action === 'redirect' ? redirect : {}),
          ...(action === 'resume' && increase?.tokenBudget ? { tokenBudget: increase.tokenBudget } : {}),
          ...(action === 'start' ? { plan } : { id: map?.id, revision: map?.revision }),
          ...(action === 'apply' ? { applyRevision: review?.applyRevision } : {}),
        }
        // Dispatch can advance the revision between polls. Retry only a pause
        // of the same running roadmap, keeping all other conflict checks intact.
        const next = await api<Roadmap>(route, request).catch(async (error) => {
          if (action !== 'pause' || !map || !(error instanceof ApiError) || error.status !== 409) throw error
          const latest = await api<Roadmap | null>(route)
          if (latest?.id !== map.id || latest.status !== 'running') throw error
          return api<Roadmap>(route, { ...request, revision: latest.revision })
        })
        setMap(next)
        setReview(undefined)
        setFresh(false)
        if (action === 'start') drafts.delete(project)
      }
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const choices = providers.filter((p) => installed[p])
  const side = useRef<HTMLElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (review && preview.current) {
      preview.current.focus({ preventScroll: true })
      preview.current.scrollIntoView({ block: 'center' })
    }
  }, [review])

  function startIssue() {
    if (!installed[plan.provider]) return 'Connect a roadmap provider to start.'
    if (!plan.goal.trim()) return 'Describe the goal to get started.'
    if (!plan.steps.length) return 'Add a step or draft a plan.'
    for (const [i, step] of plan.steps.entries()) {
      if (!step.text.trim())
        return plan.steps.length === 1
          ? 'Fill in step 1 or tune the plan locally.'
          : 'Fill in step ' + (i + 1) + ' to continue.'
      if (step.memories?.some((ref) => !memories.some((m) => matchesRef(m.note, ref))))
        return 'Update changed or missing memories in step ' + (i + 1) + '.'
    }
    if (Object.values(plan.routing ?? {}).some((route) => !installed[route.provider]))
      return 'Choose an available provider for each role.'
    if (plan.mode === 'autopilot' && (!plan.runChecks || !(plan.tokenBudget > 0)))
      return 'Set a token limit and enable checks for Autopilot.'
    if (plan.runChecks && !checks.length) return 'Select at least one check.'
    if (plan.runChecks && checks.includes('custom') && !plan.custom?.trim()) return 'Enter a custom check.'
    return ''
  }
  const issue = editing ? startIssue() : ''
  const confirmingPlan = confirm === 'start' ? plan : confirm === 'resume' ? map : undefined
  const disabled = busy || !!planner || !!confirm
  return (
    <div className="mission">
      <div className="mission-eyebrow">
        <Layers size={15} />
        {name}
        <span className="spacer" />
        {(editing || map) && (
          <button
            type="button"
            className="btn sm mission-jump"
            disabled={!!confirm}
            onClick={() => {
              side.current?.focus({ preventScroll: true })
              side.current?.scrollIntoView({ block: 'start' })
            }}
          >
            {editing ? <SlidersHorizontal size={14} /> : <Activity size={14} />}
            {editing ? 'Run settings' : 'Run details'}
          </button>
        )}
        <span className="mission-state" data-state={editing ? 'draft' : map?.status}>
          {editing ? 'Draft' : map?.status}
        </span>
      </div>
      {editing ? (
        <fieldset disabled={disabled} className="mission-plan">
          <div className="mission-primary">
            <label className="mission-goal">
              What should the team build?
              <textarea
                value={plan.goal}
                rows={2}
                placeholder="Describe the outcome and how to verify it"
                maxLength={4000}
                onChange={(e) => patch({ goal: e.target.value })}
              />
            </label>
            <div className="mission-actions">
              <select
                aria-label="Roadmap provider"
                value={plan.provider}
                onChange={(e) => patch({ provider: e.target.value as Provider, model: '' })}
              >
                {!choices.length && <option>Connect an agent first</option>}
                {choices.map((p) => (
                  <option key={p} value={p}>
                    {names[p]}
                  </option>
                ))}
              </select>
              <button
                className="btn sm"
                disabled={!plan.goal.trim() || !installed[plan.provider]}
                onClick={() => act('propose')}
              >
                <Sparkles size={14} />
                {planner ? 'Planning…' : 'Draft with agent'}
              </button>
              <button
                type="button"
                className="btn sm"
                disabled={
                  !plan.goal.trim() || (plan.steps.length > 1 && plan.steps.some((s) => !s.text.trim()))
                }
                onClick={() => act('tune')}
              >
                Tune locally
              </button>
              <button className="btn ghost sm" onClick={() => act('import')}>
                Use project plan
              </button>
            </div>
            {error && (
              <div role="alert" className="error">
                {error}
              </div>
            )}
            <p className="muted">
              Draft replaces the steps. Tune locally suggests roles, files and checks without calling a model.
              {overview && (
                <span className="roadmap-guidance" role="status">
                  {' '}
                  {overview}
                </span>
              )}
            </p>
            <WavePreview plan={plan} />
            <RoadmapEditor
              memories={memories}
              goal={plan.goal}
              steps={plan.steps}
              onChange={(steps) => patch({ steps })}
              disabled={disabled}
            />
          </div>
          <section ref={side} tabIndex={-1} aria-label="Run settings" className="mission-side">
            <h3>
              <SlidersHorizontal size={16} />
              Run settings
            </h3>
            <RolePicker plan={plan} installed={installed} patch={patch} />
            <div className="mission-strategy">
              <label>
                Execution mode
                <select
                  value={plan.mode}
                  onChange={(e) => {
                    const mode = e.target.value as RoadmapPlan['mode']
                    patch({
                      mode,
                      autoApply: false,
                      ...(mode === 'autopilot'
                        ? {
                            runChecks: true,
                            tokenBudget: plan.tokenBudget || 1000000,
                            replacements: 1,
                            reservePercent: 10,
                          }
                        : { replacements: 0, reservePercent: 0 }),
                    })
                  }}
                >
                  <option value="supervised">Supervised</option>
                  <option value="assisted">Assisted</option>
                  <option value="autopilot" disabled={!canCheck}>
                    Autopilot
                  </option>
                </select>
              </label>
              <span>
                {plan.mode === 'supervised'
                  ? 'Review each step before the next team starts.'
                  : plan.mode === 'autopilot'
                    ? 'Run checks and respect approval checkpoints. Replace stalled teams, retry rejected work and split conflicting steps within the limits below.'
                    : 'Run independent teams in parallel and pause at checkpoints or when a step needs help.'}
              </span>
            </div>
            <div className="mission-actions" role="group" aria-label="Run presets">
              {([
                ['Economy', 3, 250000, 30, 1, 0],
                ['Balanced', 6, 500000, 45, 1, 1],
                ['Thorough', 6, 1000000, 60, 2, 1],
              ] as const).map(([label, capacity, tokenBudget, runtimeMinutes, repairLimit, replacements]) => (
                <button key={label} type="button" className="btn sm"
                  onClick={() => patch({capacity, tokenBudget, runtimeMinutes, repairLimit, autoApply:false,
                    ...(plan.mode === 'autopilot' ? {replacements, reservePercent:10} : {})})}>
                  {label}
                </button>
              ))}
            </div>
            <small className="muted">Presets set limits and turn off automatic Apply. Your checks stay selected.</small>
            <div className="mission-limits">
              <label>
                Concurrent agents
                <select value={plan.capacity} onChange={(e) => patch({ capacity: Number(e.target.value) })}>
                  {[3, 4, 6, 8, 10, 12].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <label>
                Run time
                <select
                  value={plan.runtimeMinutes}
                  onChange={(e) => patch({ runtimeMinutes: Number(e.target.value) })}
                >
                  {[15, 30, 45, 60, 120, 240].map((n) => (
                    <option key={n} value={n}>
                      {n} min
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Reported tokens
                <select
                  value={plan.tokenBudget}
                  onChange={(e) => patch({ tokenBudget: Number(e.target.value) })}
                >
                  {[0, 50000, 100000, 250000, 500000, 1000000, 5000000, 10000000].map((n) => (
                    <option key={n} value={n} disabled={plan.mode === 'autopilot' && !n}>
                      {n ? n.toLocaleString() : 'No limit'}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Repairs per step
                <select
                  value={plan.repairLimit}
                  onChange={(e) => patch({ repairLimit: Number(e.target.value) })}
                >
                  {[0, 1, 2, 3, 5].map((n) => (
                    <option key={n} value={n}>
                      {n || 'Off'}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {plan.mode === 'autopilot' && (
              <div className="mission-limits">
                <label>
                  Fresh teams per step
                  <select
                    value={plan.replacements}
                    onChange={(e) => patch({ replacements: Number(e.target.value) })}
                  >
                    {[0, 1, 2, 3].map((n) => (
                      <option key={n} value={n}>
                        {n || 'Off'}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Token reserve
                  <select
                    value={plan.reservePercent}
                    onChange={(e) => patch({ reservePercent: Number(e.target.value) })}
                  >
                    {[0, 10, 20, 30, 50].map((n) => (
                      <option key={n} value={n}>
                        {n}%
                      </option>
                    ))}
                  </select>
                </label>
                <small>Pause at {tokenCeiling(plan).toLocaleString()} reported tokens.</small>
              </div>
            )}
            {plan.tokenBudget > 0 && (
              <small className="muted">
                This total covers all attempts and resumes. Reports include cached input and may arrive after a turn
                finishes, so active agents can exceed the limit.
              </small>
            )}
            <h3 className="mission-verify">
              <ShieldCheck size={16} />
              Verification
            </h3>
            <label className="mission-permission">
              <input
                type="checkbox"
                disabled={!canCheck || plan.mode === 'autopilot'}
                checked={plan.runChecks}
                onChange={(e) =>
                  patch({
                    runChecks: e.target.checked,
                    autoApply: false,
                    checksToRun: ['typescript'],
                    custom: undefined,
                  })
                }
              />
              Run isolated checks before review and after integration
            </label>
            {!canCheck && <p className="muted">Checks require Linux and bubblewrap.</p>}
            {plan.runChecks && (
              <div className="mission-checks">
                {(Object.keys(tools) as Verification[]).map((key) => (
                  <label key={key} className="mission-permission">
                    <input
                      type="checkbox"
                      checked={checks.includes(key)}
                      onChange={(e) =>
                        patch({
                          checksToRun: e.target.checked ? [...checks, key] : checks.filter((k) => k !== key),
                          autoApply: false,
                          ...(key === 'custom' ? { custom: undefined } : {}),
                        })
                      }
                    />
                    {tools[key]}
                  </label>
                ))}
                {checks.includes('custom') && (
                  <label>
                    Command
                    <input
                      type="text"
                      maxLength={300}
                      value={plan.custom ?? ''}
                      placeholder="node scripts/check.js"
                      onChange={(e) => patch({ custom: e.target.value })}
                    />
                  </label>
                )}
                <small>
                  Only run trusted projects. Tools use a read-only checkout, temporary storage and an isolated
                  network. TypeScript also runs changed .spec files in Playwright. Choose Playwright for the
                  full suite. Custom checks accept node, python3 or cargo with simple arguments. Visual checks
                  save desktop and mobile images locally.
                </small>
              </div>
            )}
            {plan.runChecks && plan.mode !== 'supervised' && (
              <label className="mission-permission">
                <input
                  type="checkbox"
                  checked={plan.autoApply}
                  onChange={(e) => patch({ autoApply: e.target.checked })}
                />
                Automatically apply the final verified patch to this project
              </label>
            )}
          </section>
        </fieldset>
      ) : map ? (
        <div className="mission-run">
          <h3 className="mission-title">{map.goal}</h3>
          <div className="mission-primary">
            <div role="status" className="mission-message">
              {map.message}
            </div>
            {map.status === 'paused' && (
              <RedirectStep
                key={map.id + ':' + map.revision}
                map={map}
                choices={choices}
                disabled={busy || !!confirm}
                save={(draft) => void act('redirect', draft)}
              />
            )}
            {map.steps.map(
              (s, i) =>
                s.redirected && (
                  <div className="muted" key={i}>
                    Step {i + 1} · {routingLabel(s.redirected)} · {s.text}
                  </div>
                ),
            )}
            {map.checks && <div className="muted">{map.checks}</div>}
            {map.visualReady && evidence && <VisualGallery evidence={evidence} />}
            <LiveAgents key={map.id} map={map} sessions={related} streams={streams} openTeam={onOpen} />
            <RoadmapProgress streams={streams} map={map} sessions={related} onOpen={onOpen} />
            {(map.status === 'ready' || map.status === 'applied') && (
              <RoadmapHandoff key={map.id + map.status} map={map} onSave={onSaveMemory} />
            )}
          </div>
          <section ref={side} tabIndex={-1} aria-label="Run details" className="mission-side">
            <h3>
              <Activity size={16} />
              Run details
            </h3>
            <div className="mission-metrics">
              <span className="mission-route">
                {map.mode ?? 'assisted'} · {routingLabel(map)}
              </span>
              <dl className="mission-stats">
                <div>
                  <dt>Elapsed</dt>
                  <dd>
                    {Math.floor(Math.round(map.elapsed / 1000) / 60)}m {Math.round(map.elapsed / 1000) % 60}s
                  </dd>
                </div>
                <div>
                  <dt>Time limit</dt>
                  <dd>{map.runtimeMinutes} min</dd>
                </div>
                <div>
                  <dt>Concurrent turns</dt>
                  <dd>{map.capacity} max</dd>
                </div>
                <div>
                  <dt>Reported tokens</dt>
                  <dd>{map.tokens ? map.tokens.toLocaleString() : 'No report'}</dd>
                </div>
              </dl>
              {map.tokenBudget > 0 && (
                <span>
                  {map.tokens.toLocaleString()} / {map.tokenBudget.toLocaleString()} tokens across all runs
                </span>
              )}
              <TeamResources sessions={related} />
            </div>
            {working && allowance && (
              <div className="mission-metrics">
                <span>{Math.ceil(allowance.msLeft / 60000)} min left</span>
                {allowance.tokensLeft !== null && (
                  <span>
                    {allowance.tokensLeft.toLocaleString()} reported tokens until pause
                    {map.reservePercent ? ' · ' + map.reservePercent + '% reserve' : ''}
                  </span>
                )}
              </div>
            )}
            {map.runChecks && (
              <small>
                Checks · {(map.checksToRun ?? ['typescript']).map((key) => tools[key]).join(' · ')}{' '}
                {map.custom}
              </small>
            )}
            <UsageBreakdown key={'usage-' + map.id} map={map} sessions={related} />
            {map.steps.some((s) => s.memories?.length) && (
              <MissionSection label="Attached project memories">
                {map.steps.map((s, i) =>
                  s.memories?.map((ref) => (
                    <p key={i + ref.id}>
                      Step {i + 1} · {ref.path}{' '}
                      {memories.some((m) => matchesRef(m.note, ref)) ? '' : ' · changed or missing'}
                    </p>
                  )),
                )}
                {map.status === 'paused' &&
                  map.steps.some((s) => s.memories?.length && ['blocked', 'pending'].includes(s.state)) && (
                    <button
                      className="btn sm"
                      disabled={busy || !!confirm}
                      onClick={() => setConfirm('detach')}
                    >
                      Remove unfinished steps’ memories
                    </button>
                  )}
              </MissionSection>
            )}
            {!!retired.length && (
              <MissionSection label={<>Previous worktree locations · {retired.length}</>}>
                <p className="muted">
                  These attempts are outside the current patch. Check each folder for unsaved work before
                  removing it.
                </p>
                {retired.map((member) => (
                  <div key={member.id}>
                    <button className="btn sm" onClick={() => onOpen(member.id)}>
                      {member.team!.role} · {names[member.provider]}
                    </button>
                    <code>{member.location}</code>
                  </div>
                ))}
              </MissionSection>
            )}
            {!!map.history?.length && (
              <MissionSection label={<>Run history · {map.history.length}</>}>
                <RunHistory key={map.id} map={map} sessions={related} />
              </MissionSection>
            )}
            {map.snapshot && (
              <MissionSection label="Integration checkout">
                <code>{map.snapshot.location}</code>
                {map.rollback && ['ready', 'paused'].includes(map.status) && (
                  <button
                    className="btn sm"
                    disabled={busy || !!confirm}
                    onClick={() => setConfirm('rollback')}
                  >
                    Roll back last wave
                  </button>
                )}
              </MissionSection>
            )}
          </section>
          {review && (
            <div
              ref={preview}
              tabIndex={-1}
              role="region"
              aria-label="Patch preview"
              className="mission-preview"
            >
              <strong>{review.git.files.length} changed files</strong>
              <DiffView label="Combined roadmap patch" diff={review.git.diff} />
              {review.localEdits && (
                <p>Some target files also contain local edits. They will remain unstaged.</p>
              )}
              {review.applyMessage && <p>{review.applyMessage}</p>}
            </div>
          )}
        </div>
      ) : (
        <p>Loading roadmap…</p>
      )}
      {!editing && error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {planner && (
        <button
          className="btn sm"
          onClick={() => void api('sessions/' + planner + '/stop', {}).catch((e) => setError(errorText(e)))}
        >
          Stop planning
        </button>
      )}
      {confirm ? (
        <div className="mission-confirm">
          <p>
            {confirm === 'apply'
              ? 'Apply the reviewed changes to ' + name + '? They will remain unstaged.'
              : confirm === 'detach'
                ? 'Remove memories from pending and blocked steps? Affected teams will restart in fresh sessions when you resume. Existing worktrees and earlier conversations will remain. Automatic Apply will turn off.'
                : confirm === 'rollback'
                  ? 'Return to the checkpoint before the last integrated wave? Later attempts will return to pending. Worktrees are retained. Automatic Apply will be turned off.'
                  : confirm === 'cancel'
                    ? 'Stop this roadmap permanently? Worktrees and agent history will be kept.'
                    : (confirm === 'start'
                        ? 'Start ' +
                          plan.steps.length +
                          (plan.steps.length === 1 ? ' step with ' : ' steps with ') +
                          routingLabel(plan) +
                          ' in ' +
                          plan.mode +
                          ' mode? '
                        : 'Resume unfinished work with ' +
                          (map ? routingLabel(map) : '') +
                          ' and reset the runtime timer? ') +
                      'Writers edit separate checkouts. Approved steps are committed only in detached worktrees. ' +
                      ((confirm === 'start' ? plan : map)?.runChecks &&
                      (confirm === 'start' ? checks : (map?.checksToRun ?? ['typescript'])).includes(
                        'typescript',
                      )
                        ? 'Changed .spec files will run in Playwright. '
                        : '') +
                      ((confirm === 'start' ? plan : map)?.autoApply && !increase?.tokenBudget
                        ? 'The verified result will be applied to this project automatically.'
                        : 'Applying to this project needs your confirmation.')}
          </p>
          {confirm === 'resume' && map && map.tokenBudget > 0 && (
            <BudgetReview used={map.tokens} limit={map.tokenBudget} reservePercent={map.reservePercent}
              value={newTotal} onChange={setNewTotal} />
          )}
          {confirmingPlan?.steps.map((s, i) =>
            s.direct === undefined && confirmingPlan.provider === 'grok' && !confirmingPlan.routing && creationBrief(s.text)
              ? <p key={'scope'+i}>Step {i+1} · Local assignments for named files · Verifier first</p>
              : s.guided || ('redirected' in s && s.redirected) ? (
              <p key={'scope' + i}>
                Step {i + 1} · {s.tests ? '5 roles' : '4 roles'} ·{' '}
                {s.direct ? 'Local assignments' : 'Agent planning'}
                {s.focus?.length ? ' · Path hints: ' + s.focus.join(', ') : ''}
              </p>
            ) : null,
          )}
          {confirmingPlan?.steps.map((s, i) =>
            s.memories?.length ? (
              <p key={i}>
                Step {i + 1} shares {s.memories.map((m) => m.path).join(', ')} with its team.
              </p>
            ) : null,
          )}
          {confirmingPlan && (
            <p className="muted">
              {confirmingPlan.runtimeMinutes} min · {confirmingPlan.capacity} concurrent turns ·{' '}
              {confirmingPlan.tokenBudget
                ? 'pause at ' + (increase?.ceiling ?? tokenCeiling(confirmingPlan)).toLocaleString() + ' reported tokens'
                : 'no token limit'}
              {confirmingPlan.mode === 'autopilot' &&
                ' · replacement teams per step up to ' + (confirmingPlan.replacements ?? 1)}
            </p>
          )}
          <div className="mission-actions">
            <button className="btn sm" onClick={() => setConfirm(undefined)}>
              Go back
            </button>
            <button className="btn primary sm" disabled={busy || increase?.valid === false} onClick={() => act(confirm)}>
              Confirm {confirm}
            </button>
          </div>
        </div>
      ) : (
        <div className="mission-actions mission-footer">
          {editing ? (
            <>
              <span className="muted" role="status">
                {issue || (
                  <>
                    {plan.steps.length} {plan.steps.length === 1 ? 'step' : 'steps'} · starts at the latest
                    commit · {plan.runChecks ? 'Checks enabled' : 'Checks off'}
                  </>
                )}
              </span>
              <span className="spacer" />
              <button
                className="btn primary"
                disabled={!!issue || disabled}
                onClick={() => void act('prepare')}
              >
                Start roadmap
                <ArrowRight size={15} />
              </button>
            </>
          ) : (
            map && (
              <>
                {working ? (
                  <button className="btn" disabled={busy} onClick={() => act('pause')}>
                    <CirclePause size={15} />
                    Pause roadmap
                  </button>
                ) : (
                  <>
                    {map.status === 'paused' && (
                      <button className="btn primary" disabled={busy} onClick={() => {setNewTotal(''); setConfirm('resume')}}>
                        <Play size={14} />
                        Resume roadmap
                      </button>
                    )}
                    {map.snapshot && (
                      <button
                        className={map.status === 'ready' && !review ? 'btn primary' : 'btn'}
                        disabled={busy}
                        onClick={() => act('review')}
                      >
                        <FileDiff size={14} />
                        Review combined patch
                      </button>
                    )}
                    {map.status === 'ready' && review?.applyRevision && (
                      <button className="btn primary" disabled={busy} onClick={() => setConfirm('apply')}>
                        <Check size={14} />
                        Apply to project
                      </button>
                    )}
                    <span className="spacer" />
                    {map.status === 'ready' || map.status === 'paused' ? (
                      <button className="btn ghost sm" disabled={busy} onClick={() => setConfirm('cancel')}>
                        <X size={14} />
                        Cancel roadmap
                      </button>
                    ) : (
                      <button
                        className="btn primary"
                        onClick={() => {
                          setFresh(true)
                          setReview(undefined)
                          patch({
                            goal: '',
                            steps: [blank()],
                            autoApply: false,
                            runChecks: false,
                            mode: 'assisted',
                            reservePercent: 0,
                            replacements: 0,
                            routing: undefined,
                          })
                        }}
                      >
                        New roadmap
                      </button>
                    )}
                  </>
                )}
              </>
            )
          )}
        </div>
      )}
    </div>
  )
}
