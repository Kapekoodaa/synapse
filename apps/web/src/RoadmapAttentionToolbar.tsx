import './roadmapAttentionToolbar.css'

export type RoadmapAttentionToolbarProps = {
  pressed: boolean
  onNeedsAttention: () => void
  onAllSteps: () => void
}

export function RoadmapAttentionToolbar({
  pressed,
  onNeedsAttention,
  onAllSteps,
}: RoadmapAttentionToolbarProps) {
  return (
    <div className="roadmap-attention-toolbar">
      <p className="roadmap-attention-caption">Blocked steps and agents waiting for approval</p>
      <button type="button" className="btn sm" aria-pressed={pressed} onClick={onNeedsAttention}>
        Needs attention
      </button>
      <button type="button" className="btn sm" onClick={onAllSteps}>
        All steps
      </button>
    </div>
  )
}
