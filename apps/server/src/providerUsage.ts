import type { Usage } from '../../../packages/shared/src/model'

export type OpenCodeUsageState = {
  steps: Map<string, { inputTokens: number; outputTokens: number; cachedInputTokens?: number; costUsd?: number }>
}

function rec(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function optionalToken(value: unknown): number | undefined {
  if (value === undefined) return 0
  return tokenCount(value)
}

function addTokens(left: number, right: number): number | undefined {
  const sum = left + right
  return Number.isSafeInteger(sum) && sum >= 0 ? sum : undefined
}

function reportedCost(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function usageOf(inputTokens: number, outputTokens: number, scope: Usage['scope'], costUsd?: number): Usage | undefined {
  if (!Number.isSafeInteger(inputTokens) || inputTokens < 0) return undefined
  if (!Number.isSafeInteger(outputTokens) || outputTokens < 0) return undefined
  const usage: Usage = { inputTokens, outputTokens, scope }
  if (costUsd !== undefined && Number.isFinite(costUsd) && costUsd > 0) usage.costUsd = costUsd
  return usage
}

export function emptyOpenCodeUsage(): OpenCodeUsageState {
  return { steps: new Map() }
}

export function grokTurnUsage(obj: Record<string, unknown>, sessionId: string): Usage | undefined {
  if (str(obj.type) !== 'result' || str(obj.subtype) !== 'success' || obj.is_error === true) return undefined
  if (!sessionId || str(obj.session_id) !== sessionId) return undefined
  if (!rec(obj.usage)) return undefined
  const input = tokenCount(obj.usage.inputTokens)
  const output = tokenCount(obj.usage.outputTokens)
  const cacheRead = optionalToken(obj.usage.cacheReadTokens)
  const cacheWrite = optionalToken(obj.usage.cacheWriteTokens)
  if (input === undefined || output === undefined || cacheRead === undefined || cacheWrite === undefined) return undefined
  const withRead = addTokens(input, cacheRead)
  if (withRead === undefined) return undefined
  const inputTokens = addTokens(withRead, cacheWrite)
  if (inputTokens === undefined) return undefined
  const usage = usageOf(inputTokens, output, 'turn')
  if (usage && obj.usage.cacheReadTokens !== undefined) usage.cachedInputTokens = cacheRead
  return usage
}

export function codexThreadUsage(params: unknown, threadId: string, turnId: string): Usage | undefined {
  if (!threadId || !turnId || !rec(params)) return undefined
  if (str(params.threadId) !== threadId || str(params.turnId) !== turnId) return undefined
  if (!rec(params.tokenUsage) || !rec(params.tokenUsage.total)) return undefined
  const inputTokens = tokenCount(params.tokenUsage.total.inputTokens)
  const outputTokens = tokenCount(params.tokenUsage.total.outputTokens)
  if (inputTokens === undefined || outputTokens === undefined) return undefined
  const usage = usageOf(inputTokens, outputTokens, 'thread')
  const cached = tokenCount(params.tokenUsage.total.cachedInputTokens)
  if (usage && cached !== undefined && cached <= inputTokens) usage.cachedInputTokens = cached
  return usage
}

function eventSessionIds(obj: Record<string, unknown>, part: Record<string, unknown>): string[] {
  const ids: string[] = []
  const push = (value: unknown): void => {
    const id = str(value)
    if (id) ids.push(id)
  }
  push(obj.sessionID)
  push(part.sessionID)
  if (rec(obj.properties)) {
    push(obj.properties.sessionID)
    if (rec(obj.properties.part)) push(obj.properties.part.sessionID)
  }
  return ids
}

function openCodeStepTokens(part: Record<string, unknown>): { inputTokens: number; outputTokens: number; cachedInputTokens?: number; costUsd?: number } | undefined {
  if (!rec(part.tokens)) return undefined
  const input = tokenCount(part.tokens.input)
  const output = tokenCount(part.tokens.output)
  const reasoning = optionalToken(part.tokens.reasoning)
  if (input === undefined || output === undefined || reasoning === undefined) return undefined
  let cacheRead = 0
  let cacheWrite = 0
  if (part.tokens.cache !== undefined) {
    if (!rec(part.tokens.cache)) return undefined
    const read = optionalToken(part.tokens.cache.read)
    const write = optionalToken(part.tokens.cache.write)
    if (read === undefined || write === undefined) return undefined
    cacheRead = read
    cacheWrite = write
  }
  const withRead = addTokens(input, cacheRead)
  if (withRead === undefined) return undefined
  const inputTokens = addTokens(withRead, cacheWrite)
  const outputTokens = addTokens(output, reasoning)
  if (inputTokens === undefined || outputTokens === undefined) return undefined
  const costUsd = reportedCost(part.cost)
  return {inputTokens,outputTokens,costUsd,cachedInputTokens:rec(part.tokens.cache) && part.tokens.cache.read !== undefined ? cacheRead : undefined}
}

function sumOpenCodeUsage(state: OpenCodeUsageState): Usage | undefined {
  if (state.steps.size === 0) return undefined
  let inputTokens = 0
  let outputTokens = 0
  let costUsd = 0
  let allCost = true
  for (const step of state.steps.values()) {
    const nextInput = addTokens(inputTokens, step.inputTokens)
    const nextOutput = addTokens(outputTokens, step.outputTokens)
    if (nextInput === undefined || nextOutput === undefined) return undefined
    inputTokens = nextInput
    outputTokens = nextOutput
    if (step.costUsd === undefined) allCost = false
    else costUsd += step.costUsd
  }
  const usage = usageOf(inputTokens, outputTokens, 'turn', allCost ? costUsd : undefined)
  const steps = [...state.steps.values()]
  if (usage && steps.every(step=>step.cachedInputTokens !== undefined))
    usage.cachedInputTokens = steps.reduce((sum, step)=>sum + step.cachedInputTokens!,0)
  return usage
}

export function openCodeTurnUsage(
  state: OpenCodeUsageState,
  obj: Record<string, unknown>,
  part: Record<string, unknown>,
  sessionId: string,
): Usage | undefined {
  const type = str(obj.type)
  const partType = str(part.type)
  if (type !== 'step_finish' && partType !== 'step-finish') return undefined
  if (!sessionId) return undefined
  const ids = eventSessionIds(obj, part)
  if (ids.length === 0 || ids.some(id => id !== sessionId)) return undefined
  const stepId = str(part.id)
  if (!stepId || state.steps.has(stepId)) return undefined
  const step = openCodeStepTokens(part)
  if (!step) return undefined
  state.steps.set(stepId, step)
  const usage = sumOpenCodeUsage(state)
  if (!usage) {
    state.steps.delete(stepId)
    return undefined
  }
  return usage
}
