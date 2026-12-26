import { useState } from 'react'
import type { Roadmap } from '../../../packages/shared/src/roadmap'
import { MissionSection } from './MissionSection'
import { roadmapMemory } from './roadmapMemory'

export function RoadmapHandoff({ map, onSave }: { map: Roadmap; onSave: (body: string) => Promise<string> }) {
  const [draft, setDraft] = useState(() => roadmapMemory(map))
  const [saved, setSaved] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function save() {
    if (!draft.trim() || saved || busy) return
    setBusy(true)
    setError('')
    try {
      setSaved(await onSave(draft.trim()))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save this memory.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <MissionSection className="roadmap-memory" label="Save roadmap as memory">
      {saved ? (
        <p role="status">Saved to {saved}</p>
      ) : (
        <>
          <p>
            Review the Markdown and add decisions or follow-ups. Saving creates a local project memory. Future
            teams only receive it if you attach it.
          </p>
          <textarea
            aria-label="Roadmap memory draft"
            rows={8}
            disabled={busy}
            maxLength={8000}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          {error && <p role="alert">{error}</p>}
          <button className="btn sm" onClick={() => void save()} disabled={busy || !draft.trim()}>
            {busy ? 'Saving…' : 'Save project memory'}
          </button>
        </>
      )}
    </MissionSection>
  )
}
