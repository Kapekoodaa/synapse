import { milestoneRoles, names, providers, type Provider } from '../../../packages/shared/src/model'
import type { RoadmapPlan } from '../../../packages/shared/src/roadmap'
import { MissionSection } from './MissionSection'
import './rolePicker.css'

type RoutingPlan = Pick<RoadmapPlan, 'provider' | 'model' | 'routing'>

export function routingLabel(plan: RoutingPlan) {
  function label({ provider, model }: Pick<RoutingPlan, 'provider' | 'model'>) {
    return names[provider] + (model ? ' · ' + model : '')
  }
  const choices = milestoneRoles.flatMap((role) => {
    const route = plan.routing?.[role]
    return route ? [role + ' → ' + label(route)] : []
  })
  return [label(plan), ...choices].join(' • ')
}

function placeholder(provider: Provider) {
  return provider === 'grok' ? 'grok-4.7' : provider === 'opencode' ? 'provider/model' : 'Provider default'
}

export function RolePicker({
  plan,
  installed,
  patch,
}: {
  plan: RoadmapPlan
  installed: Record<Provider, boolean>
  patch: (values: Partial<RoadmapPlan>) => void
}) {
  const count = Object.keys(plan.routing ?? {}).length
  return (
    <MissionSection
      className="role-picker"
      label={
        <>
          Providers and models{' '}
          <span>{count ? count + (count === 1 ? ' override' : ' overrides') : 'Use defaults'}</span>
        </>
      }
    >
      <p className="muted">
        Drafting uses the roadmap provider. Override a role to send its task and context to another provider.
        Leave models blank for defaults.
      </p>
      <div className="role-route">
        <span>Default</span>
        <span className="muted">{names[plan.provider]}</span>
        <input
          aria-label="Roadmap model"
          placeholder={placeholder(plan.provider)}
          maxLength={128}
          autoComplete="off"
          value={plan.model}
          onChange={(event) => patch({ model: event.target.value.trim() })}
        />
      </div>
      {milestoneRoles.map((role) => {
        const route = plan.routing?.[role]
        const routing = { ...plan.routing }
        return (
          <div className="role-route" key={role}>
            <span>{role}</span>
            <select
              aria-label={role + ' provider'}
              value={route?.provider ?? ''}
              onChange={(event) => {
                const provider = event.target.value as Provider | ''
                if (provider) routing[role] = { provider, model: '' }
                else delete routing[role]
                patch({ routing: Object.keys(routing).length ? routing : undefined })
              }}
            >
              <option value="">Default</option>
              {providers
                .filter((p) => installed[p] || route?.provider === p)
                .map((p) => (
                  <option key={p} value={p} disabled={!installed[p]}>
                    {names[p]}
                    {installed[p] ? '' : ' unavailable'}
                  </option>
                ))}
            </select>
            <input
              aria-label={role + ' model'}
              disabled={!route}
              autoComplete="off"
              maxLength={128}
              placeholder={route ? placeholder(route.provider) : plan.model || placeholder(plan.provider)}
              value={route?.model ?? ''}
              onChange={(event) => {
                if (route)
                  patch({ routing: { ...routing, [role]: { ...route, model: event.target.value.trim() } } })
              }}
            />
          </div>
        )
      })}
      <small className="muted">Test Builder runs only on steps with parallel tests enabled.</small>
    </MissionSection>
  )
}
