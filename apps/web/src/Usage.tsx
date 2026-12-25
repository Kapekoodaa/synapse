import { countdown } from './countdown'
import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { active, names, providers, type Session } from '../../../packages/shared/src/model'
import { api } from './api'
type Pool = {
  mode: 'auto' | 'direct' | 'preferred'
  preferred: string | null
  server: string
  accounts: {
    accountId: string
    displayName: string
    planType: string
    status: string
    primaryRemainingPercent?: number | null
    secondaryRemainingPercent?: number | null
    resetAtPrimary?: string | null
    resetAtSecondary?: string | null
  }[]
}
export function ProjectUsage({ sessions }: { sessions: Session[] }) {
  const reported = sessions.filter((s) => s.usage).sort((a, b) => b.updated - a.updated)
  return (
    <details className="settings-group project-usage">
      <summary>Project usage</summary>
      <p>
        {sessions.length} sessions · {sessions.filter(active).length} active · {reported.length} with usage
        data
      </p>
      {providers.map((provider) => {
        const entries = reported.filter((s) => s.provider === provider)
        if (!entries.length) return null
        return (
          <section key={provider}>
            <strong>{names[provider]}</strong>
            {(['turn', 'thread'] as const).map((scope) => {
              const subset = entries.filter((s) => s.usage?.scope === scope)
              if (!subset.length) return null
              const count = subset.reduce(
                (total, s) => total + s.usage!.inputTokens + s.usage!.outputTokens,
                0,
              )
              return (
                <div key={scope}>
                  <span>
                    {scope === 'turn' ? 'Last turn per session' : 'Reported threads'} · {subset.length}
                  </span>
                  <b>{count.toLocaleString()} tokens</b>
                </div>
              )
            })}
          </section>
        )
      })}
      {!!reported.length && (
        <details>
          <summary>Recent reports</summary>
          {reported.slice(0, 12).map((s) => (
            <section key={s.id}>
              <strong>
                {s.team?.role ?? names[s.provider]} · {s.title}
              </strong>
              <div>
                <span>
                  {names[s.provider]} · {s.usage!.scope}
                </span>
                <b>
                  {s.usage!.inputTokens.toLocaleString()} in · {s.usage!.outputTokens.toLocaleString()} out
                </b>
              </div>
              {s.usage!.costUsd != null && (
                <small>
                  CLI estimate: ${s.usage!.costUsd.toLocaleString('en-US', { maximumSignificantDigits: 4 })}
                </small>
              )}
            </section>
          ))}
        </details>
      )}
      <p>Provider snapshots may overlap. These are not billing totals or subscription percentages.</p>
    </details>
  )
}

function quota(label: string, now: number, value?: number | null, reset?: string | null) {
  return (
    <div className="quota">
      <span>{label}</span>
      <div>
        <small title={reset ? new Date(reset).toLocaleString() : undefined}>
          {value == null ? 'Unknown' : Math.round(value) + '% left'}
          {reset && countdown(reset, now) ? ' · ' + countdown(reset, now) : ''}
        </small>
        {value != null && (
          <meter
            min={0}
            max={100}
            low={11}
            high={20}
            optimum={100}
            value={value}
            aria-label={label + ' remaining'}
          />
        )}
      </div>
    </div>
  )
}
export function PoolSettings() {
  const [visible, setVisible] = useState(false)
  const [now, setNow] = useState(Date.now)
  const [checked, setChecked] = useState(0)
  const [url, setUrl] = useState('')
  async function connect(check: boolean) {
    setBusy(true)
    setError('')
    try {
      const data = await api<{ url?: string }>('balancer/device', { check })
      setUrl(data.url ?? '')
      if (check) await update()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const [pool, setPool] = useState<Pool>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!visible || !pool || busy) return
    const timer = setInterval(() => {
      if (document.hidden) return
      setNow(Date.now())
      if (Date.now() - checked >= 60000) void update()
    }, 30000)
    return () => clearInterval(timer)
  }, [visible, pool, busy, checked])
  async function update(choice?: string) {
    setBusy(true)
    setError('')
    try {
      if (choice !== undefined) {
        const mode = choice.startsWith('pin:') ? 'preferred' : choice
        const result = await api<Pick<Pool, 'mode' | 'preferred'>>('balancer', {
          mode,
          preferred: mode === 'preferred' ? choice.slice(4) : null,
        })
        setPool((prev) => (prev ? { ...prev, ...result } : undefined))
      } else {
        setPool((await api<Pool | null>('balancer')) ?? undefined)
        setNow(Date.now())
        setChecked(Date.now())
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <details
      className="settings-group pool-settings"
      onToggle={(e) => {
        setVisible(e.currentTarget.open)
        if (e.currentTarget.open && !busy) void update()
      }}
    >
      <summary>Codex LB</summary>
      {!pool && !url && (
        <p>
          Connect to compare account quotas and choose how Synapse routes Codex turns. Direct Codex is the
          default.
        </p>
      )}
      {(!pool || error || url) && (
        <div>
          {url && (
            <label>
              Open this address in your browser to approve Synapse.
              <input
                aria-label="Approval address"
                readOnly
                value={url}
                onFocus={(e) => e.currentTarget.select()}
              />
            </label>
          )}
          <div className="row">
            <button type="button" className="btn sm" disabled={busy} onClick={() => void connect(false)}>
              {url ? 'New code' : 'Connect Codex LB'}
            </button>
            {url && (
              <button
                type="button"
                className="btn sm primary"
                disabled={busy}
                onClick={() => void connect(true)}
              >
                Check approval
              </button>
            )}
          </div>
        </div>
      )}
      {pool && (
        <>
          <p>
            Routes new Codex turns across projects until you close Synapse. At 10% remaining, Synapse prefers
            an account with more quota.
          </p>
          <div className="row">
            {pool && (
              <select
                aria-label="Codex routing"
                disabled={busy}
                value={pool.mode === 'preferred' ? 'pin:' + pool.preferred : pool.mode}
                onChange={(e) => void update(e.target.value)}
              >
                <option value="direct">Direct · Codex CLI</option>
                <option value="auto">Automatic · most quota</option>
                {pool.accounts.map((a) => (
                  <option key={a.accountId} value={'pin:' + a.accountId}>
                    Prefer {a.displayName}
                  </option>
                ))}
              </select>
            )}
            <button type="button" className="btn sm" disabled={busy} onClick={() => void update()}>
              <RefreshCw size={13} />
              Refresh
            </button>
          </div>
        </>
      )}
      {error && (
        <p role="alert">
          {error}
          <button type="button" className="btn sm" disabled={busy} onClick={() => void update('direct')}>
            Use direct Codex
          </button>
        </p>
      )}
      {pool && (
        <small>
          {pool.server} · {error ? 'Last known' : 'Checked'} {new Date(checked).toLocaleTimeString()}
        </small>
      )}
      {pool?.accounts.map((a) => (
        <div className="pool-account" key={a.accountId}>
          <strong>{a.displayName}</strong> · {a.planType} · {a.status}
          {quota('Primary', now, a.primaryRemainingPercent, a.resetAtPrimary)}
          {quota('Secondary', now, a.secondaryRemainingPercent, a.resetAtSecondary)}
        </div>
      ))}
    </details>
  )
}

export default function Usage({ sessions }: { sessions: Session[] }) {
  return (
    <>
      <PoolSettings />
      <ProjectUsage sessions={sessions} />
    </>
  )
}
