import type { Vertex } from './network'
import type { Provider } from '../../../packages/shared/src/model'
import { FileCode2, Box, BrainCircuit, FileText, SquareCheckBig, Terminal } from 'lucide-react'

export const labels: Record<Vertex['kind'], string> = {
  file: 'File',
  project: 'Project',
  note: 'Note',
  memory: 'Memory',
  task: 'Task',
  session: 'Session',
  agent: 'Agent',
}

export const colors: Record<Vertex['kind'], string> = {
  file: '#f49776',
  project: '#ac8aff',
  note: '#6bb5ff',
  memory: '#fa8dbb',
  task: '#ffc15b',
  session: '#978bff',
  agent: '#4ce3c2',
}

export function NodeIcon({ node, size = 16 }: { node: Vertex; size?: number }) {
  if (node.kind === 'agent') {
    const provider = node.id.slice(node.id.lastIndexOf(':') + 1) as Provider
    return <ProviderIcon provider={provider} size={size} />
  }
  if (node.kind === 'file') return <FileCode2 size={size} />
  if (node.kind === 'project') return <Box size={size} />
  if (node.kind === 'note') return <FileText size={size} />
  if (node.kind === 'task') return <SquareCheckBig size={size} />
  if (node.kind === 'memory') return <BrainCircuit size={size} />
  return <Terminal size={size} />
}

export function ProviderIcon({ provider, size = 16 }: { provider: Provider; size?: number }) {
  if (provider === 'codex') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 1.4 13.55 4.5c.42.24.7.7.7 1.18v4.64c0 .48-.28.94-.7 1.18L8 14.6 2.45 11.5c-.42-.24-.7-.7-.7-1.18V5.68c0-.48.28-.94.7-1.18L8 1.4Z"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
        <path d="M4.55 5.65 6.95 8 4.55 10.35" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M8.2 10.4h3.25" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
      </svg>
    )
  }
  if (provider === 'grok') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M11.9 3.45A5.75 5.75 0 1 0 12.85 12"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <path d="M5.1 11.4 10.9 4.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    )
  }
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" shapeRendering="crispEdges">
      <path d="M4 2h8v2H4V2Zm-2 2h4v4H2V4Zm8 0h4v4h-4V4ZM2 8h12v4H2V8Zm2 4h8v2H4v-2Z" />
    </svg>
  )
}
