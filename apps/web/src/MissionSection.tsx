import { useId, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

// WebKitGTK exposes a native summary without an action to desktop screen readers.
export function MissionSection({
  label,
  children,
  className,
  lazy = false,
}: {
  label: ReactNode
  children: ReactNode
  className?: string
  lazy?: boolean
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <div className={className}>
      <button
        type="button"
        className="mission-toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight size={14} aria-hidden />
        <span>{label}</span>
      </button>
      <div id={id} hidden={!open}>
        {(!lazy || open) && children}
      </div>
    </div>
  )
}
