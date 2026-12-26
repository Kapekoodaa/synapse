import { MissionSection } from './MissionSection'
import { useState } from 'react'
import { Monitor, Smartphone } from 'lucide-react'
import { frameSummary, type VisualEvidence } from '../../../packages/shared/src/verification'
import './visualGallery.css'

type Evidence = { before: VisualEvidence[]; after: VisualEvidence[] }
const views = ['Compare', 'Before', 'After'] as const

export function VisualGallery({ evidence }: { evidence: Evidence }) {
  const [width, setWidth] = useState(() =>
    [...evidence.after, ...evidence.before].some((frame) => frame.width === 1280) ? 1280 : 390,
  )
  const [view, setView] = useState<(typeof views)[number]>('Compare')
  return (
    <MissionSection className="visual-gallery" label="Visual evidence">
      <div className="visual-controls">
        <div role="group" aria-label="Preview viewport">
          <button type="button" aria-pressed={width === 1280} onClick={() => setWidth(1280)}>
            <Monitor size={14} /> Desktop
          </button>
          <button type="button" aria-pressed={width === 390} onClick={() => setWidth(390)}>
            <Smartphone size={14} /> Mobile
          </button>
        </div>
        <div role="group" aria-label="Comparison view">
          {views.map((label) => (
            <button type="button" key={label} aria-pressed={view === label} onClick={() => setView(label)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="visual-frames" aria-live="polite">
        {(['before', 'after'] as const).map((stage) => {
          const label = stage === 'before' ? 'Before' : 'After'
          if (view !== 'Compare' && view !== label) return null
          const frame = evidence[stage].find((item) => item.width === width)
          return (
            <figure key={stage}>
              <figcaption>
                <strong>{label}</strong>
                {frame ? frame.width + ' × ' + frame.height : 'Preview unavailable'}
              </figcaption>
              {frame && (
                <>
                  <img
                    src={'data:image/jpeg;base64,' + frame.image}
                    alt={label + ' preview at ' + width + ' pixels'}
                  />
                  <span>{frameSummary(frame)}</span>
                </>
              )}
            </figure>
          )
        })}
      </div>
    </MissionSection>
  )
}
