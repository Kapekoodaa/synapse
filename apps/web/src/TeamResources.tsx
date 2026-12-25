import * as Popover from '@radix-ui/react-popover'
import { Activity, ChevronDown } from 'lucide-react'
import { useEffect, useState } from 'react'
import { names, providers, type Provider, type Session } from '../../../packages/shared/src/model'
import { reportedCosts, reportedTokens, type HostResources, type Quota } from '../../../packages/shared/src/resources'
import { api } from './api'
import './teamResources.css'

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 })
const percent = (value: number | null) =>
  value === null ? '—' : value.toLocaleString(undefined, { maximumFractionDigits: 2 }) + '%'

function useHostResources() {
  const [host, setHost] = useState<HostResources>({ cpuPercent: null, ramPercent: null })
  useEffect(() => {
    let timer: number | undefined
    let stopped = false,
      pending = false
    async function refresh(warmup = false) {
      window.clearTimeout(timer)
      if (document.hidden || stopped || pending) return
      pending = true
      const next = await api<HostResources>('resources').catch(() => null)
      pending = false
      if (document.hidden || stopped) return
      setHost(next ?? { cpuPercent: null, ramPercent: null })
      timer = window.setTimeout(refresh, warmup && next?.cpuPercent === null ? 1000 : 5000)
    }
    const resume = () => void refresh(true)
    resume()
    document.addEventListener('visibilitychange', resume)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [])
  return host
}

function quotaLabel(quota: Quota) {
  if (quota.source === 'codex') return quota.windows.map(({usedPercent, minutes, reset}, i) => {
    const label = minutes === 10080 ? 'Weekly' : minutes && minutes % 60 === 0 ? minutes / 60 + 'h' :
      minutes ? minutes + 'm' : i ? 'Secondary' : 'Primary'
    const when = reset ? ' · Resets ' + new Date(reset*1000).toLocaleString(undefined, {dateStyle:'short',timeStyle:'short'}) : ''
    return label + ' · ' + percent(100 - usedPercent) + ' left' + when
  }).join('\n')
  if (quota.source === 'grok') {
    const limit = quota.period ? quota.period + ' limit' : 'plan limit'
    const reset = quota.resetsAt
      ? ' · Resets ' +
        new Date(quota.resetsAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
      : ''
    return percent(quota.usedPercent) + ' of ' + limit + ' used' + reset
  }
  if (quota.source === 'codex-lb') {
    const { primaryRemainingPercent: primary, secondaryRemainingPercent: secondary } = quota
    return [
      'Next eligible account',
      primary != null && percent(primary) + ' primary left',
      secondary != null && percent(secondary) + ' secondary left',
    ]
      .filter(Boolean)
      .join(' · ')
  }
  return 'Quota unavailable.'
}

function QuotaCheck({ provider }: { provider: Provider }) {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Quota>()
  const label = names[provider]
  async function check() {
    setBusy(true)
    try {
      setResult(await api<Quota>('resources/quota', { provider }))
    } catch {
      setResult({ source: 'unavailable' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="resource-quota">
      <div className="row">
        <span>{label}</span>
        <span className="spacer" />
        {provider === 'opencode' ? (
          <span className="muted">Quota unavailable</span>
        ) : (
          <button
            type="button"
            className="btn sm"
            aria-label={busy ? 'Checking… ' + label : 'Check quota for ' + label}
            disabled={busy}
            onClick={check}
          >
            {busy ? 'Checking…' : 'Check quota'}
          </button>
        )}
      </div>
      <div className="muted" role="status">
        {!busy && result && quotaLabel(result)}
      </div>
    </div>
  )
}

export function TeamResources({ sessions }: { sessions: Session[] }) {
  const host = useHostResources()
  const { tokens, reports, missing, earlier } = reportedTokens(sessions)
  const { costs, reports: costReports, missing: costMissing, discarded } = reportedCosts(sessions)
  const cpu = percent(host.cpuPercent),
    ram = percent(host.ramPercent)
  const scopes = (['thread', 'turn'] as const).filter((scope) => reports[scope] > 0)
  const costScopes = (['thread', 'turn'] as const).filter((scope) => costReports[scope] > 0)
  const costLabel = (value: number) =>
    'CLI estimate $' + value.toLocaleString('en-US', { maximumSignificantDigits: 4 })
  return (
    <div className="team-resources">
      <Popover.Root>
        <Popover.Trigger type="button" className="resource-strip" title="Team resources and quota">
          <span className="resource-name">Team resources and quota</span>
          <Activity className="resource-icon" size={16} aria-hidden />
          <span className="resource-host">
            Host
            <span>
              <span>
                CPU <b>{cpu}</b>
              </span>
              <span>
                RAM <b>{ram}</b>
              </span>
            </span>
          </span>
          <span className="resource-tokens">
            Tokens{missing > 0 && scopes.length > 0 && '*'}
            <span>
              {scopes.length === 0 && '—'}
              {scopes.map((scope) => (
                <span key={scope}>
                  <b>{compact.format(tokens[scope])}</b> {scope}
                </span>
              ))}
            </span>
          </span>
          <ChevronDown size={13} aria-hidden />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="resource-popover scroll"
            aria-label="Team resources and quota"
            align="end"
            sideOffset={7}
            collisionPadding={12}
          >
            <div className="row">
              <strong>Whole host</strong>
              <span className="spacer" />
              CPU {cpu} · RAM {ram}
            </div>
            <div className="resource-reports">
              <strong>Reported tokens</strong>
              {scopes.map((scope) => (
                <div key={scope} className="row">
                  <span className="muted">
                    {scope === 'thread' ? 'Full threads' : 'Turn reports'} ({reports[scope]})
                  </span>
                  <span className="spacer" />
                  {tokens[scope].toLocaleString()}
                </div>
              ))}
              {earlier > 0n && (
                <div className="muted">
                  Includes {earlier.toLocaleString()} tokens from earlier team passes.
                </div>
              )}
              {missing > 0 && (
                <div className="muted">
                  {scopes.length > 0 && '* '}
                  {missing} of {sessions.length} agents without a current report
                </div>
              )}
              <div className="resource-cost">
                <strong>Reported cost</strong>
                {costScopes.map((scope) => {
                  const value = costs[scope]
                  if (value === undefined) return null
                  return (
                    <div key={scope} className="row">
                      <span className="muted">
                        {scope === 'thread' ? 'Full threads' : 'Turn reports'} ({costReports[scope]})
                      </span>
                      <span className="spacer" />
                      {costLabel(value)}
                    </div>
                  )
                })}
                {discarded > 0 && (
                  <div className="muted">Earlier team passes have no reported costs.</div>
                )}
                {costMissing > 0 && (
                  <div className="muted">
                    {costScopes.length > 0 && '* '}
                    {costMissing} of {sessions.length} agents without a current cost report
                  </div>
                )}
                {costScopes.length === 0 && costMissing === 0 && discarded === 0 && (
                  <div className="muted">—</div>
                )}
              </div>
            </div>
            <strong>Provider quota</strong>
            {providers
              .filter((p) => sessions.some((s) => s.provider === p))
              .map((provider) => (
                <QuotaCheck key={provider} provider={provider} />
              ))}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}
